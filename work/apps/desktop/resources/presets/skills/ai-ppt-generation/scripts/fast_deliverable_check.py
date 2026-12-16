#!/usr/bin/env python3
"""快速档成片 P0 / 媒体 / 占位抽检（成片 P0 pitfalls + timebox）。

Hard（exit 1）：文件打不开、伪 PNG（扩展名 .png 非 PNG 头）、包内明显占位文案。
Soft（stdout WARN，exit 0）：仅提示；不挡交付。

用法::
  python scripts/fast_deliverable_check.py --pptx <path>
"""

from __future__ import annotations

import argparse
import re
import sys
import zipfile
from pathlib import Path

_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_PLACEHOLDER_RE = re.compile(
    r"(?i)(xxxx|lorem\s*ipsum|placeholder|this\s+(page|slide)\s+layout|"
    r"待补充|占位文本|示例文本请替换)"
)


def check_pptx(path: Path) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warns: list[str] = []
    if not path.is_file():
        return [f"P0: 文件不存在 {path}"], warns
    try:
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            if not any(n.startswith("ppt/slides/slide") for n in names):
                errors.append("P0: 包内无幻灯片（缺页/空壳）")
            for name in names:
                low = name.lower()
                if "/media/" in low.replace("\\", "/") and low.endswith(".png"):
                    raw = zf.read(name)
                    if not raw.startswith(_PNG_SIG):
                        head = raw[:40]
                        if head.lstrip().startswith((b"<svg", b"<?xml", b"<SVG")):
                            errors.append(
                                f"P0: 伪 PNG（SVG 内容）{name} — 改原生形状后重导"
                            )
                        else:
                            errors.append(f"P0: .png 文件头非 PNG 签名：{name}")
            # 抽 slide XML 占位
            for name in names:
                if not name.startswith("ppt/slides/slide") or not name.endswith(".xml"):
                    continue
                try:
                    text = zf.read(name).decode("utf-8", errors="ignore")
                except OSError:
                    continue
                if _PLACEHOLDER_RE.search(text):
                    errors.append(f"P0: 幻灯片残留占位文案（{Path(name).name}）")
    except zipfile.BadZipFile:
        return [f"P0: 无法打开（非合法 pptx/zip）{path}"], warns
    except OSError as exc:
        return [f"P0: 读取失败 {path}: {exc}"], warns
    return errors, warns


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="快速档成片 P0/媒体/占位抽检")
    ap.add_argument("--pptx", required=True, type=Path)
    args = ap.parse_args(argv)
    errors, warns = check_pptx(args.pptx)
    for w in warns:
        print(f"WARN: {w}")
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        print(
            "ACT=只修上方 P0（伪图/占位/空壳）；Soft/观感问题标草稿可交付，禁整本 rewrite",
            file=sys.stderr,
        )
        return 1
    print(f"OK: fast deliverable P0 pass → {args.pptx}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
