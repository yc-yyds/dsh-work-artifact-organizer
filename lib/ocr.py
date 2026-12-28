"""Offline extraction for scanned PDFs. Never writes the PDF or rendered pages."""
import json
import sys

MAX_PAGES = 200
MAX_CHARS = 524288
MAX_SIDE = 1650


def recognize(data, limit):
    import pymupdf

    pages = []
    ocr_pages = []
    missing = []
    truncated = False
    engine = None
    attempts = 0
    budget = MAX_CHARS
    error = ""
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        if doc.needs_pass:
            return {"reason": "pdf_unreadable"}
        truncated = doc.page_count > MAX_PAGES
        for index in range(min(doc.page_count, MAX_PAGES)):
            if budget <= 0:
                truncated = True
                break
            page = doc[index]
            text = page.get_text("text").strip()
            # Some scanners add just a page number to an otherwise scanned page.
            if len(text) < 16 and (not text or page.get_images()):
                if attempts >= limit:
                    truncated = True
                else:
                    attempts += 1
                    try:
                        if engine is None:
                            from rapidocr_onnxruntime import RapidOCR
                            engine = RapidOCR()
                        scale = min(2.6, MAX_SIDE / max(1, page.rect.width, page.rect.height))
                        pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale),
                                                 colorspace=pymupdf.csRGB, alpha=False, annots=False)
                        result = engine(pixmap.tobytes("png"))
                        rows = result[0] if isinstance(result, tuple) else result
                        recognized = "\n".join(str(row[1]).strip() for row in rows or [] if row[1]).strip()
                        if recognized:
                            text = recognized if not text or text in recognized else text + "\n" + recognized
                            ocr_pages.append(index + 1)
                        else:
                            missing.append(index + 1)
                    except ImportError:
                        error = "pdf_ocr_tool"
                        missing.append(index + 1)
                    except Exception:
                        error = "pdf_ocr_failed"
                        missing.append(index + 1)
            if len(text) > budget:
                truncated = True
            pages.append(text[:budget])
            budget -= len(text) + 1
    if not any(pages):
        return {"reason": error or ("pdf_ocr_limit" if truncated else "pdf_empty")}
    return {"pages": pages, "ocrPages": ocr_pages, "truncated": truncated or bool(error) or bool(missing),
            "ocrWarning": error, "unread": missing}


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
        out = recognize(raw, min(200, int(sys.argv[1]))) if len(raw) <= 16 * 1024 * 1024 else {"reason": "pdf_unreadable"}
    except ImportError:
        out = {"reason": "pdf_ocr_tool"}
    except Exception:
        out = {"reason": "pdf_ocr_failed"}
    print(json.dumps(out, ensure_ascii=False))
