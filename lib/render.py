"""Render a user-selected pair of trusted documents without touching either original."""
import base64
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

def inspect_package(data, nested=False):
    from defusedxml.ElementTree import fromstring
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if len(z.infolist()) > 4096 or sum(x.file_size for x in z.infolist()) > 64 * 1024**2:
            raise ValueError()
        for item in z.infolist():
            key = item.filename.lower()
            if item.flag_bits & 1 or any(s in key for s in ('vbaproject', 'activex/', 'oleobject', 'externallinks/', 'connections.xml', 'querytables/', 'macrosheets/')):
                raise ValueError()
            if '/embeddings/' in key:
                if nested or not key.endswith('.xlsx'):
                    raise ValueError()
                inspect_package(z.read(item), True)
            if key.endswith('.rels'):
                tree = fromstring(z.read(item), forbid_dtd=True)
                for rel in tree:
                    if rel.get("TargetMode", "").lower() == "external" or ":" in rel.get("Target", ""):
                        raise ValueError()
            if key.endswith('.xml'):
                xml = z.read(item).lower()
                if any(s in xml for s in (b'macroenabled', b'ddeauto', b'ddelink', b'includetext', b'includepicture', b'webservice(', b'rtD('.lower())):
                    raise ValueError()
        for prefix, ext in [('word/document.xml','docx'),('xl/workbook.xml','xlsx'),('ppt/presentation.xml','pptx')]:
            if prefix in z.namelist():
                return ext
    raise ValueError()

def render_pdfs(a_pdf, b_pdf, page_index):
    import pymupdf
    from PIL import Image, ImageChops
    def png(image):
        data=io.BytesIO()
        image.save(data,'PNG')
        return 'data:image/png;base64,'+base64.b64encode(data.getvalue()).decode()
    def image(page, scale):
        p=page.get_pixmap(matrix=pymupdf.Matrix(scale,scale),alpha=False,colorspace=pymupdf.csRGB)
        return Image.frombytes('RGB',(p.width,p.height),p.samples)
    with pymupdf.open(a_pdf) as a, pymupdf.open(b_pdf) as b:
        count=max(len(a),len(b))
        if count <= 0:
            return {'reason':'visual_failed'}
        index=min(max(0,page_index),count-1)
        pages=[doc[index] if index < len(doc) else None for doc in (a,b)]
        scale=min(2,1450/max(max(p.rect.width,p.rect.height) for p in pages if p is not None))
        images=[image(p, scale) if p is not None else None for p in pages]
        w=max(i.width for i in images if i)
        h=max(i.height for i in images if i)
        canvases=[]
        for img in images:
            canvas=Image.new('RGB',(w,h),'#dadfe3')
            if img: canvas.paste(img)
            canvases.append(canvas)
        channels=ImageChops.difference(*canvases).split()
        mask=ImageChops.lighter(ImageChops.lighter(*channels[:2]),channels[2]).point(lambda n:255 if n>12 else 0)
        overlay=Image.composite(Image.new('RGB',(w,h),'#ed4e19'),canvases[1].convert('L').convert('RGB'),mask)
        return dict(before=png(canvases[0]),after=png(canvases[1]),mask=png(overlay),changed=mask.histogram()[255],
                    width=w,height=h,page=index+1,total=count,old=len(a),new=len(b))

def render():
    page_index=int(sys.argv[1])
    cache_dir=Path(sys.argv[3]) if len(sys.argv)>3 and sys.argv[3] else None
    prefix=sys.stdin.buffer.read(4)
    # Reuse host-managed temporary PDFs when flipping pages of the same pair.
    if len(prefix) == 0 and cache_dir and (cache_dir/'a.pdf').is_file() and (cache_dir/'b.pdf').is_file():
        return render_pdfs(cache_dir/'a.pdf', cache_dir/'b.pdf', page_index)
    if len(prefix) != 4:
        raise ValueError()
    size=int.from_bytes(prefix,'big')
    if not 0 < size <= 16777216:
        raise ValueError()
    pair=[sys.stdin.buffer.read(size), sys.stdin.buffer.read(16777217)]
    if len(pair[0]) != size or not 0 < len(pair[1]) <= 16777216:
        raise ValueError()
    try:
        ext=inspect_package(pair[0])
        if ext != inspect_package(pair[1]):
            raise ValueError()
    except ImportError:
        raise
    except Exception:
        return {"reason":"visual_blocked"}
    if os.name != 'nt':
        return {"reason":"visual_missing"}
    ps=Path(sys.argv[2]) if len(sys.argv)>2 and sys.argv[2] else Path(os.environ['SystemRoot'])/'System32/WindowsPowerShell/v1.0/powershell.exe'
    with tempfile.TemporaryDirectory(prefix="dsh-proof-") as directory:
        root=Path(directory)
        for k,content in zip(('a','b'),pair):
            (root/(k+'.'+ext)).write_bytes(content)
        proc=subprocess.run([str(ps),'-NoProfile','-NonInteractive','-File',str(Path(__file__).with_suffix('.ps1')),str(root),ext],
                            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                            timeout=90,creationflags=subprocess.CREATE_NO_WINDOW)
        if proc.returncode:
            return {'reason':'visual_busy' if proc.returncode==12 else 'visual_failed'}
        if cache_dir and cache_dir.is_dir():
            for name in ('a.pdf', 'b.pdf'):
                tmp = cache_dir / (name + '.tmp')
                shutil.copyfile(root / name, tmp)
                os.replace(tmp, cache_dir / name)
        return render_pdfs(root/'a.pdf', root/'b.pdf', page_index)

if __name__=='__main__':
    try:
        out=render()
    except ImportError:
        out={'reason':'visual_missing'}
    except Exception:
        out={'reason':'visual_failed'}
    print(json.dumps(out))
