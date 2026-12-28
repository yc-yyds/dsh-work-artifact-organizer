"""Compare bounded, offline OOXML metadata. No Office automation or external relationships."""
import hashlib
import io
import json
import re
import sys
import zipfile

MIB = 1024 * 1024
MAX_ITEMS = 50000
MAX_RESULTS = 180
INTERESTING = re.compile(
    r"^(word/(document|styles|header\d+|footer\d+)|xl/(styles|worksheets/sheet\d+|drawings/drawing\d+)"
    r"|ppt/(presentation|slides/slide\d+|slideLayouts/slideLayout\d+|slideMasters/slideMaster\d+)"
    r"|(word|ppt|xl)/(charts/chart\d+|theme/theme\d+))\.xml$"
)


def name(tag):
    return tag.rsplit("}", 1)[-1]


def attrs(node):
    return {name(k): v for k, v in node.attrib.items()}


def values(a, fields, divisor=1, unit=""):
    parts = []
    for field in fields.split():
        if field in a:
            value = a[field]
            if divisor != 1 and value.lstrip("-").isdigit() and len(value) < 18:
                value = str(round(int(value) / divisor, 2)).removesuffix(".0")
            parts.append(field + "=" + value + unit)
    return "  ".join(parts)


def describe(data):
    from defusedxml.ElementTree import fromstring

    fields = {}
    partial = False
    total = 0
    nodes = 0

    def put(place, key, value):
        nonlocal partial
        if not value:
            return
        if len(fields) >= MAX_ITEMS:
            partial = True
            return
        fields[(place, key)] = str(value)

    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if len(z.infolist()) > 4096:
            raise ValueError("too many entries")
        for info in sorted(z.infolist(), key=lambda f: f.filename):
            path = info.filename
            media = re.fullmatch(r"(word|ppt|xl)/media/[^/]+", path)
            if not media and not INTERESTING.fullmatch(path):
                continue
            if info.file_size > 8 * MIB or total + info.file_size > 32 * MIB or info.flag_bits & 1:
                partial = True
                continue
            total += info.file_size
            raw = z.read(info)
            place = path.split("/")[-1].removesuffix(".xml")
            if media:
                put(place, "media", str(len(raw)) + " B · " + hashlib.sha256(raw).hexdigest()[:16])
                continue
            tree = fromstring(raw, forbid_dtd=True)
            counters = {}

            def visit(el, loc, depth=0):
                nonlocal nodes, partial
                nodes += 1
                if nodes > 240000 or depth > 65:
                    partial = True
                    return
                tag = name(el.tag)
                a = attrs(el)
                if tag in ("p", "r", "sectPr", "sp", "pic", "graphicFrame", "font", "fill",
                           "xf", "ser", "pt", "col", "row", "style", "solidFill", "numFmt",
                           "majorFont", "minorFont", "tbl", "tc", "defRPr", "layout", "chart"):
                    key = (loc, tag)
                    base = 0 if tag in ("font", "fill", "xf", "pt") else 1
                    number = counters.get(key, base)
                    counters[key] = number + 1
                    ident = a.get("styleId") or a.get("idx") or a.get("r") or a.get("min") or str(number)
                    loc += " / " + tag + ident
                if tag in ("cellXfs", "cellStyleXfs", "val", "cat", "tx", "xVal", "yVal", "plotArea", "title",
                           "clrScheme", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"):
                    loc += " / " + tag
                val = a.get("val", "")
                if tag == "rFonts":
                    put(loc, "font", values(a, "ascii hAnsi eastAsia cs asciiTheme eastAsiaTheme"))
                elif tag in ("latin", "ea", "cs", "name"):
                    put(loc, "font", a.get("typeface", val))
                elif tag in ("sz", "szCs"):
                    put(loc, "size", values(a, "val", 2 if path.startswith("word/") else 1, " pt"))
                elif tag in ("b", "i", "u", "strike"):
                    put(loc, tag, val or "1")
                elif tag in ("rPr", "defRPr", "endParaRPr"):
                    put(loc, "size", values(a, "sz", 100, " pt"))
                    for prop in ("b", "i", "u", "strike"):
                        put(loc, prop, a.get(prop))
                elif tag in ("color", "fgColor", "bgColor", "srgbClr", "schemeClr", "shd", "highlight"):
                    put(loc, "color", a.get("rgb") or val or values(a, "fill color theme tint indexed"))
                elif tag in ("jc", "alignment", "pPr"):
                    put(loc, "align", val or values(a, "algn horizontal vertical wrapText textRotation"))
                elif tag in ("spacing", "ind"):
                    put(loc, "spacing", values(a, "before after line lineRule left right firstLine hanging"))
                elif tag in ("pgSz", "pgMar", "sldSz", "pageMargins", "pageSetup"):
                    unit = {"pgSz": (567, " cm"), "pgMar": (567, " cm"), "sldSz": (360000, " cm"),
                            "pageMargins": (1, " in")}.get(tag, (1, ""))
                    put(loc, tag, values(a, "w h cx cy top bottom left right header footer gutter paperSize", *unit))
                    put(loc, "orient", values(a, "orient orientation"))
                elif tag in ("off", "ext", "chOff", "chExt"):
                    put(loc, tag, values(a, "x y cx cy", 360000, " cm"))
                elif tag == "col":
                    put(loc, "column", values(a, "min max width hidden"))
                elif tag == "row":
                    put(loc, "row", values(a, "ht hidden"))
                elif tag == "c" and path.startswith("xl/worksheets/"):
                    put(place + " / " + a.get("r", ""), "style", a.get("s"))
                elif tag in ("xf", "numFmt"):
                    put(loc, "style", values(a, "fontId fillId borderId numFmtId formatCode"))
                elif tag in ("pStyle", "rStyle", "tblStyle"):
                    put(loc, "style", val)
                elif tag.endswith("Chart"):
                    put(loc, "chart", tag)
                elif tag in ("barDir", "grouping", "legendPos", "axPos", "varyColors"):
                    put(loc + " / " + tag, "chart", val)
                elif tag in ("f", "v", "t") and "/charts/" in path:
                    put(loc, "formula" if tag == "f" else "point", el.text)
                for child in el:
                    visit(child, loc, depth + 1)
            visit(tree, place)
    return fields, partial


def main():
    prefix = sys.stdin.buffer.read(4)
    size = int.from_bytes(prefix, "big")
    if not 0 < size <= 16 * MIB:
        raise ValueError("invalid length")
    first = sys.stdin.buffer.read(size)
    second = sys.stdin.buffer.read(16 * MIB + 1)
    if len(second) > 16 * MIB:
        raise ValueError("invalid length")
    left, clipped_a = describe(first)
    right, clipped_b = describe(second)
    changes = []
    count = 0
    for place, kind in sorted(left.keys() | right.keys()):
        a = left.get((place, kind), "")
        b = right.get((place, kind), "")
        if a == b:
            continue
        count += 1
        if len(changes) < MAX_RESULTS:
            changes.append({"location": place[:150], "field": kind, "before": a[:300], "after": b[:300]})
    return {"changes": changes, "count": count, "partial": clipped_a or clipped_b or count > len(changes)}


if __name__ == "__main__":
    try:
        result = main()
    except ImportError:
        result = {"reason": "layout_tool"}
    except Exception:
        result = {"reason": "layout_failed"}
    print(json.dumps(result, ensure_ascii=False))
