"""从工作区根目录运行，仅检查根目录和分类的直接子项。"""
from pathlib import Path
from urllib.parse import unquote
import os
import re

is_win = os.name == "nt"
norm_key = (lambda value: value.lower()) if is_win else (lambda value: value)

root = Path.cwd()
index = root / "工作区目录.md"
content = index.read_text(encoding="utf-8-sig")
categories = {
    norm_key(name)
    for name in (
        # 内置兜底和旧版分类名；临时或自定义分类由索引中的目录链接自动识别。
        "学习与课程",
        "校园事务",
        "工具与维护",
        "网页与动画",
        "together work",
        "其他",
    )
}
links = set()
covered_projects = set()
errors = 0
for href in re.findall(r"\]\(([^)]+)\)", content):
    if href.startswith(("#", "https:", "http:")):
        continue
    clean_href = href.split("#")[0]
    has_trailing_slash = clean_href.endswith("/")
    path = Path(unquote(clean_href))
    if path.anchor or ".." in path.parts or not path.parts:
        print("需人工核对", href)
        continue
    if (
        (len(path.parts) == 1 and has_trailing_slash)
        or (len(path.parts) == 2 and has_trailing_slash)
        or len(path.parts) >= 3
    ):
        categories.add(norm_key(path.parts[0]))
    if any(p.is_symlink() or p.is_junction() for p in [*reversed(path.parents), path]):
        print("跳过链接", path)
        continue
    if not path.exists():
        errors += 1
        print("失效", path)
        continue
    links.add(norm_key(str(path)))
    if len(path.parts) >= 2:
        covered_projects.add(norm_key(str(Path(*path.parts[:2]))))

for folder in sorted(root.iterdir()):
    if folder.name in {".git", "AGENTS.md", index.name}:
        continue
    if folder.is_symlink() or folder.is_junction() or norm_key(folder.name) not in categories or not folder.is_dir():
        print("原位保留，核对用途", folder.name)
        continue
    for child in sorted(folder.iterdir()):
        rel = child.relative_to(root)
        if child.is_symlink() or child.is_junction():
            print("跳过链接", rel)
        elif child.is_file():
            print("分类散件", rel)
        elif norm_key(str(rel)) not in covered_projects:
            print("未列项目", rel)
print(f"有效路径 {len(links)}，失效链接 {errors}")
raise SystemExit(bool(errors))
