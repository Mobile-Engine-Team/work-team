#!/usr/bin/env python3
"""旧 SVG→PPTX 入口（已退役）。

成稿请用 ``assemble_html_deck.py``。本脚本保留 CLI 壳，调用时返回 2。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="已退役：请改用 assemble_html_deck.py",
    )
    parser.add_argument("project_path", type=Path, nargs="?", default=Path("."))
    parser.add_argument("-o", "--output", type=Path, default=None)
    parser.add_argument("--skip-quality", action="store_true")
    parser.add_argument("--no-notes", action="store_true", default=True)
    parser.add_argument("--transition", default="none")
    parser.parse_args(argv)

    from postprocess import convert

    return convert(Path("."), skip_quality=True)


if __name__ == "__main__":
    raise SystemExit(main())
