"""Rich SVG chart motifs for ai-ppt-skill.

Types: vbar / hbar / donut / grouped / funnel / waterfall / radar / line.
Drawn as plain SVG shapes so svg_to_pptx keeps them editable DrawingML.
Palette defaults match CM report blues; callers can pass explicit colors.
"""
from __future__ import annotations

import math
import re

from text_fit import chars_fit, clip_label, e, safe_color  # unified escape/clip/color (F-53/F-57)


def fmt(v: float | int | None, nd: int = 1) -> str:
    """Format a coordinate/number; reject NaN/Inf (F-43 · review M3)."""
    try:
        x = float(v)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return "0"
    if not math.isfinite(x):
        return "0"
    if nd <= 0:
        return str(int(round(x)))
    s = f"{x:.{nd}f}".rstrip("0").rstrip(".")
    return s or "0"


def _finite_scale_max(values: list[float]) -> tuple[float, bool]:
    """Return (scale, use_abs). All-nonpositive → scale by abs (no fake positive bars)."""
    vals = [v for v in values if math.isfinite(v)]
    if not vals:
        return 1.0, False
    vmax = max(vals)
    if vmax <= 0:
        return max(abs(v) for v in vals) or 1.0, True
    return vmax, False


def _as_float(raw) -> float | None:
    """Parse chart numeric values; skip lists/dicts/bools that would crash float()."""
    if isinstance(raw, (list, dict, tuple, set, bool)) or raw is None:
        return None
    if isinstance(raw, str):
        m = re.search(r"([\d.]+)", raw)
        if not m:
            return None
        try:
            return float(m.group(1))
        except ValueError:
            return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


def _polar(cx: float, cy: float, r: float, deg: float) -> tuple[float, float]:
    rad = math.radians(deg - 90)
    return cx + r * math.cos(rad), cy + r * math.sin(rad)


def _annular_slice(cx, cy, r_out, r_in, a0, a1) -> str:
    """Donut sector path from a0→a1 degrees (0 = top, clockwise)."""
    if a1 <= a0:
        a1 = a0 + 0.1
    span = a1 - a0
    large = 1 if span > 180 else 0
    x0, y0 = _polar(cx, cy, r_out, a0)
    x1, y1 = _polar(cx, cy, r_out, a1)
    x2, y2 = _polar(cx, cy, r_in, a1)
    x3, y3 = _polar(cx, cy, r_in, a0)
    return (
        f"M{x0:.1f},{y0:.1f} A{r_out},{r_out} 0 {large} 1 {x1:.1f},{y1:.1f} "
        f"L{x2:.1f},{y2:.1f} A{r_in},{r_in} 0 {large} 0 {x3:.1f},{y3:.1f} Z"
    )


def _round_top_bar(x: float, y: float, w: float, h: float, r: float = 6) -> str:
    """Vertical bar with only the top corners rounded."""
    if h <= 0:
        return ""
    r = min(r, w / 2, h)
    return (
        f"M{fmt(x)},{fmt(y + h)} L{fmt(x)},{fmt(y + r)} "
        f"Q{fmt(x)},{fmt(y)} {fmt(x + r)},{fmt(y)} "
        f"L{fmt(x + w - r)},{fmt(y)} "
        f"Q{fmt(x + w)},{fmt(y)} {fmt(x + w)},{fmt(y + r)} "
        f"L{fmt(x + w)},{fmt(y + h)} Z"
    )


DEFAULT_COLORS = ("#0070C0", "#5B9BD5", "#2E8BC0", "#97C7C1", "#9DC3E6", "#70AD47")


# Keys that belong to a flat {label,value} series item — anything else may be a
# wide/grouped column (e.g. {"label":"Excel","WorkBuddy":51,"CPAHelper":38}).
_SERIES_META_KEYS = frozenset({"label", "name", "value", "unit", "color", "display", "total", "delta"})
POS_COLOR = "#70AD47"
NEG_COLOR = "#C00000"
TOTAL_COLOR = "#0070C0"


