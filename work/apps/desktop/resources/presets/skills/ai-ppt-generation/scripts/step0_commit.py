#!/usr/bin/env python3
"""Step 0 约束落盘（生成模式仅排版；网页不问快/质）。

**P2-合并后为薄包装**：`pipeline_boot.py --delivery --template --mode` 一步完成
step0+boot（同进程直调 build_constraints/write_constraints，省一次子进程往返）；
本脚本保留仅为兼容既有指令文档与断点重跑。

用法::

  # 一步完成 step0+boot（推荐）
  python scripts/pipeline_boot.py --src <doc> --project <工程> --delivery pptx --template biz --mode fast

  # 仅 step0（薄包装，兼容旧链）
  python scripts/step0_commit.py --project <工程> --delivery html --template biz

交付+模板（排版另须制作方式）齐后，**下一工具必须是本脚本或带 --delivery 的 pipeline_boot**（写入静默默认并打印可执行 NEXT=）。
网页路线即使传入 --mode fast 也会拒绝。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from user_constraints import (
    FAST_MODES,
    HTML_DELIVERIES,
    QUALITY_MODES,
    RECOMMENDED_PAGE_PRESET,
    TEMPLATE_IDS,
    constraints_path,
)


def _norm_delivery(raw: str) -> str:
    v = str(raw or "").strip().lower()
    if v in HTML_DELIVERIES or v in {"webpage", "web"}:
        return "html"
    if v in {"pptx", "ppt", "排版", "排版 ppt", "排版ppt", "editable"}:
        return "pptx"
    return v


def _norm_mode(raw: str | None) -> str:
    v = str(raw or "").strip().lower()
    if v in FAST_MODES:
        return "fast"
    if v in QUALITY_MODES:
        return "quality"
    return v


def _norm_template(raw: str) -> str:
    return str(raw or "").strip().lower()


def build_constraints(
    *,
    delivery: str,
    template: str,
    mode: str | None = None,
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """构造完整 Step 0 静默字段。非法组合抛 ValueError。"""
    d = _norm_delivery(delivery)
    tid = _norm_template(template)
    if d not in {"html", "pptx"}:
        raise ValueError(f"delivery 须为 html|pptx，收到 {delivery!r}")
    if tid not in TEMPLATE_IDS:
        raise ValueError(
            f"template 须为 {'|'.join(sorted(TEMPLATE_IDS))}，收到 {template!r}"
        )

    if d == "html":
        m = _norm_mode(mode) if mode else "quality"
        if m == "fast":
            raise ValueError(
                "delivery=html 禁止 mode=fast — 网页演示不问制作方式，固定 quality"
            )
        if mode and m not in {"quality", ""}:
            raise ValueError(f"delivery=html 仅允许 mode=quality，收到 {mode!r}")
        payload: dict[str, Any] = {
            "delivery": "html",
            "mode": "quality",
            "template": tid,
            "page_preset": RECOMMENDED_PAGE_PRESET,
            "presentation_preference": "balanced",
            "image_option": "lite",
        }
    else:
        m = _norm_mode(mode)
        if m not in {"fast", "quality"}:
            raise ValueError(
                "排版 PPT 必须 --mode fast|quality（不设默认；无模板必问）"
            )
        payload = {
            "mode": m,
            "template": tid,
        }
        if m == "fast":
            payload.update(
                {
                    "page_preset": "custom",
                    "target_content_pages": 10,
                    "presentation_preference": "agent",
                    "image_option": "multi",
                }
            )
        else:
            payload.update(
                {
                    "page_preset": RECOMMENDED_PAGE_PRESET,
                    "presentation_preference": "balanced",
                    "image_option": "lite",
                }
            )

    if overrides:
        for key, value in overrides.items():
            if value is not None:
                payload[key] = value
    # 网页硬闸：overrides 也不得把 mode 打成 fast
    if payload.get("delivery") == "html" and _norm_mode(
        str(payload.get("mode") or "")
    ) == "fast":
        raise ValueError("delivery=html 禁止 mode=fast（含 overrides）")
    return payload


def write_constraints(project: Path, payload: dict[str, Any]) -> Path:
    root = Path(project)
    root.mkdir(parents=True, exist_ok=True)
    path = constraints_path(root)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return path


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Step 0：写 user_constraints.json 并打印 NEXT（网页禁快/质弹框）"
    )
    ap.add_argument("--project", required=True, help="工程根目录")
    ap.add_argument(
        "--delivery",
        required=True,
        help="html|pptx（网页/排版）",
    )
    ap.add_argument(
        "--template",
        required=True,
        help="三模板 id：biz|report|tech",
    )
    ap.add_argument(
        "--mode",
        default=None,
        help="仅排版必填 fast|quality；网页勿传或仅 quality",
    )
    args = ap.parse_args(argv)

    try:
        payload = build_constraints(
            delivery=args.delivery,
            template=args.template,
            mode=args.mode,
        )
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    project = Path(args.project)
    path = write_constraints(project, payload)
    try:
        from pipeline_state import ensure_timebox

        ensure_timebox(project)
    except Exception:
        pass
    print(f"OK: wrote {path}")
    print(f"OK: delivery={payload.get('delivery', 'pptx')} mode={payload['mode']} "
          f"template={payload['template']}")
    print(
        "NEXT="
        "立刻 pipeline_boot / 读材料 → Write outline.json（md 由 save 派生）→ "
        "save_outline.py --from outline.json --replace-ok"
    )
    if payload.get("delivery") == "html":
        print(
            "NEXT: 网页路径 — 质量写页链；组装 "
            f'assemble_html_deck.py --delivery html --mode quality --template {payload["template"]}'
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
