#!/usr/bin/env python3
"""Regression gate: re-render a delivery project (or gold example) and flag
ellipsis echo-titles, empty lower half, and compare/宜忌 mapping mistakes.

Usage:
  python scripts/regress_delivery.py --project path/to/ppt_project --template cmint
  python scripts/regress_delivery.py --project <project> --template beta
  python scripts/regress_delivery.py --project <project> --template cmit --write-svg <out_dir>

Exit 1 on hard failures (overflow, forbidden echo truncations, compare rendered as 宜忌).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from beta_layouts import (  # noqa: E402
    MAX_LEADING,
    MIN_LEADING,
    MIN_REGION_GAP,
    RENDERERS,
    SAFE_BOTTOM_VISUAL,
    apply_theme,
    render_page,
)

# Known bad patterns from 0807-1 runs (echo-title of long points)
FORBIDDEN_ECHO = (
    "2025年移动…",
    "下载量突破14…",
    "第一梯队：AI…",
    "人列提纲，AI…",
    "腾讯文档：编辑…",
)

# 宜忌 chrome must NOT appear on 对比 pages
DO_DONT_MARKERS = ("关键动作",)  # weak; also check green/red via absence of VS on compare


def load_theme(template: str) -> dict:
    p = ROOT / "themes" / f"{template}.json"
    if p.is_file():
        return json.loads(p.read_text(encoding="utf-8-sig"))
    return {"colors": {}}


def content_dy(svg: str) -> float:
    """Detect CONTENT_DY translate wrapper inside #content (e.g. simple=36)."""
    m = re.search(
        r'<g id="content">\s*<g transform="translate\(\s*0\s*,\s*([0-9.]+)\s*\)"',
        svg,
    )
    return float(m.group(1)) if m else 0.0


def _content_body(svg: str) -> str:
    body_m = re.search(r'<g id="content">(.*)</g>\s*<g id="footer">', svg, re.S)
    return body_m.group(1) if body_m else svg


def content_text_ys(svg: str, *, visual: bool = True) -> list[float]:
    """Text baselines in #content. When visual=True, add CONTENT_DY so simple matches canvas."""
    body = _content_body(svg)
    dy = content_dy(svg) if visual else 0.0
    return [float(y) + dy for y in re.findall(r'<text[^>]*\by="([0-9.]+)"', body)]


def content_shape_bottoms(svg: str, *, visual: bool = True) -> list[float]:
    """Bottom edges of opaque rects in #content (visual coords). Skips hairline dividers."""
    body = _content_body(svg)
    dy = content_dy(svg) if visual else 0.0
    bottoms: list[float] = []
    for attrs in re.findall(r"<rect\b([^>]*)/?>", body):
        ym = re.search(r'\by="([0-9.]+)"', attrs)
        hm = re.search(r'\bheight="([0-9.]+)"', attrs)
        wm = re.search(r'\bwidth="([0-9.]+)"', attrs)
        if not (ym and hm):
            continue
        w = float(wm.group(1)) if wm else 99.0
        h = float(hm.group(1))
        # Ignore 1–3px crosshair / rule lines
        if w <= 3 or h <= 3:
            continue
        bottoms.append(float(ym.group(1)) + h + dy)
    return bottoms