def _series_cell_number(v) -> float | None:
    """Parse a wide-table cell; reject colors / prose with stray digits."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if not s or s.startswith("#"):
            return None
        m = re.match(r"^[~≈约]?\s*(-?[\d.]+)\s*(%|亿|万|秒|s|MB|GB|ms)?\s*$", s, re.I)
        if not m:
            return None
        try:
            return float(m.group(1))
        except ValueError:
            return None
    return None


def _wide_series_cols(it: dict) -> list[tuple[str, float]]:
    cols: list[tuple[str, float]] = []
    for k, v in it.items():
        if k in _SERIES_META_KEYS:
            continue
        num = _series_cell_number(v)
        if num is None:
            continue
        cols.append((clip_label(k, 14), num))
    return cols


def groups_from_wide_series(series: list | None) -> list[dict]:
    """Convert wide-row series into grouped_vbar groups.

    Agent-friendly shape::
        {"label": "Excel/表格", "WorkBuddy": 51, "CPAHelper": 38}
    →
        {"label": "Excel/表格", "values": [{"label":"WorkBuddy","value":51}, ...]}

    Per-row: a row with an explicit scalar ``value`` stays flat (not coerced).
    Other wide rows in the same list still form groups — never veto the whole list.
    """
    items = [it for it in (series or []) if isinstance(it, dict)]
    if not items:
        return []
    groups: list[dict] = []
    for it in items:
        raw_v = it.get("value") if "value" in it else None
        if raw_v is not None and not isinstance(raw_v, (list, dict, tuple, set)):
            # Flat series row — leave for normalize_series
            continue
        cols = _wide_series_cols(it)
        # Need ≥2 named series columns (single extra number is usually id/year noise)
        if len(cols) < 2:
            continue
        label = clip_label(it.get("label") or it.get("name") or "", 14) or f"组{len(groups) + 1}"
        groups.append(
            {
                "label": label,
                "values": [{"label": k, "value": v} for k, v in cols],
            }
        )
    return groups


def _group_has_values(group: dict) -> bool:
    vals = group.get("values")
    if not isinstance(vals, list) or not vals:
        return False
    for v in vals:
        if isinstance(v, dict) and v.get("value") is not None:
            return True
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return True
    return False


def groups_from_columnar_series(
    series: list | None, categories: list[str] | None = None
) -> list[dict]:
    """Transpose ``[{name, data:[…]}, …]`` (+ category labels) into grouped bars.

    Common Agent shape (0809-2): series columns + empty ``groups[].values`` that
    only carry category labels — must not block drawable bars.
    """
    cols: list[tuple[str, list[float | None]]] = []
    for it in series or []:
        if not isinstance(it, dict):
            continue
        # Agent shapes: ``data`` (canonical) or ``values`` (numeric list alias)
        data = it.get("data")
        if not isinstance(data, list) or not data:
            data = it.get("values")
        if not isinstance(data, list) or not data:
            continue
        # Wide-row values are [{label,value},…] — leave for groups_from_wide_series
        if data and all(isinstance(v, dict) for v in data):
            continue
        name = clip_label(it.get("name") or it.get("label") or "", 14) or f"系列{len(cols) + 1}"
        nums: list[float | None] = []
        for v in data:
            nums.append(_series_cell_number(v))
        if any(x is not None for x in nums):
            cols.append((name, nums))
    if not cols:
        return []
    n_cats = max(len(d) for _, d in cols)
    cats = [str(c).strip() for c in (categories or []) if str(c).strip()]
    while len(cats) < n_cats:
        cats.append(f"类目{len(cats) + 1}")
    out: list[dict] = []
    for i in range(n_cats):
        values = []
        for name, nums in cols:
            if i < len(nums) and nums[i] is not None:
                values.append({"label": name, "value": float(nums[i])})
        if values:
            out.append({"label": clip_label(cats[i], 14), "values": values})
    return out


def groups_from_chart(chart: dict | None) -> list[dict]:
    """Resolve chart.groups, or coerce series into groups.

    Empty ``groups[].values`` (label-only stubs) are ignored so columnar /
    wide ``series`` can still draw — F-20260809-34.
    """
    if not isinstance(chart, dict):
        return []
    series = chart.get("series") if isinstance(chart.get("series"), list) else []
    raw_groups = chart.get("groups")
    usable: list[dict] = []
    label_stubs: list[str] = []
    if isinstance(raw_groups, list):
        for g in raw_groups:
            if not isinstance(g, dict):
                continue
            if _group_has_values(g):
                usable.append(g)
            elif str(g.get("label") or "").strip():
                label_stubs.append(str(g.get("label")).strip())
    if usable:
        return usable
    cats = chart.get("categories") or chart.get("labels")
    if isinstance(cats, list) and cats:
        cat_list = [str(c).strip() for c in cats if str(c).strip()]
    else:
        cat_list = label_stubs
    columnar = groups_from_columnar_series(series, cat_list or None)
    if columnar:
        return columnar
    return groups_from_wide_series(series)


def normalize_series(items: list[dict] | None, *, colors: tuple[str, ...] = DEFAULT_COLORS) -> list[dict]:
    out = []
    for i, it in enumerate(items or []):
        if not isinstance(it, dict):
            continue
        # Wide rows belong to grouped charts — skip here (no fake value=0 bars)
        if "value" not in it and "delta" not in it and len(_wide_series_cols(it)) >= 2:
            continue
        raw = it.get("value", it.get("delta"))
        if raw is None:
            continue
        label = clip_label(it.get("label") or it.get("name") or f"项{i + 1}", 14)
        if isinstance(raw, (list, dict, tuple, set, bool)):
            continue
        if isinstance(raw, str):
            m = re.search(r"(-?[\d.]+)", raw)
            if not m:
                continue
            try:
                val = float(m.group(1))
            except ValueError:
                continue
            unit = re.sub(r"[-\d.\s~≈约]", "", raw)[:4]
        else:
            try:
                val = float(raw)
            except (TypeError, ValueError):
                continue
            unit = str(it.get("unit") or "")[:4]
        total = bool(it.get("total")) or any(
            k in label for k in ("合计", "总计", "期末", "期初", "Total", "total", "Sum")
        )
        out.append(
            {
                "label": label,
                "value": val,
                "unit": unit or str(it.get("unit") or ""),
                "color": safe_color(it.get("color") or colors[i % len(colors)]),
                "display": it.get("display")
                or (f"{val:g}{unit}" if unit else (f"{val:+g}" if val < 0 else f"{val:g}")),
                "total": total,
            }
        )
    return out


def extract_metric_number(text: str) -> tuple[str, str] | None:
    """Return (value, unit) preferring 约/达/= amounts over calendar years."""
    if not text:
        return None
    for pat in (
        r"(?:约|达|至|=|为)\s*([\d.]+)\s*(%|亿|万|秒|s|MB|GB|ms)?",
        r"([\d.]+)\s*(%|亿|万|秒|s|MB|GB|ms)\b",
        r"CAGR\s*([\d.]+)\s*%?",
        r"~?\s*([\d.]+)\s*(秒|s|ms|MB|GB|%)?",
    ):
        m = re.search(pat, text, re.I)
        if not m:
            continue
        try:
            v = float(m.group(1))
        except ValueError:
            continue
        unit = (m.group(2) if m.lastindex and m.lastindex >= 2 else "") or ""
        if 1900 <= v <= 2100 and v == int(v) and not unit:
            continue
        # Skip quarter indices ("Q4 …")
        start = m.start(1)
        if start > 0 and text[start - 1] in "Qq第":
            continue
        return m.group(1), unit
    cands = list(re.finditer(r"([\d.]+)\s*(%|秒|s|MB|GB|ms)?", text))
    for m in cands:
        try:
            v = float(m.group(1))
        except ValueError:
            continue
        # Skip bare calendar years
        if 1900 <= v <= 2100 and v == int(v) and not m.group(2):
            continue
        # Skip quarter indices embedded in prose ("Q4 应加大…" → not a KPI)
        start = m.start(1)
        if start > 0 and text[start - 1] in "Qq第":
            continue
        return m.group(1), (m.group(2) or "")
    return None


def series_from_brief(brief: dict, *, colors: tuple[str, ...] = DEFAULT_COLORS) -> list[dict]:
    """Pull chart series from brief.chart / metrics / section metric fields.

    Never invent equal-weight placeholders. Years (1900–2100) are skipped when
    extracting from prose so "2025年约110亿" yields 110, not 2025.
    Wide-row series (multi-series columns) are for grouped charts — returns [].
    """
    chart = brief.get("chart") or {}
    if isinstance(chart, dict) and chart.get("series"):
        raw = list(chart["series"])
        if groups_from_wide_series(raw):
            return []
        return normalize_series(raw, colors=colors)

    metrics = brief.get("metrics") or []
    numeric_metrics = []
    for m in metrics:
        val = m.get("value")
        if val is None:
            continue
        if isinstance(val, (int, float)) or (isinstance(val, str) and re.search(r"\d", str(val))):
            numeric_metrics.append({"label": m.get("label") or "", "value": val, "unit": m.get("unit", "")})
    if len(numeric_metrics) >= 2:
        return normalize_series(numeric_metrics, colors=colors)

    series = []
    for sec in (brief.get("sections") or [])[:6]:
        metric = sec.get("metric") or ""
        picked = extract_metric_number(str(metric)) or extract_metric_number(sec.get("desc") or "")
        if not picked:
            continue
        val, unit = picked
        series.append(
            {
                "label": sec.get("section_title") or "",
                "value": val,
                "unit": (unit or "").replace("秒", "s"),
            }
        )
    if len(series) >= 2:
        return normalize_series(series, colors=colors)
    return []


def chart_has_drawable(brief: dict) -> bool:
    """True when scaffold can draw a chart (flat series, groups, or panels)."""
    chart = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    if chart.get("panels"):
        return True
    if groups_from_chart(chart):
        return True
    return len(series_from_brief(brief)) >= 2


def chart_panel(x, y, w, h, *, bg="#FFFFFF", border="#E8EEF5") -> str:
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{bg}"/>'
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="none" '
        f'stroke="{border}" stroke-width="1.5"/>'
    )


def vbar_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    grid="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Vertical column chart with rounded tops, value labels, soft grid."""
    items = normalize_series(series)
    if not items:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    pad_t = 48 if title else 28
    pad_b, pad_l, pad_r = 52, 36, 24
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    plot_x, plot_y = x + pad_l, y + pad_t
    plot_w, plot_h = w - pad_l - pad_r, h - pad_t - pad_b
    vmax, use_abs = _finite_scale_max([float(it["value"]) for it in items])
    # grid
    for g in range(5):
        gy = plot_y + plot_h * g / 4
        parts.append(
            f'<line x1="{fmt(plot_x)}" y1="{fmt(gy)}" x2="{fmt(plot_x + plot_w)}" y2="{fmt(gy)}" '
            f'stroke="{grid}" stroke-width="1"/>'
        )
    n = len(items)
    gap = plot_w * 0.08
    bar_w = (plot_w - gap * (n + 1)) / max(n, 1)
    bar_w = min(bar_w, 72)
    total = n * bar_w + (n + 1) * gap
    ox = plot_x + max(0, (plot_w - total) / 2) + gap
    baseline = plot_y + plot_h
    parts.append(
        f'<line x1="{fmt(plot_x)}" y1="{fmt(baseline)}" x2="{fmt(plot_x + plot_w)}" y2="{fmt(baseline)}" '
        f'stroke="{text}" stroke-width="2" opacity="0.35"/>'
    )
    for i, it in enumerate(items):
        raw_v = float(it["value"])
        mag = abs(raw_v) if use_abs else max(0.0, raw_v)
        bh = max(4, plot_h * (mag / vmax) * 0.92)
        bx = ox + i * (bar_w + gap)
        by = baseline - bh
        # soft shadow pedestal
        parts.append(
            f'<rect x="{bx - 2}" y="{baseline - 4}" width="{bar_w + 4}" height="4" rx="2" '
            f'fill="{it["color"]}" opacity="0.18"/>'
        )
        parts.append(f'<path d="{_round_top_bar(bx, by, bar_w, bh, 8)}" fill="{it["color"]}"/>')
        # highlight strip
        parts.append(
            f'<rect x="{bx + 4}" y="{by + 8}" width="{max(4, bar_w * 0.22)}" height="{max(8, bh - 16)}" '
            f'rx="3" fill="#FFFFFF" opacity="0.28"/>'
        )
        lab_y = max(plot_y + 12, by - 10)
        parts.append(
            f'<text x="{bx + bar_w / 2}" y="{lab_y}" text-anchor="middle" font-family="{e(font)}" '
            f'font-size="14" font-weight="700" fill="{it["color"]}">{e(it["display"])}</text>'
        )
        parts.append(
            f'<text x="{bx + bar_w / 2}" y="{baseline + 22}" text-anchor="middle" font-family="{e(font)}" '
            f'font-size="13" font-weight="600" fill="{muted}">{e(it["label"])}</text>'
        )
    return "\n".join(parts)


