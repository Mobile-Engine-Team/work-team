#!/usr/bin/env python3
"""K02：视觉/PDF 抽检前预检 LibreOffice（不宣称视觉通过）。

用法:
  python check_render_backend.py
  python check_render_backend.py --json

退出码:
  0  发现可用 soffice/LibreOffice（可尝试视觉验收）
  1  未发现后端（只交 PPTX，禁止宣称视觉通过）
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _candidates() -> list[Path]:
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from host_runtime import soffice_candidates

    return soffice_candidates()


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="预检 PPT 视觉转换后端")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    cands = [p for p in _candidates() if p.is_file()]
    ready = len(cands) > 0
    payload = {
        "ready": ready,
        "backend": str(cands[0]) if ready else None,
        "candidates": [str(p) for p in cands],
        "advice": (
            "RENDER_BACKEND=ready：可在用户明确要求时尝试 PDF/截图视觉验收。"
            if ready
            else "RENDER_BACKEND=missing：只交 exports/*.pptx；禁止宣称视觉/栅格通过；禁止为空白截图反复 convert。"
        ),
    }
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"RENDER_BACKEND={'ready' if ready else 'missing'}")
        if ready:
            print(f"SOFFICE={cands[0]}")
        else:
            print("未找到 soffice/LibreOffice。结构验收通过即可交付 PPTX。")
        print(payload["advice"])
    return 0 if ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
