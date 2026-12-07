#!/usr/bin/env python3
"""从 src/img 的 SVG 素材容器里还原 Toy 上传用的位图。

仓库用 SVG 保存封面与图标（GitHub 可直接预览），Toy 的 --poster / --icon
需要 JPG / PNG。这个脚本把 SVG 里内嵌的位图解码回 src/img/ 下，零依赖。
"""

from __future__ import annotations

import base64
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IMG = ROOT / "src" / "img"

PAIRS = [
    ("poster.svg", "poster.jpg"),
    ("icon.svg", "icon.png"),
]

EMBED = re.compile(r'href="data:image/(?:jpeg|jpg|png);base64,([^"]+)"')


def export(svg_name: str, out_name: str) -> None:
    svg_path = IMG / svg_name
    text = svg_path.read_text(encoding="utf-8")
    match = EMBED.search(text)
    if not match:
        raise SystemExit(f"{svg_name} 里没有找到内嵌位图")
    data = base64.b64decode(match.group(1))
    out_path = IMG / out_name
    out_path.write_bytes(data)
    print(f"{out_path.relative_to(ROOT)}  {len(data):,} bytes")


def main() -> int:
    for svg_name, out_name in PAIRS:
        export(svg_name, out_name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