def hbar_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    track="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Horizontal bars with track, rounded fill, value at end."""
    items = normalize_series(series)
    if not items:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    top = y + (44 if title else 24)
    # Fill full panel height — do not cap row_h at 56 (tall panels looked empty under bars)
    avail = max(40.0, h - (top - y) - 16)
    row_h = avail / max(len(items), 1)
    label_w = min(148, w * 0.22)
    vmax, use_abs = _finite_scale_max([float(it["value"]) for it in items])
    for i, it in enumerate(items):
        ry = top + i * row_h
        cy = ry + row_h / 2.0
        bar_x = x + label_w + 12
        # reserve end for value — keep dial clear of label text
        val_pad = 72
        bar_w = max(80, w - label_w - val_pad - 20)
        raw_v = float(it["value"])
        mag = abs(raw_v) if use_abs else max(0.0, raw_v)
        bw = max(8, bar_w * (mag / vmax))
        bh = max(18, min(36, row_h * 0.42))
        # soft row plate so tall rows don't read as blank gutter
        if row_h >= 48:
            parts.append(
                f'<rect x="{x + 12}" y="{ry + 4}" width="{w - 24}" height="{max(8, row_h - 8)}" '
                f'rx="8" fill="{track}" opacity="0.45"/>'
            )
        # Clip labels to label column so they never ride into the bar (遮挡)
        lab_chars = max(4, int(label_w / 13))
        parts.append(
            f'<text x="{x + 20}" y="{cy + 5}" font-family="{e(font)}" font-size="13" '
            f'font-weight="700" fill="{text}">{e(clip_label(it["label"], lab_chars))}</text>'
        )
        parts.append(
            f'<rect x="{bar_x}" y="{cy - bh / 2}" width="{bar_w}" height="{bh}" rx="{bh / 2}" fill="{track}"/>'
        )
        parts.append(
            f'<rect x="{bar_x}" y="{cy - bh / 2}" width="{bw}" height="{bh}" rx="{bh / 2}" fill="{it["color"]}"/>'
        )
        # end-cap sits on the fill tip, not past the track into value text
        tip_x = min(bar_x + bw, bar_x + bar_w - 1)
        parts.append(f'<circle cx="{tip_x}" cy="{cy}" r="{bh / 2 + 1}" fill="{it["color"]}"/>')
        parts.append(
            f'<circle cx="{tip_x}" cy="{cy}" r="{max(3, bh / 2 - 5)}" fill="#FFFFFF" opacity="0.9"/>'
        )
        parts.append(
            f'<text x="{bar_x + bar_w + 12}" y="{cy + 5}" font-family="{e(font)}" font-size="15" '
            f'font-weight="700" fill="{it["color"]}">{e(it["display"])}</text>'
        )
    return "\n".join(parts)


