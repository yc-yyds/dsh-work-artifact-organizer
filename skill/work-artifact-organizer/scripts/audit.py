"""从工作区根目录运行，仅检查根目录和分类的直接子项。"""
from pathlib import Path
from urllib.parse import unquote
import argparse
import os
import re

is_win = os.name == "nt"
norm_key = (lambda value: value.lower()) if is_win else (lambda value: value)

parser = argparse.ArgumentParser(add_help=True)
parser.add_argument("--index", default=os.environ.get("WORK_ARTIFACT_INDEX", "工作区目录.md"))
parser.add_argument("--backup-dir", default=os.environ.get("WORK_ARTIFACT_BACKUP_DIR", "备份"))
args, _unknown = parser.parse_known_args()

root = Path.cwd()
index_name = args.index.strip() or "工作区目录.md"
backup_dir_name = args.backup_dir.strip() or "备份"
index = root / index_name
skip_root_names = {norm_key(name) for name in (".git", "AGENTS.md", index.name)}
external_uri = re.compile(r"^(?:#|(?:https?|mailto|tel|ftps?|data):)", re.IGNORECASE)


def linked(path):
    return path.is_symlink() or path.is_junction()


def index_links(text):
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^ {0,3}(\x60{3,}|~{3,})(.*)$", line)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
            continue
        if marker:
            fence = marker[1]
            continue
        if re.match(r"^(?: {4}|\t)", line) and not re.match(r"(?:[-*+]|\d+[.)])\s", line.lstrip()):
            continue
        line = re.sub(r"(\x60+).*?\1", "", line)
        start = line.find("](")
        while start >= 0:
            begin = start + 2
            angle = line.startswith("<", begin)
            quote = ""
            depth = 1
            i = begin
            while i < len(line):
                ch = line[i]
                if ch == "\\" and i + 1 < len(line) and line[i + 1] in "()\\\"'":
                    i += 2
                    continue
                if angle:
                    angle = ch != ">"
                elif quote:
                    if ch == quote:
                        quote = ""
                elif ch in ("'", '"') and line[i - 1].isspace():
                    quote = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if not depth:
                        href = re.sub(r"\s+(?:\"[^\"]*\"|'[^']*'|\([^()]*\))$", "", line[begin:i].strip())
                        href = re.sub(r"^<(.+)>$", r"\1", href)
                        href = re.sub(r"\\([()])", r"\1", href)
                        if href and not external_uri.match(href):
                            yield href
                        break
                i += 1
            start = line.find("](", i + 1)


if any(linked(p) for p in [*reversed(index.parents), index]) or not index.is_file():
    raise SystemExit("索引不存在、不是普通文件或路径含链接，已停止读取。")
content = index.read_text(encoding="utf-8-sig")
categories = set()
links = set()
covered_projects = set()
errors = 0
for href in index_links(content):
    clean_href = href.split("#")[0]
    decoded = unquote(clean_href)
    has_trailing_slash = decoded.endswith("/")
    path = Path(decoded)
    if "\0" in decoded or path.anchor or ".." in path.parts or not path.parts:
        print("需人工核对", href)
        continue
    skip = any(linked(p) for p in [*reversed(path.parents), path])
    if (
        (not skip and path.is_dir())
        or (len(path.parts) == 1 and has_trailing_slash)
        or (len(path.parts) == 2 and has_trailing_slash)
        or len(path.parts) >= 3
    ):
        categories.add(norm_key(path.parts[0]))
    if skip:
        print("跳过链接", path)
        continue
    if not path.exists():
        errors += 1
        print("失效", path)
        continue
    links.add(norm_key(str(path)))
    if len(path.parts) >= 2:
        covered_projects.add(norm_key(str(Path(*path.parts[:2]))))

ignored = {"node_modules", "__pycache__", "dist", "build", "coverage", "tmp", "temp", "venv"}
is_archive_root = norm_key(root.name) == norm_key(backup_dir_name)
for folder in sorted(root.iterdir(), key=lambda p: norm_key(p.name).encode("utf-16-be", "surrogatepass")):
    if norm_key(folder.name) in skip_root_names:
        continue
    if is_archive_root and not folder.name.startswith(".") and folder.name.lower() not in ignored:
        categories.add(norm_key(folder.name))
    if folder.is_symlink() or folder.is_junction() or norm_key(folder.name) not in categories or not folder.is_dir():
        print("原位保留，核对用途", folder.name)
        continue
    for child in sorted(folder.iterdir(), key=lambda p: norm_key(p.name).encode("utf-16-be", "surrogatepass")):
        rel = child.relative_to(root)
        if child.is_symlink() or child.is_junction():
            print("跳过链接", rel)
        elif child.is_file():
            print("分类散件", rel)
        elif norm_key(str(rel)) not in covered_projects:
            print("未列项目", rel)
print(f"有效路径 {len(links)}，失效链接 {errors}")
raise SystemExit(bool(errors))