def cramped_text_gaps(svg: str, *, min_gap: float = MIN_REGION_GAP) -> list[tuple[float, float, float]]:
    """Sibling text pairs with similar x and vertical gap < min_gap (visual coords)."""
    body = _content_body(svg)
    dy = content_dy(svg)
    pts: list[tuple[float, float]] = []
    for attrs in re.findall(r"<text\b([^>]*)>", body):
        xm = re.search(r'\bx="([0-9.]+)"', attrs)
        ym = re.search(r'\by="([0-9.]+)"', attrs)
        if xm and ym:
            pts.append((float(xm.group(1)), float(ym.group(1)) + dy))
    pts.sort(key=lambda p: (round(p[0] / 4) * 4, p[1]))
    bad: list[tuple[float, float, float]] = []
    for i in range(1, len(pts)):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i]
        if abs(x0 - x1) <= 6 and 0 < (y1 - y0) < min_gap:
            bad.append((x0, y0, y1 - y0))
    return bad[:8]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--template", required=True)
    ap.add_argument("--write-svg", type=Path, default=None, help="Optional dir to dump re-rendered SVGs")
    ap.add_argument(
        "--min-content-y",
        type=float,
        default=560.0,
        help="Warn if max text y below this (could be denser); column pages hard-fail below --hard-min-y",
    )
    ap.add_argument(
        "--hard-min-y",
        type=float,
        default=500.0,
        help="ERROR for 二/三/四栏·步骤·片感·强调·论点 when max text y below this (empty lower half)",
    )
    args = ap.parse_args()
    # Normalize template id (case + ``..`` rejection) so --template ../foo or
    # ``CMIT`` behaves like postprocess/convert (0811 M4 / M7).
    from postprocess import normalize_template_id

    args.template = normalize_template_id(args.template)
    project: Path = args.project
    outline_p = project / "outline.json"
    layout_p = project / "layout_raw.txt"
    if not outline_p.is_file() or not layout_p.is_file():
        print("ERROR: need outline.json + layout_raw.txt (run check_handoff)", file=sys.stderr)
        return 1

    # utf-8-sig: postprocess.read_text strips BOM everywhere; an Agent that
    # writes outline.json via a PowerShell redirect prepends a BOM and the old
    # plain utf-8 read here crashed with JSONDecodeError (0811 M6).
    outline = json.loads(outline_p.read_text(encoding="utf-8-sig"))
    pages = outline.get("pages") or outline
    layouts = [
        ln.strip()
        for ln in layout_p.read_text(encoding="utf-8-sig").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    ]
    apply_theme(args.template, load_theme(args.template), bg_href=None)

    if args.write_svg:
        args.write_svg.mkdir(parents=True, exist_ok=True)

    hard = 0
    warn = 0
    for i, page in enumerate(pages):
        if i >= len(layouts):
            print(f"ERROR: P{i+1} has no layout_raw line")
            hard += 1
            continue
        variant = layouts[i]
        if variant not in RENDERERS:
            print(f"ERROR: P{i+1} unknown variant {variant!r}")
            hard += 1
            continue
        brief = dict(page)
        brief["variant"] = variant
        svg = render_page(brief, i + 1)
        if args.write_svg:
            (args.write_svg / f"{i+1:02d}_{variant}.svg").write_text(svg, encoding="utf-8")

        # Mapping: 对比 must use layout_compare (VS badge); 前后对比 uses arrow (not VS)
        if "前后对比" in variant:
            if "VS</text>" in svg or ">VS<" in svg:
                print(f"ERROR: P{i+1} {variant}: unexpected VS — should be before→after arrow")
                hard += 1
            if "BEFORE" not in svg or "AFTER" not in svg:
                print(f"ERROR: P{i+1} {variant}: missing BEFORE/AFTER chrome")
                hard += 1
        elif "对比" in variant:
            if ">VS<" not in svg and "VS</text>" not in svg:
                print(f"ERROR: P{i+1} {variant}: missing VS badge — still on wrong renderer?")
                hard += 1
            if 'fill="#2E7D32"' in svg and 'fill="#C62828"' in svg and "VS" not in svg:
                print(f"ERROR: P{i+1} {variant}: looks like 宜忌 RAG colors without VS")
                hard += 1
            # F-28 layered stack markers
            if "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 关键要点 layer")
                hard += 1
            if "定位" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 定位 badge")
                hard += 1
        if "SWOT" in variant:
            if "SWOT</text>" not in svg:
                print(f"ERROR: P{i+1} {variant}: missing SWOT center badge")
                hard += 1
        if "陈述" in variant:
            # Statement pages should not look like VS compare
            if "VS</text>" in svg:
                print(f"ERROR: P{i+1} {variant}: unexpected VS on statement page")
                hard += 1
            if "核心主张" not in svg and "主张要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 核心主张/主张要点 chrome")
                hard += 1
            if "关键要点" not in svg and "行动侧" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing right-stack markers")
                hard += 1
        if "风险色" in variant:
            if "概要" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 概要/关键要点 stack")
                hard += 1
            if "#E53935" not in svg:
                print(f"WARN: P{i+1} {variant}: expected fresher RAG red #E53935")
                warn += 1
        # Horizontal timeline (标准/密阶段/母名) — same layout_timeline stack; not 竖向/甘特
        if "时序" in variant and "竖向" not in variant and "甘特" not in variant:
            if "阶段" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 阶段/关键要点 stack")
                hard += 1
        if "矩阵" in variant and "SWOT" not in variant:
            if "价值" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-28 missing 价值/关键要点 stack")
                hard += 1
        if "二栏页-强调" in variant:
            if "概要" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-29 missing 概要/关键要点 stack")
                hard += 1
        if "四栏页-指标" in variant:
            if "结构" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-29 missing 结构/关键要点 stack")
                hard += 1
        if "图标网格" in variant:
            if "能力" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-29 missing 能力/关键要点 stack")
                hard += 1
        if "甘特" in variant:
            if "阶段" not in svg or "关键要点" not in svg:
                print(f"ERROR: P{i+1} {variant}: F-29 missing 阶段/关键要点 stack")
                hard += 1
        if "漏斗" in variant:
            if ">1</text>" not in svg or ">3</text>" not in svg:
                print(f"ERROR: P{i+1} {variant}: expected 3 funnel stage indices")
                hard += 1
        if "宜忌" in variant and "VS</text>" in svg:
            print(f"WARN: P{i+1} {variant}: unexpected VS on 宜忌 page")
            warn += 1

        for pat in FORBIDDEN_ECHO:
            if pat in svg:
                print(f"ERROR: P{i+1} {variant}: forbidden echo truncation {pat!r}")
                hard += 1

        # Fake column tags from layout_table_insight (0807-5) — must use real headers
        if re.search(r">对比[1-6]</text>", svg) or re.search(r">[①②③④⑤⑥]\s*对比[1-6]<", svg):
            print(f"ERROR: P{i+1} {variant}: placeholder column tag 对比N — bind table_headers / column_tags")
            hard += 1
        # Empty overview chrome: 总述/洞察 label with no body text nearby
        if ">总述</text>" in svg or ">洞察</text>" in svg:
            marker = ">总述</text>" if ">总述</text>" in svg else ">洞察</text>"
            after = svg.split(marker, 1)[-1][:400]
            if not re.search(r"<text[^>]*>[^<\s][^<]{2,}</text>", after):
                print(f"ERROR: P{i+1} {variant}: empty 总述/洞察 band — omit strip when no insight")
                hard += 1

        ys = content_text_ys(svg, visual=True)
        overflow = [y for y in ys if y > SAFE_BOTTOM_VISUAL]
        if overflow:
            print(f"ERROR: P{i+1} {variant}: content text overflow visual y={overflow}")
            hard += 1
        # Shape bottoms past canvas (ignore tiny chrome strokes)
        shape_over = [b for b in content_shape_bottoms(svg, visual=True) if b > SAFE_BOTTOM_VISUAL + 2]
        if shape_over:
            print(
                f"ERROR: P{i+1} {variant}: shape overflow visual bottom={max(shape_over):.0f} "
                f"> {SAFE_BOTTOM_VISUAL}"
            )
            hard += 1
        # Cramped consecutive text (same column) — soft warn; title stacks may be denser
        cramped = cramped_text_gaps(svg, min_gap=max(8, MIN_REGION_GAP - 4))
        if len(cramped) >= 3:
            print(
                f"WARN: P{i+1} {variant}: {len(cramped)} cramped text gaps "
                f"(e.g. dy={cramped[0][2]:.0f} at x≈{cramped[0][0]:.0f}) — tighten leading/gaps"
            )
            warn += 1
        max_y = max(ys) if ys else 0
        # Skip sparse check for table/chart (different geometry)
        columnish = any(
            k in variant
            for k in ("二栏", "三栏", "四栏", "步骤", "片感", "强调", "论点", "架构", "流程", "风险")
        )
        # Variant tiers: four-up grids naturally end a bit higher; still hard-fail empty half
        hard_y = args.hard_min_y
        if "四栏" in variant:
            hard_y = min(hard_y, 480.0)
        if not any(k in variant for k in ("表格", "图表")) and columnish:
            from postprocess import content_fill_gate  # local import keeps CLI light

            gate = content_fill_gate(max_y, hard_y=hard_y, min_content_y=args.min_content_y)
            if gate == "ERROR":
                print(
                    f"ERROR: P{i+1} {variant}: max content text y={max_y:.0f} < {hard_y:.0f} "
                    f"(empty lower half — thicken outline points/tags/insight)"
                )
                hard += 1
            elif gate == "WARN:G13":
                # F-31d G13: yellow zone [hard_y, min_content_y) — WARN only, never invent content
                print(
                    f"WARN: P{i+1} {variant}: G13 content_fill max_y={max_y:.0f} "
                    f"< {args.min_content_y:.0f} (yellow zone — thicken points/tags/insight)"
                )
                warn += 1

        ell = re.findall(r">([^<]*…)<", svg)
        # Allow a few ellipsis on long labels; flag pages dominated by them
        if len(ell) >= 6:
            print(f"WARN: P{i+1} {variant}: {len(ell)} ellipsis labels — {ell[:4]}")
            warn += 1

        # Timeline: outline stages must match rendered column count (no blank pad)
        if "时序演进页" in variant and "竖向" not in variant:
            n_filled = sum(
                1
                for s in (page.get("sections") or [])
                if str(s.get("section_title") or "").strip()
                or str(s.get("desc") or "").strip()
            )
            # Stage cards sit at y=240; width ≈ (1160 - 8*(n-1))/n
            card_ws = [
                float(w)
                for w in re.findall(r'<rect x="[0-9.]+" y="240" width="([0-9.]+)" height="', svg)
            ]
            if n_filled >= 2 and card_ws and len(card_ws) != n_filled:
                print(
                    f"ERROR: P{i+1} {variant}: timeline has {n_filled} filled sections "
                    f"but rendered {len(card_ws)} stage cards (blank pad?)"
                )
                hard += 1

        # KPI pair: both panels should show a large metric (avoid right-side prose void)
        if "指标对" in variant:
            big = re.findall(r'font-size="(?:64|72|84)"', svg)
            if len(big) < 2:
                print(f"WARN: P{i+1} {variant}: expected dual large metrics, found {len(big)}")
                warn += 1

        # 流程 must not reuse 步骤 chrome
        if "流程" in variant and "步骤" in variant:
            pass  # impossible combo
        if variant.endswith("流程") or variant == "三栏页-流程":
            if ">关键动作<" in svg or ">步骤<" in svg:
                print(f"ERROR: P{i+1} {variant}: still rendering 步骤/关键动作 chrome — wrong renderer?")
                hard += 1

        # 步骤: icon circle + white title must stay inside colored header; desc must not cover them
        # (F-20260808-03 — applies to all templates via shared layout_steps)
        if variant == "三栏页-步骤":
            headers = [
                (int(x), int(y), int(h))
                for x, y, h in re.findall(
                    r'<rect x="(\d+)" y="(\d+)" width="360" height="(\d+)" fill="#[0-9A-Fa-f]{6}"/>',
                    svg,
                )
                if 64 <= int(h) <= 100
            ]
            circles = [
                (float(cx), float(cy), float(r))
                for cx, cy, r in re.findall(
                    r'<circle cx="([\d.]+)" cy="([\d.]+)" r="(24(?:\.0)?)"',
                    svg,
                )
            ]
            desc_blocks = [
                (int(x), int(y))
                for x, y, _h in re.findall(
                    r'<rect x="(\d+)" y="(\d+)" width="320" height="(\d+)" rx="8" fill="',
                    svg,
                )
            ]
            if len(headers) >= 3 and len(circles) >= 3:
                for ci in range(3):
                    hx, hy, hh = headers[ci]
                    _cx, cy, cr = circles[ci]
                    bottom = hy + hh
                    if cy + cr > bottom + 0.5:
                        print(
                            f"ERROR: P{i+1} {variant}: col{ci+1} icon circle bleeds below "
                            f"header ({cy + cr:.0f}>{bottom})"
                        )
                        hard += 1
                    col_descs = [d for d in desc_blocks if abs(d[0] - (hx + 20)) <= 2 and d[1] >= bottom]
                    if col_descs and col_descs[0][1] < bottom + 4:
                        print(
                            f"ERROR: P{i+1} {variant}: col{ci+1} desc covers header/icon "
                            f"(gap={col_descs[0][1] - bottom})"
                        )
                        hard += 1
            else:
                print(f"WARN: P{i+1} {variant}: could not audit header/icon geometry")
                warn += 1

        # 风险色: duplicated point echo (same long fragment twice) is a known regression
        if "风险色" in variant:
            bodies = re.findall(r"<text[^>]*>([^<]{12,})</text>", svg)
            from collections import Counter

            dup = [t for t, c in Counter(bodies).items() if c >= 2 and "红灯" not in t]
            if len(dup) >= 2:
                print(f"ERROR: P{i+1} {variant}: duplicated body text ({dup[:2]}) — nested+bullets echo?")
                hard += 1

        print(f"OK: P{i+1} {variant} max_y={max_y:.0f} ellipsis={len(ell)}")

    print(f"\nSummary: hard={hard} warn={warn} pages={len(pages)}")
    return 1 if hard else 0


if __name__ == "__main__":
    raise SystemExit(main())