def donut_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    center: str = "",
    bg="#FFFFFF",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Donut with legend; center shows title KPI or sum label."""
    items = normalize_series(series)
    if not items:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    total = sum(it["value"] for it in items) or 1
    # layout: donut left, legend right
    legend_w = min(220, w * 0.38)
    cx = x + (w - legend_w) * 0.48
    cy = y + h * 0.55
    r_out = min(w - legend_w, h) * 0.32
    r_in = r_out * 0.58
    angle = 0.0
    for it in items:
        span = 360.0 * (it["value"] / total)
        # tiny gap between slices
        a0, a1 = angle + 1.2, angle + span - 1.2
        if a1 > a0:
            parts.append(f'<path d="{_annular_slice(cx, cy, r_out, r_in, a0, a1)}" fill="{it["color"]}"/>')
        angle += span
    # center disc
    parts.append(f'<circle cx="{cx}" cy="{cy}" r="{r_in - 2}" fill="{bg}"/>')
    center_txt = center or f"{len(items)}项"
    parts.append(
        f'<text x="{cx}" y="{cy - 4}" text-anchor="middle" font-family="{e(font)}" '
        f'font-size="20" font-weight="700" fill="{text}">{e(str(center_txt)[:8])}</text>'
    )
    parts.append(
        f'<text x="{cx}" y="{cy + 20}" text-anchor="middle" font-family="{e(font)}" '
        f'font-size="12" fill="{muted}">构成</text>'
    )
    # legend
    lx = x + w - legend_w + 8
    ly = y + (56 if title else 36)
    for i, it in enumerate(items):
        yy = ly + i * 36
        pct = it["value"] / total * 100
        parts.append(f'<rect x="{lx}" y="{yy}" width="14" height="14" rx="3" fill="{it["color"]}"/>')
        parts.append(
            f'<text x="{lx + 22}" y="{yy + 12}" font-family="{e(font)}" font-size="13" '
            f'font-weight="600" fill="{text}">{e(it["label"])}</text>'
        )
        parts.append(
            f'<text x="{x + w - 24}" y="{yy + 12}" text-anchor="end" font-family="{e(font)}" '
            f'font-size="13" font-weight="700" fill="{it["color"]}">{pct:.0f}%</text>'
        )
    return "\n".join(parts)


def grouped_vbar(
    x,
    y,
    w,
    h,
    groups: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    grid="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Grouped columns: each group has {label, values:[{label,value,color?}]}.

    Typical: categories on X, 2–3 series side by side.
    """
    if not groups:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    pad_t = 48 if title else 28
    pad_b = 56
    # Short dual-panel frames: reclaim chrome so bars/labels fit without clipping
    if h < 200:
        pad_t = 36 if title else 18
        pad_b = 40
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + (26 if h < 200 else 30)}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    plot_x, plot_y = x + 36, y + pad_t
    plot_w, plot_h = w - 60, max(48.0, h - pad_t - pad_b)
    series_n = max(len(g.get("values") or []) for g in groups)
    # Per-series maxima — shared vmax hides small-magnitude series (e.g. 亿元 vs 增速 0.x).
    series_max = [0.0] * series_n
    for g in groups:
        for j, v in enumerate(g.get("values") or []):
            if j >= series_n:
                break
            parsed = _as_float(v.get("value", 0))
            if parsed is not None:
                series_max[j] = max(series_max[j], abs(parsed))
    for j in range(series_n):
        if series_max[j] <= 0:
            series_max[j] = 1.0
    shared = max(series_max) if series_max else 1.0
    tiny = min(series_max) if series_max else 1.0
    # Ratio >10 → independent scales so both series remain readable
    per_series_scale = shared / max(tiny, 1e-9) > 10.0
    for gi in range(5):
        gy = plot_y + plot_h * gi / 4
        parts.append(
            f'<line x1="{fmt(plot_x)}" y1="{fmt(gy)}" x2="{fmt(plot_x + plot_w)}" y2="{fmt(gy)}" '
            f'stroke="{grid}" stroke-width="1"/>'
        )
    n = len(groups)
    cluster_gap = plot_w * 0.1
    cluster_w = (plot_w - cluster_gap * (n + 1)) / max(n, 1)
    bar_gap = 6
    bar_w = (cluster_w - bar_gap * (series_n - 1)) / max(series_n, 1)
    bar_w = min(bar_w, 36)
    baseline = plot_y + plot_h
    parts.append(
        f'<line x1="{fmt(plot_x)}" y1="{fmt(baseline)}" x2="{fmt(plot_x + plot_w)}" y2="{fmt(baseline)}" '
        f'stroke="{text}" stroke-width="2" opacity="0.35"/>'
    )
    # legend from first group values labels
    legend_items = groups[0].get("values") or []
    for li, v in enumerate(legend_items[:4]):
        color = safe_color(v.get("color") or DEFAULT_COLORS[li % len(DEFAULT_COLORS)])
        lx = x + w - 28 - (len(legend_items) - li) * 118
        parts.append(f'<rect x="{fmt(lx)}" y="{fmt(y + 14)}" width="12" height="12" rx="2" fill="{color}"/>')
        parts.append(
            f'<text x="{fmt(lx + 16)}" y="{fmt(y + 24)}" font-family="{e(font)}" font-size="12" fill="{muted}">'
            f'{e(clip_label(v.get("label", ""), 12))}</text>'
        )
    for i, g in enumerate(groups):
        cx0 = plot_x + cluster_gap + i * (cluster_w + cluster_gap) + (cluster_w - (series_n * bar_w + (series_n - 1) * bar_gap)) / 2
        vals = g.get("values") or []
        for j, v in enumerate(vals):
            raw_in = v.get("value", 0)
            unit = ""
            if isinstance(raw_in, str):
                unit = re.sub(r"[\d.\s~≈约]", "", raw_in)[:4]
            raw = _as_float(raw_in)
            if raw is None:
                continue
            denom = series_max[j] if per_series_scale else shared
            bh = max(4.0, plot_h * (abs(raw) / denom) * 0.9)
            bx = cx0 + j * (bar_w + bar_gap)
            by = baseline - bh
            color = safe_color(v.get("color") or DEFAULT_COLORS[j % len(DEFAULT_COLORS)])
            parts.append(f'<path d="{_round_top_bar(bx, by, bar_w, bh, 6)}" fill="{color}"/>')
            disp = v.get("display") or f"{raw:g}{unit}"
            # Keep value labels inside the plot band (avoid title/legend occlusion)
            lab_y = max(plot_y + 11, by - 8)
            parts.append(
                f'<text x="{fmt(bx + bar_w / 2)}" y="{fmt(lab_y)}" text-anchor="middle" font-family="{e(font)}" '
                f'font-size="11" font-weight="700" fill="{color}">{e(str(disp)[:8])}</text>'
            )
        parts.append(
            f'<text x="{fmt(cx0 + (series_n * bar_w + (series_n - 1) * bar_gap) / 2)}" y="{fmt(baseline + 22)}" '
            f'text-anchor="middle" font-family="{e(font)}" font-size="13" font-weight="600" fill="{muted}">'
            f'{e(clip_label(g.get("label", ""), 12))}</text>'
        )
    return "\n".join(parts)


