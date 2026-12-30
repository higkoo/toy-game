#!/usr/bin/env python3
"""仓库级静态检查：入口存在、入口体积、本地资源引用、封面比例。"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENTRIES = {
    "anime-calculator": "anime-calculator/src/index.html",
    "benneng": "benneng/src/index.html",
    "gomoku": "gomoku/src/index.html",
    "go": "go/src/index.html",
    "jianzhi": "jianzhi/src/index.html",
    "qihuang": "qihuang/src/index.html",
    "jingluo": "jingluo/src/index.html",
    "airliner-flight-sim": "airliner-flight-sim/src/index.html",
    "tangdou-cut": "tangdou-cut/src/index.html",
    "jiugong-sudoku": "jiugong-sudoku/src/index.html",
    "sanji": "sanji/src/index.html",
    "seabreeze": "seabreeze/src/index.html",
    "tetris": "tetris/src/index.html",
    "xingzhao": "xingzhao/src/index.html",
    "abyssbeacon": "abyssbeacon/dist/index.html",
    "berth4": "berth4/src/index.html",
    "dashcam": "dashcam/src/index.html",
    "skybreaker": "skybreaker/src/index.html",
    "yangyu": "yangyu/src/index.html",
    "memorial": "memorial/src/index.html",
    "persona-squad": "persona-squad/src/index.html",
    "beaker": "beaker/src/index.html",
}
# 目录已就绪、但还没上线的项目：允许不出现在 README 游戏表里
UNPUBLISHED: set[str] = set()
README = ROOT / "README.md"
README_ROW = re.compile(r"^\|\s*\[(?P<dir>[^\[\]/]+)\]\((?P=dir)/README\.md\)", re.M)
ENTRY_LIMIT = 1024 * 1024
REF = re.compile(r"(?:src|href)\s*=\s*([\"'])(?P<path>[^\"']+)\1", re.I)


def check_entry(name: str, rel: str) -> list[str]:
    errors = []
    path = ROOT / rel
    if not path.exists():
        return [f"{name}: 入口不存在 {rel}"]
    size = path.stat().st_size
    if size >= ENTRY_LIMIT:
        errors.append(f"{name}: 入口 index.html {size} B，超过 1MB 上限")
    project = path.parent.parent
    htmls = sorted(p for p in project.rglob("*.html") if not ({"hyf", "rem"} & set(p.parts)))
    for html_path in htmls:
        html = html_path.read_text(encoding="utf-8", errors="ignore")
        for m in REF.finditer(html):
            ref = m.group("path").strip()
            if ref.startswith(("http://", "https://", "//", "data:", "#", "mailto:", "javascript:")):
                continue
            local = ref.split("?", 1)[0].split("#", 1)[0]
            if not local:
                continue
            target = (html_path.parent / local).resolve()
            try:
                target.relative_to(ROOT.resolve())
            except ValueError:
                errors.append(f"{name}: 越界引用 {ref}（{html_path.relative_to(ROOT)}）")
                continue
            if not target.exists():
                errors.append(f"{name}: 引用不存在 {ref}（{html_path.relative_to(ROOT)}）")
    return errors


def poster_note(name: str, rel: str) -> str | None:
    path = ROOT / rel
    if not path.exists():
        return None
    if path.suffix.lower() == ".svg":
        head = path.read_text(encoding="utf-8", errors="ignore")[:2000]
        m = re.search(r'<svg\b[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"', head)
        if not m:
            return f"{name}: 封面 SVG 缺少 width/height"
        w, h = float(m.group(1)), float(m.group(2))
    else:
        try:
            from PIL import Image
        except Exception:
            return None
        with Image.open(path) as im:
            w, h = im.size
    ratio = w / h
    if abs(ratio - 4 / 3) > 0.08:
        return f"{name}: 封面 {w:g}x{h:g}，比例 {ratio:.2f}，README 要求约 4:3"
    return None


def project_posters(project: Path) -> list[Path]:
    """项目根下 assets/、src/img/、dist/img/ 里的海报（不含 hyf、rem 归档副本）。"""
    found: list[Path] = []
    for sub in ("assets", "src/img", "dist/img"):
        d = project / sub
        if d.is_dir():
            found += sorted(
                p
                for p in d.glob("poster.*")
                if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".svg"}
            )
    return found


def readme_projects() -> set[str]:
    if not README.exists():
        return set()
    return {m.group("dir") for m in README_ROW.finditer(README.read_text(encoding="utf-8"))}


def check_readme_table() -> list[str]:
    """README 游戏表与 ENTRIES 双向对齐，避免项目悄悄漏出检查范围。"""
    listed = readme_projects()
    errors: list[str] = []
    missing = sorted(set(ENTRIES) - listed - UNPUBLISHED)
    if missing:
        errors.append("README 游戏表缺项目：" + "、".join(missing))
    unknown = sorted(listed - set(ENTRIES))
    if unknown:
        errors.append("README 游戏表里有项目没进 ENTRIES：" + "、".join(unknown))
    leaked = sorted(listed & UNPUBLISHED)
    if leaked:
        errors.append("README 游戏表里出现了未上线项目：" + "、".join(leaked))
    return errors


def main() -> int:
    errors: list[str] = []
    notes: list[str] = []
    for name, rel in ENTRIES.items():
        errors += check_entry(name, rel)
    errors += check_readme_table()
    for name in sorted(ENTRIES):
        posters = project_posters(ROOT / name)
        if not posters:
            notes.append(f"{name}: 没找到海报（assets/ 或 src/img/ 下的 poster.jpg / poster.png）")
            continue
        if len(posters) > 1:
            names = "、".join(p.name for p in posters)
            notes.append(f"{name}: 海报有 {len(posters)} 份（{names}），只该留一份")
        for poster in posters:
            note = poster_note(name, str(poster.relative_to(ROOT)))
            if note:
                notes.append(note)

    for name in sorted(ENTRIES):
        print(f"OK {name}")
    for n in notes:
        print(f"NOTE {n}")
    for e in errors:
        print(f"FAIL {e}")
    if errors:
        print(f"\n{len(errors)} 个错误")
        return 1
    print(
        f"\nREADME 收录 {len(readme_projects())} 款；检查覆盖 {len(ENTRIES)} 个项目"
        f"（其中未上线 {len(UNPUBLISHED)} 个）"
    )
    print("静态检查通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