def funnel_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Conversion funnel — trapezoid stages, widths ∝ value (keep series order)."""
    items = normalize_series(series)
    if len(items) < 2:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    top = y + (48 if title else 28)
    bottom = y + h - 28
    n = len(items)
    row_h = (bottom - top) / n
    vmax = max(abs(it["value"]) for it in items) or 1
    cx = x + w / 2
    max_w = w * 0.78
    for i, it in enumerate(items):
        y0 = top + i * row_h
        y1 = y0 + row_h - 6
        w0 = max(48.0, max_w * (abs(it["value"]) / vmax))
        # next stage width for trapezoid tip
        if i + 1 < n:
            w1 = max(48.0, max_w * (abs(items[i + 1]["value"]) / vmax))
        else:
            w1 = w0 * 0.72
        # blend toward next for smooth funnel
        w_bot = (w0 + w1) / 2 if i + 1 < n else w1
        color = it["color"]
        path = (
            f"M{cx - w0 / 2:.1f},{y0:.1f} L{cx + w0 / 2:.1f},{y0:.1f} "
            f"L{cx + w_bot / 2:.1f},{y1:.1f} L{cx - w_bot / 2:.1f},{y1:.1f} Z"
        )
        parts.append(f'<path d="{path}" fill="{color}" opacity="0.92"/>')
        mid_y = (y0 + y1) / 2 + 5
        parts.append(
            f'<text x="{cx}" y="{mid_y:.1f}" text-anchor="middle" font-family="{e(font)}" '
            f'font-size="14" font-weight="700" fill="#FFFFFF">{e(it["label"])} · {e(it["display"])}</text>'
        )
    return "\n".join(parts)


def waterfall_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    grid="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Bridge / waterfall: deltas float; total bars from baseline.

    Prefer ``value`` as signed delta; mark totals with ``total: true`` or 合计/期末 labels.
    If every value is positive and none is total, treat values as absolute levels
    (step bridge from previous level).
    """
    items = normalize_series(series)
    if len(items) < 2:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    pad_t = 48 if title else 28
    plot_x, plot_y = x + 36, y + pad_t
    plot_w, plot_h = w - 60, h - pad_t - 52
    all_pos = all(it["value"] >= 0 for it in items) and not any(it.get("total") for it in items)

    # Build (y0, y1, color, display) in data space
    spans: list[tuple[float, float, str, str, str]] = []
    running = 0.0
    if all_pos:
        prev = 0.0
        for it in items:
            v = it["value"]
            lo, hi = min(prev, v), max(prev, v)
            if hi == lo:
                hi = lo + max(1.0, abs(v) * 0.02)
            color = safe_color(it.get("color") or TOTAL_COLOR)
            spans.append((lo, hi, color, it["display"], it["label"]))
            prev = v
        running = prev
    else:
        for i, it in enumerate(items):
            v = it["value"]
            # Opening / total columns sit on baseline; others are signed deltas
            is_total = bool(it.get("total")) or (i == 0 and v >= 0)
            if is_total:
                lo, hi = (0.0, v) if v >= 0 else (v, 0.0)
                running = v
                color = safe_color(it.get("color") or TOTAL_COLOR)
            else:
                start = running
                running = running + v
                lo, hi = min(start, running), max(start, running)
                color = safe_color(it.get("color") or (NEG_COLOR if v < 0 else POS_COLOR))
            if hi == lo:
                hi = lo + 1.0
            spans.append((lo, hi, color, it["display"], it["label"]))

    ymin = min(s[0] for s in spans)
    ymax = max(s[1] for s in spans)
    if ymin > 0:
        ymin = 0
    if ymax < 0:
        ymax = 0
    span = (ymax - ymin) or 1.0

    def _y(val: float) -> float:
        return plot_y + plot_h * (1 - (val - ymin) / span)

    for g in range(5):
        gy = plot_y + plot_h * g / 4
        parts.append(
            f'<line x1="{plot_x}" y1="{gy:.1f}" x2="{plot_x + plot_w}" y2="{gy:.1f}" '
            f'stroke="{grid}" stroke-width="1"/>'
        )
    if ymin < 0 < ymax:
        zy = _y(0)
        parts.append(
            f'<line x1="{plot_x}" y1="{zy:.1f}" x2="{plot_x + plot_w}" y2="{zy:.1f}" '
            f'stroke="{text}" stroke-width="1.5" opacity="0.45"/>'
        )

    n = len(spans)
    gap = plot_w * 0.06
    bar_w = min(64.0, (plot_w - gap * (n + 1)) / max(n, 1))
    total_w = n * bar_w + (n + 1) * gap
    ox = plot_x + max(0, (plot_w - total_w) / 2) + gap
    prev_top_y = None
    for i, (lo, hi, color, disp, label) in enumerate(spans):
        bx = ox + i * (bar_w + gap)
        y_hi, y_lo = _y(hi), _y(lo)
        bh = max(4.0, y_lo - y_hi)
        parts.append(
            f'<rect x="{bx:.1f}" y="{y_hi:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" '
            f'rx="4" fill="{color}"/>'
        )
        parts.append(
            f'<text x="{bx + bar_w / 2:.1f}" y="{y_hi - 8:.1f}" text-anchor="middle" '
            f'font-family="{e(font)}" font-size="12" font-weight="700" fill="{color}">'
            f'{e(str(disp)[:8])}</text>'
        )
        parts.append(
            f'<text x="{bx + bar_w / 2:.1f}" y="{plot_y + plot_h + 20:.1f}" text-anchor="middle" '
            f'font-family="{e(font)}" font-size="12" font-weight="600" fill="{muted}">'
            f'{e(clip_label(label, 8))}</text>'
        )
        # connector from previous column top to this column's start edge
        edge_y = y_hi if items[i]["value"] >= 0 or items[i].get("total") or all_pos else y_lo
        if prev_top_y is not None:
            parts.append(
                f'<line x1="{bx - gap:.1f}" y1="{prev_top_y:.1f}" x2="{bx:.1f}" y2="{edge_y:.1f}" '
                f'stroke="{muted}" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.7"/>'
            )
        prev_top_y = y_hi if (all_pos or items[i].get("total") or items[i]["value"] >= 0) else y_lo
    return "\n".join(parts)


def radar_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    grid="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Radar / spider for 3–8 axes (one series ring)."""
    items = normalize_series(series)
    if len(items) < 3:
        return chart_panel(x, y, w, h)
    items = items[:8]
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    cx = x + w * 0.48
    cy = y + h * 0.55
    r_max = min(w, h) * 0.32
    n = len(items)
    vmax = max(abs(it["value"]) for it in items) or 1.0
    # grid rings + axes
    for ring in (0.33, 0.66, 1.0):
        pts = []
        for i in range(n):
            ang = 360.0 * i / n
            px, py = _polar(cx, cy, r_max * ring, ang)
            pts.append(f"{px:.1f},{py:.1f}")
        parts.append(
            f'<polygon points="{" ".join(pts)}" fill="none" stroke="{grid}" stroke-width="1.2"/>'
        )
    for i in range(n):
        ang = 360.0 * i / n
        px, py = _polar(cx, cy, r_max, ang)
        parts.append(
            f'<line x1="{cx:.1f}" y1="{cy:.1f}" x2="{px:.1f}" y2="{py:.1f}" '
            f'stroke="{grid}" stroke-width="1"/>'
        )
        lx, ly = _polar(cx, cy, r_max + 22, ang)
        parts.append(
            f'<text x="{lx:.1f}" y="{ly + 4:.1f}" text-anchor="middle" font-family="{e(font)}" '
            f'font-size="12" font-weight="600" fill="{muted}">{e(items[i]["label"])}</text>'
        )
    # data polygon then vertex dots
    dpts = []
    fill = items[0]["color"]
    for i, it in enumerate(items):
        ang = 360.0 * i / n
        rr = r_max * (abs(it["value"]) / vmax) * 0.95
        px, py = _polar(cx, cy, rr, ang)
        dpts.append(f"{px:.1f},{py:.1f}")
    parts.append(
        f'<polygon points="{" ".join(dpts)}" fill="{fill}" fill-opacity="0.22" '
        f'stroke="{fill}" stroke-width="2.5"/>'
    )
    for i, it in enumerate(items):
        ang = 360.0 * i / n
        rr = r_max * (abs(it["value"]) / vmax) * 0.95
        px, py = _polar(cx, cy, rr, ang)
        parts.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="4.5" fill="{it["color"]}"/>')
    return "\n".join(parts)


def line_chart(
    x,
    y,
    w,
    h,
    series: list[dict],
    *,
    font: str,
    title: str = "",
    bg="#FFFFFF",
    grid="#E8EEF5",
    muted="#7F7F7F",
    text="#1F4E79",
) -> str:
    """Trend line with markers and soft area fill."""
    items = normalize_series(series)
    if len(items) < 2:
        return chart_panel(x, y, w, h)
    parts = [chart_panel(x, y, w, h, bg=bg)]
    if title:
        parts.append(
            f'<text x="{x + 28}" y="{y + 30}" font-family="{e(font)}" font-size="14" '
            f'font-weight="700" fill="{text}">{e(clip_label(title, max(8, chars_fit(w - 56, 15))))}</text>'
        )
    pad_t = 48 if title else 28
    plot_x, plot_y = x + 36, y + pad_t
    plot_w, plot_h = w - 60, h - pad_t - 52
    vals = [it["value"] for it in items]
    vmin, vmax = min(vals), max(vals)
    if abs(vmax - vmin) < 1e-9:
        vmax = vmin + 1.0
    pad = (vmax - vmin) * 0.12
    vmin -= pad
    vmax += pad

    def _pt(i: int, val: float) -> tuple[float, float]:
        px = plot_x + (plot_w * i / max(len(items) - 1, 1))
        py = plot_y + plot_h * (1 - (val - vmin) / (vmax - vmin))
        return px, py

    for g in range(5):
        gy = plot_y + plot_h * g / 4
        parts.append(
            f'<line x1="{plot_x}" y1="{gy:.1f}" x2="{plot_x + plot_w}" y2="{gy:.1f}" '
            f'stroke="{grid}" stroke-width="1"/>'
        )
    color = items[0]["color"]
    pts = [_pt(i, it["value"]) for i, it in enumerate(items)]
    # area
    area = (
        f"M{pts[0][0]:.1f},{plot_y + plot_h:.1f} "
        + " ".join(f"L{px:.1f},{py:.1f}" for px, py in pts)
        + f" L{pts[-1][0]:.1f},{plot_y + plot_h:.1f} Z"
    )
    parts.append(f'<path d="{area}" fill="{color}" opacity="0.12"/>')
    line = "M" + " L".join(f"{px:.1f},{py:.1f}" for px, py in pts)
    parts.append(f'<path d="{line}" fill="none" stroke="{color}" stroke-width="3" stroke-linejoin="round"/>')
    for i, (it, (px, py)) in enumerate(zip(items, pts)):
        parts.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="5" fill="{color}"/>')
        parts.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="2.5" fill="#FFFFFF"/>')
        parts.append(
            f'<text x="{px:.1f}" y="{py - 12:.1f}" text-anchor="middle" font-family="{e(font)}" '
            f'font-size="12" font-weight="700" fill="{color}">{e(str(it["display"])[:8])}</text>'
        )
        parts.append(
            f'<text x="{px:.1f}" y="{plot_y + plot_h + 20:.1f}" text-anchor="middle" '
            f'font-family="{e(font)}" font-size="12" font-weight="600" fill="{muted}">'
            f'{e(clip_label(it["label"], 8))}</text>'
        )
    return "\n".join(parts)


def pick_chart_type(brief: dict, series: list[dict]) -> str:
    chart = brief.get("chart") or {}
    if isinstance(chart, dict) and chart.get("type"):
        t = str(chart["type"]).lower().strip()
        aliases = {
            "pie": "donut",
            "bar": "vbar",
            "column": "vbar",
            "horizontal": "hbar",
            "bridge": "waterfall",
            "waterfall": "waterfall",
            "funnel": "funnel",
            "radar": "radar",
            "spider": "radar",
            "line": "line",
            "trend": "line",
            "area": "line",
        }
        return aliases.get(t, t)
    if isinstance(chart, dict) and groups_from_chart(chart):
        return "grouped"
    visual = (brief.get("visual") or "").lower()
    if visual in (
        "donut",
        "pie",
        "vbar",
        "hbar",
        "bar",
        "grouped",
        "funnel",
        "waterfall",
        "radar",
        "line",
        "trend",
    ):
        return {
            "pie": "donut",
            "bar": "vbar",
            "trend": "line",
        }.get(visual, visual)
    # heuristic: only explicit % units → donut; bare scores/latencies stay bars
    if series and all("%" in (it.get("unit") or it.get("display") or "") for it in series):
        if len(series) >= 3 and sum(abs(it["value"]) for it in series) >= 80:
            return "donut"
    if series and any(it.get("value", 0) < 0 for it in series):
        return "waterfall"
    if len(series) <= 4:
        return "vbar"
    return "hbar"


def render_chart(
    x,
    y,
    w,
    h,
    brief: dict,
    *,
    font: str,
    series: list[dict] | None = None,
    chart_type: str | None = None,
    title: str = "",
    colors: tuple[str, ...] = DEFAULT_COLORS,
) -> str:
    """Auto-pick and render a chart for the brief."""
    chart = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    groups = groups_from_chart(chart)
    if series is not None:
        wide = groups_from_wide_series(series)
        if wide:
            groups = groups or wide
            items: list[dict] = []
        else:
            items = normalize_series(series, colors=colors)
    else:
        items = series_from_brief(brief, colors=colors)
    ctype = chart_type or pick_chart_type(brief, items)
    title = title or str(chart.get("title") or "")
    center = str(chart.get("center") or "")
    if ctype == "grouped" or (groups and not items):
        if groups:
            return grouped_vbar(x, y, w, h, groups, font=font, title=title)
        # Requested grouped but no coercible data — empty panel, not fake bars
        return chart_panel(x, y, w, h)
    if ctype == "donut" or ctype == "pie":
        return donut_chart(x, y, w, h, items, font=font, title=title, center=center)
    if ctype == "hbar":
        return hbar_chart(x, y, w, h, items, font=font, title=title)
    if ctype == "funnel":
        return funnel_chart(x, y, w, h, items, font=font, title=title)
    if ctype in ("waterfall", "bridge"):
        return waterfall_chart(x, y, w, h, items, font=font, title=title)
    if ctype in ("radar", "spider"):
        return radar_chart(x, y, w, h, items, font=font, title=title)
    if ctype in ("line", "trend", "area"):
        return line_chart(x, y, w, h, items, font=font, title=title)
    return vbar_chart(x, y, w, h, items, font=font, title=title)
