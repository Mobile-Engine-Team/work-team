#!/usr/bin/env python3
"""Dense motif layouts for ALL templates (originated from beta).

Call ``apply_theme(template, theme_dict, bg_href=...)`` before ``render_page``.
Beta keeps chevron + cool palette; other templates recolor from themes/*.json
but reuse the same cinematic / steps / table-insight / do-dont engines.

**Change-once surfaces** (prefer these; do not hand-roll clones):

- Photo wells: ``fit_photo_well`` + ``photo(..., fit="meet")`` (source aspect; ``slice`` only for mosaic)
- Media+aux: ``paint_media_with_aux`` / ``media_with_aux_geom`` (fit photo first; aux = leftover)
- V-center: ``text_baseline_vcenter`` / ``color_block_text`` / ``color_block_icon_label``
- Header ``01`` pill: ``header_idx_pill``
- Full F-28 card: ``paint_layered_card`` (+ ``section_card_fuel`` preamble)
- Numbered 关键要点: ``_numbered_rows``
- Foot chips: ``paint_chip_row``
- Dark/light ink: ``ink_on(bg)`` + ``bullets(..., on_bg=)``
- Quote strip: ``accent_band``
- Page overview / no footer rail: ``apply_page_overview`` / ``lead_svg`` / ``_page_chrome``
- Meter row: ``labeled_meter_row`` / ``_progress_pct``
- Chevron idx/title: ``chevron_idx_x`` / ``chevron_title_width``
- Caption gate: ``caption_clears``
- SVG escape/color: ``text_fit.e`` / ``text_fit.safe_color``
"""
from __future__ import annotations

import math
import re

from text_fit import (  # noqa: F401 — re-export for smokes / callers
    CHEVRON_NOSE,
    caption_clears,
    chars_fit,
    chevron_idx_x,
    chevron_title_width,
    clip_label,
    e,
    ensure_end_punct,
    fit_complete_one_line,
    format_point_lines,
    format_point_prose,
    is_dark_surface,
    pack_desc_then_points,
    repair_punct_before_colon,
    safe_color,
    secondary_label_fits,
    strip_end_punct,
    text_baseline_vcenter,
    text_display_width,
    text_optic_vcenter,
    vcenter_stack_baselines,
    wrap,
)

FONT = "Microsoft YaHei, sans-serif"
BG_IMG = "../assets/beta/beta_static/content.png"
TEMPLATE_ID = "beta"
TITLE_MARK = "chevron"  # chevron | bar | line | … (bar = default fallback)
CONTENT_DY = 0  # extra downward shift for content group (template-specific)

# Geometry contract (all templates / layouts) — neither cramped nor sparse; no overflow
SAFE_BOTTOM_VISUAL = 688  # footer page-number sits below this
MIN_LEADING = 20  # body / bullet line pitch floor
MAX_LEADING = 52  # stretch ceiling (avoid "文字漂在半空")
MIN_REGION_GAP = 12  # opaque band → next text/panel; title → desc air
FOOTER_RESERVE = 20
# H-split photo+aux only when the well is wide enough (三栏 ~360 must not split).
MIN_SPLIT_SLOT_W = 400.0
MIN_SPLIT_AUX_W = 108.0
_MEDIA_AUX_STYLES = ("metric", "chips", "points", "quote", "icon_stat", "progress")


def ink_on(bg: str) -> dict[str, str]:
    """Ink roles for copy/icons on a filled surface — luminance only, any layout.

    Dark fills → light ink; light fills → dark/muted ink. Callers pass the
    actual rect fill (G1/G2/BG/…); never hard-code per page title.
    """
    # 0922 用户更正：撤销「#76C5FF 蓝底一律 #FFFF00 黄字」的 cmint 专属规则，
    # 全部表面与其他模板一致走亮度反差（#FFFF00 不再进入 cmint 渲染）。
    if is_dark_surface(bg):
        return {
            "title": BG,
            "body": G5,
            "bullet": BG,
            "icon": BG,
            "metric": BG,
            "accent": G5,
        }
    return {
        "title": G1,
        "body": MUTED,
        "bullet": MUTED,
        "icon": G2,
        "metric": G2,
        "accent": G2,
    }


def clamp_leading(leading: float | int, *, lo: int = MIN_LEADING, hi: int = MAX_LEADING) -> int:
    """Keep line pitch in [lo, hi] so copy is neither cramped nor sparse."""
    try:
        v = int(round(float(leading)))
    except (TypeError, ValueError):
        v = lo
    return max(lo, min(hi, v))


# Defaults = beta palette; overwritten by apply_theme()
G1, G2, G3, G4, G5 = "#1A3A5F", "#2F6FB0", "#5A8EC6", "#8AABC8", "#C5D8EA"
ACC, GRN, TEAL, PUR = "#F5A623", "#A3D977", "#9BC4CB", "#9A7BB5"
BG, LIGHT, MED = "#FFFFFF", "#F1F4F7", "#E1E6EB"
TXT, MUTED, DIM = "#000000", "#333333", "#666666"
EMPH_RED = "#C00000"
# Series / multi-column accents (template style). RAG 红黄绿 & 宜忌 keep hardcodes in those layouts.
CHART_COLORS = ("#2F6FB0", "#5A8EC6", "#9BC4CB", "#F5A623", "#9A7BB5", "#A3D977")
CARD_ACCENTS = list(CHART_COLORS)
CARD_SOFT = [
    "rgba(47,111,176,0.12)",
    "rgba(90,142,198,0.14)",
    "rgba(155,196,203,0.18)",
    "rgba(245,166,35,0.15)",
    "rgba(154,123,181,0.15)",
    "rgba(163,217,119,0.18)",
]


def _safe_hex(raw, fallback: str = "#0070C0") -> str:
    """Theme/brief color → #RRGGBB only (F-45 SVG color path)."""
    s = str(raw or "").strip()
    if re.fullmatch(r"#[0-9A-Fa-f]{3,8}", s):
        return s if len(s) in (4, 7, 9) else fallback
    return fallback


def _hex_to_rgba(hex_color: str, alpha: float) -> str:
    h = _safe_hex(hex_color).lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    if len(h) >= 8:
        h = h[:6]
    try:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    except ValueError:
        r, g, b = 0, 112, 192
    a = max(0.0, min(1.0, float(alpha)))
    return f"rgba({r},{g},{b},{a})"


def apply_theme(template: str, theme: dict, *, bg_href: str | None = None) -> None:
    """Recolor motif engine to match themes/<template>.json."""
    global FONT, LEAD_FONT, BG_IMG, TEMPLATE_ID, TITLE_MARK, CONTENT_DY
    global G1, G2, G3, G4, G5, ACC, GRN, TEAL, PUR, BG, LIGHT, MED, TXT, MUTED, DIM
    global CHART_COLORS, CARD_ACCENTS, CARD_SOFT, EMPH_RED

    TEMPLATE_ID = template
    CONTENT_DY = 0
    c = theme.get("colors") or {}
    FONT = "Microsoft YaHei, sans-serif"
    LEAD_FONT = "Microsoft YaHei, sans-serif"
    if bg_href:
        BG_IMG = bg_href
    elif template == "beta":
        BG_IMG = "../assets/beta/beta_static/content.png"
    elif template == "cmit":
        BG_IMG = "../assets/cmit/slide_background.png"
    elif template == "simple":
        BG_IMG = "../assets/simple/yingxiao_static/content.png"
    elif template == "tech":
        BG_IMG = "../assets/tech/tech_static/content.png"
    elif template == "cmext":
        BG_IMG = "../assets/cmext/cmext_static/background.png"
    elif template == "cmint":
        BG_IMG = "../assets/cmint/cmint_static/content.png"
    else:
        # Always reset — avoid cross-template bg residue (F-39)
        BG_IMG = "../assets/beta/beta_static/content.png"

    primary = _safe_hex(c.get("primary"), "#0070C0")
    accent = _safe_hex(c.get("accent"), primary)
    secondary = _safe_hex(c.get("secondary_accent"), primary)
    panel = _safe_hex(c.get("panel"), "#F5F9FC")
    BG = _safe_hex(c.get("white") or c.get("bg"), "#FFFFFF")
    LIGHT = panel
    MED = _safe_hex(c.get("panel_medium") or c.get("border"), "#E1E6EB")
    TXT = _safe_hex(c.get("text"), "#333333")
    MUTED = _safe_hex(c.get("text_secondary"), TXT)
    DIM = _safe_hex(c.get("text_muted"), "#808080")
    EMPH_RED = _safe_hex(c.get("red"), "#C00000")

    if template == "beta":
        # Official beta: deep→sky blues + amber/teal/violet (chevron brand)
        TITLE_MARK = "chevron"
        G1, G2, G3, G4, G5 = "#1A3A5F", "#2F6FB0", "#5A8EC6", "#8AABC8", "#C5D8EA"
        ACC, GRN, TEAL, PUR = "#F5A623", "#A3D977", "#9BC4CB", "#9A7BB5"
        # Triad jump: brand blue / teal / amber (beta reference look)
        CHART_COLORS = ("#2F6FB0", "#9BC4CB", "#F5A623", "#5A8EC6", "#9A7BB5", "#A3D977")
    elif template == "tech":
        # tech: electric blue / indigo / cyan / violet — no traffic RAG
        TITLE_MARK = "tech_title"
        G1 = secondary  # #114EFB
        G2 = primary    # #0972FF
        G3, G4, G5 = accent, "#4FAFFD", "#E8F1FF"
        ACC = c.get("gradient_start", "#756AF7")
        TEAL = c.get("gradient_end", "#4FAFFD")
        GRN, PUR = "#3DDC97", "#8064A2"
        # Triad jump: electric blue / violet / cyan (from gradient tokens)
        CHART_COLORS = (
            primary,                                    # #0972FF
            c.get("gradient_start", "#756AF7"),         # violet
            "#00C2D4",                                  # cyan jump
            c.get("gradient_end", "#4FAFFD"),
            secondary,
            "#8064A2",
        )
    elif template == "simple":
        # yingxiao: CM blue + theme teal/orange (avoid three near-identical blues)
        TITLE_MARK = "simple_title"
        CONTENT_DY = 36
        G1, G2 = "#1F4E79", primary
        G3, G4, G5 = accent, "#9DC3E6", "#F5F6F8"
        ACC = c.get("orange", "#ED7D31")
        TEAL = c.get("teal_soft", "#97C7C1")
        GRN = c.get("green_soft", "#98C69C")
        PUR = TEAL
        # Triad jump: primary / teal / orange (all in themes/simple.json)
        CHART_COLORS = (
            primary,                                    # #0070C0
            "#00A9A5",                                  # stronger teal (theme family)
            c.get("orange", "#ED7D31"),                 # warm jump
            secondary or "#2E75B6",
            c.get("blue_soft", "#98C0E5"),
            c.get("green_soft", "#98C69C"),
        )
    elif template == "cmint":
        # 0922 用户指定：主蓝 #0070C0 / 强调黄 #FFFF00 / 面板浅底 #F1F5FD（theme）；
        # 蓝梯度浅端 #76C5FF/#C6E8FF + 中性灰 #C6C7C6（无绿）。
        # 红仅 EMPH_RED（RAG/宜忌），不进 ACC/图表系。
        TITLE_MARK = "cmint_title"
        G1, G2 = "#003A70", "#0070C0"
        G3, G4, G5 = "#5B9BD5", "#76C5FF", "#C6E8FF"
        ACC, TEAL, GRN, PUR = "#76C5FF", "#5B9BD5", "#C6C7C6", "#003A70"
        # 0922 用户配色定案（六色外不留杂色）：图表/卡片强调只走用户提供的
        # 蓝梯度+灰（#00A3B5 等非定案色全部清除；四栏第 4 色用深一档的灰
        # #969696——#C6C7C6 实测太浅）。
        # #FFFF00 已整体撤销（ink_on 不再有蓝底黄字特例）。
        CHART_COLORS = (
            "#003A70",
            "#0070C0",
            "#76C5FF",
            "#969696",
            "#C6E8FF",
        )
    elif template == "cmext":
        # CM report: navy / primary / teal. Keep #C00000 out of ACC (RAG/宜忌 only).
        TITLE_MARK = "cmext_header"
        G1, G2 = "#003A70", primary
        G3, G4, G5 = "#5B9BD5", "#9DC3E6", panel
        ACC, TEAL, GRN, PUR = "#00A3B5", "#5B9BD5", "#70AD47", "#003A70"
        # Triad jump: navy / CM blue / teal
        CHART_COLORS = (
            "#003A70",
            primary,       # #0070C0
            "#00A3B5",
            "#5B9BD5",
            "#9DC3E6",
            "#70AD47",
        )
    else:
        # cmit: 经典蓝梯度 + 品牌绿辅色（参考 cmint 多蓝+灰思路；紫换深蓝灰）
        TITLE_MARK = "cmit_title"
        G1, G2 = "#005A9E", primary          # 深蓝 / 经典主蓝
        G3, G4, G5 = "#359EFF", "#76C5FF", panel
        TEAL = "#00A0E9"                     # 经典青
        GRN = accent if accent else "#8FC31F"   # 品牌绿（经典模板招牌辅色）
        ACC = TEAL
        PUR = "#44546A"                      # 深蓝灰（原紫 #7030A0 实测无）
        # 主蓝 / 经典青 / 品牌绿 / 亮蓝 / 深蓝 / 灰
        CHART_COLORS = (
            primary or "#0070C0",
            "#00A0E9",
            GRN,           # #8FC31F
            "#359EFF",
            "#005A9E",
            "#969696",
        )

    # Multi-column / chart series — first 3 are high-contrast triad; never RAG reds
    CARD_ACCENTS = list(CHART_COLORS)
    CARD_SOFT = [_hex_to_rgba(x, 0.14) for x in CARD_ACCENTS]


_THEME_STATE_KEYS = (
    "FONT",
    "LEAD_FONT",
    "BG_IMG",
    "TEMPLATE_ID",
    "TITLE_MARK",
    "CONTENT_DY",
    "G1",
    "G2",
    "G3",
    "G4",
    "G5",
    "ACC",
    "GRN",
    "TEAL",
    "PUR",
    "BG",
    "LIGHT",
    "MED",
    "TXT",
    "MUTED",
    "DIM",
    "CHART_COLORS",
    "CARD_ACCENTS",
    "CARD_SOFT",
    "EMPH_RED",
)


def snapshot_theme() -> dict:
    """Capture global theme for validate dry-render isolation (F-43 / H5)."""
    g = globals()
    return {k: g[k] for k in _THEME_STATE_KEYS if k in g}


def restore_theme(snap: dict) -> None:
    g = globals()
    for k, v in (snap or {}).items():
        g[k] = v


def filled_secs(brief: dict, *, cap: int) -> list[dict]:
    """Sections with real title/desc/points/metric — filter first, then cap (F-39)."""
    out: list[dict] = []
    for sec in secs(brief):
        if (
            sec_title(sec)
            or str(sec.get("desc") or "").strip()
            or str(sec.get("metric") or "").strip()
            or points_of(sec, 1)
        ):
            out.append(sec)
        if len(out) >= cap:
            break
    return out


def title_lines(
    x: float,
    y: float,
    text: str,
    *,
    width: float,
    size: float = 18,
    fill: str = "",
    max_lines: int = 2,
    anchor: str = "start",
    weight: str = "700",
    leading: float | None = None,
) -> str:
    """Multi-line title that prefers wrap over mid-word ellipsis."""
    fill = fill or G1
    leading = clamp_leading(leading if leading is not None else size + 4, lo=max(MIN_LEADING, int(size)), hi=MAX_LEADING)
    budget = chars_fit(width, size)
    lines = format_point_lines(str(text or ""), budget, max_lines=max_lines, ellipsis=False)
    if not lines:
        return ""
    out = []
    for i, line in enumerate(lines):
        yy = y + i * leading
        out.append(
            f'<text x="{x}" y="{yy}" text-anchor="{anchor}" font-family="{e(FONT)}" '
            f'font-size="{size}" font-weight="{weight}" fill="{fill}">{e(line)}</text>'
        )
    return "\n".join(out)


def centered_lines(
    cx: float,
    cy: float,
    text: str,
    *,
    width: float,
    size: float = 14,
    fill: str = "",
    max_lines: int = 2,
    weight: str = "700",
    leading: float | None = None,
    block_y: float | None = None,
    block_h: float | None = None,
) -> str:
    """Wrap label and center the block on ``(cx, cy)`` — both axes (F-56 色块居中).

    Prefer ``block_y``+``block_h`` when the label lives inside a known color rect;
    baselines then follow ``text_baseline_vcenter`` (single source in text_fit).
    """
    fill = fill or G1
    leading = clamp_leading(
        leading if leading is not None else size + 4,
        lo=max(12, int(size)),
        hi=MAX_LEADING,
    )
    budget = chars_fit(width, size)
    lines = format_point_lines(str(text or ""), budget, max_lines=max_lines, ellipsis=False)
    if not lines:
        return ""
    n = len(lines)
    if block_y is not None and block_h is not None:
        mid = text_optic_vcenter(block_y, block_h, size)
        y0 = mid - (n - 1) * leading / 2.0 + size * 0.35
    else:
        # No block box: treat cy as optic mid
        y0 = cy - (n - 1) * leading / 2.0 + size * 0.35
    out = []
    for i, line in enumerate(lines):
        out.append(
            f'<text x="{cx}" y="{y0 + i * leading:.1f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}">{e(line)}</text>'
        )
    return "\n".join(out)


def color_block_text(
    cx: float,
    block_y: float,
    block_h: float,
    label: str,
    *,
    size: float = 14,
    fill: str = "",
    weight: str = "700",
    anchor: str = "middle",
) -> str:
    """Single-line label H-anchored at ``cx``, V-centered in the color rect (F-56).

    Thin wrapper around ``text_baseline_vcenter`` — prefer this over hand-rolled
    ``y + N`` for 概要/行动 badges, idx pills, chip text.
    """
    lab = str(label or "").strip()
    if not lab:
        return ""
    fill = fill or BG
    baseline = text_baseline_vcenter(block_y, block_h, size)
    return (
        f'<text x="{cx}" y="{baseline:.1f}" text-anchor="{anchor}" font-family="{e(FONT)}" '
        f'font-size="{size}" font-weight="{weight}" fill="{fill}">{e(lab)}</text>'
    )


def header_idx_pill(
    x: float,
    y: float,
    w: float,
    header_h: float,
    idx: str,
    *,
    size: float = 11,
    pill_w: float = 34,
    pill_h: float = 20,
    right_pad: float = 10,
    fill: str = "",
) -> str:
    """Right-edge index capsule on a color header — **one** geometry (F-56).

    All card headers must call this instead of hand-rolled ``cy±N`` pills so
    V-center / inset stay a single edit.
    """
    lab = str(idx or "").strip()
    if not lab:
        return ""
    fill = fill or BG
    optic = text_optic_vcenter(y, header_h, size)
    cx = x + w - float(right_pad) - float(pill_w) / 2.0
    return (
        f'<rect x="{cx - pill_w / 2:.1f}" y="{optic - pill_h / 2:.1f}" '
        f'width="{pill_w:.0f}" height="{pill_h:.0f}" rx="{pill_h / 2:.0f}" '
        f'fill="{fill}" opacity="0.20"/>'
        + color_block_text(cx, y, header_h, lab, size=size, fill=fill)
    )


def accent_band(
    x: float,
    y: float,
    w: float,
    h: float,
    text: str,
    *,
    bg: str | None = None,
    size: float = 15,
    maxlen: int | None = None,
    rx: float = 8,
) -> str:
    """Full-width quote/insight strip — fill + ink from ``ink_on`` (one place)."""
    t = str(text or "").strip()
    if not t:
        return ""
    bg = bg or G2
    ink = ink_on(bg)
    # Budget from band px width (centered label); avoid hard maxlen underfill
    budget = max(12, chars_fit(max(40.0, w - 48), size))
    if maxlen is not None:
        budget = min(budget, max(4, int(maxlen)))
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{bg}"/>'
        + color_block_text(x + w / 2.0, y, h, clip_label(t, budget), size=size, fill=ink["title"])
    )


def content_y0() -> int:
    """Standard content top under title chrome (chevron vs flat)."""
    return 136 if TITLE_MARK == "chevron" else 112


def insight_band_wanted(brief: dict) -> bool:
    """Page-bottom gray rail is retired — 总览 goes under the title (``lead``).

    ``brief`` kept so existing callers do not change.
    """
    _ = brief
    return False


_LEAD_LABEL_RE = re.compile(r"^(?:论点|论据|观点|论断|概述|简介|总结|说明|内容|核心|主旨|摘要|要点|重点|背景|结论|综述)[：:]\s*")


def _strip_lead_label(text: str) -> str:
    """简介开头不带「论点：/论据：」类标签前缀——弱模型常把字段名抄进正文。"""
    prev = None
    while prev != text:
        prev = text
        text = _LEAD_LABEL_RE.sub("", text, count=1).lstrip()
    return text.rstrip("。；;，, ")


def apply_page_overview(brief: dict) -> dict:
    """If the page has no ``lead``, lift authored ``insight`` to title-under 总览.

    Does not copy ``quote`` (often the in-body 主张). Never invents copy.
    0921 简介兜底链：lead → insight → 首节 desc 总述（提升后清空该节 desc，
    避免「简介+概要板」同句双显）。几何侧 lead 已走 ``content_top`` 下移正文 +
    ``safe_bottom`` 封底（既有防遮挡机制，间距=LEAD_TO_BODY_GAP）。无论来源，
    lead 开头的「论点：/论据：」等标签前缀一律剥掉（用户口径：简介就是纯正文）。
    """
    out = dict(brief)
    if str(out.get("lead") or "").strip():
        out["lead"] = _strip_lead_label(str(out["lead"]).strip())
        return out
    insight = _strip_lead_label(str(out.get("insight") or "").strip())
    if insight:
        out["lead"] = insight
        return out
    secs_src = out.get("sections") or []
    if isinstance(secs_src, list):
        # 0922 C 批：desc→lead 提升只收 2 行预算内的句子——版面只预留 2 行
        # （BODY_TOP_WITH_LEAD），超长 desc 提升后第 3 行压进正文区遮挡
        # （ses 14-05-56 P4 实证）；超预算 desc 留在原节由门禁换短句。
        try:
            _lead_budget = max(12, chars_fit(1280 - _title_left_x() - 40, LEAD_SIZE))
        except Exception:  # noqa: BLE001 — 几何件缺席退旧口径（≥12 字即收）
            _lead_budget = None
        for i, sec in enumerate(secs_src):
            if not isinstance(sec, dict):
                continue
            desc = str(sec.get("desc") or "").strip()
            if len(desc) >= 12:
                cand = _strip_lead_label(desc)
                if _lead_budget is not None and len(wrap(cand, _lead_budget)) > 2:
                    continue
                out["lead"] = cand
                secs_new = [dict(s) if isinstance(s, dict) else s for s in secs_src]
                secs_new[i] = {k: v for k, v in secs_new[i].items() if k != "desc"}
                out["sections"] = secs_new
                break
    return out


def resolve_page_insight(
    brief: dict,
    *,
    prefer_quote: bool = False,
    skip_if_lead: bool = False,
) -> str:
    """Footer insight resolver — always empty now (rail retired)."""
    _ = (brief, prefer_quote, skip_if_lead)
    return ""


def paint_chip_row(
    x: float,
    y: float,
    w: float,
    tags: list[str],
    *,
    color: str,
    soft: str,
    h: float = 22,
    max_n: int = 3,
    cw_lo: float = 64,
    cw_hi: float = 120,
    gap: float = 6,
    pad: float = 14,
    clip_size: float = 11,
) -> str:
    """Foot chip strip — full labels only; drop tags that cannot fit at fixed size."""
    _ = clip_size
    font_size = 11 if h <= 24 else 13
    raw_labs = [str(t).strip() for t in (tags or []) if str(t).strip()][: max(0, int(max_n))]
    if not raw_labs:
        return ""
    inner = max(40.0, float(w) - float(pad) * 2)

    def _need_w(lab: str) -> float:
        return max(float(cw_lo), min(float(cw_hi), 16.0 + text_display_width(lab) * font_size * 1.02))

    # Prefer fewer chips so every kept label is complete.
    labs: list[str] = []
    for n_try in range(len(raw_labs), 0, -1):
        cand = raw_labs[:n_try]
        widths = [_need_w(t) for t in cand]
        total = sum(widths) + float(gap) * (n_try - 1)
        if total <= inner + 0.5 and all(
            text_display_width(t) <= float(chars_fit(widths[i] - 12, font_size)) + 1e-6
            for i, t in enumerate(cand)
        ):
            labs = cand
            break
    if not labs:
        return ""
    widths = [_need_w(t) for t in labs]
    n = len(labs)
    total = sum(widths) + float(gap) * (n - 1)
    start = float(x) + float(pad) + max(0.0, (inner - total) / 2.0)
    parts = []
    cursor = start
    for j, tag in enumerate(labs):
        cw = widths[j]
        piece = chip(cursor, y, cw, h, tag, bg=soft, fg=color)
        if piece:
            parts.append(piece)
        cursor += cw + float(gap)
    return "\n".join(parts)


def empty_card_stub(cx: float, mid_y: float, msg: str = "补全 desc / points[]", *, size: float = 13) -> str:
    """Centered empty-state hint inside a card body."""
    return (
        f'<text x="{cx:.1f}" y="{mid_y:.1f}" text-anchor="middle" '
        f'font-family="{e(FONT)}" font-size="{size}" fill="{DIM}">{e(msg)}</text>'
    )


def labeled_meter_row(
    x: float,
    y: float,
    w: float,
    pct: float,
    *,
    label: str,
    color: str,
    track: str | None = None,
    bar_h: float = 8,
    label_w: float = 72,
) -> str:
    """Label + meter_bar + % — F-39 progress row (one place)."""
    from svg_icons import meter_bar

    track = MED if track is None else track
    lab = clip_label(label, 8)
    pct = max(0.0, min(100.0, float(pct)))
    bar_x = x + label_w
    bar_w = max(40.0, float(w) - label_w - 48)
    # Label shows exact pct; bar may use a tiny min fill for visibility when 0<p<100 (K01).
    return (
        f'<text x="{x:.1f}" y="{y + bar_h + 2:.1f}" font-family="{e(FONT)}" font-size="11" '
        f'fill="{DIM}">{e(lab)}</text>'
        + meter_bar(bar_x, y, bar_w, bar_h, pct, fill=color, track=track, min_fill_px=4.0)
        + f'<text x="{x + w:.1f}" y="{y + bar_h + 2:.1f}" text-anchor="end" font-family="{e(FONT)}" '
        f'font-size="11" font-weight="700" fill="{color}">{pct:.0f}%</text>'
    )


def section_card_fuel(
    sec: dict,
    brief: dict | None,
    i: int,
    *,
    n_cols: int = 1,
    n_pts: int = 6,
    n_tags: int = 3,
    title_fallback: str = "",
    use_body_list: bool = True,
) -> dict:
    """Accent/soft/wash/title/desc/pts/tags/icon/idx pack — one preamble for card layouts."""
    from svg_icons import resolve_icon

    color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
    soft = CARD_SOFT[i % len(CARD_SOFT)]
    title_raw = sec_title(sec) or title_fallback or f"要点{i + 1}"
    title = title_raw  # paint with fit/wrap; never pre-ellipsis here
    desc = str(sec.get("desc") or "").strip()
    pts = body_list_of(sec, n_pts) if use_body_list else points_of(sec, n_pts)
    tags = tags_for_chips(sec, brief, n=n_tags, col_i=i, n_cols=max(1, n_cols))
    icon = resolve_icon(theme=theme_for(sec, i), title=title_raw)
    return {
        "color": color,
        "soft": soft,
        "wash": _hex_to_rgba(color, 0.05),
        "title": title,
        "title_raw": title_raw,
        "desc": desc,
        "pts": pts,
        "tags": tags,
        "icon": icon,
        "idx": f"0{i + 1}",
    }


def color_block_icon_label(
    x: float,
    y: float,
    w: float,
    h: float,
    label: str,
    *,
    icon_name: str | None = None,
    fill: str = "",
    size: float = 16,
    max_lines: int = 1,
    right_reserve: float = 0.0,
    left_pad: float = 0.0,
    icon_disk: bool = True,
    icon_r: float | None = None,
) -> str:
    """Icon + label as one group, H+V centered inside a solid color rect (F-56).

    ``right_reserve`` keeps room for an index pill on the right; the group is
    centered in the remaining strip. Vertical mid uses ``text_baseline_vcenter``
    (not Latin ``cy+0.35*size``) so PPT conversion stays visually centered.
    """
    from svg_icons import icon_centered
    from text_fit import text_display_width

    fill = fill or BG
    lab = str(label or "").strip()
    if not lab and not icon_name:
        return ""
    usable_w = max(40.0, w - left_pad - right_reserve)
    cx = x + left_pad + usable_w / 2.0
    # Shared optic mid for icon + text (slightly below geometric cy — PPT-safe)
    optic = text_optic_vcenter(y, h, size)
    baseline = text_baseline_vcenter(y, h, size)
    if max_lines > 1:
        return centered_lines(
            cx,
            optic,
            lab,
            width=usable_w - 16,
            size=size,
            fill=fill,
            max_lines=max_lines,
            block_y=y,
            block_h=h,
        )

    budget = chars_fit(max(40.0, usable_w - (36 if icon_name else 8)), size)
    s = clip_label(lab, budget) if lab else ""
    text_px = text_display_width(s) * size if s else 0.0
    gap = 8.0 if (icon_name and s) else 0.0
    r = icon_r if icon_r is not None else min(14.0, max(10.0, h * 0.28))
    disk = (r * 2) if icon_name else 0.0
    content_w = disk + gap + text_px
    left = cx - content_w / 2.0
    parts: list[str] = []
    if icon_name:
        icx = left + disk / 2.0
        if icon_disk:
            parts.append(
                f'<circle cx="{icx:.1f}" cy="{optic:.1f}" r="{r:.1f}" fill="{fill}" opacity="0.20"/>'
            )
        parts.append(
            icon_centered(icon_name, icx, optic, r * 1.05 if icon_disk else r * 1.4, fill=fill)
        )
        text_x = left + disk + gap
    else:
        text_x = left
    if s:
        parts.append(
            f'<text x="{text_x + text_px / 2:.1f}" y="{baseline:.1f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="{size}" font-weight="700" fill="{fill}">{e(s)}</text>'
        )
    return "".join(parts)


def fit_bullet_count(
    items: list[str],
    avail: float,
    width_chars: int,
    *,
    leading: int = 22,
    max_items: int = 4,
    min_leading: int | None = None,
) -> int:
    """How many bullets fit in ``avail`` px, accounting for up to 2 wrap lines each.

    ``min_leading`` may dip below ``MIN_LEADING`` for dense matrices with short labels.
    """
    lo = MIN_LEADING if min_leading is None else max(12, int(min_leading))
    leading = clamp_leading(leading, lo=lo)
    if avail <= 0 or not items:
        return 0
    n = 0
    used = 0.0
    for item in items[:max_items]:
        lines = max(1, min(2, len(wrap(item, width_chars)) or 1))
        need = leading * lines + 6
        if used + need > avail:
            break
        used += need
        n += 1
    if n == 0 and avail >= leading:
        return 1
    return n


def tlines(x, y, lines, *, size=15, fill=MUTED, weight="400", leading=22, anchor="start", max_lines=0):
    out = []
    leading = clamp_leading(leading)
    raw = list(lines or [])
    use = list(raw[:max_lines] if max_lines else raw)
    # Overflow: drop leftover lines (no ``…``). Callers shrink 要点 instead.
    for i, line in enumerate(use):
        out.append(
            f'<text x="{x}" y="{y + i * leading}" text-anchor="{anchor}" '
            f'font-family="{e(FONT)}" font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}">{e(line)}</text>'
        )
    return "\n".join(out)


def secs(brief: dict) -> list[dict]:
    """Return sections; promote ``title`` → ``section_title`` when the latter is empty.

    Agents often write ``title`` only; layouts that read ``section_title`` alone
    used to render nameless timeline/matrix cards (0807-5/cmit P8–P9).
    """
    out: list[dict] = []
    for sec in brief.get("sections") or []:
        if not isinstance(sec, dict):
            continue
        s = dict(sec)
        if not str(s.get("section_title") or "").strip():
            t = str(s.get("title") or "").strip()
            if t:
                s["section_title"] = t
        out.append(s)
    return out


def sec_title(sec: dict) -> str:
    """Canonical section heading."""
    return str(sec.get("section_title") or sec.get("title") or "").strip()


def section_metric(sec: dict, *, maxlen: int = 12) -> str:
    """Best KPI string for a section: explicit metric → tags% → value/kpi → desc pattern."""
    for key in ("metric", "value", "kpi"):
        raw = str(sec.get(key) or "").strip()
        if raw:
            return clip_label(raw, maxlen)
    # Prefer tag that looks like a share/budget KPI (e.g. 「占 45%」)
    for tag in sec.get("tags") or []:
        t = str(tag or "").strip()
        if re.search(r"\d[\d,\.]*\s*[%％]", t) or re.search(r"\d+\s*[–\-]\s*\d+\s*万", t):
            return clip_label(t, maxlen)
    desc = str(sec.get("desc") or "")
    m = re.search(
        r"((?:约\s*)?\d[\d,\.]*\s*(?:[%％]|秒|s|ms|GB|MB|万|亿)?|(?:GB|MB)\s*级|数十\s*MB)",
        desc,
        re.I,
    )
    if m:
        return clip_label(re.sub(r"\s+", "", m.group(1)), maxlen)
    tags = [str(t).strip() for t in (sec.get("tags") or []) if str(t).strip()]
    if tags:
        return clip_label(tags[0], maxlen)
    return "—"


def table_rows_from_brief(brief: dict, *, n_cols: int = 3) -> list[dict]:
    """Build comparison-table rows. Priority:

    1. ``table_data`` / ``table_rows`` on the brief (list of lists or {dim,cells})
    2. section ``cells`` / ``row`` arrays
    3. section ``desc`` split by ``|`` (legacy gold-example format)

    Missing cells become ``[缺]`` (not silent ``—``) so agents notice incomplete fill.
    Shared by all 6 templates via ``apply_theme`` + ``render_page``.
    """
    missing = "[缺]"

    def _cells_from(parts: list, n: int) -> list[str]:
        # Keep full prose; clip/wrap at paint from column width (was hard [:28])
        out = [str(p).strip() for p in parts[:n]]
        while len(out) < n:
            out.append(missing)
        return out

    def _is_metric(cells: list[str]) -> bool:
        """True only when every cell is a short numeric KPI — not prose that happens to contain digits."""

        def looks_kpi(c: str) -> bool:
            s = (c or "").strip()
            if not s or len(s) > 10 or s == missing:
                return False
            return bool(re.fullmatch(r"[\d,\.％%\s约+/−\-~至]+", s))

        return bool(cells) and all(looks_kpi(c) for c in cells)

    rows: list[dict] = []

    raw = brief.get("table_data") or brief.get("table_rows")
    if isinstance(raw, list) and raw:
        for item in raw[:6]:
            if isinstance(item, dict):
                dim = str(item.get("dim") or item.get("section_title") or item.get("title") or "").strip()
                cells_raw = item.get("cells") or item.get("row") or item.get("values") or []
                if not cells_raw and item.get("desc"):
                    cells_raw = [p.strip() for p in str(item["desc"]).split("|")]
                cells = _cells_from(list(cells_raw), n_cols)
                rows.append({"dim": dim or missing, "cells": cells, "is_metric": _is_metric(cells)})
            elif isinstance(item, (list, tuple)) and item:
                dim = str(item[0]).strip()
                cells = _cells_from(list(item[1:]), n_cols)
                rows.append({"dim": dim, "cells": cells, "is_metric": _is_metric(cells)})
            elif isinstance(item, str) and item.strip():
                # 0923 G批：宿主常把行写成「维度 | 格 | 格」整串（ses 09-55-47
                # 全部 4 个表格页如此）——旧版只认 dict/list，整串被静默丢弃，
                # 落 sections 兜底渲染出整行 [缺]（真实数据一行没上桌，还撞
                # convert 出片门）。按 legacy desc 同口径 split("|")。
                parts = [p.strip() for p in item.split("|")]
                dim = parts[0]
                cells = _cells_from(parts[1:], n_cols)
                rows.append(
                    {"dim": dim or missing, "cells": cells, "is_metric": _is_metric(cells)}
                )
        if rows:
            return rows

    for sec in secs(brief)[:6]:
        dim = str(sec.get("section_title") or "").strip()
        cells_raw = sec.get("cells") or sec.get("row") or sec.get("values")
        if isinstance(cells_raw, (list, tuple)) and cells_raw:
            cells = _cells_from(list(cells_raw), n_cols)
        else:
            parts = [p.strip() for p in (sec.get("desc") or "").split("|")]
            cells = _cells_from(parts, n_cols)
        rows.append({"dim": dim or missing, "cells": cells, "is_metric": _is_metric(cells)})

    if not rows:
        rows = [{"dim": missing, "cells": [missing] * n_cols, "is_metric": False}]
    return rows


def column_products(brief: dict, n: int = 3) -> list[dict]:
    """Comparison column headers — content-agnostic for any source document.

    Priority: ``table_headers[1:]`` → ``column_labels`` → generic 方案A/B/C…
    Optional ``column_tags`` for subtitle chips. Never hardcode a specific deck's brands.
    """
    themes = ["network", "rocket", "shield", "chart", "money", "nodes"]
    generic = ("方案A", "方案B", "方案C", "方案D", "方案E", "方案F")
    headers = brief.get("table_headers") or []
    labels = brief.get("column_labels") or []
    tags_in = brief.get("column_tags") or []
    names: list[str] = []
    if isinstance(headers, list) and len(headers) >= 2:
        names = [
            clip_label(headers[i + 1], max(6, chars_fit(200, 14)))
            for i in range(min(n, len(headers) - 1))
        ]
    elif isinstance(labels, list) and labels:
        names = [clip_label(x, max(6, chars_fit(200, 14))) for x in labels[:n]]
    while len(names) < n:
        names.append(generic[len(names)] if len(names) < len(generic) else f"列{len(names) + 1}")
    names = names[:n]
    products = []
    for i in range(n):
        # Prefer authored column_tags; else follow real header name — never「对比N」.
        raw_tag = tags_in[i] if i < len(tags_in) else ""
        if str(raw_tag or "").strip():
            tag = clip_label(raw_tag, 12)
        else:
            tag = clip_label(names[i], 12)
        products.append(
            {
                "name": names[i],
                "color": CARD_ACCENTS[i % len(CARD_ACCENTS)],
                "soft": CARD_SOFT[i % len(CARD_SOFT)],
                "theme": themes[i % len(themes)],
                "tag": tag,
            }
        )
    return products


def default_table_headers(n_cols: int = 3) -> list[str]:
    generic = ("方案A", "方案B", "方案C", "方案D", "方案E", "方案F")
    cols = [generic[i] if i < len(generic) else f"列{i+1}" for i in range(n_cols)]
    return ["维度"] + cols


def points_of(sec: dict, fallback_n: int = 3, *, allow_desc_split: bool = False) -> list[str]:
    """Explicit ``points`` only by default — never wrap(desc) into fake bullets.

    When layouts already render ``desc``, inventing bullets from the same text
    causes duplicate copy and mid-phrase wraps (seen on 二栏页-论点).
    """
    raw = sec.get("points")
    if isinstance(raw, str):
        pts = [raw.strip()] if raw.strip() else []
    elif isinstance(raw, (list, tuple)):
        pts = []
        for p in raw:
            if isinstance(p, dict):
                # 0922 E批：补认 {t,d} 短键（save 期归一已搬平，这里是渲染兜底）
                head = str(p.get("title") or p.get("label") or p.get("t") or "").strip()
                body = str(p.get("text") or p.get("desc") or p.get("body") or p.get("d") or "").strip()
                if head and body:
                    pts.append(format_point_prose(f"{head}：{body}"))
                elif head or body:
                    pts.append(format_point_prose(head or body))
            elif str(p).strip():
                pts.append(str(p).strip())
    else:
        pts = []
    if pts:
        return pts[:fallback_n]
    if not allow_desc_split:
        return []
    desc = sec.get("desc") or ""
    parts = [p.strip() for p in re.split(r"[；;。！？\n]", desc) if p.strip()]
    if len(parts) >= 2:
        return parts[:fallback_n]
    return []


def _as_str_list(raw) -> list[str]:
    """Coerce tags/cells — never ``list("abc")`` → single chars (F-43)."""
    if raw is None:
        return []
    if isinstance(raw, str):
        s = raw.strip()
        return [s] if s else []
    if isinstance(raw, (list, tuple)):
        return [str(x).strip() for x in raw if str(x).strip()]
    s = str(raw).strip()
    return [s] if s else []


_TAG_FIG_CAP_RE = re.compile(r"^(?:图|表|附图|截图|示意图)\s*\d*\s*[：:]")
_TAG_NUM_PREFIX_RE = re.compile(r"^(?:\d+\s*[.、)）]|（\d+）)\s*")
_TAG_LABEL_VALUE_RE = re.compile(r"^([^：:]{1,12})[：:]\s*(.+)$", re.S)


def clean_chip_tag(raw: str) -> str:
    """净化 chip 标签。

    - 图注/表注、纯编号前缀 → 整条弃用（返回空串）；
    - 「标签：值」且值部分是编号/图注碎片（源文档混入，如「Neo4j：2. Neo」）→ 弃用；
    - 「标签：值」超长（自动派生 tag 常见形态，如「知识库管理：使用个人、团」）
      → 只留冒号前缀，chip 语境要短标签。
    """
    t = str(raw or "").strip()
    if not t or _TAG_FIG_CAP_RE.match(t):
        return ""
    t = _TAG_NUM_PREFIX_RE.sub("", t).strip()
    if not t:
        return ""
    m = _TAG_LABEL_VALUE_RE.match(t)
    if m:
        head = m.group(1).strip()
        tail = m.group(2).strip()
        if _TAG_NUM_PREFIX_RE.match(tail) or _TAG_FIG_CAP_RE.match(tail):
            return ""
        if text_display_width(t) > 10:
            return head
    return t


def tags_for_chips(
    sec: dict,
    brief: dict | None = None,
    *,
    n: int = 3,
    col_i: int = 0,
    n_cols: int = 1,
) -> list[str]:
    """Real tags only — section first, else distribute page tags. Never invent from points."""
    tags = [c for c in (clean_chip_tag(t) for t in _as_str_list(sec.get("tags"))) if c]
    if tags:
        return tags[:n]
    if not brief:
        return []
    page_tags = [c for c in (clean_chip_tag(t) for t in _as_str_list(brief.get("tags"))) if c]
    if not page_tags:
        return []
    if n_cols <= 1:
        return page_tags[:n]
    chunk = max(1, (len(page_tags) + n_cols - 1) // n_cols)
    piece = page_tags[col_i * chunk : (col_i + 1) * chunk]
    if not piece:
        piece = page_tags[-1:]
    return piece[:n]


_LEAD_EMPH = re.compile(r"\*\*(.+?)\*\*|【(.+?)】|《(.+?)》")
# 内容简介 SSOT — 与页标题左对齐、微软雅黑、16 号、行距 1.2
LEAD_FONT = "Microsoft YaHei, sans-serif"
LEAD_SIZE = 16.0
LEAD_LEADING = 16.0 * 1.2  # 1.2× 行距 → 19.2
LEAD_Y = 136.0  # 贴近标题，给下方内容框腾空间
# 简约/yingxiao：底图左侧色条约占 y112–133（x0–186）；总览必须落在色条下方，
# 否则字形上沿压条（「内容总览有遮挡」）。theme chrome.content_y=148 同带。
SIMPLE_LEAD_Y = 152.0
# 预留最多 2 行简介 + 小间距后内容框顶边（再贴紧一点）
LEAD_TO_BODY_GAP = 10.0  # 内容总览末行 → 栏框顶
BODY_TOP_WITH_LEAD = int(LEAD_Y + LEAD_LEADING + LEAD_TO_BODY_GAP)  # ≈165


def _lead_baseline_y() -> float:
    """Absolute baseline for title-under 内容简介 (template-aware)."""
    if TITLE_MARK == "simple_title":
        return SIMPLE_LEAD_Y
    return LEAD_Y


def _title_left_x() -> float:
    """Same left edge as the page title (内容简介 left-aligns with h1)."""
    if TITLE_MARK == "cmext_header":
        return 80.0
    if TITLE_MARK == "cmint_title":
        return 40.0
    if TITLE_MARK == "tech_title":
        return 140.0
    if TITLE_MARK in ("simple_title", "line"):
        return 40.0
    if TITLE_MARK == "cmit_title":
        return 64.0
    if TITLE_MARK == "chevron":
        return 108.0
    return 64.0


def _parse_lead_emphasis(raw: str) -> tuple[str, list[tuple[int, int]]]:
    """Strip ``** **`` / 【】 / 《》 markers; return plain text (no red ranges).

    Emphasis coloring for 内容简介 is disabled — keep plain DIM ink only.
    """
    s = str(raw or "")
    chunks: list[str] = []
    i = 0
    for m in _LEAD_EMPH.finditer(s):
        if m.start() > i:
            chunks.append(s[i : m.start()])
        inner = m.group(1) or m.group(2) or m.group(3) or ""
        chunks.append(inner)
        i = m.end()
    if i < len(s):
        chunks.append(s[i:])
    return "".join(chunks), []


def _lead_line_svg(
    x: float,
    y: float,
    line: str,
    offset: int,
    emph: list[tuple[int, int]],
    *,
    size: float,
    base: str,
    accent: str,
    weight: str = "400",
) -> str:
    """One overview line as adjacent <text> nodes (PPTX-safe)."""
    _ = offset, emph, accent
    if not line:
        return ""
    return (
        f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="start" font-family="{e(LEAD_FONT)}" '
        f'font-size="{size}" font-weight="{weight}" fill="{base}">{e(line)}</text>'
    )


def lead_svg(lead: str, *, maxlen: int | None = None) -> str:
    """Page 内容简介 — 微软雅黑 16pt，与标题左对齐，行距 1.2；全文同色（不标红）。"""
    if not lead:
        return ""
    y = _lead_baseline_y()
    x = _title_left_x()
    width = 1280 - x - 40
    size = LEAD_SIZE
    plain, emph = _parse_lead_emphasis(ensure_end_punct(str(lead)))
    budget = max(12, chars_fit(width, size))
    if maxlen is not None:
        budget = min(budget, max(4, int(maxlen)))
    lines = format_point_lines(plain, budget, max_lines=2, ellipsis=False, rebalance=False)
    if not lines:
        # 0922 C 批几何保险丝：2 行装不下截断加省略号（原 3 行 fallback 第 3 行
        # 压进正文区遮挡，ses 14-05-56 P4 实证——版面只预留 2 行 lead 预算）。
        lines = format_point_lines(plain, budget, max_lines=2, ellipsis=True, rebalance=False)
    if not lines:
        return ""
    lh = LEAD_LEADING
    # 0922 用户定案（cmint 专属）：页面上方内容总述/内容简介黑色加粗；
    # 其他模板保持灰 DIM/400。卡片内简介（_desc_plate）不改——用户口径
    # 「只改页面上方内容总览，其他的不动」。
    _lead_emph = TEMPLATE_ID == "cmint"
    _lead_base = "#000000" if _lead_emph else DIM
    _lead_weight = "700" if _lead_emph else "400"
    parts = []
    off = 0
    rest = plain
    for i, line in enumerate(lines):
        idx = rest.find(line)
        if idx < 0:
            idx = 0
        line_off = off + idx
        parts.append(
            _lead_line_svg(
                x,
                y + i * lh,
                line,
                line_off,
                emph,
                size=size,
                base=_lead_base,
                accent=DIM,
                weight=_lead_weight,
            )
        )
        consumed = idx + len(line)
        off += consumed
        rest = rest[consumed:]
    return "".join(parts)


def title_header(brief: dict) -> tuple[str, bool]:
    """h1 + optional page ``lead`` (总述). Empty lead → title only."""
    lead = str(brief.get("lead") or "").strip()
    hdr = h1(str(brief.get("title") or "")) + (lead_svg(lead) if lead else "")
    return hdr, bool(lead)


def content_top(has_lead: bool, *, with_lead: int | None = None, without: int = 112) -> int:
    """Motif body top y. With 内容简介, use ``BODY_TOP_WITH_LEAD`` (tighter under lead)."""
    if not has_lead:
        return without
    top = BODY_TOP_WITH_LEAD if with_lead is None else int(with_lead)
    if TITLE_MARK == "simple_title":
        # Absolute lead clears yingxiao chrome bar; convert to local y after CONTENT_DY.
        # Reserve up to 2 lead lines + gap (same budget as BODY_TOP_WITH_LEAD).
        visual = _lead_baseline_y() + LEAD_LEADING + LEAD_TO_BODY_GAP
        return max(without, int(visual - CONTENT_DY))
    return top


def lead_body_y(has_lead: bool, *, with_lead: int | None = None, without: int | None = None) -> int:
    """Content band top under title chrome (± lead). Named to avoid clashing with local ``body_top``."""
    base = content_y0() if without is None else without
    return content_top(has_lead, with_lead=with_lead, without=base)


def safe_bottom() -> int:
    """Max local y for content bottom edge so visual y stays ≤ SAFE_BOTTOM_VISUAL after CONTENT_DY."""
    return SAFE_BOTTOM_VISUAL - CONTENT_DY


def fit_h(y: int, desired: int) -> int:
    """Clamp height so y+h does not exceed safe_bottom() (never invent past budget)."""
    return max(0, min(int(desired), safe_bottom() - int(y)))


def fit_avail(avail: float | int, *, ceil: float | None = None) -> float:
    """Non-negative span ≤ avail; optional ceil. Never expand with max(floor, avail) (F-44)."""
    a = max(0.0, float(avail))
    if ceil is not None:
        a = min(a, float(ceil))
    return a


def fit_row_h(
    avail: float | int,
    n: int,
    *,
    gap: float = 0,
    ceil: float | None = None,
) -> float:
    """Equal row height that fits n rows (+ gaps) inside avail — floor never wins over budget."""
    n = max(1, int(n))
    budget = (max(0.0, float(avail)) - float(gap) * (n - 1)) / n
    if budget <= 0:
        return 0.0
    if ceil is not None:
        return min(budget, float(ceil))
    return budget


def band_y(h: int, preferred: int | None = None) -> int:
    """Y for a bottom band of height h, never past safe_bottom()."""
    ideal = safe_bottom() - h
    if preferred is None:
        return ideal
    return min(preferred, ideal)


def h1(title: str, y: int = 56, lead: str = "") -> str:
    """Page title chrome — **one complete line**, shrink font (no wrap, no ``…``)."""
    _ = lead
    raw = str(title or "").strip()

    def _title_text(
        tx: float,
        ty: float,
        size: float,
        fill: str,
        *,
        avail: float | None = None,
        min_size: float = 16.0,
    ) -> str:
        width = avail if avail is not None else max(200.0, 1240.0 - tx)
        lab, sz = fit_complete_one_line(raw, width, size, min_size=min_size)
        if not lab:
            return ""
        return (
            f'<text x="{tx}" y="{ty}" text-anchor="start" font-family="{e(FONT)}" '
            f'font-size="{sz}" font-weight="700" fill="{fill}">{e(lab)}</text>'
        )

    if TITLE_MARK == "cmext_header":
        return _title_text(80, 48, 26, "#FFFFFF", avail=1120, min_size=16)
    if TITLE_MARK == "cmint_title":
        # 内容页标题 26pt 加粗微软雅黑。26×96/72 四舍五入后导出为 26 磅。
        return _title_text(40, 58, 26 * 96 / 72, G2, avail=980, min_size=16)
    if TITLE_MARK == "tech_title":
        # 内容页标题 27pt 加粗微软雅黑。36px 导出为 27 磅。
        return _title_text(140, 66, 36, G2, avail=1080, min_size=16)
    if TITLE_MARK == "simple_title":
        # 内容页标题 28pt 加粗微软雅黑。28×96/72 才导出成 28 磅。标题下不画蓝线。
        return _title_text(40, 58, 28 * 96 / 72, G2, avail=1200, min_size=16)
    if TITLE_MARK == "cmit_title":
        # 内容页标题 28pt 加粗微软雅黑。28×96/72 才导出成 28 磅。
        return _title_text(64, 66, 28 * 96 / 72, G2, avail=1160, min_size=16)
    if TITLE_MARK == "chevron":
        mark_top = y + 8
        mark_h = 44.0
        # 27pt：导出按 px×0.75 换成磅。加粗由 _title_text 的 font-weight 700 写出。
        size = 36.0
        tip_y = mark_top + mark_h / 2
        mark = (
            f'<path d="M40 {mark_top:.0f} L40 {mark_top + mark_h:.0f} '
            f'L92 {tip_y:.0f} Z" fill="{G2}"/>'
        )
        # PowerPoint 顶对齐后，雅黑加粗的墨迹中心约在 SVG 基线上方 0.24em。
        # 基线按这个差值放下，墨迹中心才落在三角中线上。
        baseline = tip_y + size * 0.24
        return mark + _title_text(108, baseline, size, TXT, avail=1120, min_size=16)
    if TITLE_MARK == "line":
        mark = f'<rect x="40" y="{y + 44}" width="80" height="4" fill="{G2}"/>'
        return mark + _title_text(40, y + 28, 26, TXT, avail=1200, min_size=16)
    mark = f'<rect x="40" y="{y + 8}" width="8" height="40" fill="{G2}"/>'
    return mark + _title_text(64, y + 28, 26, TXT, avail=1160, min_size=16)


def foot(n: int) -> str:
    fill = G2 if TEMPLATE_ID in ("cmext", "cmint", "tech", "simple", "cmit") else DIM
    return (
        f'<g id="footer"><text x="1232" y="700" text-anchor="end" '
        f'font-family="{e(FONT)}" font-size="12" fill="{fill}">{n:02d}</text></g>'
    )


def page_svg(header: str, content: str, page_num: int) -> str:
    # 六模板内容底图全不透明（beta 用实色 content.png / LIGHT，勿半透明浅洗，
    # 否则 html2pptx 落白底，肉眼像白页）。
    if TEMPLATE_ID == "beta":
        bg_inner = (
            f'<rect width="1280" height="720" fill="{LIGHT}"/>'
            f'<image href="{e(BG_IMG)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="1"/>'
        )
    elif TEMPLATE_ID in ("cmext", "cmint", "tech", "simple", "cmit"):
        bg_inner = (
            f'<rect width="1280" height="720" fill="#FFFFFF"/>'
            f'<image href="{e(BG_IMG)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="1"/>'
        )
    else:
        bg_inner = (
            f'<rect width="1280" height="720" fill="{LIGHT}"/>'
            f'<image href="{e(BG_IMG)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="0.18"/>'
        )
    body = content
    if CONTENT_DY:
        # Shift motif body down without rewriting every layout's hardcoded y
        body = f'<g transform="translate(0,{CONTENT_DY})">\n{content}\n  </g>'
    return (
        f'<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
        f'viewBox="0 0 1280 720" width="1280" height="720" data-pptx-page-role="content">\n'
        f'  <g id="bg">{bg_inner}</g>\n'
        f'  <g id="header">{header}</g>\n'
        f'  <g id="content">\n{body}\n  </g>\n'
        f'  {foot(page_num)}\n'
        f"</svg>\n"
    )


def _page_chrome(
    insight: str = "",
    *,
    preferred: int = 636,
    ins_h: int = 40,
    top_chevron: int = 136,
    top_other: int = 112,
    has_lead: bool = False,
    top_with_lead: int | None = None,
) -> tuple[int, int, int]:
    """Shared insight-band + body-top preamble (F-46 DRY).

    Returns ``(ins_h, band_top, content_top)``.
    """
    has = bool(str(insight or "").strip())
    ih = int(ins_h) if has else 0
    bt = band_y(ih, preferred) if has else safe_bottom()
    top = top_chevron if TITLE_MARK == "chevron" else top_other
    if has_lead:
        lead_top = BODY_TOP_WITH_LEAD if top_with_lead is None else int(top_with_lead)
        top = max(top, lead_top)
    return ih, bt, top


def paint_role_chip(
    x: float,
    y: float,
    label: str,
    *,
    h: float = 28,
    w: float | None = None,
    style: str = "solid",
) -> tuple[str, float]:
    """Flavor/role badge above table/matrix body (F-60 DRY).

    ``style``: ``solid`` (G1 on BG ink), ``soft`` (G5 fill / G1 ink),
    ``outline`` (LIGHT fill + G2 stroke / G1 ink).
    Returns ``(svg, chip_width)``.
    """
    lab = str(label or "").strip()
    if not lab:
        return "", 0.0
    chip_w = float(w) if w is not None else max(56.0, 12.0 + len(lab) * 14.0)
    cy = text_baseline_vcenter(y, h, 12)
    if style == "outline":
        rect = (
            f'<rect x="{x}" y="{y}" width="{chip_w:.0f}" height="{h:.0f}" rx="6" '
            f'fill="{LIGHT}" stroke="{G2}" stroke-width="1"/>'
        )
        ink = G1
    elif style == "soft":
        rect = (
            f'<rect x="{x}" y="{y}" width="{chip_w:.0f}" height="{h:.0f}" rx="6" fill="{G5}"/>'
        )
        ink = G1
    else:
        rect = (
            f'<rect x="{x}" y="{y}" width="{chip_w:.0f}" height="{h:.0f}" rx="6" fill="{G1}"/>'
        )
        ink = BG
    svg = (
        rect
        + f'<text x="{x + chip_w / 2:.1f}" y="{cy:.1f}" text-anchor="middle" '
        f'font-family="{e(FONT)}" font-size="12" font-weight="700" fill="{ink}">'
        f"{e(lab)}</text>"
    )
    return svg, chip_w


def fit_table_geometry(
    max_table_h: float,
    n_rows: int,
    *,
    head_h: int,
    head_floor: int,
    row_ceil: int = 78,
    min_rows: int = 2,
    head_step: int = 4,
) -> tuple[int, float, int]:
    """Shrink header then row count to fit ``max_table_h`` (shared by table layouts).

    Returns ``(head_h, row_h, n_rows)``.
    """
    n = max(1, int(n_rows))
    hh = int(head_h)
    floor = int(head_floor)
    while hh > floor and hh + 48 * n > max_table_h:
        hh -= head_step
    rh = fit_row_h(max_table_h - hh, n, ceil=row_ceil)
    while n > min_rows and hh + rh * n > max_table_h:
        n -= 1
        rh = fit_row_h(max_table_h - hh, n, ceil=row_ceil)
    return hh, rh, n


def _desc_plate(
    x: float,
    y: float,
    w: float,
    wrapped: list[str],
    *,
    color: str,
    soft: str,
    badge: str = "概要",
    text_size: int = 13,
    badge_h: int = 14,
    gap_bd: int = 6,
    line_h: int | None = None,
    pad: int = 6,
    rx: int = 5,
    max_h: float | None = None,
    fill_h: bool = False,
    tail_gap: float = 4.0,
) -> tuple[str, float]:
    """概要/定位 badge plate. Returns ``(svg, y_after)``; empty svg if no lines."""
    lh = int(line_h) if line_h is not None else (15 if w < 400 else 18)
    badge_block = pad + badge_h + gap_bd + pad
    lines = [str(t) for t in (wrapped or []) if str(t).strip()]
    if not lines and not (fill_h and max_h is not None):
        return "", y
    use = list(lines)
    if max_h is not None:
        max_ln = max(0, int((float(max_h) - badge_block) / max(1, lh)))
        # All-or-nothing: never paint a partial 概要 (looks like mid-sentence cut).
        if len(use) > max_ln:
            return "", y
    desc_h = badge_block + len(use) * lh
    if max_h is not None and desc_h > max_h and not fill_h:
        return "", y
    if fill_h and max_h is not None:
        desc_h = max(float(max_h), desc_h)
    plate_y = y
    badge_lab = clip_label(badge, 4, soft_cut=True)
    # Badge pill: label V-centered via shared helper (F-56 — 概要/行动/定位)
    bx = x + 6
    svg = (
        f'<rect x="{x}" y="{plate_y}" width="{w}" height="{desc_h}" rx="{rx}" fill="{soft}"/>'
        f'<rect x="{bx}" y="{plate_y + pad}" width="36" height="{badge_h}" rx="3" fill="{color}"/>'
        + color_block_text(bx + 18, plate_y + pad, badge_h, badge_lab, size=9, fill=BG)
    )
    if use:
        # 0922 更正（用户口径）：黑粗只落页面上方内容总述（lead_svg），卡片内
        # 简介回灰 MUTED/400（先前误落到此处的 cmint 黑粗已撤）。
        _d_fill = MUTED
        _d_weight = "400"
        # F-86/F-87: lh<MIN_LEADING=20 时直写 <text>——tlines 会把行距钳到 20,
        # 板高却按 lh 算,末行穿出板底(04 概要第三行;F-87 指标对票根默认路径同病,
        # 显式/默认一并覆盖: 预算=绘制行距,处处一致)。先例: 强调落地板直写(L4457)。
        if lh < MIN_LEADING:
            ty0 = plate_y + pad + badge_h + gap_bd + 11
            for i, line in enumerate(use):
                svg += (
                    f'<text x="{bx}" y="{ty0 + i * lh}" text-anchor="start" '
                    f'font-family="{e(FONT)}" font-size="{text_size}" font-weight="{_d_weight}" '
                    f'fill="{_d_fill}">{e(line)}</text>'
                )
        else:
            svg += tlines(
                bx,
                plate_y + pad + badge_h + gap_bd + 11,
                use,
                size=text_size,
                fill=_d_fill,
                weight=_d_weight,
                leading=lh,
                max_lines=len(use),
            )
    return svg, plate_y + desc_h + float(tail_gap)


def split_point_title_body(pt) -> tuple[str, str]:
    """Parse a point as 标题 + 正文. ``标题：说明`` / dict / plain slogan.

    Titles stay bare (no 句号 before 冒号). Body / slogan-only get句末标点.
    Long no-colon prose is promoted to title+body so zebra rows are not hollow.
    """
    if isinstance(pt, dict):
        head = strip_end_punct(str(pt.get("title") or pt.get("label") or pt.get("t") or "").strip())
        body = str(pt.get("text") or pt.get("desc") or pt.get("body") or pt.get("d") or "").strip()
        if head and body:
            return head, ensure_end_punct(body)
        only = head or body
        if head and not body:
            return head, ""  # short title label — no forced punct
        if only:
            return split_point_title_body(only)
        return "", ""
    s = repair_punct_before_colon(str(pt or "").strip())
    parts = re.split(r"[：:]", s, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return strip_end_punct(parts[0].strip()), ensure_end_punct(parts[1].strip())
    # Long slogan-only: lift into title+body without inventing product words
    if len(s) >= 12:
        for sep in ("→", "—", "－", "，", ",", "、", "；", ";"):
            if sep not in s:
                continue
            left, right = s.split(sep, 1)
            left, right = left.strip(), right.strip()
            if 2 <= len(left) <= 14 and len(right) >= 12:
                return strip_end_punct(left), ensure_end_punct(right)
        return "要点", ensure_end_punct(s)
    # Short slogan-only (no colon): title row only — validate should ERROR these
    return (ensure_end_punct(s) if s else ""), ""


def estimate_numbered_point_h(
    head: str,
    body: str,
    w: float,
    *,
    title_size: float = 12,
    body_size: float = 11,
    pad_y: float = 10.0,
    max_title_lines: int = 1,
    max_body_lines: int = 4,
) -> float:
    """Natural zebra height for one 关键要点 (title + body), from wrapped copy."""
    tw = max(40.0, float(w) - 40.0)
    t_budget = max(6, chars_fit(tw, title_size))
    b_budget = max(8, chars_fit(tw, body_size))
    t_lines = format_point_lines(head, t_budget, max_lines=max_title_lines, ellipsis=False)
    if not t_lines:
        t_lines = format_point_lines(head, t_budget, max_lines=1, ellipsis=False) or ["·"]
    n_t = max(1, len(t_lines))
    h = float(pad_y) + n_t * float(title_size) + max(0, n_t - 1) * 4.0
    body = str(body or "").strip()
    if body:
        # Budget up to max_body_lines of filled wraps (single line fills, then break).
        full = wrap(body, b_budget) if body else []
        n_b = min(max_body_lines, max(1, len(full))) if full else 0
        if n_b:
            h += 8.0 + n_b * float(body_size) + max(0, n_b - 1) * 2.0
    return h + 8.0  # bottom pad inside zebra


def pack_numbered_points_by_copy(
    parsed: list[tuple[str, str]],
    avail: float,
    w: float,
    *,
    max_items: int,
    row_min: float,
    max_row: float,
    title_size: float = 12,
    body_size: float = 11,
    min_points: int = 1,
) -> tuple[int, list[float]]:
    """Greedy pack: stop when the next point's natural height no longer fits.

    Returns ``(n, row_heights)``. Does **not** add extra points just because
    leftover wash remains after short copy — caller may optionally top up only
    when remaining height still fits another natural row.
    """
    if not parsed or avail < 18:
        return 0, []
    cap = min(int(max_items), len(parsed))
    heights: list[float] = []
    used = 0.0
    rmin = max(18.0, float(row_min))
    rmax = max(rmin, float(max_row))
    for head, body in parsed[:cap]:
        need = estimate_numbered_point_h(
            head, body, w, title_size=title_size, body_size=body_size
        )
        need = max(rmin, min(rmax, need))
        if heights and used + need > float(avail) + 0.5:
            break
        if not heights and need > float(avail):
            # At least one row: clamp into remaining band.
            heights.append(max(22.0, min(need, float(avail))))
            break
        heights.append(need)
        used += need
    n = len(heights)
    floor = max(1, min(int(min_points), cap)) if parsed else 0
    # If we packed fewer than floor only because estimates were huge, keep what fits.
    if n < floor and n > 0:
        return n, heights
    return n, heights


def resolve_overview_and_point_budget(
    desc: str,
    pts: list[str],
    *,
    stack_avail: float,
    desc_budget: int,
    desc_cap: int,
    desc_lh: float = 15.0,
    plate_chrome: float = 40.0,
    row_min: float = 44.0,
    max_points: int = 6,
    min_points: int = 2,
    overview_lines: int = 2,
    point_width: float | None = None,
) -> tuple[list[str], int, list[str]]:
    """Shared fill rule after compact 关键要点: prefer 总述, then pack more points.

    - No authored desc + ≥3 points → promote first point prose to overview.
    - Complete desc first via ``pack_desc_then_points``; if omitted, truncate
      (ellipsis) so the overview plate still paints.
    - Point count follows **copy height** (``pack_numbered_points_by_copy``):
      when 3 long points already fill the band, do not force 4–6.

    Returns ``(wrapped_overview_lines, n_pts, pts_for_rows)``.
    """
    pts_out = [str(p).strip() for p in (pts or []) if str(p).strip()]
    desc = ensure_end_punct(str(desc or "").strip())
    if not desc and len(pts_out) >= 3:
        head, body = split_point_title_body(pts_out[0])
        prose = (body or head or "").strip()
        if len(prose) >= 10:
            desc = ensure_end_punct(prose)
            pts_out = pts_out[1:]
    fill_cap = min(len(pts_out), max(0, int(max_points)))
    floor = min(int(min_points), fill_cap) if pts_out else 0
    pw = float(point_width) if point_width is not None else 320.0
    title_size = 12.0
    body_size = 11.0  # 0921 口径：正文 11–12 号（下限提到 11，窄栏不再回落 10）
    max_row = 60.0 if pw >= 360 else (56.0 if pw >= 280 else 52.0)

    def _n_from_remain(remain: float) -> int:
        if not pts_out or remain < float(row_min):
            return 0
        parsed = [split_point_title_body(p) for p in pts_out[:fill_cap]]
        parsed = [(h, b) for h, b in parsed if h]
        # Leave room for the「关键要点 · N」header inside the numbered block.
        band = max(0.0, float(remain) - 16.0)
        n, _hs = pack_numbered_points_by_copy(
            parsed,
            band,
            pw,
            max_items=fill_cap,
            row_min=float(row_min),
            max_row=max_row,
            title_size=title_size,
            body_size=body_size,
            min_points=1,
        )
        return max(floor, n) if n else 0

    wrapped: list[str] = []
    n_pts = 0
    if desc and desc_cap > 0:
        # First try complete desc + as many points as row_min math allows, then
        # tighten n_pts with copy-aware packing on the leftover after plate.
        _wrapped, _n_loose = pack_desc_then_points(
            desc,
            fill_cap,
            desc_budget=desc_budget,
            desc_cap=desc_cap,
            stack_avail=max(0.0, float(stack_avail)),
            desc_lh=float(desc_lh),
            plate_chrome=float(plate_chrome),
            row_min=float(row_min),
            min_points=floor,
        )
        wrapped = _wrapped
        if not wrapped:
            wrap_n = max(1, min(int(overview_lines), int(desc_cap)))
            wrapped = format_point_lines(desc, desc_budget, max_lines=wrap_n, ellipsis=True) or []
        if wrapped:
            plate_est = float(plate_chrome) + len(wrapped) * float(desc_lh) + 8.0
            remain = max(0.0, float(stack_avail) - plate_est)
            n_pts = _n_from_remain(remain)
            if not n_pts and floor and remain >= float(row_min):
                n_pts = min(floor, fill_cap)
        else:
            n_pts = _n_from_remain(float(stack_avail))
    elif pts_out:
        n_pts = _n_from_remain(max(0.0, float(stack_avail)))
    return wrapped, max(0, int(n_pts)), pts_out


# SSOT: 关键要点 zebra row geometry (title + body lines). All layouts share these.
# Floor keeps 正文 readable (title + multi-line body when copy needs it); soft floor
# eats blank when ideal×N 装不下; cap stops hollow overstretch.
# Body wraps fill each line to budget then break — never force short 2-line reflow.
KP_BODY_FLOOR = 66.0
KP_SOFT_FLOOR = 50.0
KP_ROW_CAP = 84.0
KP_ROW_IDEAL = 72.0
KP_MAX_BODY_LINES = 4

# --- 要点门禁 SSOT：变体族 → 保守卡宽 + 行预算（strategy.md「阈值动态派生」）---
# 供 save 预检 / validate / 软上限（postprocess._point_format_errors 等）取数；
# 渲染器本身用真实 w，不查此表。save 时刻精确卡宽未知（受同页配图/图标列/行带影响），
# 取族内最窄典型值——宁紧勿松：按此过门的点，任何渲染模式下都完整显示。
_KP_WIDE_CARD_W = 560.0    # 二栏族宽卡
_KP_NARROW_CARD_W = 287.0  # 三栏/四栏/带侧图收窄/未识别族（宁紧勿松）
_KP_COL_CONTENT_W = 245.0  # 栏式模式单栏内容宽（tw−36）
_KP_COL_LINE_BUDGET = 3    # 栏式 max_ln=3（th≥72；更紧的 2/1 由渲染保险丝兜底）
_KP_SOFT_CAP_WIDE = 120    # 斑马行宽卡 point 软上限 WARN（用户定稿）
_KP_SOFT_CAP_NARROW = 80
_KP_SOFT_CAP_COL = 84
# 超窄变体（0920 实测）：真实列宽远小于族宽，精确名优先于族判定。
_KP_DUAL_PHONE_TW = 124.0  # 双竖屏右解读栏单列宽（tw≈124，b_budget=tw−36）
_KP_DENSE_STAGE_W = 151.0  # 时序密阶段单阶段卡 KP 行带宽（zebra 内容 w−40）
_KP_VERTICAL_W = 272.0     # 时序竖向单阶段行带宽（zebra 内容 w−40）


def point_line_budget(variant: str, n_points: int | None = None) -> tuple[int, int, int]:
    """(每行字数, 行预算, point 软上限) —— 门禁侧容量口径，与渲染同一 ``chars_fit``。

    行预算按渲染模式：斑马行卡 4 行/点；栏式模式（``use_cols``：整卡 w≥640 且
    zebra 装不下全部点——料富收形 4 点常落此态）3 行/点 × 窄栏宽。门禁判不出
    行带，故整卡可能 w≥640 且点数 <6 时一律按栏式收（宁紧勿松）。
    """
    v = str(variant or "")
    # 超窄变体（0920 实测）：名称全目录唯一（双竖屏/密阶段/竖向各仅一变体），
    # 子串精确匹配优先；行预算取渲染实测（双竖屏 th≥72 → 3 行；窄阶段行高 48-66 → 1 行）。
    if "双竖屏" in v:
        return (max(8, chars_fit(_KP_DUAL_PHONE_TW - 36.0, 11)), 3, 24)
    if "密阶段" in v:
        return (max(8, chars_fit(_KP_DENSE_STAGE_W - 40.0, 11)), 1, 10)
    if "竖向" in v:
        return (max(8, chars_fit(_KP_VERTICAL_W - 40.0, 11)), 1, 21)
    side_img = "左文右图" in v or "左图右文" in v
    has_col_prefix = re.search(r"[一二三四五六]栏", v) is not None
    # 无栏前缀（陈述/通栏等）或「一栏/通栏」→ 整卡可能 w≥640 走栏式；侧图族内容栏窄，走窄 zebra
    fullwidth = not side_img and (("通栏" in v) or ("一栏" in v) or not has_col_prefix)
    if fullwidth and n_points is not None and n_points < 6:
        return max(8, chars_fit(_KP_COL_CONTENT_W, 11)), _KP_COL_LINE_BUDGET, _KP_SOFT_CAP_COL
    if not side_img and (v.startswith("一栏") or v.startswith("二栏")):
        return (
            max(8, chars_fit(_KP_WIDE_CARD_W - 40.0, 11)),
            KP_MAX_BODY_LINES,
            _KP_SOFT_CAP_WIDE,
        )
    return (
        max(8, chars_fit(_KP_NARROW_CARD_W - 40.0, 11)),
        KP_MAX_BODY_LINES,
        _KP_SOFT_CAP_NARROW,
    )


def resolve_kp_equal_rows(
    n_packed: int,
    n_ask: int,
    n_fuel: int,
    band: float,
    *,
    body_floor: float = KP_BODY_FLOOR,
    row_cap: float = KP_ROW_CAP,
    row_ideal: float = KP_ROW_IDEAL,
    soft_floor: float = KP_SOFT_FLOOR,
) -> tuple[int, list[float]]:
    """Pick point count + **equal** row heights — fill band, prefer more points.

    Leave-blank policy (SSOT):
    1. Prefer largest N with ``ideal <= band/N <= cap``
    2. Else largest N with ``soft_floor <= band/N <= cap`` (denser, still readable)
    3. Else clamp to cap / floor
    """
    n_max = max(1, min(int(n_ask), int(n_fuel)))
    if band < 18:
        n = max(1, min(int(n_packed), n_max))
        return n, [max(18.0, band / n)] * n
    floor = float(body_floor)
    soft = min(float(soft_floor), floor)
    cap = float(row_cap)
    ideal = float(row_ideal)

    def _best_in(lo: float, hi: float) -> int | None:
        found: int | None = None
        for n in range(n_max, 0, -1):
            eq = band / n
            if lo - 0.5 <= eq <= hi + 0.5:
                found = n
                break
        return found

    if band + 0.5 < soft:
        n = min(n_max, max(1, int(band // max(soft, 1.0)))) if band >= soft - 0.5 else 1
        return n, [min(cap, max(soft, band / max(1, n)))] * n

    best = _best_in(ideal, cap)
    if best is None:
        best = _best_in(soft, cap)
    if best is not None:
        return best, [band / best] * best

    n = max(1, min(n_max, max(int(n_packed) if n_packed > 0 else 1, int(band // ideal))))
    while n < n_max and band / (n + 1) >= soft - 0.5:
        n += 1
    while n > 1 and band / n < soft - 0.5:
        n -= 1
    eq = min(cap, max(soft, band / n))
    if band / n <= cap + 0.5:
        eq = band / n
        if eq < soft:
            eq = soft
    return n, [eq] * n


def _numbered_rows(
    x: float,
    y: float,
    w: float,
    rows_bot: float,
    points: list,
    *,
    color: str,
    wash: str | None = None,
    max_items: int = 4,
    font_size: int = 12,
    circle_r: float = 8,
    header_dy: float = 16,
    row_min: float | None = None,
    hard_bottom: float | None = None,
    text_fill: str | None = None,
    num_fill: str | None = None,
    title_fill: str | None = None,
    vcenter: bool = False,
    hcenter: bool = False,
    fill_slack: bool = True,
    slack_max_row: float | None = KP_ROW_CAP,
) -> tuple[str, int]:
    """关键要点 header + zebra rows: bold title + body copy (not one-line slogans).

    Point count is **copy-aware** first, then ``fill_slack`` (default on) equal-fills
    the leftover band via ``resolve_kp_equal_rows`` — same leave-blank policy for
    every layout that paints 关键要点.
    """
    parsed = [split_point_title_body(p) for p in (points or [])]
    parsed = [(h, b) for h, b in parsed if h]
    if not parsed or y + 18 >= rows_bot:
        return "", 0
    n_ask = min(int(max_items), len(parsed))
    # Use the full stack to rows_bot — a large dead pad left hollow wash under KP.
    avail = max(0.0, rows_bot - y)
    has_body = any(b for _, b in parsed[:n_ask])
    rmin = float(row_min) if row_min is not None else (18.0 if w < 400 else 22.0)
    if has_body:
        # Title+body stack: align with KP_BODY_FLOOR.
        rmin = max(rmin, KP_BODY_FLOOR if w >= 280 else max(40.0, KP_BODY_FLOOR - 6.0))
    title_size = 12
    body_size = 11  # 0921 口径：正文 11–12 号
    max_row = KP_ROW_CAP if w >= 280 else min(KP_ROW_CAP, 64.0)
    if has_body:
        n_b, row_heights = pack_numbered_points_by_copy(
            parsed,
            avail - float(header_dy),
            w,
            max_items=n_ask,
            row_min=rmin,
            max_row=max_row,
            title_size=float(title_size),
            body_size=float(body_size),
            min_points=1,
        )
    else:
        n_fit = max(1, min(n_ask, int(avail / rmin))) if avail >= rmin else 0
        if n_fit <= 0 and avail >= 22:
            n_fit = 1
            rmin = max(22.0, avail)
        if n_fit <= 0:
            return "", 0
        n_b = n_fit
        row_heights = [rmin] * n_b
    if n_b <= 0:
        return "", 0
    # Unified leave-blank: equal-fill band (keep title+body floor; cap overstretch).
    if fill_slack and row_heights and not (w >= 640 and n_b < min(int(max_items), len(parsed)) and avail >= 32):
        band = max(0.0, float(avail) - float(header_dy))
        cap = float(slack_max_row) if slack_max_row is not None else KP_ROW_CAP
        body_floor = float(rmin) if has_body else min(float(rmin), 40.0)
        n_b, row_heights = resolve_kp_equal_rows(
            n_b,
            n_ask,
            len(parsed),
            band,
            body_floor=body_floor,
            row_cap=cap,
        )
        # Equal-fill replaces vcenter — stacking to rows_bot is the leave-blank policy.
        vcenter = False
    use_cols = w >= 640 and n_b < min(int(max_items), len(parsed)) and avail >= 32
    if use_cols:
        n_b = min(int(max_items), len(parsed))
        row_heights = []
    wash = wash if wash is not None else _hex_to_rgba(color, 0.05)
    ink_body = MUTED if text_fill is None else text_fill
    ink_num = color if num_fill is None else num_fill
    ink_title = TXT if title_fill is None else title_fill
    y0 = y
    if use_cols:
        block_h = header_dy + fit_avail(rows_bot - y - header_dy)
    else:
        block_h = header_dy + sum(row_heights[:n_b])
    if vcenter:
        y = y0 + max(0.0, (rows_bot - y0 - block_h) / 2.0)
    hx = x + w / 2.0
    header_x = hx if hcenter else x + 4
    header_anchor = ' text-anchor="middle"' if hcenter else ""
    line_x1 = x + (w * 0.12 if hcenter else 76)
    line_x2 = x + w - (w * 0.12 if hcenter else 2)
    parts = [
        f'<text x="{header_x:.1f}" y="{y + 10}" font-family="{e(FONT)}" font-size="10" '
        f'font-weight="700" fill="{color}"{header_anchor}>关键要点 · {n_b}</text>'
        f'<line x1="{line_x1:.1f}" y1="{y + 6}" x2="{line_x2:.1f}" y2="{y + 6}" '
        f'stroke="{color}" stroke-width="1" opacity="0.22"/>'
    ]
    yy = y + header_dy
    if use_cols:
        gap = 8.0
        tw = (w - gap * (n_b - 1)) / max(1, n_b)
        th = fit_avail(rows_bot - yy)
        t_size = 12
        b_size = 11
        t_budget = max(5, chars_fit(tw - 36, t_size))
        b_budget = max(8, chars_fit(tw - 36, b_size))
        drawn = 0
        for j, (head, body) in enumerate(parsed[:n_b]):
            tx0 = x + j * (tw + gap)
            parts.append(
                f'<rect x="{tx0:.1f}" y="{yy:.1f}" width="{tw:.1f}" height="{th:.1f}" '
                f'rx="4" fill="{wash if j % 2 == 0 else "none"}"/>'
            )
            t_lab_lines = format_point_lines(
                head, t_budget, max_lines=1, ellipsis=False, rebalance=False
            )
            if not t_lab_lines:
                continue
            t_lab = t_lab_lines[0]
            b_lines = []
            if body and th >= (t_size + 8 + b_size + 10):
                max_ln = 3 if th >= 72 else (2 if th >= 52 else 1)
                b_lines = format_point_lines(
                    body,
                    b_budget,
                    max_lines=max_ln,
                    ellipsis=False,
                    rebalance=False,
                    require_complete=False,
                )
            if b_lines:
                sizes = [float(t_size)] + [float(b_size)] * len(b_lines)
                leads = [float(t_size + 8)] + [float(b_size + 2)] * (len(b_lines) - 1)
                bases = vcenter_stack_baselines(yy, th, sizes, leadings=leads)
                title_base = bases[0]
                body_bases = bases[1:]
                while body_bases and body_bases[-1] > yy + th - 2:
                    body_bases.pop()
                b_lines = b_lines[: len(body_bases)]
                if not b_lines:
                    title_base = text_baseline_vcenter(yy, th, t_size)
                    body_bases = []
            else:
                title_base = text_baseline_vcenter(yy, th, t_size)
                body_bases = []
            num_optic = text_optic_vcenter(yy, th, 10)
            num_base = text_baseline_vcenter(yy, th, 10)
            parts.append(
                f'<circle cx="{tx0 + 14:.1f}" cy="{num_optic:.1f}" r="{circle_r}" fill="{color}" opacity="0.14"/>'
                f'<text x="{tx0 + 14:.1f}" y="{num_base:.1f}" text-anchor="middle" '
                f'font-family="{e(FONT)}" font-size="10" font-weight="700" fill="{ink_num}">{j + 1}</text>'
            )
            parts.append(
                f'<text x="{tx0 + 28:.1f}" y="{title_base:.1f}" font-family="{e(FONT)}" '
                f'font-size="{t_size}" font-weight="700" fill="{ink_title}">{e(t_lab)}</text>'
            )
            for li, line in enumerate(b_lines):
                by = body_bases[li]
                if by > yy + th - 2:
                    break
                parts.append(
                    f'<text x="{tx0 + 28:.1f}" y="{by:.1f}" font-family="{e(FONT)}" '
                    f'font-size="{b_size}" fill="{ink_body}">{e(line)}</text>'
                )
            drawn += 1
        return "".join(parts), drawn
    # Equalized content rows (fill_slack) or natural pack heights.
    # Nearly full zebra width so 正文 fills each line before wrapping.
    title_budget = max(6, chars_fit(w - 40, title_size))
    body_budget = max(10, chars_fit(w - 40, body_size))
    cx = x + 14
    tx = x + 28
    drawn = 0
    ry = yy
    for j, (head, body) in enumerate(parsed[:n_b]):
        rh = row_heights[j] if j < len(row_heights) else rmin
        if hard_bottom is not None and ry + 12 > hard_bottom:
            break
        if ry + rh > rows_bot + 0.5:
            rh = fit_avail(rows_bot - ry)
            if rh < 22:
                break
        if j % 2 == 0:
            parts.append(
                f'<rect x="{x}" y="{ry:.1f}" width="{w}" height="{rh:.1f}" '
                f'rx="3" fill="{wash}"/>'
            )
        # Title: prefer one short line. Body: as many filled wraps as height allows.
        title_lines = format_point_lines(
            head, title_budget, max_lines=1, ellipsis=False, rebalance=False
        )
        if not title_lines:
            title_lines = format_point_lines(
                head, title_budget, max_lines=2, ellipsis=False, rebalance=False
            )
        if not title_lines:
            ry += rh
            continue
        title_lab = title_lines[0]
        n_t = len(title_lines)
        title_block = n_t * float(title_size) + max(0, n_t - 1) * 4.0 + 8.0
        remain_h = max(0.0, float(rh) - title_block - 10.0)
        n_body = 0
        if body and remain_h >= float(body_size):
            n_body = max(1, min(KP_MAX_BODY_LINES, int(remain_h / max(1.0, body_size + 2))))
            if rh + 0.5 >= KP_BODY_FLOOR:
                n_body = max(n_body, 2)
                n_body = min(KP_MAX_BODY_LINES, n_body)
        b_lines: list[str] = []
        if body and n_body:
            # Fill each line to budget then wrap; show what fits (no forced short reflow).
            b_lines = format_point_lines(
                body,
                body_budget,
                max_lines=n_body,
                ellipsis=False,
                rebalance=False,
                require_complete=False,
            )
        if body and b_lines:
            sizes = [float(title_size)] * len(title_lines) + [float(body_size)] * len(b_lines)
            leads = [float(title_size + 4)] * (len(title_lines) - 1) + [float(title_size + 8)] + [
                float(body_size + 2)
            ] * (len(b_lines) - 1)
            bases = vcenter_stack_baselines(ry, rh, sizes, leadings=leads)
            title_bases = bases[: len(title_lines)]
            body_bases = bases[len(title_lines) :]
            while body_bases and body_bases[-1] > ry + rh - 2:
                body_bases.pop()
            b_lines = b_lines[: len(body_bases)]
            if not b_lines:
                title_bases = [text_baseline_vcenter(ry, rh, title_size)]
                title_lines = [title_lab]
            num_optic = text_optic_vcenter(ry, rh, 10)
            num_base = text_baseline_vcenter(ry, rh, 10)
            parts.append(
                f'<circle cx="{cx:.1f}" cy="{num_optic:.1f}" r="{circle_r}" fill="{color}" opacity="0.14"/>'
                f'<text x="{cx:.1f}" y="{num_base:.1f}" text-anchor="middle" '
                f'font-family="{e(FONT)}" font-size="10" font-weight="700" fill="{ink_num}">{j + 1}</text>'
            )
            for ti, tline in enumerate(title_lines):
                parts.append(
                    f'<text x="{tx:.1f}" y="{title_bases[ti]:.1f}" font-family="{e(FONT)}" '
                    f'font-size="{title_size}" font-weight="700" fill="{ink_title}">{e(tline)}</text>'
                )
            for li, line in enumerate(b_lines):
                by = body_bases[li]
                parts.append(
                    f'<text x="{tx:.1f}" y="{by:.1f}" font-family="{e(FONT)}" '
                    f'font-size="{body_size}" fill="{ink_body}">{e(line)}</text>'
                )
        else:
            num_optic = text_optic_vcenter(ry, rh, 10)
            num_base = text_baseline_vcenter(ry, rh, 10)
            parts.append(
                f'<circle cx="{cx:.1f}" cy="{num_optic:.1f}" r="{circle_r}" fill="{color}" opacity="0.14"/>'
                f'<text x="{cx:.1f}" y="{num_base:.1f}" text-anchor="middle" '
                f'font-family="{e(FONT)}" font-size="10" font-weight="700" fill="{ink_num}">{j + 1}</text>'
            )
            parts.append(
                f'<text x="{tx:.1f}" y="{text_baseline_vcenter(ry, rh, title_size):.1f}" '
                f'font-family="{e(FONT)}" font-size="{title_size}" font-weight="700" '
                f'fill="{ink_title}">{e(title_lab)}</text>'
            )
        drawn += 1
        ry += rh
    return "".join(parts), drawn


def paint_layered_card(
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    color: str,
    soft: str,
    title: str,
    desc: str = "",
    points: list[str] | None = None,
    tags: list[str] | None = None,
    badge: str = "概要",
    idx: str = "01",
    icon_name: str | None = None,
    max_points: int = 6,
    header_h: float = 56,
    foot_bar: bool = True,
    foot_bar_h: float = 4,
    after_rows: str = "",
    meter_reserve: float = 0,
    title_size: float | None = None,
    icon_r: float | None = None,
    right_reserve: float = 48,
    idx_size: float = 11,
    pill_w: float = 34,
    pill_h: float = 20,
    idx_right_pad: float = 10,
    body_inset: float = 10,
    plate_pad: float = 16,
    rows_pad: float = 14,
    chip_h: float = 22,
    chip_cw_lo: float = 64,
    chip_cw_hi: float = 120,
    chip_gap: float = 6,
    empty_msg: str = "补全 desc / points[]",
    row_font: int | None = None,
    row_min: float | None = None,
    circle_r: float | None = None,
    header_dy: float | None = None,
    before_plate: str = "",
    before_plate_h: float = 0,
    max_desc_lines: int | None = None,
    content_x: float | None = None,
    content_w: float | None = None,
    side_plate: str = "",
    foot_plate: str = "",
    foot_plate_h: float = 0,
    card_stroke: bool = True,
    body_pad_top: float = 0,
    fill_slack: bool = True,
    slack_max_row: float | None = KP_ROW_CAP,
) -> str:
    """F-28/F-29 card chrome: color header + badge/desc + numbered 关键要点 + chips.

    Geometry is clamped inside ``(x,y,w,h)`` — no overflow past card bottom.
    Prefer this over hand-rolled card stacks so density/V-center/chips stay one edit.

    ``content_x`` / ``content_w`` shrink the text stack (for side media).
    ``side_plate`` is painted after the body wash and does not consume vertical budget.
    ``foot_plate`` / ``foot_plate_h`` reserve a bottom media band (上文下图).
    """
    pts = [str(p).strip() for p in (points or []) if str(p).strip()]
    tags = [str(t).strip() for t in (tags or []) if str(t).strip()]
    wash = _hex_to_rgba(color, 0.05)
    t_size = 14 if title_size is None else float(title_size)
    i_r = (13 if w < 400 else 14) if icon_r is None else float(icon_r)
    # 0922 栏标题自适应拉高：超宽不再整条丢弃（原 max_lines=1 + require_complete
    # 超宽返回空 → 「conftest.yml 环境配置」类长标题整条消失）。wrap 到实际行数，
    # 色带 header 按行数增高、要点区弹性让位（用户口径：下方空间富余、禁省略号、
    # 禁丢字）；多行时走 centered_lines 整块居中（图标仅单行卡保留）。
    # 0922-2 换行判定预算与单行渲染预算同源（右保留+徽章+图标同扣）：此前预算
    # 偏紧，「模型与Skill未纳管」明明一行放得下却被判两行（用户点名）。
    _right_tot = float(right_reserve) + (36.0 if badge else 0.0)
    _strip = float(w) - _right_tot
    _title_w = max(40.0, _strip - (36.0 if icon_name else 8.0))
    _t_bud = max(4, chars_fit(_title_w, t_size))
    _title_raw = str(title or "").strip()
    _t_lines = wrap(_title_raw, _t_bud) if _title_raw else []
    if len(_t_lines) > 1:
        header_h = float(header_h) + (len(_t_lines) - 1) * (t_size + 4)
    title_lab = _t_lines[0] if _t_lines else ""
    chip_reserve = (chip_h + 8) if tags else 6
    foot_reserve = max(0.0, float(foot_plate_h)) if foot_plate else 0.0
    panel_bot = y + h - max(6.0, foot_bar_h + 2) - foot_reserve
    chip_y = panel_bot - chip_reserve + 2
    rows_bot = panel_bot - chip_reserve - float(meter_reserve)
    body_top = y + header_h + 8
    panel_h = fit_avail(panel_bot - body_top)
    cx = float(x if content_x is None else content_x)
    cw = float(w if content_w is None else content_w)
    # Guard: never paint past card
    if body_top + 40 > y + h:
        return (
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>'
            f'<rect x="{x}" y="{y}" width="{w}" height="{min(header_h, h)}" fill="{color}"/>'
        )
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>',
        # Photo bands / explicit opt-out: no MED outline (reads as gray image frame)
        (
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="none" stroke="{MED}" stroke-width="1"/>'
            if card_stroke and not before_plate and not side_plate
            else ""
        ),
        f'<rect x="{x}" y="{y}" width="{w}" height="{header_h}" fill="{color}"/>',
    ]
    # 0922 用户定案：色带标题/序号/徽章一律白字（BG），不做亮度换色。
    if len(_t_lines) > 1:
        # 多行标题：整块居中（与 centered_lines 同源 wrap/预算，行数一致不落空）
        parts.append(
            centered_lines(
                x + _strip / 2.0,
                0.0,
                _title_raw,
                width=_title_w,
                size=t_size,
                fill=BG,
                max_lines=len(_t_lines),
                block_y=y,
                block_h=header_h,
            )
        )
    else:
        parts.append(
            color_block_icon_label(
                x,
                y,
                w,
                header_h,
                title_lab,
                icon_name=icon_name,
                fill=BG,
                size=t_size,
                right_reserve=right_reserve + (36 if badge else 0),
                icon_r=i_r,
            )
        )
    parts.append(
        header_idx_pill(
            x, y, w, header_h, idx, size=idx_size, pill_w=pill_w, pill_h=pill_h, right_pad=idx_right_pad
        )
    )
    if badge:
        # Full text node for chrome lock (`>配图</text>`). Sit left of idx pill —
        # never under the title (44px headers used to overlap).
        lab = clip_label(badge, 4, soft_cut=True)
        bx = x + w - float(idx_right_pad) - float(pill_w) - 22.0
        by = text_baseline_vcenter(y, header_h, 10)
        parts.append(
            f'<text x="{bx:.1f}" y="{by:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="10" font-weight="700" fill="{BG}" opacity="0.90">{e(lab)}</text>'
        )
    if side_plate:
        # Text-column wash only — full-card LIGHT used to cover the left photo
        yy = body_top + 8
        wash_h = fit_avail(panel_bot - body_top)
        if wash_h > 8:
            parts.append(
                f'<rect x="{cx}" y="{body_top}" width="{cw}" height="{wash_h}" fill="{LIGHT}"/>'
            )
        parts.append(side_plate)
    elif before_plate:
        parts.append(before_plate)
        yy = body_top + max(0.0, float(before_plate_h))
        wash_y = yy
        wash_h = fit_avail(panel_bot - wash_y)
        if wash_h > 8:
            parts.append(
                f'<rect x="{x + body_inset}" y="{wash_y}" width="{w - 2 * body_inset}" '
                f'height="{wash_h}" fill="{LIGHT}"/>'
            )
    else:
        yy = body_top + 8
        parts.append(
            f'<rect x="{x + body_inset}" y="{body_top}" width="{w - 2 * body_inset}" '
            f'height="{panel_h}" fill="{LIGHT}"/>'
        )
    yy += max(0.0, float(body_pad_top))
    desc = ensure_end_punct(str(desc or "").strip())
    desc_size = 12 if cw < 280 else (12 if w < 400 else 13)
    # F-85: 折行预算跟随实际板内边距(2*plate_pad+文本内缩12);写死 44 在 plate_pad>16
    # (对比/强调类 28)时折行过宽,末行穿出概要板右缘
    _c_plate_est = plate_pad if content_x is None else max(6.0, min(plate_pad, 10.0))
    desc_budget = max(6, chars_fit(cw - 2 * _c_plate_est - 12, desc_size))
    if max_desc_lines is None:
        if h < 150:
            desc_cap = 0
        elif h < 200:
            desc_cap = 2
        elif h < 320:
            desc_cap = 3
        else:
            desc_cap = 4
    else:
        desc_cap = max(0, int(max_desc_lines))
    has_tb = any(split_point_title_body(p)[1] for p in (pts or []))
    row_min_est = 42 if has_tb else (18 if (cw < 280 or w < 400 or h < 160) else 20)
    desc_lh = 15 if cw < 400 else 18
    plate_chrome = 6 + 14 + 6 + 6  # pad + badge + gap + pad (matches _desc_plate)
    stack_avail = max(0.0, rows_bot - yy)
    wrapped, n_pts_budget, pts = resolve_overview_and_point_budget(
        desc,
        pts,
        stack_avail=stack_avail,
        desc_budget=desc_budget,
        desc_cap=desc_cap,
        desc_lh=desc_lh,
        plate_chrome=plate_chrome,
        row_min=row_min_est,
        max_points=max_points,
        min_points=1 if pts else 0,
        overview_lines=max(2, desc_cap) if desc_cap >= 2 else max(1, desc_cap),
        point_width=cw - 2 * (rows_pad if content_x is None else max(6.0, min(rows_pad, 10.0))),
    )
    had_plate = False
    c_plate = plate_pad if content_x is None else max(6.0, min(plate_pad, 10.0))
    c_rows = rows_pad if content_x is None else max(6.0, min(rows_pad, 10.0))
    rows_w = cw - 2 * c_rows

    def _refit_pts(remain: float) -> int:
        if not pts or remain < 22:
            return 0
        parsed = [split_point_title_body(p) for p in pts]
        parsed = [(h, b) for h, b in parsed if h]
        n, _hs = pack_numbered_points_by_copy(
            parsed,
            max(0.0, remain - 16.0),
            rows_w,
            max_items=min(len(pts), int(max_points)),
            row_min=float(row_min_est),
            max_row=60.0 if rows_w >= 360 else (56.0 if rows_w >= 280 else 52.0),
            title_size=12.0,
            body_size=11.0,
            min_points=1,
        )
        return n

    if wrapped and yy + 40 < rows_bot:
        # Reserve ≥2 KP rows so 概要板 cannot starve the zebra stack.
        reserve_pts = (16 + KP_SOFT_FLOOR * 2) if n_pts_budget > 0 else 0
        plate, yy = _desc_plate(
            cx + c_plate,
            yy,
            cw - 2 * c_plate,
            wrapped,
            color=color,
            soft=soft,
            badge=badge,
            text_size=desc_size,
            max_h=max(36, rows_bot - yy - max(96.0, reserve_pts)),
        )
        if plate:
            parts.append(plate)
            had_plate = True
            n_pts_budget = _refit_pts(rows_bot - yy)
    elif pts:
        n_pts_budget = _refit_pts(rows_bot - yy)
    r_font = (11 if (cw < 280 or w < 400) else 12) if row_font is None else int(row_font)
    r_min = (18 if (cw < 280 or w < 400 or h < 160) else 22) if row_min is None else float(row_min)
    if has_tb:
        r_min = max(r_min, row_min_est)
    row_kwargs = dict(
        color=color,
        wash=wash,
        # Pass full authored ceiling so fill_slack can add points into leftover wash
        # (not only stretch the few that content-pack selected).
        max_items=min(len(pts), int(max_points)) if fill_slack else max(0, int(n_pts_budget)),
        font_size=r_font,
        row_min=r_min,
        hard_bottom=y + h,
        fill_slack=bool(fill_slack),
    )
    if slack_max_row is not None:
        row_kwargs["slack_max_row"] = float(slack_max_row)
    if circle_r is not None:
        row_kwargs["circle_r"] = float(circle_r)
    if header_dy is not None:
        row_kwargs["header_dy"] = float(header_dy)
    row_svg, n_drawn = _numbered_rows(
        cx + c_rows,
        yy,
        cw - 2 * c_rows,
        rows_bot,
        pts,
        **row_kwargs,
    )
    if row_svg:
        parts.append(row_svg)
    elif not had_plate and not before_plate and not foot_plate:
        parts.append(empty_card_stub(cx + cw / 2, body_top + panel_h / 2, empty_msg))
    if after_rows:
        parts.append(after_rows)
    if tags and chip_y + chip_h <= y + h + 2:
        parts.append(
            paint_chip_row(
                cx,
                chip_y,
                cw,
                tags,
                color=color,
                soft=soft,
                h=chip_h,
                max_n=min(4, len(tags)),
                cw_lo=min(chip_cw_lo, max(48.0, cw * 0.28)),
                cw_hi=min(chip_cw_hi, max(72.0, cw * 0.42)),
                gap=chip_gap,
                pad=c_rows,
            )
        )
    if foot_plate:
        parts.append(foot_plate)
    if foot_bar:
        parts.append(
            f'<rect x="{x}" y="{y + h - foot_bar_h}" width="{w}" height="{foot_bar_h}" fill="{color}"/>'
        )
    return "\n".join(parts)


def _index_rail_poster(
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    color: str,
    soft: str,
    title: str,
    desc: str = "",
    points: list[str] | None = None,
    tags: list[str] | None = None,
    idx: str = "01",
    icon_name: str | None = None,
    badge: str = "概要",
    max_points: int = 6,
) -> str:
    """Tall left index rail + body stack — 三栏页-1 silhouette (not F-28 color header).

    Body order: **总览** (desc plate) → compact 关键要点 (title+body) filling leftover
    height — do not leave a hollow band under a short 4-point stack.
    """
    from svg_icons import icon_centered

    pts = [str(p).strip() for p in (points or []) if str(p).strip()]
    tags = [str(t).strip() for t in (tags or []) if str(t).strip()]
    rail = 56.0
    ink = ink_on(color)
    wash = _hex_to_rgba(color, 0.05)
    body_x = x + rail
    body_w = max(80.0, w - rail)
    chip_h = 22.0
    chip_reserve = (chip_h + 8) if tags else 6.0
    foot_bar_h = 4.0
    panel_bot = y + h - foot_bar_h - 2
    chip_y = panel_bot - chip_reserve + 2
    rows_bot = panel_bot - chip_reserve
    parts = [
        "<!-- poster:index_rail -->",
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>',
        f'<rect x="{x}" y="{y}" width="{rail}" height="{h}" fill="{color}"/>',
        f'<rect x="{x}" y="{y + h - foot_bar_h}" width="{w}" height="{foot_bar_h}" fill="{color}"/>',
        f'<text x="{x + rail / 2:.1f}" y="{y + 48:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="24" font-weight="700" fill="{ink["title"]}">{e(idx)}</text>',
    ]
    if icon_name:
        parts.append(icon_centered(icon_name, x + rail / 2, y + 78, 18, fill=ink["title"]))
    parts.append(
        color_block_text(
            x + rail / 2, y + h - 40, 16, clip_label(badge, 4, soft_cut=True), size=10, fill=ink["title"]
        )
    )
    t_size = 17
    t_lines = format_point_lines(str(title or "").strip(), max(6, chars_fit(body_w - 28, t_size)), max_lines=2)
    ty0 = y + 28
    for li, line in enumerate(t_lines[:2]):
        parts.append(
            f'<text x="{body_x + 16:.1f}" y="{ty0 + li * 22:.1f}" font-family="{e(FONT)}" '
            f'font-size="{t_size}" font-weight="700" fill="{G1}">{e(line)}</text>'
        )
    rule_y = ty0 + 22 * max(1, len(t_lines[:2])) + 6
    parts.append(
        f'<rect x="{body_x + 16:.1f}" y="{rule_y:.1f}" width="{min(48.0, body_w - 32):.1f}" '
        f'height="3" fill="{color}"/>'
    )
    body_top = rule_y + 8
    wash_h = fit_avail(panel_bot - body_top)
    if wash_h > 8:
        parts.append(
            f'<rect x="{body_x + 10:.1f}" y="{body_top:.1f}" width="{body_w - 20:.1f}" '
            f'height="{wash_h:.1f}" fill="{LIGHT}"/>'
        )
    yy = body_top + 6
    desc = ensure_end_punct(str(desc or "").strip())
    row_min_est = 44.0 if any(split_point_title_body(p)[1] for p in pts) else 22.0
    desc_budget = max(8, chars_fit(body_w - 44, 12))
    wrapped, n_pts, pts = resolve_overview_and_point_budget(
        desc,
        pts,
        stack_avail=max(0.0, rows_bot - yy),
        desc_budget=desc_budget,
        desc_cap=3,
        desc_lh=15,
        plate_chrome=40,
        row_min=row_min_est,
        max_points=max(int(max_points), 6),
        min_points=1 if pts else 0,
        overview_lines=3,
        point_width=body_w - 32,
    )

    def _refit_rail(remain: float) -> int:
        if not pts or remain < 22:
            return 0
        parsed = [split_point_title_body(p) for p in pts]
        parsed = [(h, b) for h, b in parsed if h]
        n, _hs = pack_numbered_points_by_copy(
            parsed,
            max(0.0, remain - 16.0),
            body_w - 32,
            max_items=min(len(pts), max(6, int(max_points))),
            row_min=row_min_est,
            max_row=60.0,
            title_size=12.0,
            body_size=11.0,
            min_points=1,
        )
        return n

    if wrapped and yy + 36 < rows_bot:
        reserve_pts = (16 + row_min_est * max(1, min(2, n_pts or 1))) if pts else 0
        plate, yy = _desc_plate(
            body_x + 14,
            yy,
            body_w - 28,
            wrapped,
            color=color,
            soft=soft,
            badge="总览",
            text_size=12,
            line_h=15,
            pad=5,
            rx=5,
            max_h=max(40, rows_bot - yy - max(80.0, reserve_pts)),
        )
        if plate:
            parts.append(plate)
            n_pts = _refit_rail(rows_bot - yy)
    elif pts:
        n_pts = _refit_rail(rows_bot - yy)
    row_svg, _n = _numbered_rows(
        body_x + 16,
        yy,
        body_w - 32,
        rows_bot,
        pts,
        color=color,
        wash=wash,
        max_items=min(len(pts), 6),
        font_size=12,
        row_min=row_min_est,
        hard_bottom=y + h,
        fill_slack=True,
        slack_max_row=KP_ROW_CAP,
    )
    if row_svg:
        parts.append(row_svg)
    if tags and chip_y + chip_h <= y + h + 2:
        parts.append(
            paint_chip_row(
                body_x,
                chip_y,
                body_w,
                tags,
                color=color,
                soft=soft,
                h=chip_h,
                max_n=min(3, len(tags)),
                cw_lo=72,
                cw_hi=120,
                gap=6,
                pad=12,
            )
        )
    return "\n".join(parts)


def _icon_well_poster(
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    color: str,
    soft: str,
    title: str,
    desc: str = "",
    points: list[str] | None = None,
    tags: list[str] | None = None,
    idx: str = "01",
    icon_name: str | None = None,
    badge: str = "概要",
    max_points: int = 6,
) -> str:
    """Top-left icon well + title beside — 四栏页-2 silhouette (not skinny F-28 header)."""
    from svg_icons import icon_centered

    pts = [str(p).strip() for p in (points or []) if str(p).strip()]
    tags = [str(t).strip() for t in (tags or []) if str(t).strip()]
    inset = 12.0
    well = 68.0
    ink = ink_on(color)
    wash = _hex_to_rgba(color, 0.05)
    chip_h = 20.0
    chip_reserve = (chip_h + 8) if tags else 6.0
    foot_bar_h = 4.0
    panel_bot = y + h - foot_bar_h - 2
    chip_y = panel_bot - chip_reserve + 2
    rows_bot = panel_bot - chip_reserve
    wx, wy = x + inset, y + inset
    parts = [
        "<!-- poster:icon_well -->",
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="none" stroke="{MED}" stroke-width="1"/>',
        f'<rect x="{wx:.1f}" y="{wy:.1f}" width="{well}" height="{well}" rx="8" fill="{color}"/>',
        f'<rect x="{x}" y="{y + h - foot_bar_h}" width="{w}" height="{foot_bar_h}" fill="{color}"/>',
    ]
    if icon_name:
        parts.append(
            icon_centered(icon_name, wx + well / 2, wy + well / 2 - 7, 26, fill=ink["title"])
        )
    parts.append(
        f'<text x="{wx + well / 2:.1f}" y="{wy + well - 8:.1f}" text-anchor="middle" '
        f'font-family="{e(FONT)}" font-size="11" font-weight="700" fill="{ink["title"]}">{e(idx)}</text>'
    )
    tx = wx + well + 10
    tw = max(48.0, x + w - 12 - tx)
    t_lines = format_point_lines(str(title or "").strip(), max(4, chars_fit(tw, 14)), max_lines=2)
    for li, line in enumerate(t_lines[:2]):
        parts.append(
            f'<text x="{tx:.1f}" y="{wy + 26 + li * 18:.1f}" font-family="{e(FONT)}" '
            f'font-size="14" font-weight="700" fill="{G1}">{e(line)}</text>'
        )
    body_top = y + inset + well + 10
    wash_h = fit_avail(panel_bot - body_top)
    if wash_h > 8:
        parts.append(
            f'<rect x="{x + 8:.1f}" y="{body_top:.1f}" width="{w - 16:.1f}" '
            f'height="{wash_h:.1f}" fill="{LIGHT}"/>'
        )
    yy = body_top + 8
    desc = ensure_end_punct(str(desc or "").strip())
    row_min_est = 40.0 if any(split_point_title_body(p)[1] for p in pts) else 18.0
    desc_budget = max(6, chars_fit(w - 36, 11))
    # Short wells: 1-line 概要 so ≥3 KP rows fit; taller cards keep 2-line plate.
    well_stack = max(0.0, rows_bot - yy)
    overview_cap = 1 if well_stack < 200 else 2
    wrapped, n_pts, pts = resolve_overview_and_point_budget(
        desc,
        pts,
        stack_avail=well_stack,
        desc_budget=desc_budget,
        desc_cap=overview_cap,
        desc_lh=14,
        plate_chrome=36,
        row_min=row_min_est,
        max_points=max(int(max_points), 6),
        min_points=1 if pts else 0,
        overview_lines=overview_cap,
        point_width=w - 24,
    )

    def _refit_well(remain: float) -> int:
        if not pts or remain < 22:
            return 0
        parsed = [split_point_title_body(p) for p in pts]
        parsed = [(h, b) for h, b in parsed if h]
        n, _hs = pack_numbered_points_by_copy(
            parsed,
            max(0.0, remain - 16.0),
            w - 24,
            max_items=min(len(pts), max(6, int(max_points))),
            row_min=row_min_est,
            max_row=56.0,
            title_size=12.0,
            body_size=11.0,
            min_points=1,
        )
        return n

    if wrapped and yy + 36 < rows_bot:
        # Reserve room for ≥2 key-point rows so 概要板 cannot starve the zebra stack.
        reserve_pts = (16 + KP_SOFT_FLOOR * 2) if pts else 0
        plate, yy = _desc_plate(
            x + 14,
            yy,
            w - 28,
            wrapped,
            color=color,
            soft=soft,
            badge=badge,
            text_size=11,
            line_h=14,
            max_h=max(32, rows_bot - yy - max(96.0, reserve_pts)),
        )
        if plate:
            parts.append(plate)
            n_pts = _refit_well(rows_bot - yy)
    elif pts:
        n_pts = _refit_well(rows_bot - yy)
    row_svg, _n = _numbered_rows(
        x + 12,
        yy,
        w - 24,
        rows_bot,
        pts,
        color=color,
        wash=wash,
        max_items=min(len(pts), 6),
        font_size=11,
        row_min=row_min_est,
        hard_bottom=y + h,
        fill_slack=True,
        slack_max_row=KP_ROW_CAP,
    )
    if row_svg:
        parts.append(row_svg)
    if tags and chip_y + chip_h <= y + h + 2:
        parts.append(
            paint_chip_row(
                x,
                chip_y,
                w,
                tags,
                color=color,
                soft=soft,
                h=chip_h,
                max_n=min(2, len(tags)),
                cw_lo=64,
                cw_hi=110,
                gap=5,
                pad=10,
            )
        )
    return "\n".join(parts)


def section_icon(name_or_theme: str, cx: float, cy: float, size: float, color: str, *, title: str = "") -> str:
    from svg_icons import icon_centered, resolve_icon

    return icon_centered(resolve_icon(theme=name_or_theme, title=title), cx, cy, size, fill=color)


def bullets(
    x,
    y,
    items: list[str],
    *,
    size=14,
    leading=24,
    width_chars=18,
    max_items=4,
    fill=None,
    icon_name: str = "check",
    icon_fill: str | None = None,
    min_leading: int | None = None,
    on_bg: str | None = None,
) -> str:
    from svg_icons import icon_centered

    lo = MIN_LEADING if min_leading is None else max(12, int(min_leading))
    leading = clamp_leading(leading, lo=lo)
    if on_bg is not None:
        ink = ink_on(on_bg)
        if fill is None:
            fill = ink["bullet"]
        if icon_fill is None:
            icon_fill = ink["icon"]
    fill = MUTED if fill is None else fill
    ic_fill = G2 if icon_fill is None else icon_fill
    out = []
    yy = y
    for item in items[:max_items]:
        out.append(icon_centered(icon_name, x + 2, yy - 2, 12, fill=ic_fill))
        wrapped = wrap(format_point_prose(item), width_chars)[:2]
        for j, line in enumerate(wrapped):
            out.append(
                f'<text x="{x + 16}" y="{yy + j * (size + 4)}" font-family="{e(FONT)}" '
                f'font-size="{size}" fill="{fill}">{e(line)}</text>'
            )
        yy += leading * max(1, len(wrapped)) + 6
    return "\n".join(out)


def _illust_pop(column_color: str) -> str:
    """Highlight inside column headers: pick next triad color for contrast (never #C00000)."""
    bad = {"#C00000", "#FF0000"}
    col = (column_color or "").upper()
    triad = list(CARD_ACCENTS[:3]) or list(CHART_COLORS[:3])
    # Prefer a different triad sibling so motifs "jump" against the banner
    for c in triad[1:] + triad[:1]:
        if c and c.upper() not in bad and c.upper() != col:
            return c
    if TEMPLATE_ID == "beta" and ACC and ACC.upper() not in bad:
        return ACC
    for c in (TEAL, G3, GRN, PUR, ACC):
        if c and c.upper() not in bad and c.upper() != col:
            return c
    return "#FFFFFF"


def illust(x, y, w, h, theme: str, color: str, label: str = "") -> str:
    """Column-header motif. Beta keeps textured wash; others use clean brand panels
    (never crop chrome content.png into the banner — that looks muddy)."""
    pop = _illust_pop(color)
    if TEMPLATE_ID == "beta":
        # 栏头用浅色块+主色洗，不裁封面城市图（内容页不得挂 background.png）
        parts = [
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{G5}"/>',
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{color}" opacity="0.20"/>',
            f'<rect x="{x}" y="{y}" width="{w}" height="5" fill="{color}" opacity="0.90"/>',
        ]
    else:
        # Solid brand tint + soft orbs (template-faithful, no chrome slice)
        parts = [
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{color}"/>',
            f'<circle cx="{x + w * 0.18:.1f}" cy="{y + h * 0.25:.1f}" r="{h * 0.55:.1f}" '
            f'fill="{BG}" opacity="0.10"/>',
            f'<circle cx="{x + w * 0.88:.1f}" cy="{y + h * 0.85:.1f}" r="{h * 0.48:.1f}" '
            f'fill="{BG}" opacity="0.08"/>',
            f'<rect x="{x}" y="{y}" width="{w}" height="4" fill="{BG}" opacity="0.22"/>',
        ]
    cx, cy = x + w / 2, y + h / 2
    t = (theme or "nodes").lower()
    if t in ("dialogue", "talk", "chat"):
        parts += [
            f'<rect x="{cx - 120}" y="{cy - 70}" width="160" height="70" rx="12" fill="{BG}" opacity="0.92"/>',
            f'<rect x="{cx - 20}" y="{cy + 10}" width="140" height="55" rx="12" fill="{BG}" opacity="0.85"/>',
            f'<circle cx="{cx - 90}" cy="{cy - 35}" r="8" fill="{color if TEMPLATE_ID == "beta" else pop}"/>',
            f'<circle cx="{cx + 40}" cy="{cy + 35}" r="8" fill="{pop}"/>',
        ]
    elif t in ("network", "nodes", "gateway"):
        # Edges first, then nodes on top (avoid lines covering circles)
        parts += [
            f'<line x1="{cx - 90}" y1="{cy - 40}" x2="{cx}" y2="{cy + 50}" stroke="{BG}" stroke-width="3"/>',
            f'<line x1="{cx + 90}" y1="{cy - 40}" x2="{cx}" y2="{cy + 50}" stroke="{BG}" stroke-width="3"/>',
            f'<line x1="{cx - 90}" y1="{cy - 40}" x2="{cx + 90}" y2="{cy - 40}" stroke="{BG}" stroke-width="3"/>',
        ]
        for ox, oy in ((-90, -40), (90, -40), (0, 50), (-50, 20), (60, 10)):
            parts.append(f'<circle cx="{cx + ox}" cy="{cy + oy}" r="16" fill="{BG}" opacity="0.9"/>')
        parts.append(f'<circle cx="{cx}" cy="{cy + 50}" r="22" fill="{pop}"/>')
    elif t in ("shield", "secure", "lock"):
        stroke = pop if TEMPLATE_ID != "beta" else color
        parts += [
            f'<path d="M{cx} {cy - 70} L{cx + 55} {cy - 40} L{cx + 55} {cy + 10} '
            f'C{cx + 55} {cy + 55} {cx} {cy + 80} {cx} {cy + 80} '
            f'C{cx} {cy + 80} {cx - 55} {cy + 55} {cx - 55} {cy + 10} '
            f'L{cx - 55} {cy - 40} Z" fill="{BG}" opacity="0.92"/>',
            f'<path d="M{cx - 18} {cy} L{cx - 4} {cy + 16} L{cx + 22} {cy - 18}" '
            f'fill="none" stroke="{stroke}" stroke-width="8" stroke-linecap="round"/>',
        ]
    elif t in ("rocket", "speed", "perf"):
        parts += [
            f'<ellipse cx="{cx}" cy="{cy + 40}" rx="40" ry="14" fill="{G1}" opacity="0.35"/>',
            f'<path d="M{cx} {cy - 80} L{cx + 36} {cy + 20} L{cx} {cy + 8} L{cx - 36} {cy + 20} Z" fill="{BG}"/>',
            f'<rect x="{cx - 10}" y="{cy + 8}" width="20" height="36" fill="{pop}"/>',
        ]
    elif t in ("memory", "file", "doc"):
        bar2 = pop if TEMPLATE_ID != "beta" else G4
        parts += [
            f'<rect x="{cx - 70}" y="{cy - 80}" width="100" height="130" rx="6" fill="{BG}" opacity="0.95"/>',
            f'<rect x="{cx - 55}" y="{cy - 55}" width="70" height="8" fill="{color if TEMPLATE_ID == "beta" else pop}"/>',
            f'<rect x="{cx - 55}" y="{cy - 30}" width="70" height="8" fill="{bar2}"/>',
            f'<rect x="{cx - 55}" y="{cy - 5}" width="50" height="8" fill="{bar2}" opacity="0.7"/>',
            f'<rect x="{cx + 20}" y="{cy - 40}" width="70" height="90" rx="6" fill="{BG}" opacity="0.8"/>',
        ]
    elif t in ("chart", "bars", "kpi"):
        bx = cx - 90
        for i, hh in enumerate((50, 90, 70, 110)):
            parts.append(
                f'<rect x="{bx + i * 48}" y="{cy + 50 - hh}" width="32" height="{hh}" fill="{BG}" opacity="0.9"/>'
            )
        parts.append(f'<rect x="{bx + 96}" y="{cy + 50 - 110}" width="32" height="110" fill="{pop}"/>')
    elif t in ("crowd", "users", "voice"):
        for ox, oy, r in ((-70, 10, 28), (0, -20, 34), (70, 10, 28)):
            parts.append(f'<circle cx="{cx + ox}" cy="{cy + oy}" r="{r}" fill="{BG}" opacity="0.9"/>')
            parts.append(
                f'<ellipse cx="{cx + ox}" cy="{cy + oy + 50}" rx="{r + 8}" ry="22" fill="{BG}" opacity="0.75"/>'
            )
    elif t in ("money", "biz", "coin"):
        parts += [
            f'<circle cx="{cx}" cy="{cy}" r="70" fill="{BG}" opacity="0.92"/>',
            f'<circle cx="{cx}" cy="{cy}" r="52" fill="none" stroke="{pop}" stroke-width="8"/>',
            f'<text x="{cx}" y="{cy + 16}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="42" font-weight="700" fill="{color if TEMPLATE_ID == "beta" else G1}">¥</text>',
        ]
    else:
        parts += [
            f'<circle cx="{cx - 40}" cy="{cy}" r="60" fill="{BG}" opacity="0.35"/>',
            f'<circle cx="{cx + 50}" cy="{cy - 20}" r="40" fill="{BG}" opacity="0.5"/>',
            f'<rect x="{cx - 30}" y="{cy - 30}" width="90" height="90" rx="16" fill="{BG}" opacity="0.85"/>',
        ]
    if label:
        parts.append(
            f'<text x="{cx}" y="{y + h - 18}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="14" font-weight="700" fill="{BG}">{e(label[:14])}</text>'
        )
    return "\n".join(parts)


_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp")
_IMG_PLACEHOLDERS = frozenset({"", "null", "none", "n/a", "-", "—", "na"})


def _is_icon_token(value: str) -> bool:
    """True when value is an icon name (e.g. network), not a file path."""
    s = (value or "").strip()
    if not s or s.lower() in _IMG_PLACEHOLDERS:
        return False
    if "/" in s or "\\" in s:
        return False
    low = s.lower()
    if any(low.endswith(ext) for ext in _IMAGE_EXTS):
        return False
    try:
        from svg_icons import ICON_PATHS, THEME_ICONS
    except ImportError:
        ICON_PATHS, THEME_ICONS = {}, {}
    key = low.replace("-", "_")
    if s in ICON_PATHS or low in ICON_PATHS or key in ICON_PATHS:
        return True
    if s in THEME_ICONS or low in THEME_ICONS or key in THEME_ICONS:
        return True
    # Bare token without path/ext — never use as <image href="…">
    return True


def as_image_href(value) -> str | None:
    """Return a usable photo href, or None for icon tokens / empty / placeholders.

    Normalize ``images/foo.png`` → ``../images/foo.png`` so hrefs resolve from
    ``svg_output/*.svg`` (autofix historically mounted without the ``../``).
    Accepts ``{file|src|name|path|href|url, slot}`` objects (agent hang shape) —
    str()-ing the whole dict produced dead hrefs that convert later stripped.
    """
    if value is None:
        return None
    if isinstance(value, dict):
        for key in ("file", "src", "name", "path", "href", "url"):
            raw = value.get(key)
            if isinstance(raw, str) and raw.strip():
                value = raw
                break
        else:
            return None
    s = str(value).strip()
    if not s or s.lower() in _IMG_PLACEHOLDERS:
        return None
    if _is_icon_token(s):
        return None
    # SVG lives under svg_output/ — bare images/ would 404 next to the slide
    if s.startswith("images/") or s.startswith("images\\"):
        s = "../" + s.replace("\\", "/")
    return s


def theme_for(sec: dict, i: int) -> str:
    # Explicit icon tokens: prefer ``image``, also accept mistaken ``img: "network"``
    for key in ("image", "icon", "img"):
        raw = sec.get(key)
        if not raw:
            continue
        s = str(raw).strip()
        if s.lower() in _IMG_PLACEHOLDERS:
            continue
        if _is_icon_token(s):
            return s
    title = (sec.get("section_title") or "") + (sec.get("desc") or "")
    mapping = [
        ("记忆", "memory"), ("本地", "shield"), ("网关", "network"), ("跨平台", "network"),
        ("感知", "nodes"), ("执行", "rocket"), ("范式", "dialogue"), ("共振", "crowd"),
        ("安全", "shield"), ("批评", "voice"), ("好评", "crowd"), ("商业", "money"),
        ("资本", "money"), ("性能", "perf"), ("冷启动", "rocket"), ("并发", "chart"),
        ("自动化", "nodes"), ("网络", "network"),
    ]
    for k, v in mapping:
        if k in title:
            return v
    return ["dialogue", "network", "shield", "rocket", "chart", "money", "crowd", "memory"][i % 8]


def photo(
    x,
    y,
    w,
    h,
    href: str | None,
    *,
    fallback_theme="nodes",
    color=G2,
    label="",
    fit: str = "meet",
    letterbox_fill: str | None = None,
    anchor: str = "mid",
    default_ratio: float | None = None,
) -> str:
    """Prefer real source image; fall back to geometric illust.

    ``fit``: ``meet`` (well follows source aspect — all six templates) or
    ``slice`` (cover crop, fill box — mosaic / explicit full-bleed only).
    ``anchor``: ``mid`` (center leftover) or ``min``/``top`` (pin top).
    ``letterbox_fill``: underlay for leftover; default ``None`` (no gray plate).
    """
    href = as_image_href(href)
    if href:
        mode = "slice" if str(fit).lower() == "slice" else "meet"
        # Well is already source-aspect for meet — PAR align is a no-op.
        # slice + top keeps the cover crop pinned (mosaic).
        align = (
            "xMidYMin"
            if mode == "slice" and str(anchor).lower() in {"min", "top"}
            else "xMidYMid"
        )
        fill = MED if letterbox_fill == "__med__" else letterbox_fill
        ix, iy, iw, ih = float(x), float(y), float(w), float(h)
        if mode == "meet":
            # Well == source aspect (六模板共用). No letterbox inside a mismatched frame.
            fit_kw = (
                {} if default_ratio is None else {"default_ratio": float(default_ratio)}
            )
            iw, ih = fit_photo_well(w, h, href, **fit_kw)
            ix = float(x) + max(0.0, (float(w) - iw) / 2.0)
            if str(anchor).lower() in {"min", "top"}:
                iy = float(y)
            else:
                iy = float(y) + max(0.0, (float(h) - ih) / 2.0)
        under = (
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{fill}"/>' if fill else ""
        )
        return (
            f"{under}"
            f'<image href="{e(href)}" x="{ix:.0f}" y="{iy:.0f}" width="{iw:.0f}" height="{ih:.0f}" '
            f'preserveAspectRatio="{align} {mode}"/>'
        )
    return illust(x, y, w, h, fallback_theme, color, label)


_IMAGE_WH_CACHE: dict[str, tuple[int, int] | None] = {}


def probe_image_wh(href: str | None) -> tuple[int, int] | None:
    """Best-effort (w, h) for a mounted image href. Missing file → None."""
    href = as_image_href(href)
    if not href:
        return None
    key = href.replace("\\", "/")
    if key in _IMAGE_WH_CACHE:
        return _IMAGE_WH_CACHE[key]
    from pathlib import Path

    candidates: list[Path] = []
    raw = Path(href)
    if raw.is_file():
        candidates.append(raw)
    name = key.split("/")[-1]
    tail = None
    if "images/" in key:
        tail = key[key.index("images/") :]
    elif key.startswith("../images/"):
        tail = key[3:]
    cwd = Path.cwd()
    if name:
        candidates.extend(
            [
                cwd / name,
                cwd / "images" / name,
                cwd / "svg_output" / href.replace("\\", "/"),
            ]
        )
    if tail:
        seen = {str(p) for p in candidates}
        for base in [cwd, *list(cwd.parents)[:6]]:
            p = base / tail
            ps = str(p)
            if ps not in seen:
                candidates.append(p)
                seen.add(ps)
    wh: tuple[int, int] | None = None
    for p in candidates:
        try:
            if not p.is_file():
                continue
            from PIL import Image

            with Image.open(p) as im:
                wh = (int(im.size[0]), int(im.size[1]))
            break
        except Exception:
            continue
    _IMAGE_WH_CACHE[key] = wh
    return wh


def clear_image_wh_cache() -> None:
    """Drop cached probes (call after chdir to project root before render)."""
    _IMAGE_WH_CACHE.clear()


def fit_media_band_h(
    slot_w: float,
    href: str | None,
    *,
    lo: float,
    hi: float,
    default: float,
    default_ratio: float = 16 / 9,
) -> float:
    """Pick band height from image aspect (w/h), clamped — avoid ultra-flat/tall slots."""
    wh = probe_image_wh(href)
    if wh and wh[0] > 0 and wh[1] > 0:
        ratio = float(wh[0]) / float(wh[1])
    else:
        ratio = float(default_ratio)
    ratio = max(0.55, min(2.6, ratio))  # ignore extreme EXIF oddities for layout
    h = float(slot_w) / ratio
    h = max(float(lo), min(float(hi), h))
    if not wh:
        # No file on disk (gold briefs / missing assets) — stay near default
        h = max(float(lo), min(float(hi), float(default)))
    return h


def photo_file_label(href: str | None, *, max_chars: int = 18) -> str:
    """Short file-stem fallback (image_16…). Prefer ``photo_zh_label`` on product tiles."""
    from pathlib import Path

    href = as_image_href(href)
    if not href:
        return "未挂图"
    stem = Path(str(href).replace("\\", "/")).stem.strip()
    if not stem:
        return "未挂图"
    # Prefer trailing image_16 / img-03 (readable over long PDF stems)
    m = re.search(r"(?:^|[_-])((?:image|img)[_-]?\d+)$", stem, flags=re.I)
    if m:
        stem = m.group(1).replace("-", "_")
    else:
        stem = re.sub(r"^s\d+_", "", stem)
        stem = re.sub(r"^p\d+[-_]", "", stem, flags=re.I)
    return clip_label(stem, max(4, int(max_chars))) or "未挂图"


def photo_zh_label(
    sec: dict | None,
    href: str | None = None,
    *,
    max_chars: int = 14,
) -> str:
    """Chinese product name for photo strips — never ``image_xx`` / chrome「配图」."""
    sec = sec if isinstance(sec, dict) else {}

    def _ok(raw: str) -> str | None:
        t = str(raw or "").strip()
        if not t:
            return None
        if re.fullmatch(r"(?:image|img)[_-]?\d+", t, flags=re.I):
            return None
        if t in ("配图", "图片", "截图", "示意图"):
            return None
        return clip_label(t, max(4, int(max_chars)))

    # Prefer section heading (e.g.「OA 门户入口」) over file stems.
    hit = _ok(sec_title(sec))
    if hit:
        return hit
    for key in ("name", "label", "caption", "subtitle"):
        hit = _ok(str(sec.get(key) or ""))
        if hit:
            return hit
    for tag in sec.get("tags") or []:
        hit = _ok(str(tag or ""))
        if hit:
            return hit
    lab = photo_file_label(href, max_chars=max_chars)
    if re.fullmatch(r"(?:image|img)[_-]?\d+", lab, flags=re.I):
        return "产品界面"
    return lab


def fit_photo_well(
    max_w: float,
    max_h: float,
    href: str | None,
    *,
    default_ratio: float = 16 / 9,
) -> tuple[float, float]:
    """Contain source aspect in ``max_w``×``max_h``. Well == image (no letterbox).

    Prefer allocating the largest ``max_w``×``max_h`` box first, then call this —
    returned ``(img_w, img_h)`` is the maximum meet size inside the box.
    """
    wh = probe_image_wh(href)
    if wh and wh[0] > 0 and wh[1] > 0:
        r = float(wh[0]) / float(wh[1])
    else:
        r = float(default_ratio)
    r = max(0.32, min(2.6, r))
    mw = max(48.0, float(max_w))
    mh = max(48.0, float(max_h))
    if mw / mh > r:
        img_h = mh
        img_w = img_h * r
    else:
        img_w = mw
        img_h = img_w / r
    return round(min(img_w, mw), 1), round(min(img_h, mh), 1)


def meet_fill_size(
    box_w: float,
    box_h: float,
    href: str | None,
    *,
    default_ratio: float | None = None,
) -> tuple[float, float]:
    """Largest ``meet`` raster that fits in ``box_w``×``box_h`` (complete image, no crop)."""
    dr = float(default_ratio) if default_ratio is not None else 16 / 9
    return fit_photo_well(box_w, box_h, href, default_ratio=dr)


def media_should_split(
    slot_w: float,
    slot_h: float,
    href: str | None,
    sec: dict | None = None,
) -> bool:
    """True only for hung rasters. Vectors skip (no aspect problem). ``cover`` → full-bleed.

    Narrow wells (三栏 ~380) must not split: aux would be a 5–8 CJK-char shaft
    that overflows long desc. Full-width meet photo + F-28 copy below instead.
    """
    if not as_image_href(href):
        return False
    layout = str((sec or {}).get("media_layout") or "").strip().lower()
    if layout in ("cover", "slice", "full", "bleed", "stack"):
        return False
    if float(slot_w) < MIN_SPLIT_SLOT_W:
        return False
    _iw, _ih, aux_w = media_split_geom(
        float(slot_w), float(slot_h) if slot_h else 160.0, href, min_aux=MIN_SPLIT_AUX_W
    )
    if aux_w < MIN_SPLIT_AUX_W:
        return False
    return True


def _norm_media_side(raw: str) -> str | None:
    s = str(raw or "").strip().lower()
    if s in ("left", "左", "左图", "l"):
        return "left"
    if s in ("right", "右", "右图", "r"):
        return "right"
    return None


def _norm_media_aux(raw: str) -> str | None:
    s = str(raw or "").strip().lower()
    if s in _MEDIA_AUX_STYLES:
        return s
    aliases = {
        "kpi": "metric",
        "大数": "metric",
        "tag": "chips",
        "tags": "chips",
        "chip": "chips",
        "list": "points",
        "bullet": "points",
        "金句": "quote",
        "claim": "quote",
        "icon": "icon_stat",
        "stat": "icon_stat",
        "bar": "progress",
        "meter": "progress",
        "进度": "progress",
    }
    return aliases.get(s)


def page_media_flavor(brief: dict | None) -> tuple[str, str]:
    """Page-stable (side, aux): same for every photo band on the slide."""
    b = brief if isinstance(brief, dict) else {}
    side = _norm_media_side(str(b.get("media_side") or ""))
    aux = _norm_media_aux(str(b.get("media_aux") or ""))
    if side and aux:
        return side, aux
    v = str(b.get("variant") or b.get("layout") or "").strip()
    # Stable digest — different layouts diverge; columns within a page stay aligned.
    dig = sum((i + 1) * ord(c) for i, c in enumerate(v)) if v else 0
    side = side or ("right" if dig % 2 else "left")
    aux = aux or _MEDIA_AUX_STYLES[dig % len(_MEDIA_AUX_STYLES)]
    return side, aux


def media_split_side(sec: dict | None, brief: dict | None = None, i: int = 0) -> str:
    """``left`` | ``right`` — image side. Prefer brief → sec → page flavor (page-stable)."""
    side = _norm_media_side(str((brief or {}).get("media_side") or ""))
    if side:
        return side
    side = _norm_media_side(str((sec or {}).get("media_side") or ""))
    if side:
        return side
    return page_media_flavor(brief)[0]


def media_aux_style(sec: dict | None, brief: dict | None = None, i: int = 0) -> str:
    """Aux plate style. Prefer brief → sec → page flavor (page-stable)."""
    aux = _norm_media_aux(str((brief or {}).get("media_aux") or ""))
    if aux:
        return aux
    aux = _norm_media_aux(str((sec or {}).get("media_aux") or ""))
    if aux:
        return aux
    return page_media_flavor(brief)[1]


def _media_aux_plate(
    ax: float,
    y: float,
    aw: float,
    h: float,
    color: str,
    sec: dict,
    brief: dict,
    i: int,
    *,
    style: str,
    accent_left: bool,
    header: str = "",
) -> str:
    """Paint aux content. ``header=场景`` → classic soft plate + badge (same as旧栏框)."""
    soft = CARD_SOFT[i % len(CARD_SOFT)] if CARD_SOFT else LIGHT
    head = str(header or "").strip()
    bar_x = ax if accent_left else ax + aw - 4
    parts: list[str] = [
        f'<rect x="{ax:.1f}" y="{y:.1f}" width="{aw:.1f}" height="{h:.1f}" fill="{BG}"/>',
    ]
    # No accent spine when 场景 plate is the title (四栏配图：去掉竖条)
    if not head and float(h) >= 8:
        parts.append(
            f'<rect x="{bar_x:.1f}" y="{y:.1f}" width="4" height="{h:.1f}" fill="{color}"/>'
        )
    pad = 8.0 if head else 8.0
    cx = ax + pad + (0 if head else (4 if accent_left else 0))
    cw = max(32.0, aw - pad * 2 - (0 if head else 4))
    yy = float(y) + (4.0 if head else 6.0)
    bot = float(y) + float(h) - 6.0
    cap = str(sec.get("caption") or sec_title(sec) or "").strip()
    metric = str(sec.get("metric") or "").strip()
    if not metric:
        m = section_metric(sec, maxlen=10)
        metric = m if m and m != "—" else ""
    tags = [str(t).strip() for t in (sec.get("tags") or []) if str(t).strip()][:3]
    pts = [str(p).strip() for p in body_list_of(sec, 4) if str(p).strip()][:4]
    quote = str(sec.get("quote") or "").strip()
    if not quote:
        quote = str(sec.get("desc") or "").strip()
    if not quote:
        quote = str(brief.get("quote") or "").strip()
    scene_desc = str(sec.get("desc") or "").strip()
    progress = sec.get("progress")
    try:
        prog = float(progress) if progress is not None else None
    except (TypeError, ValueError):
        prog = None
    if prog is not None and prog > 1.5:
        prog = prog / 100.0
    if prog is not None:
        prog = max(0.0, min(1.0, prog))

    def _wrap_fill(
        text: str,
        *,
        size: float = 12,
        max_lines: int = 8,
        width: float | None = None,
    ) -> list[str]:
        """Fill each line to width, then wrap (no widow rebalance)."""
        raw = str(text or "").strip()
        if not raw:
            return []
        run_w = float(width if width is not None else cw)
        budget = max(4, chars_fit(max(24.0, run_w - 12.0), size))
        return format_point_lines(raw, budget, max_lines=max(1, max_lines), rebalance=False)

    def _scene_plate() -> None:
        """旧「场景」牌：软底 + 36×14 徽章 + 写满换行；牌面尽量填满辅区高度。"""
        nonlocal yy
        if not head:
            return
        lh = 15
        plate_x = ax
        plate_w = max(40.0, aw)
        plate_y = float(y) + 4.0
        avail_h = max(36.0, float(h) - 8.0)
        inner = 5 + 14 + 6 + 5
        max_ln = max(1, int((avail_h - inner) / max(1, lh)))
        text_budget = max(4, chars_fit(plate_w - 12, 12))
        # Prefer complete wraps; if height only fits 1 line of a 2-line densified
        # desc, soft-fill rather than paint a hollow badge-only plate.
        dlines = (
            format_point_lines(scene_desc, text_budget, max_lines=max_ln, rebalance=False)
            if scene_desc
            else []
        )
        if not dlines and scene_desc:
            dlines = format_point_lines(
                scene_desc,
                text_budget,
                max_lines=max_ln,
                rebalance=False,
                ellipsis=False,
                require_complete=False,
            )
        if not dlines and metric:
            dlines = [clip_label(metric, max(4, text_budget))]
        if not dlines and cap:
            dlines = format_point_lines(
                cap, text_budget, max_lines=max_ln, rebalance=False, require_complete=False
            ) or [clip_label(cap, max(4, text_budget))]
        if not dlines and pts:
            ph, pb = split_point_title_body(pts[0])
            seed = f"{ph}：{pb}" if pb else ph
            if seed:
                dlines = format_point_lines(
                    seed, text_budget, max_lines=max_ln, rebalance=False, require_complete=False
                ) or [clip_label(seed, max(4, text_budget))]
        if not dlines:
            # Never leave a badge-only 场景 plate — fall through to style painters.
            return
        plate, _after = _desc_plate(
            plate_x,
            plate_y,
            plate_w,
            dlines,
            color=color,
            soft=soft,
            badge=head,
            text_size=12,
            line_h=lh,
            pad=5,
            rx=5,
            max_h=avail_h,
            fill_h=True,
            tail_gap=0.0,
        )
        if plate:
            parts.append(plate)
            yy = float(y) + float(h) - 4.0
            parts.append(f'<!-- aux_header:{e(head)} -->')
        # else: leave yy so metric/chips styles below can fill the aux


    def _scene_desc() -> None:
        """Non-header path: wrap desc into leftover height."""
        nonlocal yy
        if head or not scene_desc or yy + 14 > bot:
            return
        lh = 15.0
        max_ln = max(1, min(6, int((bot - yy - 2) / lh)))
        lines = _wrap_fill(scene_desc, size=12, max_lines=max_ln)
        for li, line in enumerate(lines):
            parts.append(
                f'<text x="{cx:.1f}" y="{yy + 12 + li * lh:.1f}" font-family="{e(FONT)}" '
                f'font-size="12" fill="{MUTED}">{e(line)}</text>'
            )
        yy += 4 + lh * len(lines)

    def _cap_line() -> None:
        """Title may wrap; skip when a 场景 header already carries the name."""
        nonlocal yy
        if head:
            return
        if not cap or yy + 16 > bot:
            return
        max_ln = max(1, min(3, int((bot - yy - 4) / 16)))
        lines = _wrap_fill(cap, size=13, max_lines=max_ln)
        if not lines:
            return
        for li, line in enumerate(lines):
            parts.append(
                f'<text x="{cx:.1f}" y="{yy + 13 + li * 16:.1f}" font-family="{e(FONT)}" '
                f'font-size="13" font-weight="700" fill="{TXT}">{e(line)}</text>'
            )
        yy += 8 + 16 * len(lines)

    def _metric_line(*, size: float = 26) -> None:
        nonlocal yy
        if not metric or yy + size + 4 > bot:
            return
        sz = 22 if aw < 160 else size
        lab = clip_label(metric, 10)
        # F-95: pixel-fit into the aux column — char-count clip alone let a wide
        # image starve the leftover aux (108px col vs fs22×6 CJK ≈ 132px) and the
        # metric spilled across the gutter into the neighbor column's photo.
        # Shrink the font (floor 12) to keep the full label; clip only if it
        # still cannot fit at the floor. Fitting metrics render unchanged.
        em = text_display_width(metric)
        if em > 0 and em * sz > cw:
            sz = int(max(12.0, min(sz, cw / em)))
            lab = clip_label(metric, max(2, chars_fit(cw, sz)))
        parts.append(
            f'<text x="{cx:.1f}" y="{yy + sz:.1f}" font-family="{e(FONT)}" font-size="{sz}" '
            f'font-weight="700" fill="{color}">{e(lab)}</text>'
        )
        yy += sz + 8

    def _chips_line(n: int = 2) -> None:
        nonlocal yy
        if not tags or yy + 26 > bot:
            return
        fit_n = 1 if cw < 72 else (2 if cw < 130 else n)
        parts.append(
            paint_chip_row(
                cx,
                yy,
                cw,
                tags[:fit_n],
                color=color,
                soft=soft,
                h=22,
                max_n=fit_n,
                cw_lo=min(40, cw),
                cw_hi=min(110, cw),
                gap=6,
                pad=0,
                clip_size=11,
            )
        )
        yy += 28

    def _points_block(n: int = 3) -> None:
        """Title + body bullets fill leftover aux height."""
        nonlocal yy
        title_budget = max(4, chars_fit(cw - 16, 12))
        body_budget = max(6, chars_fit(cw - 16, 11))
        for p in pts[:n]:
            remain = bot - yy
            if remain < 18:
                break
            head, body = split_point_title_body(p)
            parts.append(
                f'<circle cx="{cx + 5:.1f}" cy="{yy + 7:.1f}" r="3.5" fill="{color}" opacity="0.35"/>'
            )
            title_lab = clip_label(head, title_budget) if head else ""
            if not title_lab:
                continue
            parts.append(
                f'<text x="{cx + 14:.1f}" y="{yy + 11:.1f}" font-family="{e(FONT)}" '
                f'font-size="12" font-weight="700" fill="{G1}">{e(title_lab)}</text>'
            )
            yy += 22
            if body and yy + 12 < bot:
                max_ln = max(1, min(3, int((bot - yy) / 14)))
                if float(h) < 90:
                    max_ln = min(max_ln, 2)
                lines = format_point_lines(
                    body, body_budget, max_lines=max_ln, ellipsis=False
                )
                for line in lines:
                    if yy + 12 > bot:
                        break
                    parts.append(
                        f'<text x="{cx + 14:.1f}" y="{yy + 11:.1f}" font-family="{e(FONT)}" '
                        f'font-size="11" fill="{MUTED}">{e(line)}</text>'
                    )
                    yy += 14
            yy += 4

    def _quote_block() -> None:
        """Wrap quote/desc across available lines (fill first). Never dump raw one-liner."""
        nonlocal yy
        q = ensure_end_punct((quote or "").strip())
        if not q or yy + 18 > bot:
            return
        if head and q == scene_desc:
            return
        # Densify tails blow up narrow aux — prefer authored quote / first clause.
        if "加长概要" in q and (sec.get("quote") or "").strip():
            q = ensure_end_punct(str(sec.get("quote") or "").strip())
        elif "加长概要" in q:
            q = ensure_end_punct(q.split("加长概要", 1)[0].strip() or q)
        lh = 15.0
        max_ln = max(1, min(12, int((bot - yy - 4) / lh)))
        budget = max(4, chars_fit(max(24.0, cw - 14.0), 12))
        lines = format_point_lines(q, budget, max_lines=max_ln, rebalance=False, ellipsis=False)
        if not lines:
            return
        bar_h = min(bot - yy - 2, max(28.0, 4.0 + lh * len(lines)))
        parts.append(
            f'<rect x="{cx - 2:.1f}" y="{yy:.1f}" width="3" height="{bar_h:.1f}" fill="{color}"/>'
        )
        for li, line in enumerate(lines):
            parts.append(
                f'<text x="{cx + 10:.1f}" y="{yy + 14 + li * lh:.1f}" font-family="{e(FONT)}" '
                f'font-size="12" fill="{MUTED}">{e(line)}</text>'
            )
        yy += 14 + lh * len(lines) + 6

    def _desc_fill(*, reserve_chip: bool = False) -> None:
        """Wrap section desc into leftover height; skip if 场景 header already showed it."""
        nonlocal yy
        if head and scene_desc:
            return
        body = str(sec.get("desc") or "").strip()
        if not body or yy + 16 > bot:
            return
        if style == "quote" and body == quote:
            return
        floor = bot - (30 if reserve_chip and tags else 0)
        if yy + 16 > floor:
            floor = bot
        lh = 15.0
        max_ln = max(1, min(8, int((floor - yy - 2) / lh)))
        lines = _wrap_fill(body, size=12, max_lines=max_ln)
        if not lines:
            return
        for li, line in enumerate(lines):
            parts.append(
                f'<text x="{cx:.1f}" y="{yy + 12 + li * lh:.1f}" font-family="{e(FONT)}" '
                f'font-size="12" fill="{MUTED}">{e(line)}</text>'
            )
        yy += 6 + lh * len(lines)

    def _body_then_chips(*, chip_n: int = 2, point_n: int = 3) -> None:
        """KPI/icon aux: wrap desc/points first, chips only if space remains."""
        has_body = bool(str(sec.get("desc") or "").strip() or pts)
        if has_body and float(h) >= 88 and yy + 18 < bot:
            _desc_fill(reserve_chip=False)
            if yy + 18 < bot and pts:
                _points_block(point_n)
        if yy + 26 <= bot:
            _chips_line(chip_n)

    if head:
        _scene_plate()
        # Short bands: 场景 plate may skip (no room for complete copy) — paint
        # style content into the leftover aux instead of a hollow badge plate.
        if yy <= float(y) + 8.0:
            if style == "metric":
                yy = float(y) + max(6.0, (float(h) - 28) / 2)
                _metric_line(size=24)
                if yy + 22 < bot:
                    _chips_line(2)
            elif style == "chips":
                yy = float(y) + max(8.0, (float(h) - 22) / 2)
                _chips_line(3)
            elif style == "points":
                _points_block(2)
            elif style == "quote":
                _quote_block()
            else:
                yy = float(y) + max(6.0, (float(h) - 28) / 2)
                _metric_line(size=22)
                if yy + 22 < bot:
                    _chips_line(2)
                if yy + 16 < bot:
                    _desc_fill()
        elif yy + 26 <= bot:
            _chips_line(2)
    elif style == "metric":
        # Short inset bands (2×2): lead with KPI — caption duplicates card header
        if float(h) < 70:
            yy = float(y) + max(6.0, (float(h) - 28) / 2)
            _metric_line(size=24)
            if yy + 22 < bot:
                _chips_line(2)
        else:
            _cap_line()
            _metric_line(size=26)
            _body_then_chips(chip_n=2, point_n=2)
    elif style == "chips":
        if float(h) < 70:
            yy = float(y) + max(8.0, (float(h) - 22) / 2)
            _chips_line(3)
        else:
            _cap_line()
            _chips_line(3)
            if yy < y + h * 0.55 and aw >= 140:
                _points_block(2)
    elif style == "points":
        if float(h) < 70:
            _points_block(2)
        else:
            _cap_line()
            _points_block(4)
    elif style == "quote":
        if float(h) < 70:
            q = clip_label(quote or cap, max(8, chars_fit(cw, 12)))
            if q:
                parts.append(
                    f'<text x="{cx:.1f}" y="{y + h * 0.55:.1f}" font-family="{e(FONT)}" '
                    f'font-size="12" fill="{MUTED}">{e(q)}</text>'
                )
        else:
            _cap_line()
            _quote_block()
    elif style == "icon_stat":
        from svg_icons import icon_centered, resolve_icon

        title = sec_title(sec) or "要点"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        ic_y = yy + 16
        parts.append(f'<circle cx="{cx + 16:.1f}" cy="{ic_y:.1f}" r="15" fill="{color}" opacity="0.14"/>')
        parts.append(icon_centered(iname, cx + 16, ic_y, 15, fill=color))
        # Title next to icon may wrap below when aux is narrow
        tlab = (cap or title).strip()
        t_budget = max(3, chars_fit(cw - 44, 13))
        if text_display_width(tlab) <= float(t_budget) + 1e-6:
            parts.append(
                f'<text x="{cx + 40:.1f}" y="{ic_y + 5:.1f}" font-family="{e(FONT)}" font-size="13" '
                f'font-weight="700" fill="{TXT}">{e(tlab)}</text>'
            )
            yy = ic_y + 24
        else:
            lines = format_point_lines(tlab, max(4, chars_fit(cw, 12)), max_lines=2)
            if lines:
                parts.append(
                    f'<text x="{cx + 40:.1f}" y="{ic_y + 5:.1f}" font-family="{e(FONT)}" font-size="13" '
                    f'font-weight="700" fill="{TXT}">{e(lines[0])}</text>'
                )
                yy = ic_y + 24
                if len(lines) > 1:
                    parts.append(
                        f'<text x="{cx:.1f}" y="{yy + 12:.1f}" font-family="{e(FONT)}" font-size="12" '
                        f'font-weight="700" fill="{TXT}">{e(lines[1])}</text>'
                    )
                    yy += 16
            else:
                yy = ic_y + 24
        _metric_line(size=22)
        _body_then_chips(chip_n=2, point_n=2)
    elif style == "progress":
        if float(h) < 88:
            # Foot / inset short bands: lead with % + bar. Caption duplicates the
            # card title and used to starve the bar (hollow white strip).
            yy = float(y) + 10.0
            pct_lab = ""
            if prog is not None:
                pct_lab = f"{int(round(prog * 100))}%"
            elif metric and any(ch.isdigit() for ch in metric):
                pct_lab = clip_label(metric, 8)
            if pct_lab:
                parts.append(
                    f'<text x="{cx:.1f}" y="{yy + 16:.1f}" font-family="{e(FONT)}" '
                    f'font-size="18" font-weight="700" fill="{color}">{e(pct_lab)}</text>'
                )
                yy += 22
            if prog is not None and yy + 12 < bot:
                bw = cw
                parts.append(
                    f'<rect x="{cx:.1f}" y="{yy:.1f}" width="{bw:.1f}" height="8" rx="4" fill="{MED}"/>'
                    f'<rect x="{cx:.1f}" y="{yy:.1f}" width="{max(6.0, bw * prog):.1f}" '
                    f'height="8" rx="4" fill="{color}"/>'
                )
                yy += 14
            elif not pct_lab:
                _chips_line(3)
            if yy + 24 <= bot:
                _chips_line(2)
        else:
            _cap_line()
            _metric_line(size=24)
            if prog is not None and yy + 22 < bot:
                bw = cw
                parts.append(
                    f'<rect x="{cx:.1f}" y="{yy:.1f}" width="{bw:.1f}" height="10" rx="5" fill="{MED}"/>'
                    f'<rect x="{cx:.1f}" y="{yy:.1f}" width="{max(6, bw * prog):.1f}" height="10" rx="5" fill="{color}"/>'
                )
                pct = f"{int(round(prog * 100))}%"
                parts.append(
                    f'<text x="{cx + bw:.1f}" y="{yy + 22:.1f}" text-anchor="end" font-family="{e(FONT)}" '
                    f'font-size="11" fill="{DIM}">{e(pct)}</text>'
                )
                yy += 30
            _body_then_chips(chip_n=2, point_n=2)
    else:
        _cap_line()
        _metric_line()
        _body_then_chips(chip_n=2, point_n=2)

    # Fill vacant aux — wrap desc/points into leftover height (styles that skipped body)
    if (not head) and float(h) >= 100 and yy + 22 < bot:
        if style in ("chips",):
            _desc_fill()
            if yy + 20 < bot:
                _points_block(4)
        elif style == "quote" and yy + 20 < bot:
            _points_block(3)
        elif style == "points" and yy + 20 < bot:
            _desc_fill()
    return "\n".join(parts)


def media_with_aux_geom(
    slot_w: float,
    slot_h: float,
    href: str | None,
    *,
    axis: str = "horizontal",
    min_aux: float = 64.0,
    gutter: float = 8.0,
    label_h: float = 0.0,
    inset: float = 0.0,
) -> dict[str, float | str]:
    """Fit photo first; aux gets leftover. Never reserve a fixed aux *before* fit.

    ``axis=horizontal`` → photo | aux (leftover **width**; aux_h follows img_h).
    ``axis=vertical`` → photo / label / aux (leftover **height**; aux_w follows img_w).
    """
    gutter = max(0.0, float(gutter))
    min_aux = max(48.0, float(min_aux))
    label_h = max(0.0, float(label_h))
    inset = max(0.0, float(inset))
    sw = max(48.0, float(slot_w) - inset)
    sh = max(48.0, float(slot_h))
    axis_l = str(axis or "horizontal").strip().lower()
    if axis_l in ("v", "vert", "vertical", "stack", "tb", "top"):
        max_img_w = sw
        max_img_h = max(48.0, sh - label_h - gutter - min_aux)
        img_w, img_h = fit_photo_well(max_img_w, max_img_h, href)
        img_w = round(float(img_w), 1)
        img_h = round(float(img_h), 1)
        gap_after_label = 0.0 if label_h else gutter
        remain = round(fit_avail(sh - img_h - label_h - gap_after_label), 1)
        aux_h = remain if remain >= 56.0 else 0.0
        aux_w = img_w
        used_h = img_h + label_h + (gap_after_label + aux_h if aux_h else 0.0)
        return {
            "axis": "vertical",
            "img_w": img_w,
            "img_h": img_h,
            "aux_w": aux_w,
            "aux_h": aux_h,
            "label_h": label_h,
            "gutter": gutter,
            "inset": inset,
            "used_w": img_w,
            "used_h": round(used_h, 1),
        }
    # horizontal (default)
    max_img_w = max(120.0, sw - gutter - min_aux)
    max_img_h = max(48.0, sh)
    img_w, img_h = fit_photo_well(max_img_w, max_img_h, href)
    img_w = round(float(img_w), 1)
    img_h = round(float(img_h), 1)
    aux_w = round(fit_avail(sw - img_w - gutter), 1)
    aux_h = img_h  # blank beside image — height tracks the photo
    return {
        "axis": "horizontal",
        "img_w": img_w,
        "img_h": img_h,
        "aux_w": aux_w,
        "aux_h": aux_h,
        "label_h": 0.0,
        "gutter": gutter,
        "inset": inset,
        "used_w": round(img_w + gutter + aux_w, 1),
        "used_h": img_h,
    }


def media_split_geom(
    slot_w: float,
    slot_h_max: float,
    href: str | None,
    *,
    min_aux: float = 108.0,
) -> tuple[float, float, float]:
    """Return ``(img_w, img_h, aux_w)`` — thin wrapper on ``media_with_aux_geom`` (H)."""
    g = media_with_aux_geom(
        slot_w, slot_h_max, href, axis="horizontal", min_aux=min_aux, gutter=8.0
    )
    return float(g["img_w"]), float(g["img_h"]), float(g["aux_w"])


def paint_media_with_aux(
    x: float,
    y: float,
    w: float,
    h: float,
    href: str,
    color: str,
    sec: dict,
    brief: dict,
    i: int,
    *,
    axis: str = "horizontal",
    photo_edge: str = "start",
    min_aux: float = 64.0,
    gutter: float = 8.0,
    label_h: float = 0.0,
    label_text: str = "",
    label_fill: str | None = None,
    label_ink: str | None = None,
    content_inset: float = 0.0,
    inset: float = 0.0,
    style: str | None = None,
    marker: str | None = None,
) -> str:
    """Single entry: photo on one side, adaptive aux on the blank side.

    Fit photo via ``fit_photo_well`` first; aux size = leftover of the slot.
    ``photo_edge=start`` → left (H) / top (V); ``end`` → right / bottom.
    Optional ``label_h`` draws a strip between photo and aux (四栏中文名).
    """
    href = as_image_href(href) or ""
    if not href:
        return ""
    axis_l = str(axis or "horizontal").strip().lower()
    vertical = axis_l in ("v", "vert", "vertical", "stack", "tb", "top")
    edge = str(photo_edge or "start").strip().lower()
    photo_start = edge in ("start", "left", "top", "l", "t", "")
    g = media_with_aux_geom(
        w,
        h,
        href,
        axis="vertical" if vertical else "horizontal",
        min_aux=min_aux,
        gutter=gutter,
        label_h=label_h if vertical else 0.0,
        inset=inset,
    )
    img_w = float(g["img_w"])
    img_h = float(g["img_h"])
    aux_w = float(g["aux_w"])
    aux_h = float(g["aux_h"])
    lab_h = float(g["label_h"])
    gut = float(g["gutter"])
    style_s = style or media_aux_style(sec, brief, i)
    if style_s not in _MEDIA_AUX_STYLES:
        style_s = "chips"
    ink = ink_on(color)
    parts: list[str] = []
    zh = photo_zh_label(sec, href, max_chars=18)
    kind = marker or ("stack" if axis_l in ("v", "vert", "vertical", "stack", "tb", "top") else "split")
    full_col = kind in ("photo_tiles", "inset") and axis_l in (
        "v",
        "vert",
        "vertical",
        "stack",
        "tb",
        "top",
    )
    stack_w = float(w) if full_col else img_w
    if full_col and float(content_inset) > 0:
        stack_w = max(40.0, float(w) - 2.0 * float(content_inset))

    if vertical:
        # Photo flush top of the media column (blank below → aux)
        iy = round(float(y), 1)
        lab_y = round(iy + img_h, 1)
        ay = round(lab_y + lab_h, 1)  # flush — no gap under the title strip
        ix = round(float(x) + inset + (float(content_inset) if full_col else 0.0), 1)
        ax = ix
        accent_left = True
        photo_start = True
    else:
        # Prefer page-stable side when caller left photo_edge at default "start"
        if edge in ("start", ""):
            side = media_split_side(sec, brief, i)
            photo_start = side == "left"
        else:
            photo_start = edge in ("left", "l", "top", "t")
        iy = round(float(y), 1)
        ay = iy
        lab_y = iy
        if photo_start:
            ix = round(float(x) + inset, 1)
            ax = round(ix + img_w + gut, 1)
            accent_left = True
        else:
            ax = round(float(x) + inset, 1)
            ix = round(ax + aux_w + gut, 1)
            accent_left = False

    if aux_h >= 56.0 and aux_w >= 48.0:
        # Only use 场景 plate when height fits badge + ≥2 body lines; short inset
        # bands otherwise paint hollow badge-only plates over densified desc.
        scene_header = ""
        if vertical and aux_h >= 100.0:
            scene_header = "场景"
        parts.append(
            _media_aux_plate(
                ax,
                ay,
                stack_w if vertical else aux_w,
                aux_h,
                color,
                sec,
                brief,
                i,
                style=style_s,
                accent_left=accent_left,
                header=scene_header,
            )
        )

    photo_slot_w = int(round(stack_w if vertical else img_w))
    photo_slot_h = int(round(img_h))
    photo_anchor = "mid" if full_col else "top"
    parts.append(
        photo(
            int(round(ix)),
            int(round(iy)),
            photo_slot_w,
            photo_slot_h,
            href,
            fallback_theme=theme_for(sec, i),
            color=color,
            fit="meet",
            letterbox_fill=None,
            anchor=photo_anchor,
        )
    )

    if vertical and lab_h >= 12.0:
        fill = label_fill or color
        lab = str(label_text or "").strip() or f"{i + 1:02d} · {zh}"
        lab_ink = str(label_ink).strip() if label_ink else ink["title"]
        parts.append(
            f'<rect x="{ix}" y="{lab_y:.1f}" width="{stack_w:.1f}" height="{lab_h}" '
            f'fill="{fill}" opacity="0.92"/>'
        )
        parts.append(
            f'<text x="{ix + 12:.1f}" y="{text_baseline_vcenter(lab_y, lab_h, 11):.1f}" '
            f'font-family="{e(FONT)}" font-size="11" font-weight="700" '
            f'fill="{lab_ink}">{e(lab)}</text>'
        )
        parts.append(f'<!-- photo_cap:{e(zh)} -->')

    if vertical:
        parts.append(
            f'<!-- media_layout:{kind} col={i} axis=vertical aux={style_s} '
            f'img={img_w:.0f}x{img_h:.0f} aux_h={aux_h:.0f} -->'
        )
        if aux_h >= 56.0:
            parts.append(f'<!-- photo_aux:{style_s} h={aux_h:.0f} -->')
        parts.append(f'<!-- photo_well:{stack_w:.0f}x{img_h:.0f} -->')
    else:
        side_s = "left" if photo_start else "right"
        parts.append(
            f'<!-- media_layout:{kind} col={i} side={side_s} aux={style_s} '
            f'img={img_w:.0f}x{img_h:.0f} auxw={aux_w:.0f} band_h={img_h:.0f} -->'
        )
    return "\n".join(parts)


def media_band_split(
    x: float,
    y: float,
    w: float,
    h: float,
    href: str,
    color: str,
    sec: dict,
    brief: dict,
    i: int,
    *,
    min_aux: float = 108.0,
) -> str:
    """Image + aux beside — thin wrapper on ``paint_media_with_aux`` (horizontal)."""
    return paint_media_with_aux(
        x,
        y,
        w,
        h,
        href,
        color,
        sec,
        brief,
        i,
        axis="horizontal",
        photo_edge="start",
        min_aux=min_aux,
        gutter=8.0,
        marker="split",
    )


def media_band_stack(
    x: float,
    y: float,
    w: float,
    h: float,
    href: str,
    color: str,
    sec: dict,
    brief: dict,
    i: int,
    *,
    aux_h: float | None = None,
    min_aux: float = 64.0,
) -> str:
    """Photo on top, aux below — fit photo first; aux = leftover (not fixed fraction)."""
    # ``aux_h`` kept for API compat; geom still fits photo first then leftover.
    _ = aux_h
    return paint_media_with_aux(
        x,
        y,
        w,
        h,
        href,
        color,
        sec,
        brief,
        i,
        axis="vertical",
        photo_edge="start",
        min_aux=min_aux,
        gutter=8.0,
        marker="stack",
    )


def media_band_dual_aux(
    x: float,
    y: float,
    w: float,
    h: float,
    href: str,
    *,
    left_sec: dict,
    right_sec: dict,
    brief: dict,
    color_l: str,
    color_r: str,
    left_style: str = "metric",
    right_style: str = "chips",
    portrait_ratio: float = 0.72,
) -> str:
    """Tall center portrait photo with aux plates on **both** left and right.

    Used by leftover dual-aux callers. Center well follows source aspect (meet);
    ``slice`` is not used to force a portrait crop.
    """
    gutter = 8.0
    band_h = max(160.0, float(h))
    band_w = max(240.0, float(w))
    max_img_w = max(300.0, min(band_w * 0.52, band_h * max(0.9, min(1.5, float(portrait_ratio)))))
    img_w, img_h = fit_photo_well(max_img_w, band_h, href)
    remain = max(0.0, band_w - img_w - 2 * gutter)
    aux_w = round(remain / 2.0, 1)
    ix = round(float(x) + aux_w + gutter, 1)
    ax_l = round(float(x), 1)
    ax_r = round(float(x) + aux_w + gutter + img_w + gutter, 1)
    iy = round(float(y), 1)

    l_sec = dict(left_sec) if isinstance(left_sec, dict) else {}
    r_sec = dict(right_sec) if isinstance(right_sec, dict) else {}
    # Page caption wins on the left aux (e.g. 平台主视觉)
    cap = str(brief.get("caption") or "").strip()
    if cap:
        l_sec["caption"] = cap
    if not str(l_sec.get("metric") or "").strip():
        l_sec["metric"] = str(section_metric(l_sec) or "主视觉")
    if not str(r_sec.get("metric") or "").strip():
        r_sec["metric"] = str(section_metric(r_sec) or sec_title(r_sec) or "落地")

    parts: list[str] = [
        _media_aux_plate(
            ax_l,
            iy,
            aux_w,
            img_h,
            color_l,
            l_sec,
            brief,
            0,
            style=left_style if left_style in _MEDIA_AUX_STYLES else "metric",
            accent_left=True,
        ),
        _media_aux_plate(
            ax_r,
            iy,
            aux_w,
            img_h,
            color_r,
            r_sec,
            brief,
            1,
            style=right_style if right_style in _MEDIA_AUX_STYLES else "chips",
            accent_left=False,
        ),
        photo(
            int(round(ix)),
            int(round(iy)),
            int(round(img_w)),
            int(round(img_h)),
            href,
            fallback_theme=theme_for(l_sec, 0),
            color=color_l,
            fit="meet",
            letterbox_fill=None,
            anchor="top",
        ),
    ]
    parts.append(
        f'<!-- media_layout:dual_aux img={img_w:.0f}x{img_h:.0f} '
        f'aux={aux_w:.0f}+{aux_w:.0f} band_h={img_h:.0f} -->'
    )
    return "\n".join(parts)

def _slot_href_for(
    sec: dict,
    brief: dict,
    i: int,
    *,
    pool: list[str] | None = None,
    slot_hrefs: list[str | None] | None = None,
) -> str | None:
    if slot_hrefs is not None and 0 <= i < len(slot_hrefs):
        return slot_hrefs[i]
    own = as_image_href(sec.get("img") if isinstance(sec, dict) else None)
    if own:
        return own
    if pool is None:
        pool = raster_pool(brief)
    if pool and i < len(pool):
        return pool[i]
    return None


def device_frame_svg(
    x: int,
    y: int,
    w: int,
    h: int,
    href: str | None,
    *,
    chrome: str = "browser",
    color: str = G2,
) -> str:
    """Browser/phone chrome around a real image. Empty href → \"\" (caller must not draw empty chrome)."""
    href = as_image_href(href)
    if not href:
        return ""
    chrome = (chrome or "browser").strip().lower()
    if chrome not in ("browser", "phone"):
        chrome = "browser"
    parts: list[str] = []
    if chrome == "phone":
        # Outer phone body
        parts.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="28" ry="28" '
            f'fill="{G1}" stroke="{color}" stroke-width="2"/>'
        )
        # Inner bezel fill
        inner_x, inner_y = x + 10, y + 24
        inner_w, inner_h = max(8, w - 20), max(8, h - 42)
        parts.append(
            f'<rect x="{inner_x}" y="{inner_y}" width="{inner_w}" height="{inner_h}" '
            f'rx="12" ry="12" fill="{BG}"/>'
        )
        # Notch
        nw = min(80, max(24, w // 3))
        parts.append(
            f'<rect x="{x + (w - nw) // 2}" y="{y + 8}" width="{nw}" height="10" rx="5" fill="{G2}"/>'
        )
        cx_i, cy_i = inner_x + 6, inner_y + 6
        cw_i, ch_i = max(4, inner_w - 12), max(4, inner_h - 12)
        # Screenshots in device chrome must show the full frame (meet), never crop.
        parts.append(photo(cx_i, cy_i, cw_i, ch_i, href, color=color, fit="meet"))
        return "".join(parts)

    # browser
    parts.append(
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" ry="10" '
        f'fill="{LIGHT}" stroke="{color}" stroke-width="2"/>'
    )
    parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="28" rx="10" ry="10" fill="{G5}"/>')
    parts.append(f'<rect x="{x}" y="{y + 18}" width="{w}" height="10" fill="{G5}"/>')
    for i, cx in enumerate((x + 14, x + 30, x + 46)):
        dot = ("#FF5F57", "#FEBC2E", "#28C840")[i]
        parts.append(f'<circle cx="{cx}" cy="{y + 14}" r="4" fill="{dot}"/>')
    bar_x, bar_y = x + 80, y + 6
    bar_w = max(40, w - 160)
    parts.append(
        f'<rect x="{bar_x}" y="{bar_y}" width="{bar_w}" height="16" rx="8" fill="{BG}" '
        f'stroke="{MED}" stroke-width="1"/>'
    )
    cx_i, cy_i = x + 8, y + 36
    cw_i, ch_i = max(8, w - 16), max(8, h - 44)
    parts.append(
        f'<rect x="{cx_i}" y="{cy_i}" width="{cw_i}" height="{ch_i}" fill="{MED}"/>'
    )
    parts.append(photo(cx_i, cy_i, cw_i, ch_i, href, color=color, fit="meet"))
    return "".join(parts)


def _slot_frame_chrome(sec: dict | None, brief: dict) -> str:
    chrome = ""
    if isinstance(sec, dict):
        chrome = str(sec.get("frame") or "").strip().lower()
    if not chrome:
        chrome = str(brief.get("frame") or "").strip().lower()
    return chrome if chrome in ("browser", "phone") else ""


def _chart_colors() -> tuple[str, ...]:
    """Per-template series palette from apply_theme (excludes RAG/宜忌 semantics)."""
    return tuple(CHART_COLORS)


def _prefer_drawn_chart(brief: dict, href: str | None) -> bool:
    """Draw SVG chart only when structured series/panels exist (or no source image).

    有真实图片、又没有 chart.series/panels 时用照片。不要因为版式名叫图表就另画柱。
    """
    chart = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    try:
        from svg_charts import chart_has_drawable, groups_from_chart

        has_series = chart_has_drawable(brief) or bool(groups_from_chart(chart))
    except Exception:
        has_series = bool(chart.get("series") or chart.get("panels") or chart.get("groups"))
    if brief.get("prefer_image") and href:
        return False
    # Explicit photo intent: never force a drawn chart over a real image
    if (brief.get("visual") or "").lower() in ("photo", "image", "源图"):
        if href:
            return False
        return has_series
    if href and not has_series:
        # Source comparison screenshots beat invented peer*0.35 charts
        return False
    if has_series:
        return True
    # No image and no series — still attempt drawn chart (caller shows placeholder if empty)
    return True


def img_of(sec: dict, brief: dict, i: int = 0) -> str | None:
    """Pick raster image path only (never icon tokens like ``network``).

    Convention:
    - ``img`` / ``images`` / ``fallback_images`` → file paths (``../images/foo.png``)
    - ``image`` / ``icon`` → vector icon names (``network``, ``shield``) via theme_for
    If a weak engine puts an icon name in ``img``, it is ignored for <image href>
    and still usable as icon via theme_for.

    Indexing is **strict** (F-32): uses ``images[i]`` / ``fallback_images[i]`` only —
    never wraps to ``images[0]``. Multi-column layouts should prefer
    ``assign_slot_rasters`` so columns never twin-repeat.
    """
    for candidate in (
        sec.get("img") if isinstance(sec, dict) else None,
        (brief.get("images") or [None])[i] if i < len(brief.get("images") or []) else None,
        (brief.get("fallback_images") or [None])[i]
        if i < len(brief.get("fallback_images") or [])
        else None,
    ):
        href = as_image_href(candidate)
        if href:
            return href
    return None


def raster_pool(brief: dict, sections: list | None = None) -> list[str]:
    """Unique usable raster hrefs: section.img first, then images[] / fallback_images[]."""
    pool: list[str] = []
    secs_list = sections if sections is not None else secs(brief)
    for sec in secs_list:
        if not isinstance(sec, dict):
            continue
        href0 = as_image_href(sec.get("img"))
        if href0 and href0 not in pool:
            pool.append(href0)
    for cand in list(brief.get("images") or []) + list(brief.get("fallback_images") or []):
        href0 = as_image_href(cand)
        if href0 and href0 not in pool:
            pool.append(href0)
    return pool


def assign_slot_rasters(
    brief: dict, sections: list | None = None
) -> list[str | None]:
    """Per-column raster assignment without twin repeats (F-32).

    1) Honor each section's own ``img`` first.
    2) Fill remaining slots from unused pool entries in order.
    3) Exhausted slots → ``None`` — **validate must refuse** photo variants with
       any ``None`` (F-32 exact match); callers may still paint a soft plate only
       under ``AIPPT_ALLOW_VECTOR`` legacy paths. Never ``pool[i % n]``.
    """
    secs_list = list(sections if sections is not None else secs(brief))
    pool = raster_pool(brief, secs_list)
    out: list[str | None] = [None] * len(secs_list)
    used: set[str] = set()
    for i, sec in enumerate(secs_list):
        if not isinstance(sec, dict):
            continue
        own = as_image_href(sec.get("img"))
        if own:
            out[i] = own
            used.add(own)
    remaining = [h for h in pool if h not in used]
    ri = 0
    for i in range(len(secs_list)):
        if out[i] is None and ri < len(remaining):
            out[i] = remaining[ri]
            ri += 1
    return out


def page_has_raster(brief: dict) -> bool:
    """True when the page mounts any real image path (not icon tokens)."""
    return bool(raster_pool(brief))


def _no_vector_media() -> bool:
    """Decorative vector fillers (illust / infographic) are off by default.

    Media slots only paint hung rasters (user-doc extracts + web-retrieved images).
    Opt back in for legacy gold/QA with ``AIPPT_ALLOW_VECTOR=1``.
    Data charts (``svg_charts``) and header icon chips are unchanged.
    """
    import os

    if os.getenv("AIPPT_ALLOW_VECTOR", "").strip().lower() in {"1", "true", "yes", "on"}:
        return False
    # Legacy override still honored: AIPPT_NO_VECTOR=0 does not re-enable vectors;
    # only AIPPT_ALLOW_VECTOR=1 does.
    return True


def _media_empty_plate(x: int, y: int, w: int, h: int, color: str) -> str:
    """Neutral media placeholder when vectors are suppressed and no raster is hung."""
    soft = CARD_SOFT[0] if CARD_SOFT else LIGHT
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{soft}"/>'
        f'<rect x="{x}" y="{y}" width="6" height="{h}" fill="{color}"/>'
    )


def slot_media(
    sec: dict,
    brief: dict,
    i: int,
    x: int,
    y: int,
    w: int,
    h: int,
    color: str,
    *,
    pool: list[str] | None = None,
    use_photos: bool | None = None,
    href: str | None = None,
    slot_hrefs: list[str | None] | None = None,
    fit: str | None = None,
    band_split: bool | None = None,
    min_aux: float | None = None,
    anchor: str = "mid",
) -> str:
    """Column media: distinct rasters per slot; no twin-repeat (F-32).

    Prefer ``href`` / ``slot_hrefs[i]`` from ``assign_slot_rasters``. If the page has
    rasters but this slot got ``None``, leave a soft plate (no decorative vector).
    If the page has no rasters at all → soft plates (unless ``AIPPT_ALLOW_VECTOR=1``).

    Scene rasters (user-doc / web-retrieved) default to image+aux split
    (page-stable side + aux). Empty slots use ``_media_empty_plate``.
    Pass ``band_split=False`` for hero/mosaic/full-bleed. ``frame`` keeps chrome.
    """
    if pool is None:
        pool = raster_pool(brief)
    if slot_hrefs is not None and 0 <= i < len(slot_hrefs):
        href = slot_hrefs[i]
    if href is None and use_photos is False:
        href = None
    elif href is None:
        # Legacy single-call path: unique index only — never modulo cycle
        own = as_image_href(sec.get("img") if isinstance(sec, dict) else None)
        if own:
            href = own
        elif pool and i < len(pool):
            href = pool[i]
    href = as_image_href(href)
    if href:
        chrome = _slot_frame_chrome(sec if isinstance(sec, dict) else None, brief)
        if chrome:
            framed = device_frame_svg(x, y, w, h, href, chrome=chrome, color=color)
            if framed:
                return framed
        sec_d = sec if isinstance(sec, dict) else {}
        # Hero/mosaic/full-bleed: band_split=False. Width/aux gate always wins
        # (never dump long copy into a <160px well, even if caller asked split).
        if band_split is not False and media_should_split(w, h, href, sec_d):
            split_kw = {} if min_aux is None else {"min_aux": float(min_aux)}
            return media_band_split(x, y, w, h, href, color, sec_d, brief, i, **split_kw)
        mode = fit if fit in ("meet", "slice") else "meet"
        return photo(
            x,
            y,
            w,
            h,
            href,
            fallback_theme=theme_for(sec, i),
            color=color,
            fit=mode,
            letterbox_fill=None,
            anchor=anchor,
        )
    # Default: suppress decorative vector fillers in media slots
    if _no_vector_media():
        return _media_empty_plate(x, y, w, h, color)
    # Vector path — no aspect gate; strip rasters so visual_panel cannot pick a lone photo
    # frame without image is ignored — never empty chrome shell
    brief_v = dict(brief)
    brief_v["images"] = []
    brief_v["fallback_images"] = []
    if not str(brief_v.get("visual") or "").strip():
        brief_v["visual"] = "infographic"
    sec_v = dict(sec) if isinstance(sec, dict) else {}
    sec_v.pop("img", None)
    return visual_panel(sec_v, brief_v, i, x, y, w, h, color)


def ensure_visual_default(brief: dict) -> dict:
    """No raster → soft plate by default; opt-in vectors via AIPPT_ALLOW_VECTOR=1."""
    b = dict(brief)
    if (
        not _no_vector_media()
        and not str(b.get("visual") or "").strip()
        and not page_has_raster(b)
    ):
        b["visual"] = "infographic"
    return b


def page_list_fuel(brief: dict) -> int:
    """Max list fuel across sections (points/steps/tags/subsections)."""
    best = 0
    for sec in secs(brief):
        n = len(points_of(sec, 8))
        n = max(n, len(_as_str_list(sec.get("tags"))))
        n = max(n, len(_as_str_list(sec.get("steps"))))
        subs = [
            sub
            for sub in (sec.get("subsections") or [])
            if isinstance(sub, dict)
            and (str(sub.get("title") or "").strip() or str(sub.get("desc") or "").strip())
        ]
        n = max(n, len(subs))
        best = max(best, n)
    return best


def footer_insight_text(brief: dict) -> str:
    """Insight/quote if authored; when sparse, reuse lead/last desc — never invent product copy."""
    if not insight_band_wanted(brief):
        return ""
    for key in ("insight", "quote"):
        v = str(brief.get(key) or "").strip()
        if v:
            return v
    has_tags = bool([t for t in (brief.get("tags") or []) if str(t).strip()])
    if not has_tags:
        for sec in secs(brief):
            if any(str(t).strip() for t in (sec.get("tags") or [])):
                has_tags = True
                break
    # Stretch geometry handles mild sparsity; only promote prose when thin + no chips
    if page_list_fuel(brief) >= 3 and has_tags:
        return ""
    if page_list_fuel(brief) >= 4:
        return ""
    lead = str(brief.get("lead") or "").strip()
    if len(lead) >= 16:
        # Leave room for insight_band_svg to clip by display width (was hard [:62])
        return lead[:120]
    for sec in reversed(secs(brief)):
        d = str(sec.get("desc") or "").strip()
        if len(d) >= 20:
            return d[:120]
    return ""


def insight_band_svg(
    text: str,
    *,
    y: int | None = None,
    h: int = 48,
    maxlen: int | None = None,
    tags: list[str] | None = None,
) -> str:
    """Retired: page-bottom gray rail removed. Overview lives in ``lead_svg`` (plain text)."""
    _ = (text, y, h, maxlen, tags)
    return ""


def _card_inset_media(
    sec: dict,
    brief: dict,
    i: int,
    x: float,
    y: float,
    w: float,
    header_h: float,
    media_h: float,
    color: str,
    *,
    pool: list[str] | None = None,
    slot_hrefs: list[str | None] | None = None,
    inset: float = 0,
    adapt: bool = True,
    h_lo: float | None = None,
    h_hi: float | None = None,
    band_split: bool | None = None,
    fit: str | None = None,
    min_aux: float | None = None,
) -> tuple[str, float]:
    """Photo/vector band **inside** a layered card (below color header).

    Returns ``(svg, before_plate_h)`` for ``paint_layered_card(..., before_plate=…)``.
    Default ``inset=0`` so rasters flush to the card's top-left under the header.
    When ``adapt`` and a raster is hung, height follows image aspect within lo/hi.
    """
    media_x = x + inset
    media_w = max(40.0, w - 2 * inset)
    href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
    mh = max(40.0, float(media_h))
    # Honor the caller's band height — default hi=200 used to inflate 三栏 inset
    # photos (~166px) and push body copy far below the image.
    hi = float(h_hi) if h_hi is not None else mh
    lo = float(h_lo) if h_lo is not None else min(hi, mh)
    if adapt and href:
        # Prefer actual split band height so body copy sits flush under the photo
        sec_d = sec if isinstance(sec, dict) else {}
        media_y = y + header_h + 8
        mode = fit if fit in ("meet", "slice", "width") else "meet"
        # Explicit no-split: fill band with photo only (no chips/aux under image).
        # slice → cover：整框铺满裁切（well==box）；meet → contain 居中；
        # width → 完整显示 + 尽量铺满：井高按源图宽高比撑到全宽所需高度（lo/hi 内），
        #          图片全宽完整入画，井高不够全宽时退化为 contain。
        if band_split is False:
            if mode == "width":
                wh = probe_image_wh(href)
                r = (
                    float(wh[0]) / float(wh[1])
                    if wh and wh[0] > 0 and wh[1] > 0
                    else 16.0 / 9.0
                )
                r = max(0.32, min(2.6, r))
                mh = max(lo, min(hi, media_w / r))
                mode = "meet"
            else:
                mh = max(lo, min(hi, mh))
            if mode == "slice":
                iw, ih = media_w, mh
                ix, iy = media_x, media_y
            else:
                iw, ih = fit_photo_well(media_w, mh, href)
                ix = media_x + max(0.0, (media_w - iw) / 2.0)
                iy = media_y + max(0.0, (mh - ih) / 2.0)
            svg = photo(
                int(round(ix)),
                int(round(iy)),
                int(round(iw)),
                int(round(ih)),
                href,
                fallback_theme=theme_for(sec_d, i),
                color=color,
                fit=mode,
                letterbox_fill=None,
                anchor="mid",
            )
            svg += f'<!-- media_layout:inset_cover img={iw:.0f}x{ih:.0f} well={media_w:.0f}x{mh:.0f} -->'
            return svg, mh + 2.0
        do_split = media_should_split(media_w, hi, href, sec_d)
        if do_split:
            split_kw = {} if min_aux is None else {"min_aux": float(min_aux)}
            _iw, img_h, _aw = media_split_geom(media_w, hi, href, **split_kw)
            mh = min(hi, img_h)
            svg = slot_media(
                sec,
                brief,
                i,
                int(media_x),
                int(media_y),
                int(media_w),
                int(mh),
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
                fit=mode,
                band_split=True,
                min_aux=min_aux,
                anchor="top",
            )
            return svg, mh + 2.0
        # Narrow wells: photo top, aux fills leftover in band
        aux_floor = float(min_aux) if min_aux is not None else 56.0
        g = media_with_aux_geom(
            media_w, hi, href, axis="vertical", min_aux=max(56.0, aux_floor), gutter=4.0
        )
        mh = float(g["used_h"]) if float(g["aux_h"]) >= 56.0 else float(g["img_h"])
        svg = paint_media_with_aux(
            media_x,
            media_y,
            media_w,
            hi,
            href,
            color,
            sec,
            brief,
            i,
            axis="vertical",
            min_aux=max(56.0, aux_floor),
            gutter=4.0,
            marker="inset",
            label_ink=BG,
            content_inset=10.0,
        )
        return svg, mh + 2.0
    elif h_hi is not None:
        mh = min(mh, float(h_hi))
    if mh <= 0:
        return "", 0.0
    # Flush media to body top (no +8 gap) so photo fills top-left under the color header
    media_y = y + header_h + 8
    mode = fit if fit in ("meet", "slice") else "meet"
    svg = slot_media(
        sec,
        brief,
        i,
        int(media_x),
        int(media_y),
        int(media_w),
        int(mh),
        color,
        pool=pool,
        slot_hrefs=slot_hrefs,
        fit=mode,
        band_split=band_split,
        min_aux=min_aux,
        anchor="top",
    )
    # Minimal gap under media so body copy moves up
    return svg, mh + 2.0


def _card_side_media(
    sec: dict,
    brief: dict,
    i: int,
    x: float,
    y: float,
    w: float,
    h: float,
    header_h: float,
    color: str,
    *,
    pool: list[str] | None = None,
    slot_hrefs: list[str | None] | None = None,
    side: str = "right",
    media_w: float = 128,
    inset: float = 10,
    gap: float = 10,
    foot_bar_h: float = 4,
    band_split: bool | None = None,
    fit: str = "meet",
) -> tuple[str, float, float]:
    """Vertical photo band inside a layered card (left or right of text).

    Photo top + adaptive aux below (``paint_media_with_aux``). Returns
    ``(svg, content_x, content_w)`` for ``paint_layered_card(..., side_plate=…)``.
    Pass ``band_split=False`` for meet-cover only (no chip aux under the side photo).
    """
    href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
    mw = max(72.0, float(media_w))
    body_top = y + header_h + 8
    media_y0 = body_top + 8
    max_h = fit_avail(y + h - foot_bar_h - 8 - media_y0)
    if side == "left":
        media_x = x + inset
        content_x = media_x + mw + gap
        content_w = fit_avail(x + w - inset - content_x)
    else:
        media_x = x + w - inset - mw
        content_x = x + inset
        content_w = fit_avail(media_x - gap - content_x)
    mode = fit if fit in ("meet", "slice") else "meet"
    sec_d = sec if isinstance(sec, dict) else {}
    if href and band_split is False:
        iw, ih = fit_photo_well(mw, max_h, href)
        ix = media_x + max(0.0, (mw - iw) / 2.0)
        iy = media_y0 + max(0.0, (max_h - ih) / 2.0)
        svg = photo(
            int(round(ix)),
            int(round(iy)),
            int(round(iw)),
            int(round(ih)),
            href,
            fallback_theme=theme_for(sec_d, i),
            color=color,
            fit=mode,
            letterbox_fill=None,
            anchor="mid",
        )
        svg += (
            f'<!-- media_layout:side_cover img={iw:.0f}x{ih:.0f} '
            f'well={mw:.0f}x{max_h:.0f} -->'
        )
        return svg, content_x, content_w
    if href:
        svg = paint_media_with_aux(
            media_x,
            media_y0,
            mw,
            max_h,
            href,
            color,
            sec,
            brief,
            i,
            axis="vertical",
            min_aux=56.0,
            gutter=4.0,
            marker="side",
        )
    else:
        svg = slot_media(
            sec,
            brief,
            i,
            int(media_x),
            int(media_y0),
            int(mw),
            int(max_h),
            color,
            pool=pool,
            slot_hrefs=slot_hrefs,
            band_split=False,
            fit=mode,
            anchor="top",
        )
    return svg, content_x, content_w


def _card_foot_media(
    sec: dict,
    brief: dict,
    i: int,
    x: float,
    y: float,
    w: float,
    h: float,
    color: str,
    *,
    media_h: float = 140,
    pool: list[str] | None = None,
    slot_hrefs: list[str | None] | None = None,
    inset: float = 10,
    foot_bar_h: float = 4,
    adapt: bool = True,
    h_lo: float = 112,
    h_hi: float = 168,
    band_split: bool | None = None,
    fit: str = "meet",
) -> tuple[str, float]:
    """Landscape foot band: photo top + adaptive aux (same rule as other media cols).

    ``band_split=False`` → meet-cover only (centered, no chip/aux under the photo).
    """
    media_x = x + inset
    media_w = max(40.0, w - 2 * inset)
    href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
    gap_above = 6.0
    mode = fit if fit in ("meet", "slice") else "meet"
    # Explicit cover: fill the foot well with a centered meet photo — no tag chips
    if band_split is False and href:
        mh = max(float(h_lo), min(float(h_hi), float(media_h) if media_h > 0 else float(h_hi)))
        iw, ih = fit_photo_well(media_w, mh, href)
        media_y = y + h - foot_bar_h - 2 - mh
        ix = media_x + max(0.0, (media_w - iw) / 2.0)
        iy = media_y + max(0.0, (mh - ih) / 2.0)
        sec_d = sec if isinstance(sec, dict) else {}
        svg = photo(
            int(round(ix)),
            int(round(iy)),
            int(round(iw)),
            int(round(ih)),
            href,
            fallback_theme=theme_for(sec_d, i),
            color=color,
            fit=mode,
            letterbox_fill=None,
            anchor="mid",
        )
        svg += (
            f'<!-- media_layout:foot_cover img={iw:.0f}x{ih:.0f} '
            f'well={media_w:.0f}x{mh:.0f} -->'
        )
        return svg, mh + gap_above
    if adapt and href:
        # Fit photo first inside h_hi; leftover under photo → aux (may grow foot).
        slot_h = float(h_hi) + 80.0
        g = media_with_aux_geom(
            media_w, slot_h, href, axis="vertical", min_aux=56.0, gutter=4.0
        )
        used = float(g["used_h"])
        media_y = y + h - foot_bar_h - 2 - used
        svg = paint_media_with_aux(
            media_x,
            media_y,
            media_w,
            used,
            href,
            color,
            sec,
            brief,
            i,
            axis="vertical",
            min_aux=56.0,
            gutter=4.0,
            marker="foot",
        )
        return svg, used + gap_above
    mh = float(media_h)
    if mh <= 0:
        return "", 0.0
    media_y = y + h - foot_bar_h - 2 - mh
    svg = slot_media(
        sec,
        brief,
        i,
        int(media_x),
        int(media_y),
        int(media_w),
        int(mh),
        color,
        pool=pool,
        slot_hrefs=slot_hrefs,
        fit=mode,
        band_split=False,
    )
    return svg, mh + gap_above


def layout_two_col_1(brief: dict, page_num: int) -> str:
    """二栏页-1 / 配图 — 栏内或栏上配图 + F-28 分层栈。

    - ``二栏页-1``：图在**栏框内**（色头下顶图带）
    - ``二栏页-配图``：图在**栏框上**（顶图带压在色头卡上方，脸更「配图」）
    Scene rasters use meet + aspect-adapted band height (no ultra-flat slots).
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)
    insight = footer_insight_text(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    cols = [s[i] if i < len(s) else {"section_title": "", "desc": ""} for i in range(2)]
    pool = raster_pool(brief, cols)
    slot_hrefs = assign_slot_rasters(brief, cols)
    role = variant_role(brief)
    photo_on_frame = role == "photo"  # 配图 = 框上；1 = 框内
    badge = "配图" if photo_on_frame else "概要"
    blocks = []
    gap, col_w = 24, 580
    page_top = lead_body_y(has_lead, without=112)
    header_h = 48
    body_limit = (band_top - 10 if insight else safe_bottom())
    for i in range(2):
        sec = cols[i]
        x = 40 + i * (col_w + gap)
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        title = sec_title(sec) or f"要点{i + 1}"
        tags = tags_for_chips(sec, brief, n=3, col_i=i, n_cols=2)
        pts = body_list_of(sec, 4)
        href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
        media_w = col_w  # full column for 框上；inset uses col_w-20 via helper
        default_h = 200 if photo_on_frame else (188 if (pts or tags) else 200)
        lo, hi = (168, 248) if photo_on_frame else (160, 240)
        if href:
            _pw, media_h = fit_photo_well(
                media_w - (0 if photo_on_frame else 20), hi, href
            )
        else:
            media_h = default_h
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        if photo_on_frame:
            # 框上图：media sits on top of the color-header card
            media_svg = slot_media(
                sec,
                brief,
                i,
                int(x),
                int(page_top),
                int(col_w),
                int(media_h),
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
                fit="meet",
                anchor="top",
            )
            card_y = page_top + media_h + 10
            card_h = fit_h(card_y, body_limit - card_y)
            blocks.append(
                media_svg
                + paint_layered_card(
                    x,
                    card_y,
                    col_w,
                    card_h,
                    color=color,
                    soft=soft,
                    title=title,
                    desc=str(sec.get("desc") or ""),
                    points=pts,
                    tags=tags,
                    badge=badge,
                    idx=f"0{i + 1}",
                    icon_name=iname,
                    max_points=6,
                    header_h=header_h,
                )
            )
        else:
            card_h = fit_h(page_top, body_limit - page_top)
            media_svg, media_plate_h = _card_inset_media(
                sec,
                brief,
                i,
                x,
                page_top,
                col_w,
                header_h,
                media_h,
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
                h_lo=lo,
                h_hi=hi,
            )
            blocks.append(
                paint_layered_card(
                    x,
                    page_top,
                    col_w,
                    card_h,
                    color=color,
                    soft=soft,
                    title=title,
                    desc=str(sec.get("desc") or ""),
                    points=pts,
                    tags=tags,
                    badge=badge,
                    idx=f"0{i + 1}",
                    icon_name=iname,
                    max_points=6,
                    header_h=header_h,
                    before_plate=media_svg,
                    before_plate_h=media_plate_h,
                )
            )
    if insight:
        blocks.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(blocks), page_num)


def variant_of(brief: dict) -> str:
    return str((brief or {}).get("variant") or "").strip()


def variant_role(brief: dict) -> str:
    """Alias flavor for shared renderers — drives chrome/copy deltas (not new layouts)."""
    v = variant_of(brief)
    if "论点" in v:
        return "argument"
    if "强调" in v:
        return "emphasize"
    if "横幅" in v:
        return "banner"
    if "指标对" in v:
        return "kpi_pair"
    if "指标" in v:
        return "kpi"
    if "矩阵" in v:
        return "matrix"
    if "密阶段" in v:
        return "dense_timeline"
    if "表说明" in v:
        return "table_caption"
    if "全宽" in v and "表格" in v:
        return "table_wide"
    if "配图" in v or "片感" in v or "左文右图" in v:
        return "photo"
    if "标准" in v and "时序" in v:
        return "timeline_standard"
    return ""


def _metric_hero_card(
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    color: str,
    soft: str,
    title: str,
    metric: str,
    desc: str,
    points: list[str],
    tags: list[str],
    idx: str,
    icon_name: str = "",
    badge: str = "强调",
    progress: float | None = None,
) -> str:
    """Punch card: huge KPI header + 主张 plate + meter + 2×2 point tiles + chips.

    Used by 二栏/三栏「强调」so they do not read as F-28 概要 twins — denser body,
    still metric-led (not layered 概要 header).
    """
    from svg_icons import icon_centered

    header_h = 100.0 if w >= 360 else 88.0
    metric = clip_label(str(metric or "").strip(), 10)
    if metric in ("—", "-", "–", "－"):
        metric = ""
    title = clip_label(str(title or "").strip() or "要点", max(4, chars_fit(w - 48, 16)))
    pts = [str(p).strip() for p in (points or []) if str(p).strip()][:4]
    tags = [str(t).strip() for t in (tags or []) if str(t).strip()][:3]
    ink = ink_on(color)
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="{header_h}" fill="{color}"/>',
        header_idx_pill(x, y, w, header_h, idx, size=11, pill_w=34, pill_h=20, right_pad=12, fill=ink["title"]),
        f'<text x="{x + 18:.1f}" y="{y + 22:.1f}" font-family="{e(FONT)}" font-size="11" '
        f'font-weight="700" fill="{ink["title"]}" opacity="0.85">{e(badge)}</text>',
    ]
    # KPI stands alone; icon sits on the title row (「经营必达」), not beside the number.
    title_size = 14
    title_strip_h = 26.0 if metric else 32.0
    title_strip_y = y + header_h - title_strip_h - 4
    title_optic = text_optic_vcenter(title_strip_y, title_strip_h, title_size)
    title_base = text_baseline_vcenter(title_strip_y, title_strip_h, title_size)
    icon_cx = x + 32
    title_x = x + (52 if icon_name else 18)
    if metric:
        msz = 20 if w >= 340 else 18
        parts.append(
            f'<text x="{x + 18:.1f}" y="{y + 58:.1f}" font-family="{e(FONT)}" font-size="{msz}" '
            f'font-weight="700" fill="{ink["title"]}">{e(metric)}</text>'
        )
    if icon_name:
        parts.append(
            f'<circle cx="{icon_cx:.1f}" cy="{title_optic:.1f}" r="11" fill="{ink["title"]}" opacity="0.18"/>'
        )
        parts.append(icon_centered(icon_name, icon_cx, title_optic, 15, fill=ink["title"]))
    parts.append(
        f'<text x="{title_x:.1f}" y="{title_base:.1f}" font-family="{e(FONT)}" font-size="{title_size}" '
        f'font-weight="700" fill="{ink["title"]}">{e(title)}</text>'
    )
    body_top = y + header_h
    body_h = fit_avail(h - header_h - 4)
    chip_reserve = 36 if tags else 12
    bot = y + h - chip_reserve
    pad = 10.0
    bx = x + pad
    bw = w - 2 * pad
    parts.append(
        f'<rect x="{bx}" y="{body_top + 6}" width="{bw}" height="{body_h - 10}" fill="{soft}"/>'
    )
    inner_x = bx + 8
    inner_w = bw - 16
    parts.append(
        f'<rect x="{inner_x}" y="{body_top + 12}" width="{inner_w}" '
        f'height="{max(40.0, bot - (body_top + 12) - 4):.1f}" rx="6" fill="{LIGHT}"/>'
    )
    yy = body_top + 18
    dlines = format_point_lines(str(desc or "").strip(), max(8, chars_fit(inner_w - 16, 12)), max_lines=2)
    if dlines:
        plate, yy = _desc_plate(
            inner_x + 6,
            yy,
            inner_w - 12,
            dlines,
            color=color,
            soft=soft,
            badge="主张",
            text_size=12,
            line_h=15,
            pad=5,
            rx=5,
            max_h=62,
        )
        if plate:
            parts.append(plate)
    if progress is not None and yy + 20 < bot:
        parts.append(
            labeled_meter_row(
                inner_x + 8,
                yy + 2,
                inner_w - 16,
                float(progress),
                label="达标",
                color=color,
                track=MED,
                bar_h=7,
                label_w=36,
            )
        )
        yy += 22
    if pts and yy + 28 < bot:
        n_pt = min(4, len(pts))
        parts.append(
            f'<text x="{inner_x + 8:.1f}" y="{yy + 10:.1f}" font-family="{e(FONT)}" font-size="10" '
            f'font-weight="700" fill="{color}">关键要点 · {n_pt}</text>'
        )
        yy += 16
        gap_t = 8.0
        cols_n = 2 if inner_w >= 200 else 1
        rows_n = max(1, (n_pt + cols_n - 1) // cols_n)
        tw = (inner_w - 12 - gap_t * (cols_n - 1)) / cols_n
        land_reserve = 58.0
        avail_t = max(52.0, bot - land_reserve - 8 - yy)
        th = max(64.0, min(112.0, (avail_t - gap_t * (rows_n - 1)) / rows_n))
        copy_w = max(48.0, tw - 42)
        t_size = 11 if tw < 180 else (12 if tw < 220 else 13)
        title_budget = max(6, chars_fit(copy_w - 8, t_size))
        if tw < 180:
            title_budget = min(9, title_budget)
        body_budget = max(8, chars_fit(copy_w - 4, 11))
        tile_bot = yy
        for j, pt in enumerate(pts[:n_pt]):
            tx = inner_x + 6 + (j % cols_n) * (tw + gap_t)
            ty = yy + (j // cols_n) * (th + gap_t)
            tile_bot = max(tile_bot, ty + th)
            if ty + 20 > bot:
                break
            raw = str(pt).strip()
            split = re.split(r"[：:]", raw, maxsplit=1)
            if len(split) == 2 and split[0].strip() and split[1].strip():
                head, body = split[0].strip(), split[1].strip()
            else:
                head, body = raw, ""
            t_lines = format_point_lines(head, title_budget, max_lines=2)
            b_lines = (
                format_point_lines(body, body_budget, max_lines=2 if th >= 78 else 1) if body else []
            )
            num_strip_h = 22.0
            num_cy = text_optic_vcenter(ty + 6, num_strip_h, 11)
            num_base = text_baseline_vcenter(ty + 6, num_strip_h, 11)
            parts.append(
                f'<rect x="{tx:.1f}" y="{ty:.1f}" width="{tw:.1f}" height="{th:.1f}" '
                f'rx="5" fill="{BG}"/>'
                f'<rect x="{tx:.1f}" y="{ty + 6:.1f}" width="4" height="{max(14.0, th - 12):.1f}" '
                f'rx="2" fill="{color}"/>'
                f'<circle cx="{tx + 20:.1f}" cy="{num_cy:.1f}" r="9" fill="{soft}"/>'
                f'<text x="{tx + 20:.1f}" y="{num_base:.1f}" '
                f'text-anchor="middle" font-family="{e(FONT)}" font-size="11" font-weight="700" '
                f'fill="{color}">{j + 1}</text>'
            )
            copy_x = tx + 34
            # Direct <text> (not tlines) so 16/14 pitch is not clamped to MIN_LEADING=20.
            ty_text = ty + 18
            for li, line in enumerate(t_lines[:2]):
                parts.append(
                    f'<text x="{copy_x:.1f}" y="{ty_text + li * 16:.1f}" font-family="{e(FONT)}" '
                    f'font-size="{t_size}" font-weight="700" fill="{G1}">{e(line)}</text>'
                )
            if b_lines:
                by = ty_text + 16 * max(1, len(t_lines[:2])) + 4
                if by + (len(b_lines) - 1) * 14 > ty + th - 8:
                    b_lines = []
                for li, line in enumerate(b_lines):
                    parts.append(
                        f'<text x="{copy_x:.1f}" y="{by + li * 14:.1f}" font-family="{e(FONT)}" '
                        f'font-size="11" fill="{MUTED}">{e(line)}</text>'
                    )
        # Stretch 落地 plate to the chip row so the column does not go hollow
        land_top = tile_bot + 8
        land_h = bot - land_top - 2
        if land_h >= 48:
            land = str(desc or "").strip()
            if "；" in land:
                land = land.split("；", 1)[-1].strip()
            land_lines = format_point_lines(
                land or "未达标当日升级，缺口进周会。",
                max(8, chars_fit(inner_w - 24, 12)),
                # F-85: 行数按板高实算(首行基线+42,行距20,底部留4);写死 2/3 行会穿出板底
                max_lines=max(1, min(3, int(land_h - 46) // 20 + 1)),
            )
            px, pw = inner_x + 6, inner_w - 12
            parts.append(
                f'<rect x="{px:.1f}" y="{land_top:.1f}" width="{pw:.1f}" height="{land_h:.1f}" '
                f'rx="5" fill="{soft}"/>'
            )
            parts.append(
                f'<rect x="{px + 6:.1f}" y="{land_top + 8:.1f}" width="36" height="14" rx="3" fill="{color}"/>'
                + color_block_text(px + 24, land_top + 8, 14, "落地", size=9, fill=BG)
            )
            if land_lines:
                text_top = land_top + 30
                parts.append(
                    tlines(
                        px + 6,
                        text_top + 12,
                        land_lines,
                        size=12,
                        fill=MUTED,
                        leading=16,
                        max_lines=len(land_lines),
                    )
                )
    if tags:
        parts.append(
            paint_chip_row(
                inner_x + 4,
                y + h - 30,
                inner_w - 8,
                tags,
                color=color,
                soft=BG,
                h=22,
                max_n=3,
                cw_lo=64,
                cw_hi=110,
                gap=6,
                pad=0,
                clip_size=11,
            )
        )
    parts.append(f'<rect x="{x}" y="{y + h - 4}" width="{w}" height="4" fill="{color}"/>')
    return "\n".join(parts)


def layout_two_col_2(brief: dict, page_num: int) -> str:
    """二栏强调/论点 — F-28 via ``paint_layered_card`` (header/概要/编号要点/chip/insight).

    Shared renderer: ``论点`` prefers quote strip; ``强调`` = 分层卡关键要点（短标题：正文）。
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    role = variant_role(brief)
    # 强调也保留内容简介，避免栏卡顶到标题（压缩栏高换空气）
    if role == "emphasize" and not has_lead:
        fallback = str(brief.get("insight") or "").strip()
        if fallback:
            brief = {**brief, "lead": fallback.split("——")[0].strip() or fallback}
            has_lead = True
    # Dense cards must not wear a full-width footer rail; 总览 is title-under ``lead``.
    quote = ""
    insight = ""
    band_text = ""
    ins_h, band_top, top = _page_chrome(band_text, preferred=630, ins_h=48, has_lead=has_lead)
    card_bot = (band_top - 12) if band_text else safe_bottom()
    card_h = fit_h(top, card_bot - top)
    badge = "论点" if role == "argument" else ("强调" if role == "emphasize" else "概要")
    header_h = 52 if role == "emphasize" else (60 if role == "argument" else 64)
    title_size = 14
    cols = []
    if role == "emphasize":
        from svg_icons import resolve_icon

        # F-28 分层卡：关键要点 = 短标题 + 说明正文（不再用 KPI 大方块 2×2 只露标题）
        cols.append("<!-- layout_kind:emphasize -->")
        for i, sec in enumerate((left, right)):
            fuel = section_card_fuel(sec, brief, i, n_cols=2, n_pts=6, n_tags=3, title_fallback=f"要点{i + 1}")
            iname = resolve_icon(theme=theme_for(sec, i), title=fuel["title_raw"])
            cols.append(
                paint_layered_card(
                    40 + i * 620,
                    top,
                    580,
                    card_h,
                    color=fuel["color"],
                    soft=fuel["soft"],
                    title=fuel["title_raw"],
                    desc=fuel["desc"],
                    points=fuel["pts"],
                    tags=fuel["tags"],
                    idx=fuel["idx"],
                    icon_name=iname,
                    badge="强调",
                    header_h=header_h,
                    title_size=title_size,
                    max_points=6,
                )
            )
    else:
        if role == "argument":
            cols.append("<!-- layout_kind:argument -->")
            # Debate polarity: 主张 = solid color claim poster; 反方 = outline counter card
            for i, sec in enumerate((left, right)):
                fuel = section_card_fuel(
                    sec, brief, i, n_cols=2, n_pts=5, n_tags=3, title_fallback=f"要点{i + 1}"
                )
                x = 40 + i * 620
                if i == 0:
                    ink = ink_on(fuel["color"])
                    claim_src = str(fuel["desc"] or fuel["title_raw"] or "").strip()
                    claim_w = 520.0
                    claim_lines = format_point_lines(
                        claim_src, max(12, chars_fit(claim_w, 16)), max_lines=3, ellipsis=False
                    )
                    if not claim_lines:
                        claim_lines = format_point_lines(
                            claim_src, max(12, chars_fit(claim_w, 16)), max_lines=4, ellipsis=False
                        )
                    title_lines = format_point_lines(
                        fuel["title_raw"], max(8, chars_fit(claim_w, 22)), max_lines=1, ellipsis=False
                    )
                    if not title_lines:
                        title_lines = format_point_lines(
                            fuel["title_raw"], max(8, chars_fit(claim_w, 22)), max_lines=2, ellipsis=False
                        )
                    title_sz = 22.0
                    title_svg = ""
                    for ti, tline in enumerate(title_lines[:2]):
                        title_svg += (
                            f'<text x="{x + 28}" y="{top + 72 + ti * 26}" font-family="{e(FONT)}" '
                            f'font-size="{title_sz}" font-weight="700" fill="{ink["title"]}">{e(tline)}</text>'
                        )
                    title_block_h = 26 * max(1, len(title_lines[:2])) if title_lines else 0
                    claim_y0 = top + 92 + max(0, title_block_h - 26) + 8
                    claim_svg = ""
                    for li, line in enumerate(claim_lines):
                        claim_svg += (
                            f'<text x="{x + 28}" y="{claim_y0 + li * 22}" font-family="{e(FONT)}" '
                            f'font-size="16" font-weight="700" fill="{ink["title"]}">{e(line)}</text>'
                        )
                    claim_h = 22 * max(1, len(claim_lines))
                    cols.append(
                        f'<rect x="{x}" y="{top}" width="580" height="{card_h}" fill="{fuel["color"]}"/>'
                        f'<text x="{x + 28}" y="{top + 36}" font-family="{e(FONT)}" font-size="13" '
                        f'font-weight="700" fill="{ink["title"]}" opacity="0.85">主张</text>'
                        f'<text x="{x + 62}" y="{top + 36}" font-family="{e(FONT)}" font-size="11" '
                        f'font-weight="700" fill="{ink["title"]}" opacity="0.55">ARGUE</text>'
                        + title_svg
                        + (
                            f'<rect x="{x + 28}" y="{top + 72 + title_block_h}" width="64" height="4" '
                            f'fill="{ink["title"]}" opacity="0.45"/>'
                            if title_block_h
                            else ""
                        )
                        + claim_svg
                        + _numbered_rows(
                            x + 24,
                            claim_y0 + claim_h + 8,
                            532,
                            top + card_h - 44,
                            fuel["pts"],
                            color=ink["title"],
                            wash=_hex_to_rgba(ink["title"], 0.12),
                            max_items=6,
                            font_size=13,
                            row_min=40,
                            circle_r=11,
                            header_dy=20,
                            text_fill=ink["body"],
                            num_fill=ink["title"],
                            title_fill=ink["title"],
                            hard_bottom=top + card_h,
                            fill_slack=True,
                            slack_max_row=KP_ROW_CAP,
                        )[0]
                        + paint_chip_row(
                            x + 20,
                            top + card_h - 34,
                            540,
                            fuel["tags"],
                            color=fuel["color"],
                            soft=BG,
                            h=24,
                            max_n=3,
                            cw_lo=100,
                            cw_hi=150,
                            gap=8,
                            pad=8,
                        )
                    )
                else:
                    cols.append(
                        f'<rect x="{x}" y="{top}" width="580" height="{card_h}" fill="{BG}"/>'
                        f'<rect x="{x}" y="{top}" width="580" height="{card_h}" fill="none" '
                        f'stroke="{fuel["color"]}" stroke-width="3"/>'
                        f'<rect x="{x}" y="{top}" width="12" height="{card_h}" fill="{fuel["color"]}"/>'
                        + paint_layered_card(
                            x + 12,
                            top,
                            568,
                            card_h,
                            color=fuel["color"],
                            soft=fuel["soft"],
                            title=fuel["title_raw"],
                            desc=fuel["desc"],
                            points=fuel["pts"],
                            tags=fuel["tags"],
                            badge="反方",
                            idx=fuel["idx"],
                            icon_name=fuel["icon"],
                            max_points=5,
                            header_h=56,
                            foot_bar_h=0,
                            title_size=14,
                            icon_r=15,
                            right_reserve=52,
                            idx_size=13,
                            pill_w=44,
                            pill_h=22,
                            body_inset=16,
                            plate_pad=20,
                            rows_pad=20,
                            chip_h=24,
                            chip_cw_lo=96,
                            chip_cw_hi=140,
                            row_font=12,
                            row_min=30,
                            max_desc_lines=2,
                            card_stroke=False,
                        )
                    )
            # Gutter mark only — no disk overlapping the cards (gap is 40px)
            mid_x = 640
            cols.append(
                f'<line x1="{mid_x}" y1="{top + 18}" x2="{mid_x}" y2="{top + card_h - 18}" '
                f'stroke="{MED}" stroke-width="1" opacity="0.45"/>'
                f'<text x="{mid_x}" y="{top + 14}" text-anchor="middle" font-family="{e(FONT)}" '
                f'font-size="11" font-weight="700" fill="{G2}">辩</text>'
            )
        else:
            cols.append("<!-- layout_kind:two_stack -->")
            for i, sec in enumerate((left, right)):
                fuel = section_card_fuel(
                    sec, brief, i, n_cols=2, n_pts=5, n_tags=3, title_fallback=f"要点{i + 1}"
                )
                cols.append(
                    _index_rail_poster(
                        40 + i * 620,
                        top,
                        580,
                        card_h,
                        color=fuel["color"],
                        soft=fuel["soft"],
                        title=fuel["title_raw"],
                        desc=fuel["desc"],
                        points=fuel["pts"],
                        tags=fuel["tags"],
                        idx=fuel["idx"],
                        icon_name=fuel["icon"],
                        badge="主张" if i == 0 else "落地",
                        max_points=5,
                    )
                )
    band = ""
    if quote:
        band = accent_band(40, band_top, 1200, ins_h, quote, size=16, rx=10)
    elif insight:
        band = insight_band_svg(insight, y=band_top, h=ins_h)
    return page_svg(title_header(brief)[0], "\n".join(cols) + band, page_num)


def layout_three_col_1(brief: dict, page_num: int) -> str:
    """三栏-1 / 强调 / 横幅 — three distinct silhouettes, not badge-only twins.

    - 三栏页-1: index-rail posters (tall 01/02/03 stripe, no F-28 color header)
    - 强调: F-28 分层卡（概要 + 编号关键要点「短标题：正文」），与二栏强调同构
    - 横幅: full-width statement ribbon + three compact cards
    """
    from svg_icons import resolve_icon

    s = secs(brief)[:3]
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    role = variant_role(brief)
    lead = str(brief.get("lead") or "").strip()
    if role == "emphasize" and not lead:
        # Prefer authored 内容简介; else a short fallback so cards clear the title.
        lead = str(brief.get("insight") or "三条硬指标上墙：经营、交付、组织按周对账。").strip()
        lead = lead.split("——")[0].strip() or lead
    elif role == "banner" and not lead:
        lead = str(brief.get("insight") or brief.get("quote") or "本季三条并行主线，按阶段验收。").strip()
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + ("" if role == "banner" else lead_svg(str(lead)))
    top = content_top(bool(lead) and role != "banner", with_lead=None, without=112)
    if role == "banner":
        top = content_top(False, with_lead=None, without=112)
    card_bot = (band_top - 10) if insight else safe_bottom()
    parts: list[str] = []
    if role == "banner":
        banner_h = 72.0
        banner_txt = str(lead).strip() or str(brief.get("quote") or "").strip()
        parts.append("<!-- layout_kind:banner -->")
        parts.append(
            f'<rect x="40" y="{top}" width="1200" height="{banner_h}" fill="{G1}"/>'
            f'<rect x="40" y="{top}" width="8" height="{banner_h}" fill="{ACC}"/>'
            f'<text x="64" y="{top + 28:.1f}" font-family="{e(FONT)}" '
            f'font-size="12" font-weight="700" fill="{BG}" opacity="0.8">横幅 · BANNER</text>'
        )
        blines = format_point_lines(banner_txt, max(12, chars_fit(1120, 18)), max_lines=2)
        for li, line in enumerate(blines[:2]):
            parts.append(
                f'<text x="64" y="{top + 50 + li * 18:.1f}" font-family="{e(FONT)}" '
                f'font-size="17" font-weight="700" fill="{BG}">{e(line)}</text>'
            )
        top = top + banner_h + 14
    card_h = fit_h(top, card_bot - top)
    if role == "emphasize":
        parts.append("<!-- layout_kind:emphasize -->")
        for i, sec in enumerate(s):
            x = 40 + i * 400
            fuel = section_card_fuel(
                sec, brief, i, n_cols=3, n_pts=6, n_tags=3, title_fallback=f"要点{i + 1}"
            )
            iname = resolve_icon(theme=theme_for(sec, i), title=fuel["title_raw"])
            parts.append(
                paint_layered_card(
                    x,
                    top,
                    380,
                    card_h,
                    color=fuel["color"],
                    soft=fuel["soft"],
                    title=fuel["title_raw"],
                    desc=fuel["desc"],
                    points=fuel["pts"],
                    tags=fuel["tags"],
                    idx=fuel["idx"],
                    icon_name=iname,
                    badge="强调",
                    header_h=48,
                    title_size=13,
                    max_points=6,
                )
            )
    elif role == "banner":
        # Flag posters: color mast + white body (not twin F-28 headers)
        for i, sec in enumerate(s):
            x = 40 + i * 400
            fuel = section_card_fuel(
                sec, brief, i, n_cols=3, n_pts=6, n_tags=2, title_fallback=f"要点{i + 1}"
            )
            parts.append(
                _index_rail_poster(
                    x,
                    top,
                    380,
                    card_h,
                    color=fuel["color"],
                    soft=fuel["soft"],
                    title=fuel["title_raw"],
                    desc=fuel["desc"],
                    points=fuel["pts"],
                    tags=fuel["tags"],
                    idx=fuel["idx"],
                    icon_name=fuel["icon"],
                    badge="横幅",
                    max_points=6,
                )
            )
    else:
        parts.append("<!-- layout_kind:three_stack -->")
        for i, sec in enumerate(s):
            x = 40 + i * 400
            fuel = section_card_fuel(
                sec, brief, i, n_cols=3, n_pts=6, n_tags=3, title_fallback=f"要点{i + 1}"
            )
            parts.append(
                _index_rail_poster(
                    x,
                    top,
                    380,
                    card_h,
                    color=fuel["color"],
                    soft=fuel["soft"],
                    title=fuel["title_raw"],
                    desc=fuel["desc"],
                    points=fuel["pts"],
                    tags=fuel["tags"],
                    idx=fuel["idx"],
                    icon_name=fuel["icon"],
                    badge="概要",
                    max_points=6,
                )
            )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def layout_three_col_2(brief: dict, page_num: int) -> str:
    """三栏页-2 / 指标 — 栏内顶图带 + F-28 分层栈（图在色头下、框内）。

    栏宽 ~380：禁止图+辅区拆栏（辅区会变成 <160px 竖井把长文挤爆）。整幅
    ``meet`` 顶图，正文只走卡内摘要/关键要点。``三栏页-配图`` 用上文下图。
    """
    from svg_icons import resolve_icon

    s = secs(brief)[:3]
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    role = variant_role(brief)
    lead = brief.get("lead") or ""
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + lead_svg(str(lead))
    top = content_top(bool(lead), with_lead=None, without=112)
    pool = raster_pool(brief, s)
    slot_hrefs = assign_slot_rasters(brief, s)
    cols = []
    header_h = 44
    for i, sec in enumerate(s):
        x = 40 + i * 400
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        pts = body_list_of(sec, 6)
        tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=3)
        if role == "kpi":
            media_h = 120 if (pts or tags) else 140
            badge = "指标"
        else:
            media_h = 128 if (pts or tags) else 148
            badge = "概要"
        body_limit = (band_top - 10) if insight else safe_bottom()
        card_h = fit_h(top, body_limit - top)
        media_svg, media_plate_h = _card_inset_media(
            sec,
            brief,
            i,
            x,
            top,
            380,
            header_h,
            media_h,
            color,
            pool=pool,
            slot_hrefs=slot_hrefs,
            h_lo=max(96.0, media_h - 16),
            h_hi=200.0,
            band_split=False,
            fit="width",
        )
        title = sec_title(sec) or f"要点{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        cols.append(
            paint_layered_card(
                x,
                top,
                380,
                card_h,
                color=color,
                soft=soft,
                title=title,
                desc=str(sec.get("desc") or ""),
                points=pts,
                tags=tags,
                badge=badge,
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=6,
                header_h=header_h,
                before_plate=media_svg,
                before_plate_h=media_plate_h,
            )
        )
    if insight:
        cols.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(cols), page_num)


def layout_three_col_photo(brief: dict, page_num: int) -> str:
    """三栏页-配图 — 栏内上文下图（非顶图带、非侧竖图、非主图马赛克）。

    Each column: color header + F-28 text stack + landscape foot media inside the card.
    Suits common photo aspect ratios better than tall side strips.
    """
    from svg_icons import resolve_icon

    s = secs(brief)[:3]
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    lead = brief.get("lead") or ""
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + lead_svg(str(lead))
    top = content_top(bool(lead), with_lead=None, without=112)
    pool = raster_pool(brief, s)
    slot_hrefs = assign_slot_rasters(brief, s)
    cols: list[str] = []
    header_h = 44
    col_w = 380
    for i, sec in enumerate(s):
        x = 40 + i * 400
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        # Prefer authored points; photo cols skip tag chips (they steal foot/body room
        # and often just echo the section title like「原图 / 无边框」).
        pts = body_list_of(sec, 6)
        href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
        tags: list[str] = [] if href else tags_for_chips(sec, brief, n=2, col_i=i, n_cols=3)
        body_limit = (band_top - 10) if insight else safe_bottom()
        card_h = fit_h(top, body_limit - top)
        # Landscape meet-cover foot — keep room for 3–4 关键要点 above the photo
        media_h = 160 if pts else 188
        foot_svg, foot_h = _card_foot_media(
            sec,
            brief,
            i,
            x,
            top,
            col_w,
            card_h,
            color,
            media_h=media_h,
            pool=pool,
            slot_hrefs=slot_hrefs,
            h_lo=148,
            h_hi=172,
            band_split=False,
            fit="meet",
        )
        title = sec_title(sec) or f"要点{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        cols.append(
            paint_layered_card(
                x,
                top,
                col_w,
                card_h,
                color=color,
                soft=soft,
                title=title,
                desc=str(sec.get("desc") or ""),
                points=pts,
                tags=tags,
                badge="配图",
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=4 if href else 6,
                header_h=header_h,
                foot_plate=foot_svg,
                foot_plate_h=foot_h,
                max_desc_lines=1,
            )
        )
    if insight:
        cols.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(cols), page_num)


def layout_four_matrix(brief: dict, page_num: int) -> str:
    """2×2 decision matrix — axis + one action + desc + stacked points. No photos.

    One layer per quadrant (no nested 决策板 / 2×2 瓦叠 chip). Distinct from SWOT.
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = (secs(brief)[:4] + [{"section_title": "", "desc": ""}] * 4)[:4]
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    axis = 22.0
    grid_top = top + axis
    grid_bot = ((band_top - 10) if insight else safe_bottom()) - 4
    gutter = 22.0
    row_h = fit_avail((grid_bot - grid_top - gutter) / 2)
    bot_y = grid_top + row_h + gutter
    bot_h = fit_h(bot_y, grid_bot - bot_y)
    cell_w = 584.0
    gap_x = 1200.0 - 2 * cell_w
    positions = [
        (40, grid_top, row_h),
        (40 + cell_w + gap_x, grid_top, row_h),
        (40, bot_y, bot_h),
        (40 + cell_w + gap_x, bot_y, bot_h),
    ]
    mid_x = 40 + cell_w + gap_x / 2
    mid_y = grid_top + row_h + gutter / 2
    actions = ("优先扩面", "重点攻坚", "控制投入", "暂缓")
    axis_pair = ("高价值 · 易复制", "高价值 · 难复制", "低价值 · 易复制", "低价值 · 难复制")
    parts = [
        "<!-- layout_kind:matrix -->",
        f'<text x="{mid_x:.1f}" y="{top + 14:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="12" font-weight="700" fill="{DIM}">价值 ↑　·　可复制 →</text>',
        f'<text x="40" y="{grid_top - 6:.1f}" font-family="{e(FONT)}" font-size="11" fill="{DIM}">易复制</text>',
        f'<text x="1240" y="{grid_top - 6:.1f}" text-anchor="end" font-family="{e(FONT)}" '
        f'font-size="11" fill="{DIM}">难复制</text>',
    ]
    for i, (sec, (x, y, h)) in enumerate(zip(s, positions)):
        color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
        soft = CARD_SOFT[i % len(CARD_SOFT)]
        pts = body_list_of(sec, 4)
        action = actions[i]
        desc = str(sec.get("desc") or "").strip()
        # Don't repeat the action verb in the desc first clause
        if desc.startswith(action):
            desc = desc[len(action):].lstrip("：: ").strip() or desc
        tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=4)
        w = cell_w
        chip_h = 22 if tags else 0
        chip_y = y + h - (chip_h + 8 if tags else 8)
        parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>')
        parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="36" fill="{color}"/>')
        parts.append(
            f'<rect x="{x + 12:.1f}" y="{y + 9:.1f}" width="32" height="18" rx="9" fill="{BG}" opacity="0.22"/>'
            f'<text x="{x + 28:.1f}" y="{y + 22:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="10" font-weight="700" fill="{BG}">Q{i + 1}</text>'
            f'<text x="{x + 50:.1f}" y="{y + 23:.1f}" font-family="{e(FONT)}" font-size="13" '
            f'font-weight="700" fill="{BG}">{e(action)}</text>'
            f'<text x="{x + w - 14:.1f}" y="{y + 23:.1f}" text-anchor="end" font-family="{e(FONT)}" '
            f'font-size="11" fill="{BG}" opacity="0.90">{e(axis_pair[i])}</text>'
        )
        parts.append(f'<rect x="{x}" y="{y + 36}" width="6" height="{h - 36}" fill="{color}"/>')
        bx = x + 16
        bw = w - 28
        yy = y + 48
        dlines = format_point_lines(desc, max(12, chars_fit(bw, 13)), max_lines=1)
        if dlines:
            parts.append(
                f'<text x="{bx:.1f}" y="{yy + 12:.1f}" font-family="{e(FONT)}" '
                f'font-size="13" fill="{MUTED}">{e(dlines[0])}</text>'
            )
            yy += 22
        rows_bot = chip_y - 4
        if pts and yy + 24 < rows_bot:
            row_svg, _n = _numbered_rows(
                bx,
                yy,
                bw,
                rows_bot,
                pts[:4],
                color=color,
                wash=soft,
                max_items=4,
                font_size=12,
                circle_r=8,
                header_dy=14,
                row_min=22,
                hard_bottom=rows_bot,
                vcenter=True,
            )
            if row_svg:
                parts.append(row_svg)
        if tags:
            parts.append(
                paint_chip_row(
                    bx,
                    chip_y,
                    bw,
                    tags,
                    color=color,
                    soft=soft,
                    h=chip_h,
                    max_n=2,
                    cw_lo=64,
                    cw_hi=110,
                    gap=8,
                    pad=0,
                    clip_size=11,
                )
            )
    parts.append(f'<rect x="{mid_x - 1:.1f}" y="{grid_top}" width="2" height="{grid_bot - grid_top}" fill="{MED}"/>')
    parts.append(f'<rect x="40" y="{mid_y - 1:.1f}" width="1200" height="2" fill="{MED}"/>')
    parts.append(
        f'<circle cx="{mid_x:.1f}" cy="{mid_y:.1f}" r="16" fill="{G2}"/>'
        f'<text x="{mid_x:.1f}" y="{mid_y + 4:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="10" font-weight="700" fill="{BG}">矩阵</text>'
    )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)

def layout_four_col_1(brief: dict, page_num: int) -> str:
    """2×2 四栏 — 默认左图右文分层卡；``矩阵`` → ``layout_four_matrix``。"""
    role = variant_role(brief)
    if role == "matrix":
        return layout_four_matrix(brief, page_num)
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = [sec for sec in secs(brief)[:4] if (sec_title(sec) or sec.get("desc"))]
    if not s:
        s = [{"section_title": "", "desc": ""}]
    s_slots = (list(s) + [{"section_title": "", "desc": ""}] * 4)[:4]
    slot_hrefs = assign_slot_rasters(brief, s_slots)
    pool = raster_pool(brief, s_slots)
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    grid_top = top
    grid_bot = band_top - 10
    mid_gap = 14.0
    row_h = fit_avail((grid_bot - grid_top - mid_gap) / 2)
    bot_y = grid_top + row_h + mid_gap
    bot_h = fit_h(bot_y, grid_bot - bot_y)
    col_gap = 20
    cell_w = 580
    positions = [
        (40, grid_top, row_h),
        (40 + cell_w + col_gap, grid_top, row_h),
        (40, bot_y, bot_h),
        (40 + cell_w + col_gap, bot_y, bot_h),
    ]
    cells = ["<!-- layout_kind:quad_lr -->"]
    n = len(s_slots)
    badge = "价值"
    header_h = 44
    for i, (sec, (x, y, h)) in enumerate(zip(s_slots, positions)):
        fuel = section_card_fuel(
            sec, brief, i, n_cols=max(1, n), n_pts=5, n_tags=2, title_fallback=f"场景{i + 1}", use_body_list=False
        )
        side_svg, content_x, content_w = _card_side_media(
            sec,
            brief,
            i,
            x,
            y,
            cell_w,
            h,
            header_h,
            fuel["color"],
            pool=pool,
            slot_hrefs=slot_hrefs,
            side="left",
            media_w=200,
            inset=8,
            gap=10,
        )
        cells.append(
            paint_layered_card(
                x,
                y,
                cell_w,
                h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=fuel["title_raw"],
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=fuel["tags"],
                badge=badge,
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                max_points=5,
                header_h=header_h,
                title_size=13,
                icon_r=12,
                right_reserve=44,
                idx_size=11,
                pill_w=32,
                pill_h=18,
                idx_right_pad=8,
                body_inset=8,
                chip_h=20,
                chip_cw_lo=52,
                chip_cw_hi=90,
                chip_gap=5,
                row_font=11,
                row_min=18,
                max_desc_lines=1,
                side_plate=side_svg,
                content_x=content_x,
                content_w=content_w,
                card_stroke=False,
            )
        )
    if insight:
        cells.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(cells), page_num)


def _swot_quadrant_meta(sec: dict, i: int) -> tuple[str, str, str, str]:
    """Return (badge, en_label, header_fill, soft_fill) for SWOT quadrant i."""
    title = str(sec.get("section_title") or "").lower()
    # Semantic colors (consulting SWOT) — independent of brand accents
    presets = [
        ("S", "优势", "#2E7D32", "#E8F5E9"),
        ("W", "劣势", "#F5A623", "#FFF8E1"),
        ("O", "机会", "#1565C0", "#E3F2FD"),
        ("T", "威胁", "#C62828", "#FFEBEE"),
    ]
    keywords = [
        ("优势", "strength", "s：", "s:", "strengths"),
        ("劣势", "weak", "w：", "w:", "weaknesses", "短板"),
        ("机会", "opport", "o：", "o:", "机会点"),
        ("威胁", "threat", "t：", "t:", "风险", "挑战"),
    ]
    for idx, keys in enumerate(keywords):
        if any(k in title for k in keys):
            return presets[idx]
    return presets[i % 4]


def layout_swot(brief: dict, page_num: int) -> str:
    """2×2 SWOT: S/W/O/T 色头保留；正文走 ``_desc_plate`` / ``_numbered_rows`` / chips。

    Crosshair lives in the gutter between quadrants — never through card chrome (F-57).
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    raw = secs(brief)[:4]
    defaults = [
        {"section_title": "优势 Strengths", "desc": "", "points": []},
        {"section_title": "劣势 Weaknesses", "desc": "", "points": []},
        {"section_title": "机会 Opportunities", "desc": "", "points": []},
        {"section_title": "威胁 Threats", "desc": "", "points": []},
    ]
    s = []
    for i in range(4):
        sec = raw[i] if i < len(raw) else {}
        if not (sec.get("section_title") or sec.get("desc") or points_of(sec, 1)):
            sec = {**defaults[i], **(sec if isinstance(sec, dict) else {})}
        s.append(sec)
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=630, ins_h=48, has_lead=has_lead)
    grid_top = top
    grid_bot = (band_top - 12) if insight else safe_bottom()
    gutter = 16
    # Two equal rows with a real gutter — no overlap, no fixed y=388 through headers
    row_h = fit_avail((grid_bot - grid_top - gutter) / 2)
    top_y = grid_top
    bot_y = grid_top + row_h + gutter
    bot_h = fit_avail(grid_bot - bot_y)
    positions = [
        (40, top_y, row_h),
        (660, top_y, row_h),
        (40, bot_y, bot_h),
        (660, bot_y, bot_h),
    ]
    cells = []
    for i, (sec, (x, y, h)) in enumerate(zip(s, positions)):
        badge, en_lab, color, soft = _swot_quadrant_meta(sec, i)
        w = 580
        pts = body_list_of(sec, 4)
        tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=4)
        header_h = 48
        chip_reserve = 32 if tags else 8
        chip_y = y + h - chip_reserve
        rows_bot = chip_y - 4
        pad_x = 12
        bx, bw = x + pad_x, w - 2 * pad_x
        body_top = y + header_h + 6
        panel_h = fit_avail(rows_bot - body_top)
        title = str(sec.get("section_title") or en_lab)
        desc = str(sec.get("desc") or "").strip()
        body_parts = [
            f'<rect x="{bx}" y="{body_top}" width="{bw}" height="{panel_h}" rx="6" fill="{LIGHT}"/>'
        ]
        yy = body_top + 8
        # Anti-hollow: keep a readable 概要 plate (2–3 lines), not a one-line truncate that drops body.
        desc_budget = max(6, chars_fit(bw - 28, 12))
        desc_max_ln = 3 if panel_h >= 140 else 2
        desc_max_h = min(72.0, max(40.0, panel_h * 0.32))
        wrapped = (
            format_point_lines(
                desc,
                desc_budget,
                max_lines=desc_max_ln,
                ellipsis=False,
                require_complete=False,
            )
            if desc
            else []
        )
        if wrapped:
            plate, yy = _desc_plate(
                bx + 8,
                yy,
                bw - 16,
                wrapped,
                color=color,
                soft=soft,
                badge="概要",
                text_size=12,
                line_h=16,
                pad=6,
                rx=5,
                max_h=desc_max_h,
            )
            if plate:
                body_parts.append(plate)
        # 2×2 point tiles fill the gray wash (white chips + left accent)
        if pts and yy + 32 < rows_bot:
            body_parts.append(
                f'<text x="{bx + 10}" y="{yy + 10:.1f}" font-family="{e(FONT)}" font-size="10" '
                f'font-weight="700" fill="{color}">关键要点 · {min(4, len(pts))}</text>'
            )
            yy += 16
            n_pt = min(4, len(pts))
            gap_t = 8.0
            cols_n = 2
            rows_n = max(1, (n_pt + cols_n - 1) // cols_n)
            tw = (bw - 16 - gap_t) / cols_n
            avail_t = max(28.0, rows_bot - 6 - yy)
            # Same KP row ideal as _numbered_rows — avoid 70px drift vs other 关键要点.
            if rows_n * KP_ROW_IDEAL + gap_t * (rows_n - 1) <= avail_t + 0.5:
                th = KP_ROW_IDEAL
            else:
                th = max(KP_BODY_FLOOR, (avail_t - gap_t * (rows_n - 1)) / rows_n)
                th = min(th, KP_ROW_CAP)
            for j, pt in enumerate(pts[:n_pt]):
                tx = bx + 8 + (j % cols_n) * (tw + gap_t)
                ty = yy + (j // cols_n) * (th + gap_t)
                head, body = split_point_title_body(pt)
                t_budget = max(5, chars_fit(tw - 36, 12))
                b_budget = max(8, chars_fit(tw - 36, 11))
                t_lines = format_point_lines(head, t_budget, max_lines=1, ellipsis=False)
                max_bl = 2 if th + 0.5 >= 52 else 1
                b_lines: list[str] = []
                if body:
                    b_lines = format_point_lines(
                        body,
                        b_budget,
                        max_lines=max_bl,
                        ellipsis=False,
                        require_complete=False,
                    )
                body_parts.append(
                    f'<rect x="{tx:.1f}" y="{ty:.1f}" width="{tw:.1f}" height="{th:.1f}" '
                    f'rx="5" fill="{BG}"/>'
                    f'<rect x="{tx:.1f}" y="{ty + 6:.1f}" width="4" height="{max(12.0, th - 12):.1f}" '
                    f'rx="2" fill="{color}"/>'
                    f'<circle cx="{tx + 18:.1f}" cy="{ty + 14:.1f}" r="8" fill="{soft}"/>'
                    f'<text x="{tx + 18:.1f}" y="{ty + 17.5:.1f}" '
                    f'text-anchor="middle" font-family="{e(FONT)}" font-size="10" font-weight="700" '
                    f'fill="{color}">{j + 1}</text>'
                )
                # V-center title+body stack inside the tile (avoid title floating in empty wash).
                sizes = [12.0] * len(t_lines) + [11.0] * len(b_lines)
                leads: list[float] = [16.0] * max(0, len(t_lines) - 1)
                if t_lines and b_lines:
                    leads.append(18.0)
                leads += [14.0] * max(0, len(b_lines) - 1)
                if sizes:
                    bases = vcenter_stack_baselines(
                        ty, th, sizes, leadings=leads if leads else None
                    )
                    for ti, line in enumerate(t_lines):
                        if ti >= len(bases):
                            break
                        body_parts.append(
                            f'<text x="{tx + 30:.1f}" y="{bases[ti]:.1f}" font-family="{e(FONT)}" '
                            f'font-size="12" font-weight="700" fill="{G1}">{e(line)}</text>'
                        )
                    for li, line in enumerate(b_lines):
                        bi = len(t_lines) + li
                        if bi >= len(bases):
                            break
                        body_parts.append(
                            f'<text x="{tx + 30:.1f}" y="{bases[bi]:.1f}" font-family="{e(FONT)}" '
                            f'font-size="11" fill="{MUTED}">{e(line)}</text>'
                        )
                elif t_lines:
                    body_parts.append(
                        f'<text x="{tx + 30:.1f}" y="{text_baseline_vcenter(ty, th, 12):.1f}" '
                        f'font-family="{e(FONT)}" font-size="12" font-weight="700" fill="{G1}">'
                        f"{e(t_lines[0])}</text>"
                    )
        elif not pts:
            body_parts.append(empty_card_stub(bx + bw / 2, body_top + panel_h / 2, "补全 points[]"))
        chip_svg = ""
        if tags:
            chip_svg = paint_chip_row(
                bx,
                chip_y,
                bw,
                tags,
                color=color,
                soft=soft,
                h=26,
                max_n=2,
                cw_lo=110,
                cw_hi=150,
                gap=8,
                pad=0,
                clip_size=12,
            )
        cells.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>'
            f'<rect x="{x}" y="{y}" width="{w}" height="{header_h}" fill="{color}"/>'
            f'<circle cx="{x + 36}" cy="{y + header_h / 2}" r="18" fill="{BG}" opacity="0.25"/>'
            f'<text x="{x + 36}" y="{y + header_h / 2 + 6}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="16" font-weight="700" fill="{BG}">{e(badge)}</text>'
            + color_block_icon_label(x, y, w, header_h, title, fill=BG, size=18, left_pad=64)
            + "\n".join(body_parts)
            + chip_svg
        )
    # Crosshair only in gutters (col gap 620–660, row gap top_y+row_h … bot_y)
    mid_x = 640
    mid_y = top_y + row_h + gutter / 2
    cells.append(
        f'<rect x="{mid_x - 1}" y="{grid_top}" width="2" height="{fit_avail(grid_bot - grid_top)}" fill="{MED}"/>'
    )
    cells.append(f'<rect x="40" y="{mid_y - 1:.0f}" width="1200" height="2" fill="{MED}"/>')
    cells.append(
        f'<circle cx="{mid_x}" cy="{mid_y:.0f}" r="22" fill="{ACC}"/>'
        f'<text x="{mid_x}" y="{mid_y + 5:.0f}" text-anchor="middle" font-family="{e(FONT)}" font-size="12" '
        f'font-weight="700" fill="{BG}">SWOT</text>'
    )
    if insight:
        cells.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(cells), page_num)


def layout_four_col_2(brief: dict, page_num: int) -> str:
    """四栏指标 / 四栏页-2 — KPI 色头大数 vs icon-well 海报，剪影不共用 F-28 细色头。

    ``四栏页-指标`` uses「指标」badge + taller KPI numeral; bare ``四栏页-2`` is icon-well posters.
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = [sec for sec in secs(brief)[:4] if (sec.get("section_title") or sec.get("desc"))]
    if not s:
        s = [{"section_title": "", "desc": ""}]
    n = len(s)
    role = variant_role(brief)
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    gap = 16
    col_w = int((1200 - gap * (n - 1)) / n) if n else 280
    card_bot = (band_top - 10) if insight else safe_bottom()
    card_h = fit_h(top, card_bot - top)
    header_h = 56 if role == "kpi" else 44
    badge = "指标" if role == "kpi" else "概要"
    show_kpi = role == "kpi"
    parts = ["<!-- layout_kind:four_kpi -->" if show_kpi else "<!-- layout_kind:four_stack -->"]
    for i, sec in enumerate(s):
        x = 40 + i * (col_w + gap)
        fuel = section_card_fuel(
            sec, brief, i, n_cols=n, n_pts=6, n_tags=2, title_fallback=f"指标{i + 1}", use_body_list=True
        )
        metric = section_metric(sec, maxlen=10)
        pct = _progress_pct(sec) if show_kpi else None
        if pct is None and show_kpi:
            m = re.search(r"(\d+(?:\.\d+)?)\s*[%％]", f"{metric} {fuel['desc']}")
            if m:
                pct = float(m.group(1))
        # K01: 展示值保持真实 0–100，禁止再夹到 8–96（条宽另由 meter 视觉下限处理）
        kpi_svg = ""
        if show_kpi and metric:
            body_top = top + header_h + 8
            kpi_y = body_top + 24
            kpi_size = 18 if len(metric) > 6 else 20
            kpi_svg = (
                f'<text x="{x + col_w / 2:.1f}" y="{kpi_y}" text-anchor="middle" font-family="{e(FONT)}" '
                f'font-size="{kpi_size}" font-weight="700" fill="{fuel["color"]}">{e(metric)}</text>'
            )
        meter_svg = ""
        meter_reserve = 0.0
        if show_kpi and pct is not None:
            meter_reserve = 22.0
            chip_reserve = 30 if fuel["tags"] else 6
            panel_bot = top + card_h - 6
            rows_bot = panel_bot - chip_reserve - meter_reserve
            meter_svg = labeled_meter_row(
                x + 16,
                rows_bot + 2,
                col_w - 32,
                pct,
                label="占比",
                color=fuel["color"],
                bar_h=8,
                label_w=28,
            )
        if not show_kpi:
            parts.append(
                _icon_well_poster(
                    x,
                    top,
                    col_w,
                    card_h,
                    color=fuel["color"],
                    soft=fuel["soft"],
                    title=fuel["title_raw"],
                    desc=fuel["desc"],
                    points=fuel["pts"],
                    tags=fuel["tags"],
                    idx=fuel["idx"],
                    icon_name=fuel["icon"],
                    badge=badge,
                    max_points=6,
                )
            )
            continue
        parts.append(
            paint_layered_card(
                x,
                top,
                col_w,
                card_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=fuel["title_raw"],
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=fuel["tags"],
                badge=badge,
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                max_points=6,
                header_h=header_h,
                before_plate=kpi_svg,
                before_plate_h=38 if kpi_svg else 0,
                after_rows=meter_svg,
                meter_reserve=meter_reserve,
                title_size=13,
                icon_r=12,
                right_reserve=44,
                idx_size=11,
                pill_w=32,
                pill_h=20,
                idx_right_pad=8,
                body_inset=10,
                plate_pad=16,
                rows_pad=14,
                chip_h=22,
                chip_cw_lo=70,
                chip_cw_hi=100,
                row_font=11,
                row_min=20,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_timeline(brief: dict, page_num: int) -> str:
    """Horizontal stages — chevron rail + stage cards（plate/rows + shared meter/chips）。

    ``密阶段`` packs up to 6 stages; ``标准`` keeps 2–4.
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import icon_centered, resolve_icon

    role = variant_role(brief)
    cap = 6 if role == "dense_timeline" else (3 if role == "timeline_standard" else 4)
    s = filled_secs(brief, cap=cap)
    if len(s) < 2:
        s = (secs(brief)[:cap] + [{"section_title": "", "desc": ""}] * 2)[:2]
    s = s[:cap]
    colors = [G1, G2, G3, G4]
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    bar, cards = [], []
    n = len(s)
    total_w = 1160
    gap = 8
    w = (total_w - gap * (n - 1)) / n
    # Chevron rail under title (± lead); cards sit below the rail
    bar_y = float(top)
    bar_h = 80.0
    card_top = int(bar_y + bar_h + 18)
    card_bot = (band_top - 10) if insight else safe_bottom()
    card_h = fit_h(card_top, card_bot - card_top)
    stage_pct = [_progress_pct(sec) for sec in s]
    for i, sec in enumerate(s):
        x = 60 + i * (w + gap)
        color = colors[i % len(colors)]
        soft = _hex_to_rgba(color, 0.12)
        wash = _hex_to_rgba(color, 0.05)
        y0, y1, ym = bar_y, bar_y + bar_h, bar_y + bar_h / 2
        if i == 0:
            d = (
                f"M{x} {y0:.0f} L{x + w - CHEVRON_NOSE} {y0:.0f} L{x + w} {ym:.0f} "
                f"L{x + w - CHEVRON_NOSE} {y1:.0f} L{x} {y1:.0f} Z"
            )
        else:
            d = (
                f"M{x} {y0:.0f} L{x + w - CHEVRON_NOSE} {y0:.0f} L{x + w} {ym:.0f} "
                f"L{x + w - CHEVRON_NOSE} {y1:.0f} L{x} {y1:.0f} L{x + CHEVRON_NOSE} {ym:.0f} Z"
            )
        when_raw = sec_title(sec)
        idx = f"0{i + 1}"
        notched = i > 0
        idx_x = chevron_idx_x(x, notched=notched)
        bar.append(
            f'<path d="{d}" fill="{color}"/>'
            f'<text x="{idx_x:.0f}" y="{text_baseline_vcenter(bar_y, bar_h, 11):.1f}" font-family="{e(FONT)}" font-size="11" '
            f'font-weight="700" fill="{BG}" opacity="0.95">{e(idx)}</text>'
            + centered_lines(
                x + w / 2,
                ym,
                when_raw,
                width=chevron_title_width(w, notched=notched),
                size=14,
                fill=BG,
                max_lines=2,
                leading=16,
                block_y=bar_y,
                block_h=bar_h,
            )
        )

        iname = resolve_icon(theme=theme_for(sec, i), title=when_raw)
        title = clip_label(when_raw, chars_fit(w - 48, 14))
        pts = points_of(sec, 4)
        tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=n)
        desc = str(sec.get("desc") or "").strip()
        chip_reserve = 30 if tags else 6
        meter_reserve = 26 if stage_pct[i] is not None else 0
        panel_bot = card_top + card_h - 8
        rows_bot = panel_bot - chip_reserve - meter_reserve
        body_top = card_top + 10
        panel_h = fit_avail(panel_bot - body_top)
        parts = [
            f'<rect x="{x}" y="{card_top}" width="{w}" height="{card_h}" fill="{BG}"/>',
            f'<rect x="{x}" y="{card_top}" width="{w}" height="{card_h}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>',
            f'<rect x="{x}" y="{card_top}" width="{w}" height="4" fill="{color}"/>',
            f'<rect x="{x + 10}" y="{body_top}" width="{w - 20}" height="{panel_h}" fill="{LIGHT}"/>',
            f'<circle cx="{x + w / 2:.1f}" cy="{body_top + 28}" r="18" fill="{soft}"/>',
            icon_centered(iname, x + w / 2, body_top + 28, 16, fill=color),
            f'<text x="{x + w / 2:.1f}" y="{body_top + 58}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="13" font-weight="700" fill="{TXT}">'
            f"{e(title)}</text>",
        ]
        yy = body_top + 68
        wrapped = format_point_lines(desc, max(6, chars_fit(w - 48, 12)), max_lines=2) if desc else []
        if wrapped:
            plate, yy = _desc_plate(
                x + 18,
                yy,
                w - 36,
                wrapped,
                color=color,
                soft=soft,
                badge="阶段",
                text_size=12,
                badge_h=16,
                gap_bd=8,
                line_h=16,
                pad=8,
                rx=6,
            )
            if plate:
                parts.append(plate)
        row_svg, n_b = _numbered_rows(
            x + 18,
            yy,
            w - 36,
            rows_bot,
            pts,
            color=color,
            wash=wash,
            max_items=4,
            font_size=11,
            header_dy=18,
            row_min=20,
            hard_bottom=rows_bot,
            vcenter=True,
        )
        if row_svg:
            parts.append(row_svg)

        if stage_pct[i] is not None:
            parts.append(
                labeled_meter_row(
                    x + 18,
                    rows_bot + 4,
                    w - 36,
                    stage_pct[i],
                    label="演进",
                    color=color,
                    bar_h=8,
                    label_w=30,
                )
            )
        parts.append(f'<rect x="{x}" y="{card_top + card_h - 4}" width="{w}" height="4" fill="{color}"/>')
        if tags:
            parts.append(
                paint_chip_row(
                    x,
                    panel_bot - 26,
                    w,
                    tags,
                    color=color,
                    soft=soft,
                    h=22,
                    max_n=2,
                    cw_lo=72,
                    cw_hi=100,
                    gap=6,
                    pad=18,
                )
            )
        cards.append("\n".join(parts))
    band = insight_band_svg(insight, y=band_top, h=ins_h) if insight else ""
    return page_svg(title_header(brief)[0], "\n".join(bar + cards) + band, page_num)


def layout_table(brief: dict, page_num: int) -> str:
    """全宽对比表 — 色头 / 列洗 / 维度 chip / 状态胶囊 / 洞察底栏（轻于 table_insight）。"""
    from svg_icons import resolve_icon

    headers = brief.get("table_headers")
    n_cols = 3
    if headers and len(headers) >= 2:
        n_cols = max(1, len(headers) - 1)
    headers = list(headers) if headers else default_table_headers(n_cols)
    while len(headers) < n_cols + 1:
        headers.append(f"列{len(headers)}")
    headers = headers[: n_cols + 1]
    packed = table_rows_from_brief(brief, n_cols=n_cols)
    rows = [[r["dim"], *r["cells"][:n_cols]] for r in packed]
    if not rows:
        rows = [["[缺]", *["[缺]"] * n_cols]]

    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    role = variant_role(brief)
    wide = role == "table_wide"
    if wide:
        # Full-bleed table: drop insight band to give rows more height
        insight = ""
    tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:4]
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=44)
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    if wide:
        header += f'<rect x="24" y="104" width="1232" height="5" fill="{G2}"/>'
    y0 = content_top(bool(lead), with_lead=None, without=112)
    if wide:
        y0 = max(y0, 122)
    # Wide: near full-bleed; standard: inset with room for insight + foot chips
    x0, total_w = (24, 1232) if wide else (40, 1200)
    dim_w = (168 if n_cols >= 4 else 184) if wide else (200 if n_cols >= 4 else 220)
    other = (total_w - dim_w) // max(1, n_cols)
    cols_w = [dim_w] + [other] * n_cols
    cols_w[-1] = total_w - sum(cols_w[:-1])
    xs = [x0]
    for w in cols_w[:-1]:
        xs.append(xs[-1] + w)

    table_bot = (band_top - 10) if insight else safe_bottom()
    # Meta role chip above table (never in title row — avoids H1 overlap)
    role_chip_h = 28
    chip_strip = 34 if tags and not wide else 0
    top_meta = role_chip_h + (8 if tags and wide else 4)
    max_table_h = fit_avail(table_bot - y0 - chip_strip - top_meta - 4)
    n_rows = max(1, len(rows))
    head_h, row_h, n_rows = fit_table_geometry(
        max_table_h,
        n_rows,
        head_h=56 if wide else 72,
        head_floor=48 if wide else 56,
        row_ceil=78,
        min_rows=2,
    )
    rows = rows[:n_rows]
    table_h = head_h + row_h * len(rows)
    products = column_products(brief, n=n_cols)

    parts: list[str] = []
    # Role badge + optional top tags
    role_lab = "全宽对照" if wide else "对照表"
    role_svg, role_w = paint_role_chip(
        x0,
        y0,
        role_lab,
        h=role_chip_h,
        w=96 if wide else 72,
        style="solid" if wide else "soft",
    )
    parts.append(role_svg)
    if wide and tags:
        parts.append(
            paint_chip_row(
                x0 + role_w + 12,
                y0 + 1,
                total_w - role_w - 12,
                tags,
                color=G2,
                soft=CARD_SOFT[0],
                h=26,
                max_n=4,
                cw_lo=100,
                cw_hi=160,
                gap=8,
                pad=0,
                clip_size=12,
            )
        )
    y0 += top_meta
    if wide:
        # Edge frame: top brand bar only — reads as canvas-filling sheet
        parts.extend(
            [
                f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="{BG}"/>',
                f'<rect x="{x0}" y="{y0}" width="{total_w}" height="6" fill="{G1}"/>',
            ]
        )
    else:
        parts.extend(
            [
                f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="{BG}"/>',
                f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="none" '
                f'stroke="{MED}" stroke-width="1"/>',
                f'<rect x="{x0}" y="{y0}" width="6" height="{table_h}" fill="{ACC}"/>',
            ]
        )
    # soft column washes (data cols only) — standard; wide uses full-row zebra instead
    if not wide:
        for i, p in enumerate(products):
            parts.append(
                f'<rect x="{xs[i + 1]}" y="{y0}" width="{cols_w[i + 1]}" height="{table_h}" '
                f'fill="{p["soft"]}"/>'
            )
    # header row
    dim_lab = clip_label(str(headers[0]), 8)
    dim_head_fill = G2 if wide else G1
    parts.append(f'<rect x="{x0}" y="{y0}" width="{dim_w}" height="{head_h}" fill="{dim_head_fill}"/>')
    parts.append(color_block_text(x0 + dim_w / 2, y0, head_h, dim_lab, size=16, fill=BG))
    for i, p in enumerate(products):
        cx, cw = xs[i + 1], cols_w[i + 1]
        color = p["color"]
        parts.append(f'<rect x="{cx}" y="{y0}" width="{cw}" height="{head_h}" fill="{color}"/>')
        # title + optional subtitle tag, V-centered
        name = clip_label(p.get("name") or headers[i + 1], chars_fit(cw - 48, 16))
        sub = str(p.get("tag") or "").strip()
        # Wide: centered name only (dense sheet). Standard: icon+label or title/tag stack.
        if wide:
            parts.append(
                color_block_text(cx + cw / 2, y0, head_h, name, size=15, fill=BG, weight="700")
            )
        elif sub and sub != name:
            name_y, sub_y = vcenter_stack_baselines(y0, head_h, [16, 11], leadings=[18])
            parts.append(
                f'<text x="{cx + cw / 2:.1f}" y="{name_y:.1f}" text-anchor="middle" '
                f'font-family="{e(FONT)}" font-size="16" font-weight="700" fill="{BG}">{e(name)}</text>'
            )
            parts.append(
                f'<text x="{cx + cw / 2:.1f}" y="{sub_y:.1f}" text-anchor="middle" '
                f'font-family="{e(FONT)}" font-size="11" fill="{BG}" opacity="0.85">'
                f"{e(clip_label(sub, chars_fit(cw - 40, 11)))}</text>"
            )
        else:
            parts.append(
                color_block_icon_label(
                    cx,
                    y0,
                    cw,
                    head_h,
                    name,
                    icon_name=resolve_icon(theme=p.get("theme"), title=name),
                    fill=BG,
                    size=16,
                    icon_r=12,
                )
            )
    # body
    for r, row in enumerate(rows):
        y = y0 + head_h + r * row_h
        mid = y + row_h / 2.0
        if r % 2 == 1:
            if wide:
                parts.append(
                    f'<rect x="{x0}" y="{y}" width="{total_w}" height="{row_h}" fill="{LIGHT}"/>'
                )
            else:
                parts.append(
                    f'<rect x="{x0}" y="{y}" width="{dim_w}" height="{row_h}" fill="{LIGHT}"/>'
                )
        parts.append(dim_row_chip(x0, y, dim_w, row_h, row[0]))
        for c, cell in enumerate(row[1 : n_cols + 1]):
            cx, cw = xs[c + 1], cols_w[c + 1]
            color = products[c]["color"] if c < len(products) else G2
            cell_s = str(cell or "").strip() or "—"
            tone = _table_status_tone(cell_s)
            cell_budget = max(4, chars_fit(cw - 24, 14))
            cell_lines = format_point_lines(cell_s, cell_budget, max_lines=2 if row_h >= 40 else 1)
            cell_draw = cell_lines[0] if cell_lines else ""
            if cell_s == "[缺]":
                parts.append(
                    color_block_text(
                        cx + cw / 2, y, row_h, cell_s, size=14, fill="#C00000", weight="700"
                    )
                )
            elif tone and not wide and cw >= 48:
                # Status capsules — hallmark of standard 对照表 (wide prefers plain sheet)
                bg_t, fg_t = tone
                avail = max(24.0, cw - 16)
                # chars_fit returns glyph count; ~12px/CJK at size 13 — clamp to column
                pw = min(avail, max(min(72.0, avail), chars_fit(avail - 8, 13) * 12))
                ph = min(32, max(22, int(row_h * 0.45)))
                pill_lab = (
                    cell_s
                    if text_display_width(cell_s) <= float(chars_fit(pw - 16, 13)) + 1e-6
                    else ""
                )
                if pill_lab:
                    parts.append(
                        f'<rect x="{cx + (cw - pw) / 2:.1f}" y="{mid - ph / 2:.1f}" width="{pw:.1f}" '
                        f'height="{ph}" rx="10" fill="{bg_t}"/>'
                    )
                    parts.append(
                        color_block_text(
                            cx + cw / 2,
                            mid - ph / 2,
                            ph,
                            pill_lab,
                            size=13,
                            fill=fg_t,
                            weight="700",
                        )
                    )
                elif cell_draw:
                    parts.append(
                        color_block_text(
                            cx + cw / 2, y, row_h, cell_draw, size=14, fill=MUTED, weight="400"
                        )
                    )
            elif any(ch.isdigit() for ch in cell_s) and cell_draw:
                parts.append(
                    color_block_text(
                        cx + cw / 2, y, row_h, cell_draw, size=16, fill=color, weight="700"
                    )
                )
            else:
                if cell_draw:
                    parts.append(
                        color_block_text(
                            cx + cw / 2, y, row_h, cell_draw, size=14, fill=MUTED, weight="400"
                        )
                    )
    if tags and not wide:
        parts.append(
            paint_chip_row(
                x0,
                y0 + table_h + 8,
                total_w,
                tags,
                color=G2,
                soft=CARD_SOFT[0],
                h=26,
                max_n=4,
                cw_lo=100,
                cw_hi=160,
                gap=8,
                pad=0,
                clip_size=12,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def _table_status_tone(cell: str) -> tuple[str, str] | None:
    """Map qualitative cells to pill colors — None → plain text.

    Accepts bare tokens (``高``) and compound cells (``高 · SLA 99.9%``):
    first token before ``·`` / ``|`` / ``/`` / whitespace wins.
    """
    raw = str(cell or "").strip()
    if not raw:
        return None
    token = re.split(r"[·|/\s]", raw, maxsplit=1)[0].strip().lower()
    good = {"高", "强", "快", "优", "好", "是", "yes", "y", "✓", "通过", "达标"}
    mid = {"中", "一般", "持平", "适中", "待补"}
    bad = {"低", "弱", "慢", "差", "否", "no", "n", "✗", "未达标", "风险"}
    if token in good:
        return (_hex_to_rgba("#43A047", 0.14), "#2E7D32")
    if token in mid:
        return (_hex_to_rgba("#FB8C00", 0.14), "#EF6C00")
    if token in bad:
        return (_hex_to_rgba("#E53935", 0.12), "#C62828")
    return None


def layout_chart(brief: dict, page_num: int) -> str:
    """全宽图表 — 色头/图例/绘面洗色/要点条/KPI/洞察（轻于全宽侧栏，异于双栏）。"""
    from svg_charts import groups_from_chart, series_from_brief
    from svg_icons import icon_centered, resolve_icon

    chart_cfg = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    groups = groups_from_chart(chart_cfg)
    colors = _chart_colors()
    series = series_from_brief(brief, colors=colors)
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:4]
    takeaway = _chart_takeaway(brief)
    # Avoid duplicating the same line as insight foot
    if takeaway and insight and takeaway[:20] == clip_label(insight, 20):
        takeaway = ""
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=44)
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    y0 = content_top(bool(lead), with_lead=None, without=content_y0())

    head_h = 56
    metrics = [
        m
        for m in (brief.get("metrics") or [])
        if isinstance(m, dict)
        and str(m.get("value") or "").strip() not in ("", "[缺]", "—", "-")
    ][:4]
    if not metrics and groups:
        last = groups[-1]
        cat = clip_label(str(last.get("label") or ""), 6)
        for j, v in enumerate((last.get("values") or [])[:4]):
            if not isinstance(v, dict) or v.get("value") is None:
                continue
            lab = clip_label(f"{cat}·{v.get('label') or f'系列{j + 1}'}", 10)
            metrics.append({"label": lab, "value": v.get("value")})
    elif not metrics and len(series) >= 2:
        for j, it in enumerate(series[:4]):
            metrics.append(
                {
                    "label": clip_label(str(it.get("label") or f"项{j + 1}"), 10),
                    "value": it.get("value"),
                }
            )
    kpi_h = 78 if metrics else 0
    take_h = 40 if takeaway else 0
    chip_strip = 34 if tags else 0
    foot = ((band_top - 10) if insight else safe_bottom()) - chip_strip - 4
    frame_h = fit_avail(foot - y0)
    plot_h = max(150, frame_h - head_h - take_h - kpi_h - 12)

    x0, total_w = 40, 1200
    type_badge = _chart_type_label(chart_cfg.get("type"), grouped=bool(groups))
    # Leave room for type badge + legend on the right (~280px)
    chart_title = clip_label(
        str(chart_cfg.get("title") or brief.get("caption") or "数据概览"),
        max(8, chars_fit(max(160.0, total_w - 52 - 280), 18)),
    )

    legend: list[tuple[str, str]] = []
    if groups:
        for j, v in enumerate((groups[0].get("values") or [])[:5]):
            if not isinstance(v, dict):
                continue
            lab = str(v.get("label") or "").strip()
            if lab:
                legend.append((lab, str(v.get("color") or colors[j % len(colors)])))
    elif series:
        for j, it in enumerate(series[:5]):
            lab = str(it.get("label") or "").strip()
            if lab:
                legend.append((lab, str(it.get("color") or colors[j % len(colors)])))
    else:
        for j, it in enumerate(
            (chart_cfg.get("series") if isinstance(chart_cfg.get("series"), list) else [])[:5]
        ):
            if isinstance(it, dict):
                lab = str(it.get("name") or it.get("label") or "").strip()
                if lab:
                    legend.append((lab, colors[j % len(colors)]))

    parts: list[str] = [
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{frame_h}" fill="{BG}"/>',
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{frame_h}" fill="none" '
        f'stroke="{MED}" stroke-width="1"/>',
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{head_h}" fill="{G1}"/>',
    ]
    parts.append(icon_centered("chart", x0 + 28, y0 + head_h / 2, 18, fill=BG))
    parts.append(
        f'<text x="{x0 + 48}" y="{y0 + 34}" font-family="{e(FONT)}" font-size="14" '
        f'font-weight="700" fill="{BG}">{e(chart_title)}</text>'
    )
    tw = max(56, 16 + len(type_badge) * 13)
    badge_x = x0 + 52 + len(chart_title) * 18 + 12
    badge_x = min(badge_x, x0 + 560)
    parts.append(
        f'<rect x="{badge_x}" y="{y0 + 16}" width="{tw}" height="24" rx="12" '
        f'fill="{_hex_to_rgba(BG, 0.18)}"/>'
    )
    parts.append(color_block_text(badge_x + tw / 2, y0 + 16, 24, type_badge, size=12, fill=BG))
    if legend:
        lx = x0 + total_w - 20
        for lab, col in reversed(legend):
            lab_c = clip_label(lab, 8)
            cw = max(64, 28 + len(lab_c) * 12)
            lx -= cw
            if lx < badge_x + tw + 24:
                break
            parts.append(
                f'<rect x="{lx}" y="{y0 + 14}" width="{cw}" height="28" rx="8" '
                f'fill="{_hex_to_rgba(BG, 0.14)}"/>'
            )
            parts.append(f'<circle cx="{lx + 14}" cy="{y0 + 28}" r="5" fill="{col}"/>')
            parts.append(
                f'<text x="{lx + 26}" y="{y0 + 33}" font-family="{e(FONT)}" font-size="12" '
                f'fill="{BG}">{e(lab_c)}</text>'
            )
            lx -= 8

    plot_y = y0 + head_h + 8
    plot_x, plot_w = x0 + 16, total_w - 32
    # Soft well around the plot so chrome reads richer than a bare white chart
    parts.append(
        f'<rect x="{plot_x}" y="{plot_y}" width="{plot_w}" height="{plot_h}" rx="12" fill="{LIGHT}"/>'
    )
    inner = 8
    ix, iy, iw, ih = plot_x + inner, plot_y + inner, plot_w - inner * 2, plot_h - inner * 2
    if groups:
        parts.append(draw_chart(ix, iy, iw, ih, brief, title="", chart_type="grouped"))
    elif len(series) < 2:
        parts.append(
            f'<text x="{x0 + total_w / 2:.0f}" y="{plot_y + plot_h / 2:.0f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="14" font-weight="700" fill="{DIM}">'
            f"缺少 chart.series — 请在 outline 写入真实数据后重跑 scaffold</text>"
        )
    else:
        parts.append(
            draw_chart(ix, iy, iw, ih, brief, title="", series=series, chart_type="hbar")
        )

    cursor = plot_y + plot_h + 6
    if takeaway:
        parts.append(
            f'<rect x="{x0 + 16}" y="{cursor}" width="{total_w - 32}" height="{take_h - 4}" '
            f'rx="8" fill="{MED}"/>'
        )
        parts.append(f'<rect x="{x0 + 16}" y="{cursor}" width="6" height="{take_h - 4}" fill="{ACC}"/>')
        parts.append(
            f'<text x="{x0 + 36}" y="{cursor + 16}" font-family="{e(FONT)}" font-size="12" '
            f'font-weight="700" fill="{G1}">要点</text>'
        )
        take_budget = max(12, chars_fit(max(80.0, total_w - 32 - 78), 13))
        take_lines = format_point_lines(str(takeaway), take_budget, max_lines=2)
        if take_lines:
            for ti, tline in enumerate(take_lines):
                parts.append(
                    f'<text x="{x0 + 78}" y="{cursor + 18 + ti * 16}" font-family="{e(FONT)}" '
                    f'font-size="13" fill="{MUTED}">{e(tline)}</text>'
                )
        cursor += take_h

    if metrics:
        n = len(metrics)
        gap = 10
        mw = (total_w - 32 - gap * (n - 1)) // n
        for i, met in enumerate(metrics):
            mx = x0 + 16 + i * (mw + gap)
            soft = CARD_SOFT[i % len(CARD_SOFT)] if CARD_SOFT else LIGHT
            color = CARD_ACCENTS[i % len(CARD_ACCENTS)] if CARD_ACCENTS else G2
            parts.append(
                f'<rect x="{mx}" y="{cursor}" width="{mw}" height="{kpi_h - 8}" rx="10" fill="{soft}"/>'
            )
            parts.append(f'<rect x="{mx}" y="{cursor}" width="6" height="{kpi_h - 8}" fill="{color}"/>')
            iname = resolve_icon(title=str(met.get("label") or ""))
            parts.append(icon_centered(iname, mx + 28, cursor + 22, 14, fill=color))
            val_raw = str(met.get("value", "—")).strip()
            lab_raw = str(met.get("label") or "").strip()
            val = val_raw if text_display_width(val_raw) <= 10.0 + 1e-6 else ""
            lab = lab_raw if text_display_width(lab_raw) <= 12.0 + 1e-6 else ""
            if not val:
                val_lines = format_point_lines(val_raw, max(4, chars_fit(mw - 40, 18)), max_lines=1)
                val = val_lines[0] if val_lines else ""
            if not lab:
                lab_lines = format_point_lines(lab_raw, max(4, chars_fit(mw - 40, 12)), max_lines=1)
                lab = lab_lines[0] if lab_lines else ""
            parts.append(
                f'<text x="{mx + 48}" y="{cursor + 30}" font-family="{e(FONT)}" font-size="18" '
                f'font-weight="700" fill="{color}">{e(val)}</text>'
            )
            parts.append(
                f'<text x="{mx + 48}" y="{cursor + 52}" font-family="{e(FONT)}" font-size="14" '
                f'fill="{MUTED}">{e(lab)}</text>'
            )

    if tags:
        parts.append(
            paint_chip_row(
                x0,
                y0 + frame_h + 8,
                total_w,
                tags,
                color=G2,
                soft=CARD_SOFT[0] if CARD_SOFT else LIGHT,
                h=26,
                max_n=4,
                cw_lo=100,
                cw_hi=160,
                gap=8,
                pad=0,
                clip_size=12,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def draw_chart(x, y, w, h, brief: dict, *, title: str = "", series=None, chart_type=None) -> str:
    from svg_charts import render_chart

    return render_chart(
        x,
        y,
        w,
        h,
        brief,
        font=FONT,
        series=series,
        chart_type=chart_type,
        title=title,
        colors=_chart_colors(),
    )


def _chart_type_label(ctype: str | None, *, grouped: bool = False) -> str:
    c = str(ctype or ("grouped" if grouped else "bar")).lower()
    return {
        "grouped": "分组柱",
        "bar": "柱状",
        "vbar": "柱状",
        "hbar": "条形",
        "line": "折线",
        "pie": "饼图",
        "donut": "环图",
        "area": "面积",
        "waterfall": "瀑布",
        "radar": "雷达",
    }.get(c, "图表")


def _chart_takeaway(brief: dict, *, maxlen: int | None = None) -> str:
    """One authored line for chart foot callout — never invent numbers.

    Soft source only; paint site clips with ``chars_fit`` from strip width.
    """
    raw = ""
    for sec in secs(brief)[:2]:
        d = str(sec.get("desc") or "").strip()
        if len(d) >= 8:
            raw = d
            break
    if not raw:
        raw = str(brief.get("insight") or brief.get("lead") or "").strip()
    if not raw:
        return ""
    # Prefer full overview text; omit when too long for a soft band budget.
    soft = max(80, int(maxlen)) if maxlen is not None else 120
    return raw if text_display_width(raw) <= float(soft) + 1e-6 else ""


def chip(x, y, w, h, label: str, *, bg=G2, fg=BG, icon_name: str | None = None) -> str:
    if icon_name:
        from svg_icons import icon_chip

        return icon_chip(x, y, w, h, label, icon_name=icon_name, bg=bg, fg=fg, font=FONT)
    font_size = 11 if h <= 24 else 13
    raw = str(label or "").strip()
    if not raw:
        return ""
    bud = max(2, chars_fit(max(24.0, float(w) - 12), font_size))
    lab = clip_label(raw, bud)
    if not lab:
        return ""
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{bg}"/>'
        + color_block_text(x + w / 2, y, h, lab, size=font_size, fill=fg)
    )


def dim_row_chip(
    x: float,
    y: float,
    col_w: float,
    row_h: float,
    label: str,
    *,
    size: float = 13,
    fill: str | None = None,
    bg: str | None = None,
    side_pad: float = 14,
) -> str:
    """Table/matrix 维度 chip — equal side pads so label is H+V centered in the pill."""
    chip_h = min(36.0, max(24.0, float(row_h) * 0.55))
    mid = float(y) + float(row_h) / 2.0
    chip_y = mid - chip_h / 2.0
    pad = max(8.0, float(side_pad))
    chip_w = max(40.0, float(col_w) - 2 * pad)
    chip_x = float(x) + (float(col_w) - chip_w) / 2.0
    lab = str(label or "").strip()
    if not lab:
        lab = "—"
    else:
        # Clip to chip budget — never blank the cell (long model/方案 names used to vanish)
        bud = max(4, chars_fit(chip_w - 16, size))
        lab = clip_label(lab, bud)
    return (
        f'<rect x="{chip_x:.1f}" y="{chip_y:.1f}" width="{chip_w:.1f}" height="{chip_h:.0f}" '
        f'rx="8" fill="{bg or MED}"/>'
        + color_block_text(chip_x + chip_w / 2, chip_y, chip_h, lab, size=size, fill=fill or G1)
    )


def status_pill(
    x: int,
    y: int,
    label: str,
    *,
    tone: str = "neutral",
    h: int = 22,
) -> str:
    """F-25 status capsule. Empty label → \"\" (never draw empty chrome)."""
    lab = str(label or "").strip()
    if not lab:
        return ""
    tone = (tone or "neutral").strip().lower()
    # soft fills + text; avoid inventing risk copy — tone only colors
    tone_map = {
        "ok": ("#E8F5E9", "#2E7D32"),
        "warn": ("#FFF8E1", "#F9A825"),
        "risk": ("#FFEBEE", "#C62828"),
        "bad": ("#FFEBEE", "#C62828"),
        "neutral": (LIGHT, G2),
    }
    bg, fg = tone_map.get(tone, tone_map["neutral"])
    text = lab
    # Width from full label — no soft-cut.
    w = max(48, 20 + int(text_display_width(text) * 12))
    r = max(8, h // 2)
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{bg}" '
        f'stroke="{fg}" stroke-width="1"/>'
        + color_block_text(x + w / 2, y, h, text, size=12, fill=fg)
    )


def corner_tab(x: int, y: int, w: int, label: str = "推荐", *, fill: str | None = None) -> str:
    """Top-right recommend tab. Empty label → \"\"."""
    lab = str(label or "").strip()
    if not lab:
        return ""
    fill = fill or ACC
    lab_full = lab if text_display_width(lab) <= 6.0 + 1e-6 else ""
    if not lab_full:
        return ""
    tw = max(36, min(w, 16 + int(text_display_width(lab_full) * 12)))
    th = 20
    return (
        f'<rect x="{x + w - tw}" y="{y}" width="{tw}" height="{th}" fill="{fill}"/>'
        + color_block_text(x + w - tw / 2, y, th, lab_full, size=11, fill=BG)
    )


def _status_tone_of(sec: dict) -> str:
    explicit = str(sec.get("status_tone") or "").strip().lower()
    if explicit in ("ok", "warn", "risk", "bad", "neutral"):
        return explicit
    blob = " ".join(
        [
            str(sec.get("status") or ""),
            " ".join(str(t) for t in (sec.get("tags") or [])),
        ]
    )
    if any(k in blob for k in ("风险", "异常", "故障", "严重")):
        return "risk"
    if any(k in blob for k in ("进行中", "待", "警告", "注意")):
        return "warn"
    if any(k in blob for k in ("可用", "正常", "已上", "完成", "已连接")):
        return "ok"
    return "neutral"


def metric_block(x, y, w, h, value: str, label: str, color=G2, *, icon_name: str | None = None) -> str:
    from svg_icons import icon_centered, resolve_icon

    parts = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>']
    iname = resolve_icon(icon_name, title=f"{label}{value}")
    parts.append(icon_centered(iname, x + 18, y + 18, 16, fill=color))
    val_y = y + min(48, max(36, int(h * 0.42)))
    lab_y = y + min(h - 12, max(val_y + 22, int(h * 0.78)))
    parts.append(
        f'<text x="{x + w/2}" y="{val_y}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="18" font-weight="700" fill="{color}">{e(value)}</text>'
    )
    lab_txt = str(label or "").strip()
    lab_lines = format_point_lines(lab_txt, max(4, chars_fit(max(40.0, w - 16), 12)), max_lines=1)
    if lab_lines:
        parts.append(
            f'<text x="{x + w/2}" y="{lab_y}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="12" fill="{DIM}">{e(lab_lines[0])}</text>'
        )
    return "\n".join(parts)


# ----- cool motifs (dense / multi-zone) -----

def _arch_photo_caption(sec: dict, *, width: float = 560, size: float = 16) -> str:
    """Wide photo caption strip: full title · desc only when both fit; else omit overflow."""
    title = str(sec.get("section_title") or "").strip()
    desc = str(sec.get("desc") or "").strip()
    budget = max(12, chars_fit(width, size))
    if title and desc:
        joined = f"{title} · {desc}"
        lines = format_point_lines(joined, budget, max_lines=1, ellipsis=False)
        if lines:
            return lines[0]
        t_lines = format_point_lines(title, budget, max_lines=1, ellipsis=False)
        return t_lines[0] if t_lines else ""
    src = title or desc
    lines = format_point_lines(src, budget, max_lines=1, ellipsis=False)
    return lines[0] if lines else ""


def layout_arch(brief: dict, page_num: int) -> str:
    """Left: photo/vector + left bullets; right: module cards stretched to safe_bottom."""
    from svg_icons import icon_centered, resolve_icon

    s = secs(brief)
    left = s[0] if s else {}
    modules = s[1:4]
    pool = raster_pool(brief, [left] + list(modules))
    href = (as_image_href(left.get("img")) if left else None) or (pool[0] if pool else None)
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    ins_h = 48 if insight else 0
    ins_y = band_y(ins_h, 630) if insight else safe_bottom()
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    top = content_top(bool(lead), with_lead=None, without=112)
    panel_h = fit_h(top, (ins_y - 12 if insight else safe_bottom()) - top)
    left_pts = body_list_of(left, 5)
    left_tags = tags_for_chips(left, brief, n=4, col_i=0, n_cols=max(2, len(s)))
    # Photo + aux band (F-73); well height follows source aspect (no lo inflate).
    if href and not left_pts:
        max_ph = min(380, max(220, int(panel_h * 0.55)))
        left_body_h = 0
    elif left_pts:
        max_ph = min(260, max(188, int(panel_h * 0.42)))
        left_body_h = fit_avail(panel_h - max_ph - 70)
    else:
        max_ph = min(360, panel_h - 70)
        left_body_h = 0
    photo_h = max_ph
    if href:
        _iw, photo_h, _aw = media_split_geom(600, float(max_ph), href)
        photo_h = int(round(max(96.0, photo_h)))
        if left_pts:
            left_body_h = fit_avail(panel_h - photo_h - 70)
    # Force image+aux split on architecture left visual (never cover-only strip)
    left_sec = dict(left) if isinstance(left, dict) else {}
    if href:
        left_sec.setdefault("media_layout", "split")
        left_sec.setdefault("media_side", str(brief.get("media_side") or "left"))
        left_sec.setdefault("media_aux", str(brief.get("media_aux") or "metric"))
    left_visual = slot_media(
        left_sec,
        brief,
        0,
        40,
        top,
        600,
        photo_h,
        G2,
        pool=pool,
        use_photos=bool(pool),
        band_split=True if href else None,
    )
    blocks = [
        left_visual,
        f'<rect x="40" y="{top + photo_h}" width="600" height="70" fill="{G1}"/>',
        f'<text x="60" y="{top + photo_h + 43}" font-family="{e(FONT)}" font-size="16" font-weight="700" fill="{BG}">'
        f'{e(_arch_photo_caption(left))}</text>',
        f'<rect x="660" y="{top}" width="580" height="{panel_h}" fill="{BG}"/>',
    ]
    # Left points panel under caption — fills otherwise-empty wash
    if left_pts and left_body_h:
        by = top + photo_h + 70
        blocks.append(f'<rect x="40" y="{by}" width="600" height="{left_body_h}" fill="{BG}"/>')
        blocks.append(f'<rect x="40" y="{by}" width="8" height="{left_body_h}" fill="{G2}"/>')
        wchars = chars_fit(540, 13)
        lead_b = 22
        n_b = fit_bullet_count(left_pts, left_body_h - 48, wchars, leading=lead_b, max_items=5)
        if n_b and left_body_h > 140:
            lead_b = max(22, min(34, int((left_body_h - 56) / n_b)))
            n_b = fit_bullet_count(left_pts, left_body_h - 48, wchars, leading=lead_b, max_items=n_b)
        blocks.append(
            bullets(
                64,
                by + 28,
                left_pts,
                size=13,
                width_chars=wchars,
                max_items=n_b,
                leading=lead_b,
                icon_name="check",
            )
        )
        if left_tags:
            cw = min(130, max(100, (560 - 8 * (len(left_tags[:3]) - 1)) // max(1, len(left_tags[:3]))))
            for j, tag in enumerate(left_tags[:3]):
                blocks.append(
                    chip(
                        56 + j * (cw + 8),
                        by + left_body_h - 36,
                        cw,
                        28,
                        # 0923 J批(红线)：禁止截断——超预算 tag 返回空串由 icon_chip
                        # 空标签守卫丢弃药丸，validate ERROR 前置门逼模型提炼压缩。
                        clip_label(tag, max(4, chars_fit(cw - 32, 13))),
                        bg=CARD_SOFT[j % len(CARD_SOFT)],
                        fg=CARD_ACCENTS[j % len(CARD_ACCENTS)],
                        icon_name=resolve_icon(title=tag),
                    )
                )
    # Right column
    right_title = "关键拆解"
    if len(modules) == 1:
        right_title = str(modules[0].get("section_title") or right_title)
    blocks.append(f'<rect x="660" y="{top}" width="580" height="48" fill="{G2}"/>')
    blocks.append(
        color_block_icon_label(
            660,
            top,
            580,
            48,
            clip_label(right_title, max(8, chars_fit(520, 20))),
            fill=BG,
            size=20,
        )
    )
    y = top + 60
    n_mod = max(1, len(modules[:3]))
    avail_right = panel_h - (y - top) - 8
    if not modules:
        blocks.append(
            f'<text x="684" y="{y + 40}" font-family="{e(FONT)}" font-size="14" fill="{DIM}">'
            f"补全 sections[1..] 模块（normalize 会合并 section_right）</text>"
        )
    else:
        mod_h = fit_row_h(avail_right, n_mod, gap=8)
        for i, sec in enumerate(modules[:3]):
            color = CARD_ACCENTS[i]
            soft = CARD_SOFT[i]
            pts = body_list_of(sec, 5)
            tags = tags_for_chips(sec, brief, n=3, col_i=i + 1, n_cols=max(2, len(s)))
            iname = resolve_icon(theme=theme_for(sec, i), title=str(sec.get("section_title") or ""))
            # Reserve foot chips first — never let bullets invent space into chip band (F-57 / arch)
            chip_h = 28.0
            chip_reserve = (chip_h + 8) if tags else 10.0
            chip_y = y + mod_h - chip_h - 6
            body_bot = (chip_y - 8) if tags else (y + mod_h - 10)
            blocks.append(f'<rect x="676" y="{y}" width="548" height="{mod_h}" rx="8" fill="{soft}"/>')
            blocks.append(f'<rect x="676" y="{y}" width="8" height="{mod_h}" rx="2" fill="{color}"/>')
            title_y = y + 28
            show_title = len(modules) > 1
            if show_title:
                blocks.append(icon_centered(iname, 708, title_y, 18, fill=color))
                blocks.append(
                    title_lines(
                        728,
                        title_y,
                        sec.get("section_title", ""),
                        width=480,
                        size=15,
                        fill=G1,
                        max_lines=1,
                    )
                )
                desc_y = y + 50
            else:
                blocks.append(icon_centered(iname, 708, title_y, 18, fill=color))
                desc_y = y + 52
            desc = str(sec.get("desc") or "").strip()
            wchars = chars_fit(520, 12)
            desc_max = 0
            bullet_y = desc_y + 8
            n_b = 0
            lead_b = 18
            if pts:
                # Shrink desc until bullets fit above chip band (no max(60) floor)
                for try_desc in ([2, 1, 0] if desc else [0]):
                    by0 = desc_y + (try_desc * 16 + 10 if try_desc else 8)
                    bud = fit_avail(body_bot - by0)
                    nb = fit_bullet_count(pts, bud, wchars, leading=18, max_items=5)
                    if nb or try_desc == 0 or not desc:
                        desc_max, bullet_y, n_b = try_desc, by0, nb
                        if nb and bud > 100:
                            lead_b = max(18, min(32, int((bud - 16) / nb)))
                            n_b = fit_bullet_count(pts, bud, wchars, leading=lead_b, max_items=nb)
                        # Tall single module: denser fill only when budget is real
                        if n_mod == 1 and len(pts) >= 3 and bud >= len(pts) * 22:
                            n_b = min(5, len(pts))
                            lead_b = max(18, min(30, int((bud - 16) / max(1, n_b))))
                        break
                if desc_max and desc:
                    blocks.append(
                        tlines(
                            696,
                            desc_y,
                            wrap(desc, wchars),
                            size=12,
                            fill=MUTED,
                            leading=16,
                            max_lines=desc_max,
                        )
                    )
                if n_b:
                    blocks.append(
                        bullets(
                            696,
                            bullet_y,
                            pts,
                            size=12,
                            width_chars=wchars,
                            max_items=n_b,
                            leading=lead_b,
                            icon_name="check",
                        )
                    )
            elif desc:
                desc_max = max(1, min(10, int(fit_avail(body_bot - desc_y) // 18)))
                blocks.append(
                    tlines(
                        696,
                        desc_y,
                        wrap(desc, wchars),
                        size=13,
                        fill=MUTED,
                        leading=18,
                        max_lines=desc_max,
                    )
                )
            if tags:
                blocks.append(
                    paint_chip_row(
                        676,
                        chip_y,
                        548,
                        tags,
                        color=color,
                        soft=BG,
                        h=chip_h,
                        max_n=3,
                        cw_lo=110,
                        cw_hi=150,
                        gap=8,
                        pad=20,
                        clip_size=11,
                    )
                )
            y += mod_h + 8
    if insight:
        blocks.append(insight_band_svg(insight, y=ins_y, h=ins_h))
    return page_svg(header, "\n".join(blocks), page_num)


def infographic_do(x: int, y: int, w: int, h: int, color: str, steps: list | None = None) -> str:
    """宜：四步落地 — prefer outline-driven steps, else generic placeholders."""
    raw = steps or []
    normalized: list[tuple[str, str, str]] = []
    for i, item in enumerate(raw[:4]):
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            title, sub = str(item[0]), str(item[1])
        elif isinstance(item, dict):
            title = str(item.get("title") or item.get("section_title") or item.get("label") or f"步骤{i+1}")
            sub = str(item.get("sub") or item.get("desc") or item.get("caption") or "")
        else:
            title = str(item)
            sub = ""
        normalized.append((f"{i+1:02d}", title, sub))
    if len(normalized) < 1:
        normalized = [("01", "[缺]", "补 steps")]
    # Do not pad with product-agnostic “合规叙事” — only render what outline provided
    steps = normalized[:4]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    gap, card_w = 10, (w - 40 - 30) // max(1, len(steps))
    for i, (num, title, sub) in enumerate(steps):
        cx = x + 20 + i * (card_w + gap)
        parts.append(f'<rect x="{cx}" y="{y + 28}" width="{card_w}" height="{h - 48}" rx="8" fill="{BG}"/>')
        parts.append(f'<circle cx="{cx + 28}" cy="{y + 56}" r="16" fill="{color}"/>')
        parts.append(
            f'<text x="{cx + 28}" y="{y + 62}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="12" font-weight="700" fill="{BG}">{e(num)}</text>'
        )
        parts.append(
            title_lines(
                cx + card_w / 2,
                y + 92,
                title,
                width=card_w - 16,
                size=13,
                fill=G1,
                max_lines=2,
                anchor="middle",
                leading=15,
            )
        )
        if sub.strip():
            parts.append(
                f'<text x="{cx + card_w/2}" y="{y + 132}" text-anchor="middle" font-family="{e(FONT)}" '
                f'font-size="11" fill="{DIM}">{e(clip_label(sub, chars_fit(card_w - 12, 11)))}</text>'
            )
        if i < len(steps) - 1:
            ax = cx + card_w + 2
            parts.append(
                f'<polygon points="{ax},{y + h/2} {ax + 8},{y + h/2 - 7} {ax + 8},{y + h/2 + 7}" fill="{ACC}"/>'
            )
    return "\n".join(parts)


def infographic_dont(x: int, y: int, w: int, h: int, color: str, risks: list | None = None) -> str:
    """忌：四类风险卡 — prefer outline-driven risks, else generic placeholders."""
    raw = risks or []
    normalized: list[tuple[str, str]] = []
    for i, item in enumerate(raw[:4]):
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            title, sub = str(item[0]), str(item[1])
        elif isinstance(item, dict):
            title = str(item.get("title") or item.get("section_title") or item.get("label") or f"风险{i+1}")
            sub = str(item.get("sub") or item.get("desc") or item.get("caption") or "")
        else:
            title = str(item)
            sub = "需规避"
        normalized.append((title, sub or "需规避"))
    if len(normalized) < 1:
        normalized = [("[缺]", "补 risks")]
    risks = normalized[:4]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    gap, card_w = 10, (w - 40 - 30) // max(1, len(risks))
    for i, (title, sub) in enumerate(risks):
        cx = x + 20 + i * (card_w + gap)
        parts.append(f'<rect x="{cx}" y="{y + 28}" width="{card_w}" height="{h - 48}" rx="8" fill="{BG}"/>')
        parts.append(f'<circle cx="{cx + card_w/2}" cy="{y + 58}" r="16" fill="{color}"/>')
        parts.append(
            f'<text x="{cx + card_w/2}" y="{y + 64}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="16" font-weight="700" fill="{BG}">✗</text>'
        )
        parts.append(
            title_lines(
                cx + card_w / 2,
                y + 92,
                title,
                width=card_w - 16,
                size=12,
                fill=G1,
                max_lines=2,
                anchor="middle",
                leading=14,
            )
        )
        parts.append(
            f'<text x="{cx + card_w/2}" y="{y + 128}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="11" fill="{DIM}">{e(clip_label(sub, chars_fit(card_w - 12, 11)))}</text>'
        )
    return "\n".join(parts)


def _do_dont_steps(sec: dict) -> list:
    """Pull step/risk cards — prefer steps/tags/cards, then points (bullets also use points)."""
    for key in ("steps", "infographic", "cards"):
        val = sec.get(key)
        if isinstance(val, list) and val:
            return val
    tags = sec.get("tags")
    if isinstance(tags, list) and tags:
        return tags
    pts = sec.get("points")
    if isinstance(pts, list) and pts:
        return [str(p).strip() for p in pts if str(p).strip()]
    return []


def _steps_too_long_for_mini_cards(steps: list) -> bool:
    """Long prose points make 4-up do/dont cards unreadable (forced …). Prefer vector panel."""
    if not steps:
        return True
    lens: list[int] = []
    for item in steps[:4]:
        if isinstance(item, (list, tuple)) and item:
            lens.append(len(str(item[0])))
        elif isinstance(item, dict):
            lens.append(
                len(
                    str(
                        item.get("title")
                        or item.get("section_title")
                        or item.get("label")
                        or item.get("desc")
                        or ""
                    )
                )
            )
        else:
            lens.append(len(str(item)))
    if not lens:
        return True
    return (sum(lens) / len(lens)) > 12 or max(lens) > 18


def body_list_of(sec: dict, n: int = 6) -> list[str]:
    """Column body fuel: points → steps → tags (never invent from desc)."""
    pts = points_of(sec, n)
    if pts:
        return pts
    steps = sec.get("steps") or []
    if isinstance(steps, list) and steps:
        out: list[str] = []
        for item in steps:
            if isinstance(item, dict):
                t = str(
                    item.get("title")
                    or item.get("label")
                    or item.get("section_title")
                    or item.get("t")
                    or item.get("desc")
                    or item.get("d")
                    or ""
                ).strip()
            elif isinstance(item, (list, tuple)) and item:
                t = str(item[0]).strip()
            else:
                t = str(item).strip()
            if t:
                out.append(t)
            if len(out) >= n:
                break
        if out:
            return out
    return [str(t).strip() for t in (sec.get("tags") or []) if str(t).strip()][:n]


def _dodont_heading_swapped(left_t: str, right_t: str) -> bool:
    """Render-time guard (F-24): 痛点左 / 期望右 → swap. Keep both columns' full fuel."""
    lt, rt = str(left_t or "").strip(), str(right_t or "").strip()
    left_pain = any(k in lt for k in ("痛点", "问题", "忌", "Don't", "不要", "禁止", "风险"))
    left_good = any(k in lt for k in ("宜做", "宜 ", "期望", "建议", "应该", "Do", "诉求"))
    right_good = any(k in rt for k in ("期望", "诉求", "宜做", "建议", "应该"))
    right_pain = any(k in rt for k in ("痛点", "忌", "风险", "Don't", "不要"))
    if lt in ("宜", "宜做", "Do", "Do's", "应做"):
        left_good, left_pain = True, False
    if rt in ("忌", "忌做", "Don't", "勿"):
        right_pain, right_good = True, False
    return bool(left_pain and not left_good and right_good and not right_pain)


def layout_do_dont(brief: dict, page_num: int) -> str:
    """宜/忌 — green/red RAG semantics. Dense: visual + body fill card to safe_bottom."""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import icon_centered, resolve_icon

    s = secs(brief)
    left = s[0] if s else {"section_title": "宜", "desc": ""}
    right = s[1] if len(s) > 1 else {"section_title": "忌", "desc": ""}
    # F-24 defensive: never render swapped semantics (structure preserved, order only)
    if _dodont_heading_swapped(sec_title(left), sec_title(right)):
        left, right = right, left
    left_title = sec_title(left) or "宜"
    right_title = sec_title(right) or "忌"
    green, red = "#2E7D32", "#C62828"
    quote = ""
    pool = raster_pool(brief, [left, right])
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    use_photos = bool(pool)
    top = lead_body_y(has_lead, without=112)
    q_h, q_gap = (48, 12) if quote else (0, 0)
    q_y = band_y(q_h, 628) if quote else safe_bottom()
    card_h = fit_h(top, (q_y - q_gap - top) if quote else (safe_bottom() - top))
    # Geometry: header 56 → visual → body → optional chips
    header_h = 56
    left_steps = _do_dont_steps(left)
    right_steps = _do_dont_steps(right)
    # points OR steps as bullet body; tags alone → stretched chip grid
    left_pts = body_list_of(left, 6)
    right_pts = body_list_of(right, 6)
    left_bullet = bool(points_of(left, 6) or (left.get("steps") or []))
    right_bullet = bool(points_of(right, 6) or (right.get("steps") or []))
    left_fuel_n = len(left_pts)
    right_fuel_n = len(right_pts)
    # Rich bullet body → shorter visual so bullets stretch to card bottom
    # Hung rasters: well height follows source aspect (shared max so text rows align).
    vis_cap = 240.0
    if use_photos:
        hs: list[float] = []
        for i in range(2):
            hrf = slot_hrefs[i] if i < len(slot_hrefs) else None
            if hrf:
                _iw, ih, _aw = media_split_geom(580, vis_cap, hrf)
                hs.append(ih)
        vis_h = max(hs) if hs else (
            188 if min(left_fuel_n, right_fuel_n) >= 3 and (left_bullet or right_bullet) else 220
        )
    else:
        vis_h = (
            140
            if min(left_fuel_n, right_fuel_n) >= 3 and (left_bullet or right_bullet)
            else (220 if min(left_fuel_n, right_fuel_n) <= 2 else 168)
        )
    vis_y = top + header_h + 12
    chip_y = top + card_h - 40
    body_bottom = chip_y - 8
    # Keep enough body band for 概要(optional) + ≥2 关键要点 rows (title+body ~48).
    if left_bullet or right_bullet:
        need_body = 16.0 + 48.0 + 2 * 48.0  # header + 2 body-capable rows
        # Provisional body_top before shrink
        body_top_probe = vis_y + vis_h + 12
        avail_body = body_bottom - body_top_probe
        if avail_body < need_body:
            vis_h = max(120.0, vis_h - (need_body - avail_body))
    body_top = vis_y + vis_h + 12

    def col_visual(sec, color, steps, i, x, use_bullets):
        # Prefer hung rasters; never draw vector when photos exist or AIPPT_NO_VECTOR
        if use_photos and slot_hrefs[i]:
            # F-83(回滚·用户选A): 恢复已签批的 band_split（左 aux 引文/要点 + 右图）。
            # F-80 曾强制 browser 全宽框：删掉带内文字且致 f60 宜忌 sha 漂移。
            return slot_media(
                sec,
                brief,
                i,
                x,
                vis_y,
                580,
                vis_h,
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
            )
        if _no_vector_media():
            return slot_media(
                sec, brief, i, x, vis_y, 580, vis_h, color, pool=pool, slot_hrefs=slot_hrefs
            )
        authored_steps = bool(sec.get("steps") or sec.get("infographic") or sec.get("cards"))
        has_points = bool(points_of(sec, 1))
        # Tag-derived steps echo chip body; steps-only body already bullets the same list
        if (
            not authored_steps
            or not steps
            or _steps_too_long_for_mini_cards(steps)
            or (use_bullets and not has_points)
        ):
            return slot_media(sec, brief, i, x, vis_y, 580, vis_h, color, pool=pool, use_photos=False)
        # Authored steps + points: visual = steps, body = points (complementary)
        if color == green:
            return infographic_do(x, vis_y, 580, vis_h, color, steps)
        return infographic_dont(x, vis_y, 580, vis_h, color, steps)

    def col_body(sec, items, color, x, use_bullets):
        panel_h = fit_avail(body_bottom - body_top)
        if items and use_bullets:
            soft_c = CARD_SOFT[0] if color == green else CARD_SOFT[1]
            wash = _hex_to_rgba(color, 0.05)
            desc = ensure_end_punct(str(sec.get("desc") or "").strip())
            # F-85: 概要板与栏卡同宽(580,右缘齐 620/1240); 无总述补总述，有总述加要点填满。
            parts = [f'<rect x="{x}" y="{body_top}" width="580" height="{panel_h}" rx="8" fill="{LIGHT}"/>']
            yy = body_top + 10
            rows_bot = body_bottom - 8
            has_tb = any(split_point_title_body(p)[1] for p in (items or []))
            row_min_est = 44.0 if has_tb else 28.0
            plate_chrome = 6 + 14 + 6 + 6
            wrapped, n_pts_budget, items = resolve_overview_and_point_budget(
                desc,
                list(items or []),
                stack_avail=max(0.0, rows_bot - yy),
                desc_budget=chars_fit(532, 12),
                desc_cap=3,
                desc_lh=15.0,
                plate_chrome=plate_chrome,
                row_min=row_min_est,
                max_points=6,
                min_points=1 if items else 0,
                overview_lines=3,
                point_width=556,
            )

            def _refit_dd(remain: float) -> int:
                if not items or remain < 22:
                    return 0
                parsed = [split_point_title_body(p) for p in items]
                parsed = [(h, b) for h, b in parsed if h]
                n, _hs = pack_numbered_points_by_copy(
                    parsed,
                    max(0.0, remain - 16.0),
                    556,
                    max_items=min(len(items), 6),
                    row_min=row_min_est,
                    max_row=60.0,
                    title_size=12.0,
                    body_size=11.0,
                    min_points=1,
                )
                return n

            if wrapped and yy + 40 < rows_bot:
                reserve_pts = (16 + row_min_est) if n_pts_budget > 0 else 0
                plate, yy = _desc_plate(
                    x + 12,
                    yy,
                    556,
                    wrapped,
                    color=color,
                    soft=soft_c,
                    badge="概要",
                    text_size=12,
                    badge_h=14,
                    gap_bd=6,
                    line_h=15,
                    pad=8,
                    rx=5,
                    max_h=max(36, rows_bot - yy - max(56.0, reserve_pts)),
                )
                if plate:
                    parts.append(plate)
                    n_pts_budget = _refit_dd(rows_bot - yy)
            elif items:
                n_pts_budget = _refit_dd(rows_bot - yy)
            row_svg, _n = _numbered_rows(
                x + 12,
                yy,
                556,
                rows_bot,
                items,
                color=color,
                wash=wash,
                max_items=min(len(items), 6),
                font_size=13,
                circle_r=9,
                header_dy=16,
                row_min=row_min_est,
                hard_bottom=rows_bot,
                vcenter=False,
                fill_slack=True,
                slack_max_row=KP_ROW_CAP,
            )
            if row_svg:
                parts.append(row_svg)
            return "\n".join(parts)
        if items and not use_bullets:
            tags = items[:6]
            cols_n = 2
            gap, pad = 10, 12
            rows = max(1, (len(tags) + cols_n - 1) // cols_n)
            tw = (580 - pad * 2 - gap) // cols_n
            avail = max(80, body_bottom - body_top - pad * 2 - gap * (rows - 1))
            th = max(40, min(88, avail // rows))
            soft = CARD_SOFT[0] if color == green else CARD_SOFT[1]
            parts = [
                f'<rect x="{x}" y="{body_top}" width="580" height="{panel_h}" rx="8" fill="{LIGHT}"/>'
            ]
            for j, tag in enumerate(tags):
                cx = x + pad + (j % cols_n) * (tw + gap)
                cy = body_top + pad + (j // cols_n) * (th + gap)
                parts.append(
                    chip(
                        cx,
                        cy,
                        tw,
                        th,
                        clip_label(tag, max(4, chars_fit(tw - 36, 13))),  # 0923 J批(红线)：不截断，超预算走前置门
                        bg=soft,
                        fg=color,
                        icon_name=resolve_icon(title=tag),
                    )
                )
            desc = (sec.get("desc") or "").strip()
            used = body_top + pad + rows * (th + gap)
            if desc and used + 40 < body_bottom:
                parts.append(
                    tlines(
                        x + 16,
                        used + 4,
                        wrap(desc, chars_fit(552, 14)),
                        size=13,
                        fill=MUTED,
                        leading=20,
                        max_lines=max(2, min(6, (body_bottom - used - 12) // 20)),
                    )
                )
            return "\n".join(parts)
        desc = (sec.get("desc") or "").strip()
        return (
            f'<rect x="{x}" y="{body_top}" width="580" height="{panel_h}" rx="8" fill="{LIGHT}"/>'
            + tlines(
                x + 16,
                body_top + 24,
                wrap(desc, chars_fit(552, 14)),
                size=14,
                fill=MUTED,
                leading=22,
                max_lines=max(4, min(12, (panel_h - 32) // 22)),
            )
        )

    def col_chips(sec, use_bullets, color, soft, x, col_i):
        tags = tags_for_chips(sec, brief, n=3, col_i=col_i, n_cols=2)
        if not (use_bullets and tags):
            return ""
        cw = max(140, min(170, int((580 - 16 * (len(tags) - 1)) / len(tags))))
        return "".join(
            chip(
                x + j * (cw + 16),
                chip_y,
                cw,
                28,
                tag,
                bg=soft,
                fg=color,
                icon_name=resolve_icon(title=tag),
            )
            for j, tag in enumerate(tags)
        )

    left_visual = col_visual(left, green, left_steps, 0, 40, left_bullet)
    right_visual = col_visual(right, red, right_steps, 1, 660, right_bullet)
    content = f'''
    <rect x="40" y="{top}" width="580" height="{card_h}" fill="{BG}"/>
    <rect x="40" y="{top}" width="580" height="{header_h}" fill="{green}"/>
    {color_block_icon_label(40, top, 580, header_h, left_title, icon_name="check", fill=BG, size=20, icon_disk=False, icon_r=11)}
    {left_visual}
    {col_body(left, left_pts, green, 40, left_bullet)}
    {col_chips(left, left_bullet, green, CARD_SOFT[0], 40, 0)}

    <rect x="660" y="{top}" width="580" height="{card_h}" fill="{BG}"/>
    <rect x="660" y="{top}" width="580" height="{header_h}" fill="{red}"/>
    {color_block_icon_label(660, top, 580, header_h, right_title, icon_name="x", fill=BG, size=20, icon_disk=False, icon_r=11)}
    {right_visual}
    {col_body(right, right_pts, red, 660, right_bullet)}
    {col_chips(right, right_bullet, red, CARD_SOFT[1], 660, 1)}
'''
    if quote:
        content += "\n" + accent_band(40, q_y, 1200, q_h, quote, size=15, rx=8)
    return page_svg(title_header(brief)[0], content, page_num)


def layout_compare(brief: dict, page_num: int) -> str:
    """True side-by-side comparison (A|B) — template card accents + VS + insight.

    With ≥2 hung rasters: each column gets a top photo band (2 slots).
    With 0 hung: text-only layered cards (0 slots · F-32 dynamic).
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    pool = raster_pool(brief, [left, right])
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    use_photos = len([h for h in slot_hrefs[:2] if h]) >= 2
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=630, ins_h=48, has_lead=has_lead)
    card_bot = (band_top - 12) if insight else safe_bottom()
    card_h = fit_h(top, card_bot - top)
    col_w, gap = 568, 64
    pitch = col_w + gap
    mid_x = 40 + col_w + gap / 2.0
    side_lab = ("阵营 A", "阵营 B")
    header_h = 64
    cols = ["<!-- layout_kind:compare -->"]
    for i, sec in enumerate((left, right)):
        fuel = section_card_fuel(sec, brief, i, n_cols=2, n_pts=6, n_tags=4, title_fallback=f"方案{i + 1}")
        pct = _progress_pct(sec)
        if pct is None:
            m = re.search(r"(\d+(?:\.\d+)?)\s*[%％]", fuel["desc"])
            pct = float(m.group(1)) if m else None
        meter_svg = ""
        meter_reserve = 0.0
        x = 40 + i * pitch
        if pct is not None:
            meter_reserve = 28.0
            chip_reserve = 34 if fuel["tags"] else 6
            panel_bot = top + card_h - 6
            rows_bot = panel_bot - chip_reserve - meter_reserve
            meter_svg = labeled_meter_row(
                x + 28,
                rows_bot + 6,
                col_w - 56,
                pct,
                label=clip_label(str(sec.get("metric") or "占比"), 8),
                color=fuel["color"],
                bar_h=10,
                label_w=74,
            )
        media_svg, media_plate_h = "", 0.0
        max_pts = 6
        if use_photos:
            media_svg, media_plate_h = _card_inset_media(
                sec,
                brief,
                i,
                x,
                top,
                col_w,
                header_h,
                132.0,
                fuel["color"],
                pool=pool,
                slot_hrefs=slot_hrefs,
                h_lo=108,
                h_hi=148,
                fit="meet",
                min_aux=48,
            )
            max_pts = 4
        cols.append(
            paint_layered_card(
                x,
                top,
                col_w,
                card_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=f"{side_lab[i]} · {fuel['title_raw']}",
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=fuel["tags"],
                badge="定位",
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                max_points=max_pts,
                header_h=header_h,
                foot_bar_h=5,
                after_rows=meter_svg,
                meter_reserve=meter_reserve,
                title_size=14,
                icon_r=16,
                right_reserve=56,
                idx_size=13,
                pill_w=48,
                pill_h=24,
                idx_right_pad=20,
                body_inset=20,
                plate_pad=28,
                rows_pad=28,
                chip_h=26,
                chip_cw_lo=96,
                chip_cw_hi=120,
                chip_gap=8,
                empty_msg="补全 points[] 或 tags[]",
                row_font=12,
                row_min=40,
                circle_r=11,
                header_dy=22,
                fill_slack=True,
                slack_max_row=KP_ROW_CAP,
                before_plate=media_svg,
                before_plate_h=media_plate_h,
            )
        )

    vs_cy = top + card_h / 2.0
    vs = f'''
    <line x1="{mid_x:.0f}" y1="{top + 24}" x2="{mid_x:.0f}" y2="{top + card_h - 24}" stroke="{MED}" stroke-width="1" opacity="0.55"/>
    <circle cx="{mid_x:.0f}" cy="{vs_cy:.0f}" r="22" fill="{G2}"/>
    <text x="{mid_x:.0f}" y="{vs_cy + 5:.0f}" text-anchor="middle" font-family="{e(FONT)}" font-size="13" font-weight="700" fill="{BG}">VS</text>
    <text x="{mid_x:.0f}" y="{vs_cy + 36:.0f}" text-anchor="middle" font-family="{e(FONT)}" font-size="10" font-weight="700" fill="{G2}">对照</text>
'''
    band = insight_band_svg(insight, y=band_top, h=ins_h) if insight else ""
    return page_svg(title_header(brief)[0], "\n".join(cols) + vs + band, page_num)


def layout_before_after(brief: dict, page_num: int) -> str:
    """Before → After — F-28 layered cards + center arrow (not VS, not 宜忌).

    With ≥2 hung rasters: top photo band per column (2 slots). Else text-only.
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)
    left = s[0] if s else {"section_title": "现状", "desc": ""}
    right = s[1] if len(s) > 1 else {"section_title": "目标", "desc": ""}
    pool = raster_pool(brief, [left, right])
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    use_photos = len([h for h in slot_hrefs[:2] if h]) >= 2
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    # content_top from chrome — not hardcoded 112 — so 2-line h1 clears card headers
    card_h = fit_h(top, (band_top - 10 if insight else safe_bottom()) - top)
    before_c, after_c = G3, ACC if ACC != G3 else G2
    before_soft, after_soft = LIGHT, (CARD_SOFT[1] if len(CARD_SOFT) > 1 else MED)
    col_w, gap = 568, 64
    pitch = col_w + gap
    mid_x = 40 + col_w + gap / 2.0
    header_h = 64
    cols = []
    for i, (sec, color, soft, default_title, badge) in enumerate(
        (
            (left, before_c, before_soft, "现状 Before", "现状"),
            (right, after_c, after_soft, "目标 After", "目标"),
        )
    ):
        x = 40 + i * pitch
        title = sec_title(sec) or default_title
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        phase = "BEFORE" if i == 0 else "AFTER"
        media_svg, media_plate_h = "", 0.0
        max_pts = 5
        if use_photos:
            media_svg, media_plate_h = _card_inset_media(
                sec,
                brief,
                i,
                x,
                top,
                col_w,
                header_h,
                132.0,
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
                h_lo=108,
                h_hi=148,
                fit="meet",
                min_aux=48,
            )
            max_pts = 3
        # Phase + title as one V-centered header line (no top-pinned overlay)
        cols.append(
            paint_layered_card(
                x,
                top,
                col_w,
                card_h,
                color=color,
                soft=soft,
                title=f"{phase}  ·  {title}",
                desc=str(sec.get("desc") or ""),
                points=body_list_of(sec, max_pts),
                tags=tags_for_chips(sec, brief, n=3, col_i=i, n_cols=2),
                badge=badge,
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=max_pts,
                header_h=header_h,
                before_plate=media_svg,
                before_plate_h=media_plate_h,
            )
        )
    # Arrow V-centered on the body stack (below color headers)
    mid_y = top + header_h + (card_h - header_h) / 2.0
    arrow = (
        f'<circle cx="{mid_x:.0f}" cy="{mid_y:.0f}" r="18" fill="{ACC}"/>'
        f'<polygon points="{mid_x - 8:.0f},{mid_y - 8:.0f} {mid_x - 8:.0f},{mid_y + 8:.0f} '
        f'{mid_x + 10:.0f},{mid_y:.0f}" fill="{BG}"/>'
    )
    band = insight_band_svg(insight, y=band_top, h=ins_h) if insight else ""
    return page_svg(title_header(brief)[0], "\n".join(cols) + arrow + band, page_num)


def layout_dual_phone(brief: dict, page_num: int) -> str:
    """二栏页-双竖屏 — two phone chrome frames + right reading card (2 slots)."""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    read = s[2] if len(s) > 2 else left
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    card_bot = (band_top - 10) if insight else safe_bottom()
    panel_h = fit_h(top, card_bot - top)
    pool = raster_pool(brief, [left, right])
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    color_a = CARD_ACCENTS[0] if CARD_ACCENTS else G2
    color_b = CARD_ACCENTS[1] if len(CARD_ACCENTS) > 1 else G3
    soft = CARD_SOFT[0] if CARD_SOFT else LIGHT
    phone_w = 236
    phone_gap = 18
    phone_h = int(fit_avail(panel_h - 4))
    px0 = 40
    px1 = px0 + phone_w + phone_gap
    read_x = px1 + phone_w + 28
    read_w = max(320.0, 1240 - read_x)
    parts = ["<!-- layout_kind:dual_phone -->"]
    for i, (sec, px, color) in enumerate(((left, px0, color_a), (right, px1, color_b))):
        href = slot_hrefs[i] if i < len(slot_hrefs) else None
        if not href and i < len(pool):
            href = pool[i]
        py = top + (panel_h - phone_h) / 2.0
        frame = device_frame_svg(
            int(px), int(py), phone_w, phone_h, href, chrome="phone", color=color
        )
        if frame:
            parts.append(frame)
        else:
            parts.append(
                f'<rect x="{px}" y="{py}" width="{phone_w}" height="{phone_h}" rx="28" '
                f'fill="{LIGHT}" stroke="{color}" stroke-width="2"/>'
            )
    title_r = sec_title(read) or "双竖屏解读"
    iname = resolve_icon(theme=theme_for(read, 2), title=title_r)
    parts.append(
        paint_layered_card(
            read_x,
            top,
            read_w,
            panel_h,
            color=color_a,
            soft=soft,
            title=title_r,
            desc=str(read.get("desc") or brief.get("lead") or "").strip(),
            points=body_list_of(read, 5),
            tags=tags_for_chips(read, brief, n=3, col_i=2, n_cols=3),
            badge="双竖屏",
            idx="03",
            icon_name=iname,
            max_points=5,
            header_h=52,
            title_size=14,
            card_stroke=False,
            max_desc_lines=2,
            row_min=32,
            row_font=12,
        )
    )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_statement(brief: dict, page_num: int) -> str:
    """二栏陈述：左主张（层次+要点）+ 右行动（``paint_layered_card``）。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    quote = str(brief.get("quote") or "").strip()
    claim = quote or str(left.get("section_title") or brief.get("lead") or "").strip() or "核心主张"
    claim_sub = str(left.get("desc") or "").strip()
    if quote and left.get("section_title"):
        claim_sub = str(left.get("section_title") or "") + (" · " + claim_sub if claim_sub else "")
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=630, ins_h=48, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    card_h = fit_h(top, (band_top - 12 if insight else safe_bottom()) - top)
    # Left claim panel
    lx, lw = 40, 580
    left_pts = points_of(left, 4)
    left_tags = tags_for_chips(left, brief, n=3, col_i=0, n_cols=2)
    chip_reserve_l = 36 if left_tags else 10
    ink = ink_on(G2)
    parts = [
        f'<rect x="{lx}" y="{top}" width="{lw}" height="{card_h}" fill="{G2}"/>',
        f'<rect x="{lx}" y="{top}" width="{lw}" height="{card_h}" fill="none" stroke="{MED}" stroke-width="1"/>',
        # eyebrow + index
        f'<rect x="{lx + 28}" y="{top + 20}" width="72" height="22" rx="4" fill="{BG}" opacity="0.22"/>',
        f'<text x="{lx + 64}" y="{top + 36}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="11" font-weight="700" fill="{ink["title"]}">核心主张</text>',
        f'<rect x="{lx + lw - 68}" y="{top + 20}" width="40" height="22" rx="11" fill="{BG}" opacity="0.22"/>',
        f'<text x="{lx + lw - 48}" y="{top + 36}" text-anchor="middle" font-family="{e(FONT)}" '
        f'font-size="12" font-weight="700" fill="{ink["title"]}">01</text>',
        f'<text x="{lx + 36}" y="{top + 96}" font-family="{e(FONT)}" font-size="72" '
        f'font-weight="700" fill="{ink["title"]}" opacity="0.16">“</text>',
    ]
    claim_size = 20.0
    claim_budget = max(8, chars_fit(480, claim_size))
    claim_lines = format_point_lines(claim, claim_budget, max_lines=4, ellipsis=False)
    if not claim_lines:
        claim_lines = format_point_lines(claim, claim_budget, max_lines=6, ellipsis=False)
    claim_y = top + 118
    parts.append(
        tlines(
            lx + 36,
            claim_y,
            claim_lines,
            size=claim_size,
            fill=ink["title"],
            leading=claim_size + 8,
            max_lines=len(claim_lines) or 1,
        )
    )
    yy = claim_y + min(6, len(claim_lines) or 1) * (claim_size + 8) + 16
    if claim_sub:
        sub_lines = format_point_lines(claim_sub, max(8, chars_fit(500, 14)), max_lines=2)
        if not sub_lines:
            sub_lines = format_point_lines(claim_sub, max(8, chars_fit(500, 14)), max_lines=3)
        parts.append(
            f'<rect x="{lx + 36}" y="{yy}" width="500" height="2" fill="{ink["title"]}" opacity="0.25"/>'
        )
        if sub_lines:
            parts.append(
                tlines(
                    lx + 36,
                    yy + 24,
                    sub_lines,
                    size=14,
                    fill=ink["body"],
                    leading=20,
                    max_lines=len(sub_lines),
                )
            )
        yy += 24 + 20 * max(1, len(sub_lines)) + 12

    # Claim support points — title + body (same chrome as 关键要点)
    n_lp = min(6, len(left_pts)) if left_pts else 0
    if n_lp:
        rows_bot = top + card_h - chip_reserve_l - 8
        row_svg, n_drawn = _numbered_rows(
            lx + 28,
            yy,
            lw - 56,
            rows_bot,
            left_pts[:n_lp],
            color=BG,
            wash=_hex_to_rgba(BG, 0.10),
            max_items=n_lp,
            font_size=13,
            row_min=40,
            hard_bottom=top + card_h,
            text_fill=ink["bullet"],
            num_fill=ink["title"],
            title_fill=ink["title"],
            fill_slack=True,
            slack_max_row=KP_ROW_CAP,
        )
        if row_svg:
            # Dark claim panel: relabel 关键要点 → 主张要点
            parts.append(row_svg.replace(">关键要点 ·", ">主张要点 ·"))
    parts.append(f'<rect x="{lx}" y="{top + card_h - 5}" width="{lw}" height="5" fill="{ACC}"/>')
    if left_tags:
        chip_y = top + card_h - 38
        parts.append(
            paint_chip_row(
                lx + 22,
                chip_y,
                lw - 44,
                left_tags,
                color=G2,
                soft=BG,
                h=26,
                max_n=3,
                cw_lo=110,
                cw_hi=140,
                gap=10,
                pad=14,
                clip_size=12,
            )
        )

    # Right support — F-28 layered card
    rx, rw = 660, 580
    fuel = section_card_fuel(
        right, brief, 1, n_cols=2, n_pts=5, n_tags=3, title_fallback="支撑要点", use_body_list=True
    )
    pts = list(fuel["pts"])
    if len(pts) < 3 and not left_pts:
        for p in points_of(left, 4):
            if p not in pts:
                pts.append(p)
        pts = pts[:5]
    r_title = fuel["title_raw"]
    parts.append(
        paint_layered_card(
            rx,
            top,
            rw,
            card_h,
            color=fuel["color"],
            soft=fuel["soft"],
            title=f"行动侧 · {r_title}",
            desc=fuel["desc"],
            points=pts,
            tags=fuel["tags"],
            badge="定位",
            idx="02",
            icon_name=fuel["icon"],
            max_points=5,
            header_h=64,
            foot_bar_h=5,
            title_size=14,
            icon_r=16,
            right_reserve=56,
            idx_size=13,
            pill_w=48,
            pill_h=24,
            idx_right_pad=20,
            body_inset=20,
            plate_pad=28,
            rows_pad=28,
            chip_h=26,
            chip_cw_lo=96,
            chip_cw_hi=120,
            chip_gap=8,
            empty_msg="补全 points[]",
            row_font=12,
            row_min=28,
            circle_r=11,
            header_dy=22,
        )
    )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_funnel_stages(brief: dict, page_num: int) -> str:
    """三栏漏斗 — 宽色带漏斗（带摘要）+ 下方三张 icon-well 卡，非 F-28 孪生。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = filled_secs(brief, cap=3)
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    s = s[:3]
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    parts = ["<!-- layout_kind:funnel -->"]
    widths = [1180, 980, 780]
    band_h = 44.0
    fy = top
    for i, sec in enumerate(s):
        color = CARD_ACCENTS[i]
        ink = ink_on(color)
        w = widths[i]
        x = 40 + (1200 - w) / 2
        # 0923 J批：层级标题无条件渲染（下方 {e(title)} 直写 SVG）。用户红线：
        # 禁止渲染截断——超预算由 validate ERROR（_RAIL_TITLE_BUDGETS）逼模型
        # 提炼压缩；此处不给 soft_cut 兜底，超预算空串留给出片门拦截。
        title = clip_label(sec_title(sec) or f"层级{i + 1}", max(8, chars_fit(w * 0.42, 15)))
        dlines = format_point_lines(
            str(sec.get("desc") or "").strip(), max(8, chars_fit(w * 0.5, 12)), max_lines=1
        )
        parts.append(
            f'<rect x="{x:.0f}" y="{fy}" width="{w}" height="{band_h}" rx="4" fill="{color}"/>'
            f'<text x="{x + 20:.0f}" y="{fy + 18:.1f}" font-family="{e(FONT)}" font-size="11" '
            f'font-weight="700" fill="{ink["title"]}" opacity="0.85">0{i + 1} · 漏斗</text>'
            f'<text x="{x + 20:.0f}" y="{fy + 36:.1f}" font-family="{e(FONT)}" font-size="15" '
            f'font-weight="700" fill="{ink["title"]}">{e(title)}</text>'
        )
        if dlines:
            parts.append(
                f'<text x="{x + w - 24:.0f}" y="{fy + 30:.1f}" text-anchor="end" '
                f'font-family="{e(FONT)}" font-size="12" fill="{ink["body"]}">{e(dlines[0])}</text>'
            )
        fy += band_h + 6
    card_top = fy + 4
    card_h = fit_h(card_top, (band_top - 10 if insight else safe_bottom()) - card_top)
    for i, sec in enumerate(s):
        x = 40 + i * 400
        fuel = section_card_fuel(sec, brief, i, n_cols=3, n_pts=6, n_tags=2, title_fallback=f"层级{i + 1}")
        parts.append(
            _icon_well_poster(
                x,
                card_top,
                380,
                card_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=fuel["title_raw"],
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=fuel["tags"],
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                badge="层级",
                max_points=6,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def _infographic_label_pool(sec: dict | None) -> list[str]:
    """Collect short labels from tags/points (split arrow chains). Never invent product copy."""
    sec = sec or {}
    pool: list[str] = []
    for t in sec.get("tags") or []:
        s = str(t).strip()
        if s:
            pool.append(s)
    for p in sec.get("points") or []:
        s = str(p).strip()
        if not s:
            continue
        parts = [x.strip() for x in re.split(r"[→\->/|·、，,]+", s) if x.strip()]
        if len(parts) >= 2:
            pool.extend(parts)
        else:
            # "标题：说明" → keep title as label
            m = re.split(r"[：:]", s, maxsplit=1)
            pool.append(m[0].strip() if m and m[0].strip() else s)
    seen: set[str] = set()
    out: list[str] = []
    for item in pool:
        key = item[:10]
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _short_labels(sec: dict | None, n: int, fallbacks: list[str], *, max_chars: int = 12) -> list[str]:
    """Short labels for vector motifs. Prefer tags; do not pre-clip below display budget.

    Callers that draw with ``title_lines`` should pass a generous ``max_chars``
    (≈ 2× line budget) so wrap can fill two lines instead of mid-sentence ``…``.
    """
    pool = _infographic_label_pool(sec)
    tags = [str(t).strip() for t in ((sec or {}).get("tags") or []) if str(t).strip()]
    # When tags cover the slots, skip long point fragments (funnel color bars · F-53)
    if len(tags) >= n:
        pool = tags[:n]
    labels: list[str] = []
    for i in range(n):
        if i < len(pool):
            labels.append(clip_label(pool[i], max_chars))
        else:
            labels.append(clip_label(fallbacks[i] if i < len(fallbacks) else f"要点{i + 1}", max_chars))
    return labels


def _driver_pairs(sec: dict | None, n: int = 3) -> tuple[list[tuple[str, str]], str]:
    """Three (title, subtitle) cards + sink label from the current section only.

    Titles keep enough chars for 2-line cards — callers must wrap, not hard-cut to 8.
    """
    sec = sec or {}
    tags = [str(t).strip() for t in (sec.get("tags") or []) if str(t).strip()]
    pts = [str(p).strip() for p in (sec.get("points") or []) if str(p).strip()]
    pairs: list[tuple[str, str]] = []
    for i in range(n):
        title, sub = f"驱动{i + 1}", "关键要点"
        if i < len(tags):
            title = tags[i]
            sub = (pts[i] if i < len(pts) else "") or "关键驱动"
        elif i < len(pts):
            raw = pts[i]
            m = re.split(r"[：:]", raw, maxsplit=1)
            if len(m) == 2 and m[0].strip() and m[1].strip():
                title, sub = m[0].strip(), m[1].strip()
            else:
                # Full bullet is the title (2-line wrap); avoid stuffing another long point into sub
                title = raw
                sub = "关键要点"
        pairs.append((title, sub))
    sink = str(sec.get("section_title") or "").strip() or "汇聚目标"
    return pairs, sink


def infographic_loop(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Closed-loop diagram; node/hub copy from section tags/points (generic fallback only)."""
    cx, cy = x + w / 2, y + h / 2 + 6
    labels = _short_labels(sec, 4, ["理解", "计划", "执行", "反馈"], max_chars=12)
    node_colors = [G2, TEAL, ACC, PUR]
    # Scale hub/cards to panel — fixed r=78/card_h=48 overlaps footer on short slots
    hub_r = min(42.0, max(22.0, h * 0.16))
    ring_r = min(78.0, max(hub_r + 14.0, h * 0.28), w * 0.36)
    # Cards must fit inside panel: two columns with pad (narrow 200px slots used to spill)
    pad = 6.0
    card_w = min(120.0, max(56.0, (w - 3 * pad) / 2))
    card_h = min(44.0, max(28.0, h * 0.18))
    max_ox = max(0.0, (w - card_w) / 2 - pad)
    max_oy = max(0.0, (h - card_h) / 2 - pad - 8)
    ox = min(max_ox, max(card_w * 0.55, w * 0.22))
    oy = min(max_oy, max(card_h * 0.55, h * 0.16))
    # Degenerate narrow/short → collapse to hub-only (no satellite spill)
    draw_cards = ox >= 24 and oy >= 16 and card_w >= 56 and w >= 140 and h >= 120
    nodes = [
        (-ox, -oy, labels[0], node_colors[0]),
        (ox, -oy, labels[1], node_colors[1]),
        (ox, oy, labels[2], node_colors[2]),
        (-ox, oy, labels[3], node_colors[3]),
    ]
    hub = str((sec or {}).get("section_title") or "中枢")
    tags = [str(t).strip() for t in ((sec or {}).get("tags") or []) if str(t).strip()]
    hub_sub = tags[0] if tags else ""
    footer = clip_label(" → ".join(labels), chars_fit(w - 32, 12))
    hub_size = 11 if hub_r < 30 else (12 if hub_r < 36 else 13)
    hub_lines = format_point_lines(hub, chars_fit(hub_r * 1.7, hub_size), max_lines=2)
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    if draw_cards:
        parts.append(
            f'<circle cx="{cx}" cy="{cy}" r="{ring_r:.0f}" fill="none" stroke="{G4}" '
            f'stroke-width="2" stroke-dasharray="6 6"/>'
        )
        for ox_i, oy_i, label, c in nodes:
            nx, ny = cx + ox_i, cy + oy_i
            parts.append(
                f'<line x1="{cx}" y1="{cy}" x2="{nx}" y2="{ny}" stroke="{c}" '
                f'stroke-width="3" opacity="0.55"/>'
            )
    parts += [
        f'<circle cx="{cx}" cy="{cy}" r="{hub_r:.0f}" fill="{color}"/>',
        centered_lines(
            cx,
            cy,
            hub,
            width=hub_r * 1.7,
            size=hub_size,
            fill=BG,
            max_lines=2,
            leading=13,
            block_y=cy - hub_r,
            block_h=hub_r * 2,
        ),
    ]
    if draw_cards and secondary_label_fits(
        primary_line_count=len(hub_lines),
        secondary=hub_sub,
        occupied=list(labels) + [hub],
        hub_r=hub_r,
    ):
        parts.append(
            centered_lines(
                cx,
                cy + hub_r * 0.42,
                hub_sub,
                width=hub_r * 1.6,
                size=10,
                fill=G5,
                max_lines=1,
                weight="400",
                leading=12,
            )
        )
    lowest_card = y
    if draw_cards:
        for ox_i, oy_i, label, c in nodes:
            nx, ny = cx + ox_i, cy + oy_i
            # Final clamp — never paint past panel edges
            nx = min(max(nx, x + pad + card_w / 2), x + w - pad - card_w / 2)
            ny = min(max(ny, y + pad + 8 + card_h / 2), y + h - pad - card_h / 2)
            lowest_card = max(lowest_card, ny + card_h / 2)
            parts.append(
                f'<rect x="{nx - card_w/2}" y="{ny - card_h/2}" width="{card_w}" height="{card_h}" '
                f'rx="8" fill="{BG}"/>'
            )
            parts.append(
                f'<rect x="{nx - card_w/2}" y="{ny - card_h/2}" width="6" height="{card_h}" rx="2" fill="{c}"/>'
            )
            parts.append(
                centered_lines(
                    nx + 2,
                    ny,
                    label,
                    width=card_w - 18,
                    size=10 if card_h < 36 else 11,
                    fill=G1,
                    max_lines=2,
                    leading=12,
                    block_y=ny - card_h / 2,
                    block_h=card_h,
                )
            )
    # Arrow tips near ring (skip when panel too short — they collide with cards)
    if draw_cards and h >= 200 and w >= 360:
        tip = ring_r + 8
        parts += [
            f'<polygon points="{cx - 40},{cy - tip:.0f} {cx - 20},{cy - tip - 12:.0f} {cx - 20},{cy - tip + 12:.0f}" fill="{G2}"/>',
            f'<polygon points="{cx + 40},{cy - tip:.0f} {cx + 20},{cy - tip - 12:.0f} {cx + 20},{cy - tip + 12:.0f}" fill="{TEAL}"/>',
        ]
    # Panel caption/legend: draw only when geometry clears content (any labels)
    footer_y = y + h - 12
    if draw_cards and footer and caption_clears(lowest_card, footer_y):
        parts.append(
            f'<text x="{x + 16}" y="{footer_y:.0f}" font-family="{e(FONT)}" font-size="11" fill="{DIM}">'
            f"{e(footer)}</text>"
        )
    return "\n".join(parts)


def infographic_resonance(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Three drivers converging into section sink — copy from current section only."""
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    pairs, sink = _driver_pairs(sec, 3)
    colors = [G2, TEAL, ACC]
    gap = 12
    # Fit 3 cards inside panel width (fixed 492-wide triad overflowed narrow slots · F-45)
    card_w = max(96, min(156, (w - 32 - 2 * gap) // 3))
    total = 3 * card_w + 2 * gap
    start = x + max(8, (w - total) / 2)
    mid = x + w / 2
    # Convergence lines first, then driver cards + sink on top
    for i, (title, sub) in enumerate(pairs):
        c = colors[i]
        cx = start + i * (card_w + gap)
        parts.append(
            f'<line x1="{cx + card_w/2}" y1="{y + 116}" x2="{mid}" y2="{y + h - 52}" '
            f'stroke="{c}" stroke-width="2" opacity="0.5"/>'
        )
    for i, (title, sub) in enumerate(pairs):
        c = colors[i]
        cx = start + i * (card_w + gap)
        parts.append(f'<rect x="{cx}" y="{y + 28}" width="{card_w}" height="88" rx="8" fill="{BG}"/>')
        parts.append(f'<rect x="{cx}" y="{y + 28}" width="{card_w}" height="8" fill="{c}"/>')
        # Title+subtitle as one vertically centered block in the card body (F-56)
        parts.append(
            centered_lines(
                cx + card_w / 2,
                y + 62,
                title,
                width=card_w - 16,
                size=12,
                fill=G1,
                max_lines=2,
                leading=14,
            )
        )
        parts.append(
            centered_lines(
                cx + card_w / 2,
                y + 96,
                sub,
                width=card_w - 12,
                size=11,
                fill=DIM,
                max_lines=1,
                weight="400",
                leading=12,
            )
        )
    parts += [
        f'<rect x="{x + w/2 - 90}" y="{y + h - 48}" width="180" height="36" rx="8" fill="{color}"/>',
        centered_lines(
            x + w / 2,
            y + h - 30,
            sink,
            width=168,
            size=14,
            fill=BG,
            max_lines=1,
            leading=16,
        ),
    ]
    return "\n".join(parts)


def infographic_funnel(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Narrowing stages (漏斗/筛选) — labels from section points/tags."""
    n = min(4, max(3, len(_infographic_label_pool(sec)) or 3))
    colors = [G2, TEAL, ACC, PUR]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    top, gap = y + 24, 8
    row_h = (h - 40 - gap * (n - 1)) / n
    # Widest row budget; wrap 2 lines on tall enough bars (F-53)
    widest = max(120, w - 2 * 24)
    label_budget = max(8, chars_fit(widest - 24, 14))
    labels = _short_labels(sec, n, ["入口", "筛选", "聚焦", "落地"][:n], max_chars=label_budget * 2)
    for i, label in enumerate(labels):
        inset = 24 + i * 28
        rw = max(120, w - 2 * inset)
        rx = x + (w - rw) / 2
        ry = top + i * (row_h + gap)
        c = colors[i % len(colors)]
        parts.append(f'<rect x="{rx:.0f}" y="{ry:.0f}" width="{rw:.0f}" height="{row_h:.0f}" rx="8" fill="{c}"/>')
        max_lines = 2 if row_h >= 36 else 1
        parts.append(
            centered_lines(
                x + w / 2,
                ry + row_h / 2,
                label,
                width=rw - 20,
                size=14 if row_h >= 32 else 12,
                fill=BG,
                max_lines=max_lines,
                leading=15,
                block_y=ry,
                block_h=row_h,
            )
        )
    return "\n".join(parts)


def infographic_timeline(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Horizontal chevron steps — labels from section points/tags."""
    n = min(4, max(3, len(_infographic_label_pool(sec)) or 3))
    pad, gap = 20, 10
    cw = (w - 2 * pad - gap * (n - 1)) / n
    # Fit label to chevron card width (two lines preferred over hard 8-char cut)
    label_budget = max(8, chars_fit(cw - 28, 12))
    labels = _short_labels(sec, n, ["阶段一", "阶段二", "阶段三", "阶段四"][:n], max_chars=label_budget * 2)
    colors = [G2, TEAL, ACC, PUR]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    cy = y + h / 2
    for i, label in enumerate(labels):
        c = colors[i % len(colors)]
        left = x + pad + i * (cw + gap)
        # chevron-ish bar
        mid_y = cy
        bar_w = cw - 14
        parts.append(
            f'<rect x="{left:.0f}" y="{mid_y - 36:.0f}" width="{bar_w:.0f}" height="72" rx="8" fill="{BG}"/>'
        )
        parts.append(
            f'<rect x="{left:.0f}" y="{mid_y - 36:.0f}" width="{bar_w:.0f}" height="8" fill="{c}"/>'
        )
        parts.append(
            f'<circle cx="{left + 22:.0f}" cy="{mid_y - 10:.0f}" r="14" fill="{c}"/>'
        )
        parts.append(
            f'<text x="{left + 22:.0f}" y="{mid_y - 5:.0f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="12" font-weight="700" fill="{BG}">{i + 1}</text>'
        )
        parts.append(
            title_lines(
                left + bar_w / 2,
                mid_y + 12,
                label,
                width=bar_w - 12,
                size=12,
                fill=G1,
                max_lines=2,
                anchor="middle",
                leading=14,
            )
        )
        if i < n - 1:
            ax = left + cw - 10
            parts.append(
                f'<polygon points="{ax:.0f},{mid_y:.0f} {ax + 10:.0f},{mid_y - 8:.0f} '
                f'{ax + 10:.0f},{mid_y + 8:.0f}" fill="{c}"/>'
            )
    return "\n".join(parts)


def infographic_hub(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Hub-and-spoke (辐射) — center title + satellites; no hub/card overlap or panel clip."""
    pool_n = len(_infographic_label_pool(sec)) or 4
    # Short visual panels cannot host 5 fat cards without collision (0807-3 P8)
    n_cap = 4 if h < 240 else 5
    n = min(n_cap, max(3, pool_n))
    card_w, card_h = (112, 38) if h < 240 else (122, 42)
    pad = 10
    half_diag = math.hypot(card_w / 2, card_h / 2)
    max_r = min(w, h) / 2 - half_diag - pad
    hub_r = 28 if h < 240 else 34
    colors = [G2, TEAL, ACC, PUR, color]
    cx, cy = x + w / 2, y + h / 2 + 2
    label_budget = max(8, chars_fit(card_w - 18, 11))
    labels = _short_labels(sec, n, [f"节点{i+1}" for i in range(n)], max_chars=label_budget * 2)
    hub_title = str((sec or {}).get("section_title") or "中心")
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]

    # Prefer corner seats when radial math cannot clear the hub (short cinematic panels)
    use_corners = max_r < hub_r + half_diag + 8 or h < 220
    if use_corners:
        n = min(4, n)
        labels = labels[:n]
        corners = [
            (x + pad + card_w / 2, y + pad + 8 + card_h / 2),
            (x + w - pad - card_w / 2, y + pad + 8 + card_h / 2),
            (x + w - pad - card_w / 2, y + h - pad - card_h / 2),
            (x + pad + card_w / 2, y + h - pad - card_h / 2),
        ]
        node_xy = corners[:n]
        hub_r = min(32, max(26, int(min(w, h) * 0.14)))
    else:
        min_r = hub_r + half_diag + 10
        r = max(min_r, min(max_r, min(w, h) * 0.38))

        def _clamp_node(nx: float, ny: float) -> tuple[float, float]:
            nx = min(max(nx, x + pad + card_w / 2), x + w - pad - card_w / 2)
            ny = min(max(ny, y + pad + 6 + card_h / 2), y + h - pad - card_h / 2)
            return nx, ny

        node_xy = []
        for i in range(n):
            ang = -90 + i * (360 / n)
            rad = math.radians(ang)
            node_xy.append(_clamp_node(cx + r * math.cos(rad), cy + r * math.sin(rad)))

    # Spokes first, hub + satellites on top
    for i, (nx, ny) in enumerate(node_xy):
        c = colors[i % len(colors)]
        parts.append(
            f'<line x1="{cx}" y1="{cy}" x2="{nx:.1f}" y2="{ny:.1f}" stroke="{c}" '
            f'stroke-width="2.5" opacity="0.6"/>'
        )
    hub_budget = max(6, chars_fit(hub_r * 1.8, 11))
    parts += [
        f'<circle cx="{cx}" cy="{cy}" r="{hub_r}" fill="{color}"/>',
        centered_lines(
            cx,
            cy,
            hub_title,
            width=hub_r * 1.85,
            size=11,
            fill=BG,
            max_lines=2,
            leading=12,
            block_y=cy - hub_r,
            block_h=hub_r * 2,
        ),
    ]
    for i, label in enumerate(labels):
        nx, ny = node_xy[i]
        c = colors[i % len(colors)]
        parts.append(
            f'<rect x="{nx - card_w/2:.1f}" y="{ny - card_h/2:.1f}" width="{card_w}" height="{card_h}" '
            f'rx="8" fill="{BG}"/>'
        )
        parts.append(
            f'<rect x="{nx - card_w/2:.1f}" y="{ny - card_h/2:.1f}" width="6" height="{card_h}" rx="2" fill="{c}"/>'
        )
        parts.append(
            centered_lines(
                nx + 4,
                ny,
                label,
                width=card_w - 18,
                size=11,
                fill=G1,
                max_lines=2,
                leading=12,
                block_y=ny - card_h / 2,
                block_h=card_h,
            )
        )
    return "\n".join(parts)


def infographic_stack(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """Vertical layer stack (层级/底座) — bottom = foundation."""
    n = min(4, max(3, len(_infographic_label_pool(sec)) or 3))
    colors = [ACC, TEAL, G2, PUR]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    pad, gap = 36, 8
    row_h = (h - 28 - gap * (n - 1)) / n
    label_budget = max(8, chars_fit(w - 2 * pad - 48, 14))
    labels = _short_labels(sec, n, ["应用层", "能力层", "数据层", "底座"][:n], max_chars=label_budget * 2)
    for i, label in enumerate(labels):
        # top row = first label (application); bottom = last
        inset = 16 + (n - 1 - i) * 18
        rw = w - 2 * pad - 2 * inset
        rx = x + pad + inset
        ry = y + 20 + i * (row_h + gap)
        c = colors[i % len(colors)]
        parts.append(f'<rect x="{rx:.0f}" y="{ry:.0f}" width="{rw:.0f}" height="{row_h:.0f}" rx="6" fill="{BG}"/>')
        parts.append(f'<rect x="{rx:.0f}" y="{ry:.0f}" width="8" height="{row_h:.0f}" fill="{c}"/>')
        parts.append(
            centered_lines(
                rx + rw / 2,
                ry + row_h / 2,
                label,
                width=rw - 56,
                size=13 if row_h >= 28 else 11,
                fill=G1,
                max_lines=2 if row_h >= 36 else 1,
                leading=14,
            )
        )
        parts.append(
            f'<text x="{rx + rw - 16:.0f}" y="{ry + row_h/2 + 5:.0f}" text-anchor="end" '
            f'font-family="{e(FONT)}" font-size="12" fill="{DIM}">L{n - i}</text>'
        )
    return "\n".join(parts)


def infographic_matrix(x: int, y: int, w: int, h: int, color: str, sec: dict | None = None) -> str:
    """2×2 quadrant matrix — four labels from points/tags."""
    labels = _short_labels(sec, 4, ["象限一", "象限二", "象限三", "象限四"])
    colors = [G2, TEAL, ACC, PUR]
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{LIGHT}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="6" fill="{color}"/>',
    ]
    pad, gap = 16, 10
    cw = (w - 2 * pad - gap) / 2
    ch = (h - 20 - gap) / 2
    for i, label in enumerate(labels):
        col, row = i % 2, i // 2
        rx = x + pad + col * (cw + gap)
        ry = y + 16 + row * (ch + gap)
        c = colors[i]
        parts.append(f'<rect x="{rx:.0f}" y="{ry:.0f}" width="{cw:.0f}" height="{ch:.0f}" rx="8" fill="{BG}"/>')
        parts.append(f'<rect x="{rx:.0f}" y="{ry:.0f}" width="{cw:.0f}" height="6" fill="{c}"/>')
        parts.append(
            centered_lines(
                rx + cw / 2,
                ry + ch / 2 + 2,
                label,
                width=cw - 16,
                size=15,
                fill=G1,
                max_lines=2,
                leading=17,
            )
        )
    return "\n".join(parts)


_INFOGRAPHIC_ALIASES = {
    "loop": "loop",
    "闭环": "loop",
    "cycle": "loop",
    "resonance": "resonance",
    "汇聚": "resonance",
    "funnel": "funnel",
    "漏斗": "funnel",
    "pyramid": "funnel",
    "timeline": "timeline",
    "时序": "timeline",
    "steps": "timeline",
    "chevron": "timeline",
    "流程": "timeline",
    "hub": "hub",
    "辐射": "hub",
    "spoke": "hub",
    "star": "hub",
    "stack": "stack",
    "层级": "stack",
    "layers": "stack",
    "matrix": "matrix",
    "四象限": "matrix",
    "2x2": "matrix",
    "2×2": "matrix",
}

_INFOGRAPHIC_ROTATE = ("loop", "resonance", "funnel", "timeline", "hub", "stack", "matrix")


def resolve_infographic_kind(sec: dict, brief: dict, i: int) -> str:
    """Pick vector infographic style from explicit field → keywords → theme → rotate."""
    raw = str(sec.get("infographic") or brief.get("infographic") or "").lower().strip()
    if raw in _INFOGRAPHIC_ALIASES:
        return _INFOGRAPHIC_ALIASES[raw]
    # visual: "infographic:funnel" or "funnel"
    mode = str(brief.get("visual") or sec.get("visual") or "").lower()
    for key, kind in _INFOGRAPHIC_ALIASES.items():
        if key and key in mode:
            return kind
    theme = theme_for(sec, i)
    blob = f"{sec.get('section_title') or ''}{sec.get('desc') or ''}"
    if any(k in blob for k in ("漏斗", "筛选", "收敛", "金字塔")):
        return "funnel"
    if any(k in blob for k in ("路径", "阶段", "步骤", "演进", "流程", "时间")):
        return "timeline"
    if any(k in blob for k in ("中枢", "辐射", "协同", "连接", "枢纽")):
        return "hub"
    if any(k in blob for k in ("层级", "底座", "堆叠", "分层")):
        return "stack"
    if any(k in blob for k in ("矩阵", "四象限", "2×2", "2x2")):
        return "matrix"
    if any(k in blob for k in ("闭环", "循环", "反馈")):
        return "loop"
    if any(k in blob for k in ("汇聚", "共振", "驱动")):
        return "resonance"
    theme_map = {
        "dialogue": "loop",
        "talk": "loop",
        "chat": "loop",
        "nodes": "loop",
        "crowd": "resonance",
        "users": "resonance",
        "voice": "resonance",
        "rocket": "timeline",
        "layers": "stack",
        "workflow": "timeline",
        "network": "hub",
        "shield": "hub",
        "chart": "funnel",
        "money": "funnel",
        "memory": "stack",
        "perf": "timeline",
    }
    if theme in theme_map:
        return theme_map[theme]
    return _INFOGRAPHIC_ROTATE[i % len(_INFOGRAPHIC_ROTATE)]


def render_infographic(kind: str, x: int, y: int, w: int, h: int, color: str, sec: dict | None) -> str:
    fn = {
        "loop": infographic_loop,
        "resonance": infographic_resonance,
        "funnel": infographic_funnel,
        "timeline": infographic_timeline,
        "hub": infographic_hub,
        "stack": infographic_stack,
        "matrix": infographic_matrix,
    }.get(kind, infographic_loop)
    return fn(x, y, w, h, color, sec=sec)


def visual_panel(sec: dict, brief: dict, i: int, x: int, y: int, w: int, h: int, color: str) -> str:
    """Source img → fallback gen → themed vector infographic (never a sparse stub)."""
    href = img_of(sec, brief, i)
    if href:
        return photo(
            x, y, w, h, href, fallback_theme=theme_for(sec, i), color=color, fit="meet"
        )
    if _no_vector_media():
        return _media_empty_plate(x, y, w, h, color)
    mode = (brief.get("visual") or sec.get("visual") or "").lower()
    theme = theme_for(sec, i)
    if mode in ("infographic", "vector", "diagram") or not (brief.get("images") or brief.get("fallback_images")):
        # Prefer dedicated vector motifs over sparse illust when no raster
        if mode in ("infographic", "vector", "diagram") or theme in (
            "dialogue", "talk", "chat", "nodes", "crowd", "users", "voice",
            "rocket", "layers", "workflow", "network", "shield", "chart", "money", "memory", "perf",
        ) or sec.get("infographic") or brief.get("infographic") or i in (0, 1):
            kind = resolve_infographic_kind(sec, brief, i)
            return render_infographic(kind, x, y, w, h, color, sec)
        return illust(x, y, w, h, theme, color)
    return illust(x, y, w, h, theme, color)




def layout_cinematic(brief: dict, page_num: int) -> str:
    """二栏片感 — 栏内顶图（F-32 禁双胞胎）+ F-28 分层栈（图在色头下、框内）。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    pool = raster_pool(brief, [left, right])
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    header_h = 44
    media_h = 132
    card_h = fit_h(top, (band_top - 10 if insight else safe_bottom()) - top)
    parts = []
    for i, sec in enumerate((left, right)):
        x = 40 + i * 620
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        title = sec_title(sec) or f"场景{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        media_svg, media_plate_h = _card_inset_media(
            sec,
            brief,
            i,
            x,
            top,
            580,
            header_h,
            media_h,
            color,
            pool=pool,
            slot_hrefs=slot_hrefs,
            h_lo=112,
            h_hi=160,
            fit="meet",
        )
        parts.append(
            paint_layered_card(
                x,
                top,
                580,
                card_h,
                color=color,
                soft=soft,
                title=title,
                desc=str(sec.get("desc") or ""),
                points=body_list_of(sec, 6),
                tags=tags_for_chips(sec, brief, n=3, col_i=i, n_cols=2),
                badge="概要",
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=6,
                header_h=header_h,
                before_plate=media_svg,
                before_plate_h=media_plate_h,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_kpi_pair(brief: dict, page_num: int) -> str:
    """二栏指标对 — 左主指标色桅 + 右解读票卡（同密度，非孪生双井）。"""
    from svg_icons import icon_centered, meter_bar

    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=44)
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    top = content_top(bool(lead), with_lead=None, without=content_y0())
    panel_h = fit_h(top, ((band_top - 12) if insight else safe_bottom()) - top)
    gap, col_w = 24, 580

    def _pct_from_metric(sec: dict) -> float | None:
        raw = str(sec.get("metric") or "")
        if "%" not in raw and "％" not in raw:
            return None
        return _progress_pct(sec)

    def _chips_and_rows(
        x: float,
        cursor: float,
        body_bot: float,
        *,
        color: str,
        soft: str,
        pts: list[str],
        tags: list[str],
        chip_y: float,
    ) -> list[str]:
        bits: list[str] = []
        if pts:
            row_svg, _n = _numbered_rows(
                x + 18,
                cursor,
                col_w - 36,
                body_bot,
                pts[:5],
                color=color,
                wash=soft,
                max_items=5,
                font_size=13,
                row_min=24,
                circle_r=9,
                header_dy=16,
                hard_bottom=body_bot,
            )
            if row_svg:
                bits.append(row_svg)
        if tags:
            bits.append(
                paint_chip_row(
                    x + 20,
                    chip_y,
                    col_w - 40,
                    tags,
                    color=color,
                    soft=soft,
                    h=24,
                    max_n=3,
                    cw_lo=88,
                    cw_hi=140,
                    gap=6,
                    pad=0,
                    clip_size=11,
                )
            )
        return bits

    def _mast(x: float, sec: dict, *, idx: int) -> str:
        """Scoreboard: full-width color mast, giant left-aligned metric (not a twin well)."""
        fuel = section_card_fuel(sec, brief, idx, n_cols=2, n_pts=5, n_tags=3, title_fallback=f"指标{idx + 1}")
        color, soft, iname = fuel["color"], fuel["soft"], fuel["icon"]
        ink = ink_on(color)
        metric = section_metric(sec)
        title = clip_label(fuel["title_raw"], max(8, chars_fit(col_w - 100, 18)))
        pts, tags = fuel["pts"], fuel["tags"]
        mast_h = 176.0
        chip_reserve = 34 if tags else 8
        pct = _pct_from_metric(sec)
        msz = 18 if len(str(metric)) > 5 else 20
        metric_base = text_baseline_vcenter(top + 72, 64, msz)
        parts = [
            "<!-- layout_kind:kpi_pair poster:kpi_mast -->",
            f'<rect x="{x}" y="{top}" width="{col_w}" height="{panel_h}" fill="{BG}"/>',
            f'<rect x="{x}" y="{top}" width="{col_w}" height="{mast_h}" fill="{color}"/>',
            f'<text x="{x + 24:.1f}" y="{top + 28:.1f}" font-family="{e(FONT)}" font-size="16" '
            f'font-weight="700" fill="{ink["title"]}" opacity="0.85">主指标</text>',
            header_idx_pill(
                x, top, col_w, 36, f"0{idx + 1}", size=12, pill_w=36, pill_h=22, fill=ink["title"]
            ),
            f'<text x="{x + 24:.1f}" y="{top + 54:.1f}" font-family="{e(FONT)}" font-size="16" '
            f'font-weight="700" fill="{ink["title"]}">{e(title)}</text>',
            f'<rect x="{x + 24}" y="{top + 64}" width="36" height="3" fill="{ink["title"]}" opacity="0.45"/>',
            f'<text x="{x + 24:.1f}" y="{metric_base:.1f}" font-family="{e(FONT)}" '
            f'font-size="{msz}" font-weight="700" fill="{ink["title"]}">{e(str(metric))}</text>',
        ]
        if iname:
            # Watermark, not a stacked well — hex+opacity (F-43); r>22 so gap smoke ignores it
            wx, wy = x + col_w - 64, top + 108
            parts.append(f'<circle cx="{wx:.1f}" cy="{wy:.1f}" r="36" fill="{ink["title"]}" opacity="0.12"/>')
            parts.append(icon_centered(iname, wx, wy, 32, fill=ink["title"], opacity=0.88))
        if pct is not None:
            bar_y = top + mast_h - 28
            parts.append(
                meter_bar(
                    x + 24, bar_y, col_w - 120, 8, pct, fill=ink["title"], track=_hex_to_rgba(BG, 0.28)
                )
            )
            parts.append(
                f'<text x="{x + col_w - 24:.1f}" y="{bar_y + 10:.1f}" text-anchor="end" '
                f'font-family="{e(FONT)}" font-size="12" font-weight="700" '
                f'fill="{ink["title"]}">{pct:.0f}%</text>'
            )
        body_top = top + mast_h + 12
        body_bot = top + panel_h - chip_reserve - 6
        desc = str(sec.get("desc") or "").strip()
        cursor = body_top
        if desc:
            plate_w = col_w - 40
            plate_max_h = min(110.0, body_bot - body_top - 80)
            desc_budget = max(8, chars_fit(plate_w - 24, 13))
            max_ln = max(1, min(4, int((plate_max_h - 36) / 18)))
            wrapped = format_point_lines(desc, desc_budget, max_lines=max_ln)
            if not wrapped:
                wrapped = format_point_lines(desc, desc_budget, max_lines=max_ln + 1)
            plate, after = _desc_plate(
                x + 20,
                body_top,
                plate_w,
                wrapped,
                color=color,
                soft=soft,
                badge="概要",
                text_size=13,
                max_h=plate_max_h,
            )
            if plate:
                parts.append(plate)
                cursor = after + 6
        parts.extend(
            _chips_and_rows(
                x,
                cursor,
                body_bot,
                color=color,
                soft=soft,
                pts=pts,
                tags=tags,
                chip_y=top + panel_h - 30,
            )
        )
        parts.append(f'<rect x="{x}" y="{top + panel_h - 5}" width="{col_w}" height="5" fill="{color}"/>')
        return "\n".join(parts)

    def _ticket(x: float, sec: dict, *, idx: int) -> str:
        """Readout: metric ticket on top; 概要 full-width, Y-aligned with left mast body."""
        fuel = section_card_fuel(sec, brief, idx, n_cols=2, n_pts=5, n_tags=3, title_fallback=f"指标{idx + 1}")
        color, soft, iname = fuel["color"], fuel["soft"], fuel["icon"]
        ink = ink_on(color)
        metric = str(section_metric(sec) or "").strip()
        title_raw = str(fuel["title_raw"] or "").strip()
        title_lines = format_point_lines(
            title_raw, max(8, chars_fit(col_w - 88, 16)), max_lines=1
        )
        title = title_lines[0] if title_lines else ""
        pts, tags = fuel["pts"], fuel["tags"]
        head_h = 48.0
        # Same mast band height as left so 概要 tops align across columns.
        mast_h = 176.0
        chip_reserve = 34 if tags else 8
        tw, th = 168.0, 108.0
        ticket_y = top + head_h + 14
        msz = 18 if len(str(metric)) > 5 else 20
        parts = [
            "<!-- poster:kpi_ticket -->",
            f'<rect x="{x}" y="{top}" width="{col_w}" height="{panel_h}" fill="{BG}"/>',
            f'<rect x="{x}" y="{top}" width="{col_w}" height="{panel_h}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>',
            f'<rect x="{x}" y="{top}" width="{col_w}" height="{head_h}" fill="{color}"/>',
            color_block_icon_label(
                x, top, col_w, head_h, title, icon_name=iname, fill=ink["title"], size=16, right_reserve=48, icon_r=13
            ),
            header_idx_pill(
                x, top, col_w, head_h, f"0{idx + 1}", size=12, pill_w=36, pill_h=22, fill=ink["title"]
            ),
            f'<rect x="{x + 20}" y="{ticket_y}" width="{tw}" height="{th}" rx="8" fill="{color}"/>',
        ]
        icon_cy = ticket_y + 28
        parts.append(
            f'<circle cx="{x + 20 + tw / 2:.1f}" cy="{icon_cy:.1f}" r="16" '
            f'fill="{ink["title"]}" opacity="0.16"/>'
        )
        if iname:
            parts.append(icon_centered(iname, x + 20 + tw / 2, icon_cy, 14, fill=ink["title"]))
        metric_y = ticket_y + th - 18
        parts.append(
            f'<text x="{x + 20 + tw / 2:.1f}" y="{metric_y:.1f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="{msz}" font-weight="700" '
            f'fill="{ink["title"]}">{e(str(metric))}</text>'
        )
        # Full-width 概要 under ticket row — same Y as left mast 概要.
        body_top = top + mast_h + 12
        body_bot = top + panel_h - chip_reserve - 6
        desc = str(sec.get("desc") or "").strip()
        cursor = body_top
        if desc:
            plate_w = col_w - 40
            plate_max_h = min(110.0, body_bot - body_top - 80)
            desc_budget = max(8, chars_fit(plate_w - 24, 13))
            max_ln = max(1, min(4, int((plate_max_h - 36) / 18)))
            wrapped = format_point_lines(desc, desc_budget, max_lines=max_ln)
            if not wrapped:
                wrapped = format_point_lines(desc, desc_budget, max_lines=max_ln + 1)
            plate, after = _desc_plate(
                x + 20,
                body_top,
                plate_w,
                wrapped,
                color=color,
                soft=soft,
                badge="概要",
                text_size=13,
                max_h=plate_max_h,
            )
            if plate:
                parts.append(plate)
                cursor = after + 6
        parts.extend(
            _chips_and_rows(
                x,
                cursor,
                body_bot,
                color=color,
                soft=soft,
                pts=pts,
                tags=tags,
                chip_y=top + panel_h - 30,
            )
        )
        parts.append(f'<rect x="{x}" y="{top + panel_h - 5}" width="{col_w}" height="5" fill="{color}"/>')
        return "\n".join(parts)

    parts = [_mast(40, left, idx=0), _ticket(40 + col_w + gap, right, idx=1)]
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def layout_risk_rag(brief: dict, page_num: int) -> str:
    """RAG triad — clean header+LIGHT body; more micro-elements, same palette.

    Prefer real subsections; never echo points into fake panels + bullets.
    Color band: label + title only (desc in body). Header type optically mid-band.
    """
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import icon_centered

    s = secs(brief)[:3]
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    # Fresher RAG (lighter than deep boardroom reds/greens)
    colors = ["#E53935", "#FB8C00", "#43A047"]
    labels = ["红灯", "黄灯", "绿灯"]
    icons = ["alert", "alert", "check"]
    severity_lab = ("高优先", "需跟进", "可观察")
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    card_bot = (band_top - 10) if insight else safe_bottom()
    card_h = fit_h(top, card_bot - top)
    header_h = 68
    cards = []
    for i, sec in enumerate(s):
        x = 40 + i * 400
        color = colors[i]
        soft = _hex_to_rgba(color, 0.08)
        wash = _hex_to_rgba(color, 0.05)
        pts = points_of(sec, 4)
        real_subs = [
            sub
            for sub in (sec.get("subsections") or [])[:3]
            if str(sub.get("title") or "").strip() or str(sub.get("desc") or "").strip()
        ]
        title = clip_label(sec.get("section_title", "") or labels[i], chars_fit(240, 17))
        head_lab = title if labels[i] in title else f"{labels[i]} · {title}"
        pt_wchars = chars_fit(260, 13)
        desc_wchars = chars_fit(300, 13)
        idx_lab = f"0{i + 1}"
        # No left spine — airy card; color lives in header band only
        title_bits = [
            f'<rect x="{x}" y="{top}" width="380" height="{card_h}" fill="{BG}"/>',
            f'<rect x="{x}" y="{top}" width="380" height="{card_h}" fill="none" stroke="{MED}" stroke-width="1"/>',
            f'<rect x="{x}" y="{top}" width="380" height="{header_h}" fill="{color}"/>',
            color_block_icon_label(
                x,
                top,
                380,
                header_h,
                f"{head_lab}",
                icon_name=icons[i],
                fill=BG,
                size=16,
                right_reserve=48,
                icon_r=14,
            ),
            header_idx_pill(x, top, 380, header_h, idx_lab, size=13, pill_w=40, pill_h=24, right_pad=18),
        ]
        if len(real_subs) >= 2:
            body_top = top + header_h + 14
            foot_pad = 14
            body_bot = top + card_h - foot_pad
            gap = 12
            body_span = max(200, body_bot - body_top)
            p1_h = int(body_span * 0.46)
            p2_h = body_span - p1_h - gap
            p2_y = body_top + p1_h + gap
            sub0, sub1 = real_subs[0], real_subs[1]
            t0 = str(sub0.get("title") or "现状").strip() or "现状"
            t1 = str(sub1.get("title") or "动作").strip() or "动作"
            used = {
                str(sub0.get("desc") or "").strip(),
                str(sub1.get("desc") or "").strip(),
            }
            leftover = [p for p in pts if str(p).strip() not in used][:2]
            sub_wchars = chars_fit(300, 13)

            def _sub_panel(py, ph, sub_t, sub_d, icon_n, badge: str) -> str:
                st = clip_label(sub_t, chars_fit(220, 14))
                soft_h = 32
                return f'''
    <rect x="{x + 20}" y="{py}" width="340" height="{ph}" fill="{LIGHT}"/>
    <rect x="{x + 20}" y="{py}" width="340" height="{soft_h}" fill="{soft}"/>
    {icon_centered(icon_n, x + 40, text_optic_vcenter(py, soft_h, 14), 14, fill=color)}
    {color_block_text(x + 54, py, soft_h, st, size=14, fill=color, anchor="start")}
    <rect x="{x + 304}" y="{py + 8}" width="44" height="18" rx="9" fill="{color}" opacity="0.12"/>
    {color_block_text(x + 326, py + 8, 18, badge, size=11, fill=color)}
    {tlines(x + 36, py + 48, wrap(sub_d, sub_wchars), size=13, fill=MUTED, leading=20, max_lines=max(2, min(4, (ph - 56) // 20)))}
'''

            body = _sub_panel(body_top, p1_h, t0, sub0.get("desc", ""), "file", "现状")
            body += _sub_panel(p2_y, p2_h, t1, sub1.get("desc", ""), "workflow", "动作")
            if leftover:
                ly = p2_y + p2_h - 30
                bits = []
                for j, p in enumerate(leftover[:2]):
                    bits.append(
                        chip(
                            x + 24 + j * 168,
                            ly,
                            160,
                            24,
                            clip_label(p, max(6, chars_fit(140, 11))),
                            bg=soft,
                            fg=color,
                        )
                    )
                body += "\n" + "\n".join(bits)
        else:
            tags = tags_for_chips(sec, brief, n=3, col_i=i, n_cols=3)
            sev = _progress_pct(sec)
            meter_svg = ""
            meter_reserve = 30.0
            if sev is not None:
                chip_reserve = 36 if tags else 8
                panel_bot = top + card_h - 12
                rows_bot = panel_bot - chip_reserve - meter_reserve
                meter_svg = labeled_meter_row(
                    x + 28,
                    rows_bot + 8,
                    324,
                    sev,
                    label=severity_lab[i],
                    color=color,
                    bar_h=10,
                    label_w=60,
                )
            else:
                # Keep label row even without % so severity cue survives
                chip_reserve = 36 if tags else 8
                panel_bot = top + card_h - 12
                rows_bot = panel_bot - chip_reserve - meter_reserve
                meter_svg = (
                    f'<text x="{x + 36}" y="{rows_bot + 18}" font-family="{e(FONT)}" font-size="11" '
                    f'fill="{DIM}">{e(severity_lab[i])}</text>'
                )
            cards.append(
                paint_layered_card(
                    x,
                    top,
                    380,
                    card_h,
                    color=color,
                    soft=soft,
                    title=head_lab,
                    desc=str(sec.get("desc") or ""),
                    points=pts,
                    tags=tags,
                    badge="概要",
                    idx=idx_lab,
                    icon_name=icons[i],
                    max_points=6,
                    header_h=header_h,
                    after_rows=meter_svg,
                    meter_reserve=meter_reserve,
                    title_size=14,
                    icon_r=14,
                    right_reserve=48,
                    idx_size=13,
                    pill_w=40,
                    pill_h=24,
                    idx_right_pad=18,
                    body_inset=20,
                    plate_pad=28,
                    rows_pad=28,
                    chip_h=26,
                    chip_cw_lo=88,
                    chip_cw_hi=100,
                    chip_gap=8,
                    row_font=12,
                    row_min=28,
                    circle_r=11,
                    header_dy=22,
                )
            )
            continue
        cards.append("\n".join(title_bits) + body)
    if insight:
        cards.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(cards), page_num)







def layout_flow(brief: dict, page_num: int) -> str:
    """三栏流程 — 顶 chevron 阶段轨（痛点→破局→方案）+ 下方 F-28 卡；与步骤编号轨区分。"""
    from svg_icons import resolve_icon

    s = filled_secs(brief, cap=3)
    if len(s) < 3:
        s = (s + [{"section_title": "", "desc": ""}] * 3)[:3]
    lead = brief.get("lead") or ""
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + lead_svg(str(lead))
    top = content_top(bool(lead), with_lead=None, without=112)
    pool = raster_pool(brief, s)
    slot_hrefs = assign_slot_rasters(brief, s)
    use_photos = bool(pool)
    # Chevron process rail — aligned to card columns (reads as pipeline, not ①②③)
    rail_h = 52
    rail_y = top
    role_fallback = ("痛点", "破局", "方案")
    parts = []
    for i, sec in enumerate(s):
        x = 56 + i * 400
        w = 360.0
        color = CARD_ACCENTS[i]
        title = sec_title(sec) or role_fallback[i]
        notched = i > 0
        if i == 0:
            d = (
                f"M{x:.1f} {rail_y} L{x + w - CHEVRON_NOSE:.1f} {rail_y} "
                f"L{x + w:.1f} {rail_y + rail_h / 2:.1f} L{x + w - CHEVRON_NOSE:.1f} {rail_y + rail_h} "
                f"L{x:.1f} {rail_y + rail_h} Z"
            )
        elif i < 2:
            d = (
                f"M{x:.1f} {rail_y} L{x + w - CHEVRON_NOSE:.1f} {rail_y} "
                f"L{x + w:.1f} {rail_y + rail_h / 2:.1f} L{x + w - CHEVRON_NOSE:.1f} {rail_y + rail_h} "
                f"L{x:.1f} {rail_y + rail_h} L{x + CHEVRON_NOSE:.1f} {rail_y + rail_h / 2:.1f} Z"
            )
        else:
            d = (
                f"M{x:.1f} {rail_y} L{x + w:.1f} {rail_y} L{x + w:.1f} {rail_y + rail_h} "
                f"L{x:.1f} {rail_y + rail_h} L{x + CHEVRON_NOSE:.1f} {rail_y + rail_h / 2:.1f} Z"
            )
        idx = f"0{i + 1}"
        idx_x = chevron_idx_x(x, notched=notched)
        parts.append(
            f'<path d="{d}" fill="{color}"/>'
            f'<text x="{idx_x:.0f}" y="{text_baseline_vcenter(rail_y, rail_h, 11):.1f}" '
            f'font-family="{e(FONT)}" font-size="11" font-weight="700" fill="{BG}" opacity="0.95">'
            f"{e(idx)}</text>"
            + centered_lines(
                x + w / 2,
                rail_y + rail_h / 2,
                title,
                width=chevron_title_width(w, notched=notched),
                size=14 if len(title) > 8 else 15,
                fill=BG,
                max_lines=1,
                leading=16,
                block_y=rail_y,
                block_h=rail_h,
            )
        )
    # Photo flow: meet-cover inset (no chip aux) + body points under the photo
    img_h = 140 if use_photos else 0
    card_top = rail_y + rail_h + 10
    card_bot = (band_top - 10) if insight else safe_bottom()
    card_h = fit_h(card_top, card_bot - card_top)
    header_h = 40
    for i, sec in enumerate(s):
        x = 56 + i * 400
        fuel = section_card_fuel(sec, brief, i, n_cols=3, n_pts=6, n_tags=2, title_fallback=role_fallback[i])
        media_svg, media_plate_h = ("", 0.0)
        if img_h:
            media_svg, media_plate_h = _card_inset_media(
                sec,
                brief,
                i,
                x,
                card_top,
                360,
                header_h,
                img_h,
                fuel["color"],
                pool=pool,
                slot_hrefs=slot_hrefs,
                h_lo=128,
                h_hi=200.0,
                band_split=False,
                fit="width",
            )
        # Points fill the body under the photo; no desc / tag chips under the image
        pts = fuel["pts"]
        tags: list[str] = []
        parts.append(
            paint_layered_card(
                x,
                card_top,
                360,
                card_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=fuel["title_raw"],
                desc="" if use_photos else fuel["desc"],
                points=pts,
                tags=tags,
                badge="流程",
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                max_points=4 if use_photos else 6,
                header_h=header_h,
                foot_bar_h=8,
                title_size=14,
                max_desc_lines=1,
                before_plate=media_svg,
                before_plate_h=media_plate_h,
                card_stroke=False,
                empty_msg="" if use_photos else "补全 points[] 或 tags[]",
            )
        )
        if i < 2:
            ax = x + 360 + 8
            ay = card_top + min(80.0, card_h * 0.22)
            parts.append(
                f'<polygon points="{ax:.0f},{ay - 8:.0f} {ax + 14:.0f},{ay:.0f} {ax:.0f},{ay + 8:.0f}" '
                f'fill="{ACC}"/>'
            )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def layout_steps(brief: dict, page_num: int) -> str:
    """三栏步骤 — 顶编号圆点轨（①—②—③）+ 下方 F-28 卡；与流程 chevron 轨区分。"""
    from svg_icons import resolve_icon

    s = filled_secs(brief, cap=3)
    if len(s) < 3:
        s = (s + [{"section_title": "", "desc": ""}] * 3)[:3]
    lead = brief.get("lead") or ""
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + lead_svg(str(lead))
    top = content_top(bool(lead), with_lead=None, without=content_y0())
    # Bead on top band + caption below circle (never share the disc with 1/2/3)
    bead_r = 22
    cap_size = 11
    cap_gap = 14  # baseline clearance under circle bottom
    rail_h = bead_r * 2 + 8 + cap_gap + 2  # ≈ 68
    rail_y = top
    card_top = rail_y + rail_h + 10
    card_bot = (band_top - 10) if insight else (safe_bottom() - 8)
    card_h = fit_h(card_top, card_bot - card_top)
    parts = []
    # Numbered bead rail — sequential how-to, not process chevrons
    centers = [56 + i * 400 + 180 for i in range(3)]
    cy = rail_y + 4 + bead_r
    cap_y = cy + bead_r + cap_gap
    for i in range(2):
        parts.append(
            f'<line x1="{centers[i] + bead_r + 2:.0f}" y1="{cy:.0f}" '
            f'x2="{centers[i + 1] - bead_r - 2:.0f}" y2="{cy:.0f}" '
            f'stroke="{MED}" stroke-width="3"/>'
        )
        mid = (centers[i] + centers[i + 1]) / 2
        parts.append(
            f'<polygon points="{mid + 8:.0f},{cy:.0f} {mid - 4:.0f},{cy - 7:.0f} '
            f'{mid - 4:.0f},{cy + 7:.0f}" fill="{ACC}"/>'
        )
    for i, sec in enumerate(s):
        color = CARD_ACCENTS[i]
        cx = centers[i]
        parts.append(f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="{bead_r}" fill="{color}"/>')
        parts.append(
            f'<text x="{cx:.0f}" y="{text_baseline_vcenter(cy - bead_r, bead_r * 2, 16):.1f}" '
            f'text-anchor="middle" font-family="{e(FONT)}" font-size="16" font-weight="700" '
            f'fill="{BG}">{e(f"{i + 1}")}</text>'
        )
        # Caption under bead — glyph body stays below circle (baseline ≥ bottom + gap)
        # 0923 J批：预算按栏宽算（栏距 400px、cap 11px → ~30 字）。旧写死 8 字把
        # 12 字栏标题清空 → 空 <text> 拦 convert（ses 13-21-19 05b 实证）。
        # 用户红线：禁止渲染截断——超预算标题返回空串，由 validate ERROR 前置门
        # + svg_quality_lite 两级逼模型提炼压缩，渲染器不做 soft_cut 兜底。
        lab = clip_label(sec_title(sec) or f"步骤{i + 1}", chars_fit(368, cap_size))
        parts.append(
            f'<text x="{cx:.0f}" y="{cap_y:.0f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="{cap_size}" font-weight="700" fill="{G1}">'
            f"{e(lab)}</text>"
        )
    for i, sec in enumerate(s):
        x = 56 + i * 400
        fuel = section_card_fuel(sec, brief, i, n_cols=3, n_pts=6, n_tags=2, title_fallback=f"步骤{i + 1}")
        metric = str(sec.get("metric") or "").strip()
        tags = list(fuel["tags"])
        if metric and metric not in tags:
            tags = ([metric] + tags)[:3]
        title_raw = fuel["title_raw"]
        if len(str(title_raw).strip()) <= 2:
            title_raw = f"步骤{i + 1} · {title_raw}"
        # Step block: giant left index rail (distinct from 流程 F-28 + chevron)
        parts.append(
            _index_rail_poster(
                x,
                card_top,
                360,
                card_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=title_raw,
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=tags,
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                badge="步骤",
                max_points=6,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def layout_chart_full(brief: dict, page_num: int) -> str:
    """左图右解读 — 左色头图框 + 右侧栏色头/KPI/要点（六模板共用）。"""
    from svg_icons import icon_centered, resolve_icon

    s = secs(brief)
    imgs = brief.get("images") or []
    href = as_image_href(imgs[0]) if imgs else img_of(s[0] if s else {}, brief, 0)
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    has_insight = bool(str(insight or "").strip())
    caption = brief.get("caption") or brief.get("title", "")
    metrics = list(brief.get("metrics") or [])
    metrics = [m for m in metrics if str((m or {}).get("value") or "").strip() not in ("", "[缺]", "—", "-")][:4]
    # Fallback KPI from chart last category (real data only)
    if not metrics:
        chart0 = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
        from svg_charts import groups_from_chart

        g0 = groups_from_chart(chart0)
        if g0:
            last = g0[-1]
            cat = clip_label(str(last.get("label") or ""), 6)
            for j, v in enumerate((last.get("values") or [])[:4]):
                if isinstance(v, dict) and v.get("value") is not None:
                    metrics.append(
                        {
                            "label": clip_label(f"{cat}·{v.get('label') or j + 1}", 10),
                            "value": v.get("value"),
                        }
                    )

    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=52)
    page_header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    top = content_top(bool(lead), with_lead=None, without=content_y0())
    panel_h = fit_h(top, (band_top - 12 - top) if has_insight else (safe_bottom() - 12 - top))
    left_head = 44
    chart_y = top + left_head + 8
    chart_h = max(120, panel_h - left_head - 16)
    use_chart = _prefer_drawn_chart(brief, href)
    side_head = 48
    side_y0 = top + side_head + 10
    chart_cfg = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    chart_title = clip_label(
        str(chart_cfg.get("title") or "数据概览"),
        max(8, chars_fit(520, 17)),
    )
    type_badge = _chart_type_label(chart_cfg.get("type"), grouped=True)

    blocks = [
        # left panel frame (no outer spine / under-head accent bar)
        f'<rect x="40" y="{top}" width="720" height="{panel_h}" fill="{BG}"/>',
        f'<rect x="40" y="{top}" width="720" height="{panel_h}" fill="none" stroke="{MED}" stroke-width="1"/>',
        f'<rect x="40" y="{top}" width="720" height="{left_head}" fill="{G1}"/>',
    ]
    blocks.append(icon_centered("chart", 64, top + left_head / 2, 16, fill=BG))
    blocks.append(
        f'<text x="84" y="{top + 28}" font-family="{e(FONT)}" font-size="16" font-weight="700" fill="{BG}">'
        f"{e(chart_title)}</text>"
    )
    tbw = max(52, 14 + len(type_badge) * 12)
    badge_x = 40 + 720 - 16 - tbw
    blocks.append(
        f'<rect x="{badge_x}" y="{top + 10}" width="{tbw}" height="24" rx="12" '
        f'fill="{_hex_to_rgba(BG, 0.18)}"/>'
    )
    blocks.append(color_block_text(badge_x + tbw / 2, top + 10, 24, type_badge, size=11, fill=BG))

    if use_chart:
        from svg_charts import groups_from_chart, series_from_brief

        groups = groups_from_chart(chart_cfg)
        series = series_from_brief(brief, colors=_chart_colors())
        blocks.append(f'<rect x="52" y="{chart_y}" width="696" height="{chart_h}" rx="10" fill="{LIGHT}"/>')
        if groups:
            blocks.append(
                draw_chart(60, chart_y + 6, 680, chart_h - 12, brief, title="", chart_type="grouped")
            )
        elif len(series) < 2:
            blocks.append(
                f'<text x="400" y="{chart_y + chart_h / 2:.0f}" text-anchor="middle" font-family="{e(FONT)}" '
                f'font-size="16" fill="{DIM}">缺少 chart.series — 请写入真实数据</text>'
            )
        else:
            blocks.append(
                draw_chart(60, chart_y + 6, 680, chart_h - 12, brief, title="", series=series)
            )
    else:
        blocks.append(
            photo(
                56,
                chart_y,
                688,
                min(400, chart_h),
                href,
                fallback_theme="chart",
                color=G2,
                fit="meet",
            )
        )
        blocks.append(
            f'<text x="56" y="{top + panel_h - 14}" font-family="{e(FONT)}" font-size="12" fill="{DIM}">'
            f"{e(clip_label(str(caption), max(8, chars_fit(680, 12))))}</text>"
        )

    # right panel
    blocks.append(f'<rect x="780" y="{top}" width="460" height="{panel_h}" fill="{BG}"/>')
    blocks.append(
        f'<rect x="780" y="{top}" width="460" height="{panel_h}" fill="none" stroke="{MED}" stroke-width="1"/>'
    )
    blocks.append(f'<rect x="780" y="{top}" width="460" height="{side_head}" fill="{G1}"/>')
    blocks.append(icon_centered("layers", 808, top + side_head / 2, 16, fill=BG))
    blocks.append(
        f'<text x="828" y="{top + 30}" font-family="{e(FONT)}" font-size="17" font-weight="700" fill="{BG}">'
        f"图解要点</text>"
    )
    blocks.append(
        f'<rect x="1120" y="{top + 12}" width="96" height="24" rx="12" fill="{_hex_to_rgba(BG, 0.18)}"/>'
    )
    blocks.append(color_block_text(1168, top + 12, 24, "解读", size=12, fill=BG))
    y = side_y0
    side_bottom = top + panel_h - 12
    # Side tags (chips) sit at bottom when present — reserve ahead of bullets
    side_tags = [
        str(t).strip()
        for t in (brief.get("tags") or [])
        if str(t).strip()
    ][:3]
    if not side_tags and s:
        side_tags = tags_for_chips(s[0], brief, n=3, col_i=0, n_cols=1)
    chip_reserve = 40 if side_tags else 0

    if metrics:
        n = max(1, min(4, len(metrics)))
        # 2×2 when ≥3 KPIs on tall panel — kills right-column white field
        if n >= 3 and panel_h >= 340:
            cols = 2
            rows = (n + 1) // 2
            gap_x, gap_y = 10, 10
            met_w = (412 - gap_x) // cols
            met_h = min(96, max(64, (140 if panel_h < 400 else 110)))
            for i, met in enumerate(metrics[:n]):
                r, c = divmod(i, cols)
                mx = 804 + c * (met_w + gap_x)
                my = side_y0 + r * (met_h + gap_y)
                blocks.append(
                    metric_block(
                        mx,
                        my,
                        met_w,
                        met_h,
                        str(met.get("value", "—")),
                        str(met.get("label", "")),
                        CARD_ACCENTS[i % len(CARD_ACCENTS)],
                        icon_name=resolve_icon(title=str(met.get("label", ""))),
                    )
                )
            y = side_y0 + rows * (met_h + gap_y) + 8
        else:
            met_h = 110 if n <= 2 and panel_h >= 360 else 80
            slot_w = 412 // n
            for i, met in enumerate(metrics[:n]):
                blocks.append(
                    metric_block(
                        804 + i * slot_w,
                        side_y0,
                        slot_w - 10,
                        met_h,
                        str(met.get("value", "—")),
                        str(met.get("label", "")),
                        CARD_ACCENTS[i % len(CARD_ACCENTS)],
                        icon_name=resolve_icon(title=str(met.get("label", ""))),
                    )
                )
            y = side_y0 + met_h + 16
    # Prefer dense bullets from section points; fall back to desc sentences
    side_pts: list[str] = []
    for sec in s[:3]:
        side_pts.extend(points_of(sec, 4))
    side_pts = side_pts[:8]
    if not side_pts:
        blob = "；".join(
            str(sec.get("desc") or "") for sec in s[:2]
        ) or str(brief.get("desc") or "")
        side_pts = [
            p.strip(" ；;，,")
            for p in re.split(r"[；。;\n]", blob)
            if len(p.strip(" ；;，,")) >= 8
        ][:6]
    bullet_bottom = side_bottom - chip_reserve
    if side_pts:
        n_b = min(6, len(side_pts))
        row_svg, _n = _numbered_rows(
            812,
            y,
            396,
            bullet_bottom,
            side_pts[:n_b],
            color=CARD_ACCENTS[0] if CARD_ACCENTS else G2,
            wash=CARD_SOFT[0] if CARD_SOFT else LIGHT,
            max_items=n_b,
            font_size=13,
            row_min=32,
            hard_bottom=bullet_bottom,
        )
        if row_svg:
            blocks.append(f'<rect x="804" y="{y}" width="412" height="{fit_avail(bullet_bottom - y)}" fill="{LIGHT}"/>')
            blocks.append(row_svg)
    else:
        for i, sec in enumerate(s[:4]):
            if y + 68 > bullet_bottom:
                break
            color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
            iname = resolve_icon(theme=theme_for(sec, i), title=str(sec.get("section_title") or ""))
            blocks.append(f'<rect x="804" y="{y}" width="412" height="68" fill="{LIGHT}"/>')
            blocks.append(f'<rect x="804" y="{y}" width="6" height="68" fill="{color}"/>')
            blocks.append(icon_centered(iname, 830, y + 24, 16, fill=color))
            blocks.append(
                f'<text x="846" y="{y + 26}" font-family="{e(FONT)}" font-size="14" font-weight="700" fill="{G1}">'
                f'{e(sec.get("section_title","")[:12])}</text>'
            )
            blocks.append(tlines(824, y + 48, wrap(sec.get("desc", ""), 18), size=12, fill=MUTED, leading=16, max_lines=1))
            y += 74
    if side_tags:
        soft = CARD_SOFT[0] if CARD_SOFT else LIGHT
        fg = CARD_ACCENTS[0] if CARD_ACCENTS else G2
        blocks.append(
            paint_chip_row(
                804,
                side_bottom - 28,
                412,
                side_tags,
                color=fg,
                soft=soft,
                h=26,
                max_n=3,
                cw_lo=90,
                cw_hi=120,
                gap=8,
                pad=0,
                clip_size=11,
            )
        )
    if has_insight:
        blocks.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(page_header, "\n".join(blocks), page_num)


def layout_chart_dual(brief: dict, page_num: int) -> str:
    """双栏图表 — 色头卡框 + 图井 + 概要板/要点/chip（异于全宽侧栏）。"""
    from svg_icons import icon_centered, resolve_icon

    s = secs(brief)
    cols = [s[i] if i < len(s) else {} for i in range(2)]
    slot_hrefs = assign_slot_rasters(brief, cols)
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    has_insight = bool(str(insight or "").strip())
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=52)
    page_header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    card_top = content_top(bool(lead), with_lead=None, without=content_y0())
    card_bot = (band_top - 12) if has_insight else safe_bottom()
    card_h = fit_avail(card_bot - card_top)
    card_head = 42
    chart_pad_top = 8
    body_min = 150
    chart_h = max(190, min(260, card_h - card_head - chart_pad_top - body_min))
    title_y = card_top + card_head + chart_pad_top + chart_h + 22
    desc_y = title_y + 26
    bullet_y = desc_y + 36
    card_inner_bot = card_top + card_h - 12
    if bullet_y > card_inner_bot - 36:
        bullet_y = max(title_y + 22, card_inner_bot - 72)
        desc_y = max(title_y + 18, bullet_y - 36)
    panels = []
    chart = brief.get("chart") if isinstance(brief.get("chart"), dict) else {}
    if chart.get("panels"):
        panels = list(chart["panels"])
    blocks = []
    for i in range(2):
        sec = cols[i]
        x = 40 + i * 620
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i] if i < len(CARD_SOFT) else LIGHT
        href = slot_hrefs[i]  # F-32: never twin-repeat imgs[0] on both panels
        metric = str(sec.get("metric") or "").strip()
        panel = panels[i] if i < len(panels) else {}
        panel_title = ""
        if isinstance(panel, dict):
            panel_title = str(panel.get("title") or "").strip()
        # Card chrome prefers panel chart title; body row can fall back to section
        col_title = (
            panel_title
            or sec_title(sec)
            or (clip_label(metric, 10) if metric else "")
            or f"方案{chr(ord('A') + i)}"
        )
        body_title = sec_title(sec) or col_title
        type_badge = _chart_type_label(
            (panel.get("type") if isinstance(panel, dict) else None) or chart.get("type"),
            grouped=bool(isinstance(panel, dict) and panel.get("groups")),
        )
        blocks.append(f'<rect x="{x}" y="{card_top}" width="580" height="{card_h}" fill="{BG}"/>')
        blocks.append(
            f'<rect x="{x}" y="{card_top}" width="580" height="{card_h}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>'
        )
        blocks.append(f'<rect x="{x}" y="{card_top}" width="580" height="{card_head}" fill="{color}"/>')
        blocks.append(icon_centered("chart", x + 28, card_top + card_head / 2, 14, fill=BG))
        tbw = max(48, 12 + len(type_badge) * 12)
        blocks.append(
            f'<text x="{x + 48}" y="{card_top + 27}" font-family="{e(FONT)}" font-size="15" '
            f'font-weight="700" fill="{BG}">'
            f'{e(clip_label(col_title, max(8, chars_fit(580 - 48 - tbw - 28, 15))))}</text>'
        )
        blocks.append(
            f'<rect x="{x + 580 - 16 - tbw}" y="{card_top + 9}" width="{tbw}" height="24" rx="12" '
            f'fill="{_hex_to_rgba(BG, 0.2)}"/>'
        )
        blocks.append(
            color_block_text(x + 580 - 16 - tbw / 2, card_top + 9, 24, type_badge, size=11, fill=BG)
        )
        if metric:
            blocks.append(
                f'<rect x="{x + 580 - 16 - tbw - 70}" y="{card_top + 9}" width="60" height="24" '
                f'rx="12" fill="{_hex_to_rgba(BG, 0.2)}"/>'
            )
            blocks.append(
                color_block_text(
                    x + 580 - 16 - tbw - 40, card_top + 9, 24, clip_label(metric, 6), size=12, fill=BG
                )
            )
        # prefer_image / AIPPT_NO_VECTOR + hung raster → photo well (never force drawn chart)
        if href and (brief.get("prefer_image") or _no_vector_media()):
            use_chart = False
        else:
            use_chart = _prefer_drawn_chart(brief, href) or bool(
                (panel.get("series") or panel.get("groups")) if isinstance(panel, dict) else False
            )
        chart_x = x + 16
        chart_y = card_top + card_head + chart_pad_top
        if use_chart:
            blocks.append(
                f'<rect x="{chart_x}" y="{chart_y}" width="548" height="{chart_h}" rx="10" fill="{LIGHT}"/>'
            )
            from svg_charts import groups_from_chart, groups_from_wide_series

            series = panel.get("series") if isinstance(panel, dict) else None
            ctype = (panel.get("type") if isinstance(panel, dict) else None) or "vbar"
            title = (panel.get("title") if isinstance(panel, dict) else None) or ""
            drawn = False
            panel_groups = (
                list(panel.get("groups") or [])
                if isinstance(panel, dict) and panel.get("groups")
                else []
            )
            ix, iy, iw, ih = chart_x + 6, chart_y + 6, 536, chart_h - 12
            if panel_groups:
                g_brief = {
                    "chart": {
                        "type": "grouped",
                        "title": "",
                        "groups": panel_groups,
                    }
                }
                blocks.append(draw_chart(ix, iy, iw, ih, g_brief, title="", chart_type="grouped"))
                drawn = True
            elif not series:
                page_series = list(chart.get("series") or [])
                page_groups = groups_from_chart(chart) or groups_from_wide_series(page_series)
                if page_groups:
                    mid = max(1, len(page_groups) // 2)
                    half = page_groups[:mid] if i == 0 else (page_groups[mid:] or page_groups[:mid])
                    g_brief = {
                        "chart": {
                            "type": "grouped",
                            "title": "",
                            "groups": half,
                            "series": page_series,
                        }
                    }
                    blocks.append(draw_chart(ix, iy, iw, ih, g_brief, title="", chart_type="grouped"))
                    drawn = True
                elif len(page_series) >= 2:
                    mid = max(1, len(page_series) // 2)
                    series = page_series[:mid] if i == 0 else (page_series[mid:] or page_series[:mid])
                else:
                    series = []
            elif series:
                wide = groups_from_wide_series(series)
                if wide:
                    g_brief = {
                        "chart": {
                            "type": "grouped",
                            "title": "",
                            "groups": wide,
                            "series": series,
                        }
                    }
                    blocks.append(draw_chart(ix, iy, iw, ih, g_brief, title="", chart_type="grouped"))
                    drawn = True
            if not drawn and series and len(series) >= 2:
                mini_brief = {"chart": {"type": ctype, "title": "", "series": series}}
                blocks.append(draw_chart(ix, iy, iw, ih, mini_brief, title=""))
                drawn = True
            if not drawn:
                if href:
                    blocks.append(
                        photo(
                            ix,
                            iy,
                            iw,
                            ih,
                            href,
                            fallback_theme="chart",
                            color=color,
                            fit="meet",
                        )
                    )
                else:
                    blocks.append(
                        illust(
                            ix,
                            iy,
                            iw,
                            ih,
                            theme_for(sec, i) or "chart",
                            color,
                            label=clip_label(col_title, 10),
                        )
                    )
        else:
            blocks.append(
                photo(
                    chart_x,
                    chart_y,
                    548,
                    chart_h,
                    href,
                    fallback_theme="chart",
                    color=color,
                    fit="meet",
                    letterbox_fill=None,
                )
            )

        # Body under chart: 概要 plate + numbered bullets + foot chips
        iname = resolve_icon(theme=theme_for(sec, i), title=body_title)
        blocks.append(icon_centered(iname, x + 28, title_y - 6, 16, fill=color))
        blocks.append(
            f'<text x="{x + 48}" y="{title_y}" font-family="{e(FONT)}" font-size="16" font-weight="700" fill="{G1}">'
            f"{e(clip_label(body_title, max(8, chars_fit(420, 16))))}</text>"
        )
        if metric:
            blocks.append(
                f'<text x="{x + 552}" y="{title_y}" text-anchor="end" font-family="{e(FONT)}" '
                f'font-size="20" font-weight="700" fill="{color}">{e(str(metric)[:10])}</text>'
            )
        desc = str(sec.get("desc") or "").strip()
        if desc:
            # F-55: budget from plate px width — never hardcode wrap(…, 22)
            desc_budget = max(12, chars_fit(520, 12))
            wrapped = format_point_lines(desc, desc_budget, max_lines=2)
            plate_top = desc_y - 14
            plate_max = max(36.0, min(62.0, bullet_y - plate_top - 6))
            plate, after = _desc_plate(
                x + 16,
                plate_top,
                548,
                wrapped,
                color=color,
                soft=soft,
                badge="概要",
                text_size=12,
                line_h=15,
                pad=6,
                max_h=plate_max,
            )
            if plate:
                blocks.append(plate)
            else:
                blocks.append(
                    tlines(
                        x + 28,
                        desc_y,
                        wrapped,
                        size=12,
                        fill=MUTED,
                        leading=16,
                        max_lines=2,
                    )
                )
        pts = points_of(sec, 4)
        tags_col = tags_for_chips(sec, brief, n=3, col_i=i, n_cols=2)
        chip_reserve = 32 if tags_col else 0
        if pts:
            avail_b = max(24, card_inner_bot - chip_reserve - bullet_y)
            row_svg, _n = _numbered_rows(
                x + 16,
                bullet_y,
                548,
                bullet_y + avail_b,
                pts,
                color=color,
                wash=soft,
                max_items=4,
                font_size=12,
                row_min=32,
                hard_bottom=bullet_y + avail_b,
            )
            if row_svg:
                blocks.append(row_svg)
        if tags_col:
            blocks.append(
                paint_chip_row(
                    x + 16,
                    card_inner_bot - 26,
                    548,
                    tags_col,
                    color=color,
                    soft=soft,
                    h=24,
                    max_n=3,
                    cw_lo=90,
                    cw_hi=140,
                    gap=6,
                    pad=0,
                    clip_size=11,
                )
            )
    if has_insight:
        tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:3]
        blocks.append(insight_band_svg(str(insight), y=band_top, h=ins_h, tags=tags))
    return page_svg(page_header, "\n".join(blocks), page_num)


def layout_table_insight(brief: dict, page_num: int) -> str:
    """Cool comparison matrix: brand-color columns, icons, KPI % row, optional note.

    Works for all 6 templates after ``apply_theme``. Column names come from
    ``table_headers`` / ``column_labels`` (generic 方案A/B/C if omitted).
    Supports 2–4 comparison columns (dim + data); 4-col decks no longer drop the last column.

    When the brief is an **attribute matrix** (many dimension headers, entities as rows —
    e.g. 5 models × 5 结论列), fall through to ``layout_table`` so every model/column
    stays visible instead of a 4-product billboard that clips names.

    Hierarchy for ``表格页-洞察``: title(+lead) + matrix are primary. No corner
    「内容总览」chip and no 「对照要点」ladder (they duplicate headers / steal focus).
    A light secondary note strip appears only when there is no lead but authored
    ``insight`` still needs a home — never a solid brand billboard under the table.
    """
    headers = brief.get("table_headers") or []
    n_hdr = len(headers) if isinstance(headers, list) else 0
    max_cells = 0
    raw = brief.get("table_data") or brief.get("table_rows") or []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict):
                cells0 = item.get("cells") or item.get("row") or []
                if isinstance(cells0, (list, tuple)):
                    max_cells = max(max_cells, len(cells0))
            elif isinstance(item, (list, tuple)) and len(item) >= 2:
                max_cells = max(max_cells, len(item) - 1)
            elif isinstance(item, str) and "|" in item:
                # 0923 G批：整串行同口径计入列宽探测（见 table_rows_from_brief）
                max_cells = max(max_cells, item.count("|"))
    # Attribute matrix (模型/方案 as rows, many 结论 columns) → classic full table.
    # Key on column shape only — 2–3 entity rows × ≥4 attrs must not billboard either.
    dim0 = str(headers[0]).strip() if n_hdr else ""
    entity_dim = any(k in dim0 for k in ("模型", "方案", "产品", "厂商", "能力", "对象"))
    if (n_hdr - 1 > 4) or (entity_dim and max(n_hdr - 1, max_cells) >= 4):
        return layout_table(brief, page_num)

    s = secs(brief)
    role = variant_role(brief)
    caption = role == "table_caption"

    n_cols = 2
    if isinstance(headers, list) and len(headers) >= 2:
        n_cols = max(2, len(headers) - 1)
    # Prefer wider table when rows carry more cells than headers imply
    for sec in secs(brief)[:6]:
        cells0 = sec.get("cells") or sec.get("row") or []
        if isinstance(cells0, (list, tuple)):
            max_cells = max(max_cells, len(cells0))
        elif sec.get("desc") and "|" in str(sec.get("desc")):
            max_cells = max(max_cells, len(str(sec["desc"]).split("|")))
    if max_cells >= 2:
        n_cols = max(n_cols, max_cells)
    n_cols = max(2, min(4, n_cols))

    products = column_products(brief, n=n_cols)
    # CM report: keep deep navy on last accent column for hierarchy
    if TEMPLATE_ID in ("cmext", "cmint") and len(products) >= 3:
        products[-1].update(color="#003A70", soft=_hex_to_rgba("#003A70", 0.10))
        tag_fill = "#D6EAF8"
    else:
        tag_fill = G5

    rows = table_rows_from_brief(brief, n_cols=n_cols)

    dim_w = 156 if n_cols >= 4 else 168
    usable = 1200 - dim_w
    col_w = usable // n_cols
    lead = str(brief.get("lead") or "").strip()
    # Always put 总述 lead under title — table pages read empty without overview copy.
    if lead:
        y0 = content_top(True, with_lead=None, without=112)
        page_header = h1(brief.get("title", "")) + lead_svg(lead)
    else:
        y0 = content_y0()
        page_header = h1(brief.get("title", ""))
    x0 = 40
    authored_insight = str(brief.get("insight") or "").strip()
    # Caption / no-lead pages may need a foot note; when lead already carries
    # the overview, skip the foot strip so the matrix stays primary.
    if caption:
        insight = authored_insight or (str(s[-1].get("desc", "") or "").strip() if s else "")
        evidence: list[str] = []
        for sec in secs(brief)[:6]:
            for pt in body_list_of(sec, 4):
                head, body = split_point_title_body(pt)
                line = f"{head}：{body}" if body else head
                line = str(line or "").strip()
                if line and line not in evidence and line != insight:
                    evidence.append(line)
                if len(evidence) >= 3:
                    break
            if len(evidence) >= 3:
                break
        has_insight = bool(insight) or bool(evidence)
    else:
        insight = "" if lead else authored_insight
        evidence = []
        has_insight = bool(insight)
    ladder_h, gap = (40, 10) if caption else (0, 10)
    # Taller note band when copy is long (caption / no-lead insight only)
    ins_lines_est = 0
    if insight:
        ins_lines_est = max(1, min(3, (len(insight) + 35) // 36))
    if evidence:
        ins_lines_est = max(ins_lines_est, min(3, len(evidence)))
    if caption:
        ins_h = 48 if has_insight else 0
    elif has_insight:
        ins_h = 44 + max(0, ins_lines_est - 1) * 16
        if CONTENT_DY:
            ins_h = max(40, ins_h - 4)
    else:
        ins_h = 0
    role_chip_h = 28 if caption else 0
    # Caption keeps 表说明 + 读表指引 + 说明条; insight gives vertical room to the matrix
    reserve = 0
    if caption:
        reserve = role_chip_h + 6 + gap + ladder_h + ((gap + ins_h) if has_insight else 0)
    elif has_insight:
        reserve = gap + ins_h
    max_table_h = fit_avail(safe_bottom() - y0 - reserve)
    n_rows = max(1, len(rows))
    head_h, row_h, n_rows = fit_table_geometry(
        max_table_h,
        n_rows,
        head_h=72 if caption else 96,
        head_floor=56 if caption else 72,
        row_ceil=96 if (not caption and not has_insight) else 78,
        min_rows=2,
    )
    rows = rows[:n_rows]
    table_h = head_h + row_h * len(rows)
    parts: list[str] = []

    # Caption only: role chip above matrix (insight: no 「内容总览」— lead is enough)
    if caption:
        role_svg, _role_w = paint_role_chip(
            x0,
            y0,
            "表说明",
            h=role_chip_h,
            w=72,
            style="outline",
        )
        parts.append(role_svg)
        y0 += role_chip_h + 6

    # column washes — insight keeps tinted columns; caption uses clean sheet + hairlines
    if not caption:
        for i, p in enumerate(products):
            cx = x0 + dim_w + i * col_w
            parts.append(
                f'<rect x="{cx}" y="{y0}" width="{col_w}" height="{table_h}" fill="{p["soft"]}"/>'
            )

    # dim column bg
    parts.append(f'<rect x="{x0}" y="{y0}" width="{dim_w}" height="{table_h}" fill="{BG}"/>')
    if caption:
        parts.append(
            f'<rect x="{x0}" y="{y0}" width="{dim_w + n_cols * col_w}" height="{table_h}" '
            f'fill="none" stroke="{MED}" stroke-width="1"/>'
        )

    # header: dim corner — width-aware clip (never raw [:6] mid-phrase cut)
    dim_label = "对比维度"
    if headers:
        dim_label = clip_label(str(headers[0]), max(4, chars_fit(dim_w - 24, 16))) or dim_label
    parts.append(f'<rect x="{x0}" y="{y0}" width="{dim_w}" height="{head_h}" fill="{G1}"/>')
    parts.append(
        color_block_text(x0 + dim_w / 2, y0, head_h, dim_label, size=16, fill=BG)
    )

    # product headers with vector icons — title(+tag) stack V-centered (F-56)
    from svg_icons import icon_centered, resolve_icon

    name_size = 15 if caption or n_cols >= 4 or head_h < 88 else 22
    for i, p in enumerate(products):
        cx = x0 + dim_w + i * col_w
        parts.append(f'<rect x="{cx}" y="{y0}" width="{col_w}" height="{head_h}" fill="{p["color"]}"/>')
        has_tag = (not caption) and bool(p.get("tag") and str(p["tag"]) != str(p["name"]))
        name = clip_label(p["name"], max(6, chars_fit(col_w - 56, name_size)))
        if has_tag:
            tag = clip_label(p["tag"], max(6, chars_fit(col_w - 56, 12)))
            lead_gap = 22 if name_size >= 20 else 18
            name_y, tag_y = vcenter_stack_baselines(
                y0, head_h, [name_size, 12], leadings=[lead_gap]
            )
            icon_cy = text_optic_vcenter(y0, head_h, name_size)
        else:
            name_y = text_baseline_vcenter(y0, head_h, name_size)
            tag_y = None
            icon_cy = text_optic_vcenter(y0, head_h, name_size)
        if caption:
            # Centered labels only — reading-notes sheet, not product billboard
            parts.append(
                color_block_text(cx + col_w / 2, y0, head_h, name, size=name_size, fill=BG, weight="700")
            )
        else:
            mx = cx + 28
            parts.append(
                icon_centered(
                    resolve_icon(theme=p["theme"], title=p["name"]),
                    mx,
                    icon_cy,
                    22 if head_h >= 88 else 18,
                    fill=BG,
                )
            )
            parts.append(
                f'<text x="{cx + 56}" y="{name_y:.1f}" font-family="{e(FONT)}" font-size="{name_size}" '
                f'font-weight="700" fill="{BG}">{e(name)}</text>'
            )
            if has_tag and tag_y is not None:
                parts.append(
                    f'<text x="{cx + 56}" y="{tag_y:.1f}" font-family="{e(FONT)}" font-size="12" fill="{tag_fill}">'
                    f"{e(tag)}</text>"
                )

    # body rows — all cell content vertically centered via shared helper
    for r, row in enumerate(rows):
        y = y0 + head_h + r * row_h
        mid = y + row_h / 2.0
        # zebra on dim only (insight) / full row (caption)
        if r % 2 == 1:
            if caption:
                parts.append(
                    f'<rect x="{x0}" y="{y}" width="{dim_w + n_cols * col_w}" height="{row_h}" fill="{LIGHT}"/>'
                )
            else:
                parts.append(
                    f'<rect x="{x0}" y="{y}" width="{dim_w}" height="{row_h}" fill="{LIGHT}"/>'
                )
        # dim label chip
        parts.append(dim_row_chip(x0, y, dim_w, row_h, row["dim"], side_pad=12))
        for c, cell in enumerate(row["cells"]):
            cx = x0 + dim_w + c * col_w
            color = products[c]["color"]
            if row["is_metric"] and not caption:
                # extract number for big KPI — insight hallmark
                m = re.search(r"(\d[\d,\.]*%?)", cell)
                num = m.group(1) if m else cell[:8]
                rest = cell.replace(num, "", 1).strip("约 ")
                box_h = min(54, max(36, int(row_h * 0.72)))
                box_y = mid - box_h / 2.0
                parts.append(
                    f'<rect x="{cx + 16}" y="{box_y:.1f}" width="{col_w - 32}" height="{box_h}" '
                    f'rx="10" fill="{BG}"/>'
                )
                if rest:
                    num_y, rest_y = vcenter_stack_baselines(
                        box_y, box_h, [20, 11], leadings=[18]
                    )
                    parts.append(
                        f'<text x="{cx + col_w/2}" y="{num_y:.1f}" text-anchor="middle" '
                        f'font-family="{e(FONT)}" font-size="20" font-weight="700" fill="{color}">{e(num)}</text>'
                    )
                    parts.append(
                        f'<text x="{cx + col_w/2}" y="{rest_y:.1f}" text-anchor="middle" '
                        f'font-family="{e(FONT)}" font-size="11" fill="{DIM}">{e(rest[:10])}</text>'
                    )
                else:
                    parts.append(
                        color_block_text(cx + col_w / 2, box_y, box_h, num, size=20, fill=color)
                    )
            else:
                cell_fill = "#C00000" if cell == "[缺]" else MUTED
                # Prefer wrapping long cells over mid-phrase KPI split
                lines = format_point_lines(
                    cell, max(6, chars_fit(col_w - 24, 13)), max_lines=2
                )
                # 0923 热修：空数据格 format_point_lines 返回 [] → lines[0] 崩整页
                # （ses 09-55-47 P5/P7/P9/P11 实证，宿主常写稀疏表格）——空格不渲染
                if not lines:
                    continue
                if len(lines) == 1:
                    parts.append(
                        color_block_text(
                            cx + col_w / 2, y, row_h, lines[0], size=14, fill=cell_fill, weight="600"
                        )
                    )
                else:
                    y1, y2 = vcenter_stack_baselines(y, row_h, [13, 13], leadings=[18])
                    parts.append(
                        f'<text x="{cx + col_w/2}" y="{y1:.1f}" text-anchor="middle" '
                        f'font-family="{e(FONT)}" font-size="13" font-weight="600" fill="{cell_fill}">'
                        f'{e(lines[0])}</text>'
                    )
                    parts.append(
                        f'<text x="{cx + col_w/2}" y="{y2:.1f}" text-anchor="middle" '
                        f'font-family="{e(FONT)}" font-size="13" font-weight="600" fill="{cell_fill}">'
                        f'{e(lines[1])}</text>'
                    )

    # Caption only: reading-guide ladder under table (insight: headers already name columns)
    ly = y0 + table_h + gap
    total_tw = dim_w + n_cols * col_w
    next_y = ly
    if caption:
        parts.append(f'<rect x="{x0}" y="{ly}" width="{total_tw}" height="{ladder_h}" fill="{LIGHT}"/>')
        parts.append(
            f'<rect x="{x0}" y="{ly}" width="{total_tw}" height="{ladder_h}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>'
        )
        parts.append(
            color_block_text(x0 + dim_w / 2, ly, ladder_h, "读表指引", size=13, fill=G1)
        )
        guide = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:n_cols]
        while len(guide) < n_cols:
            guide.append(["先维", "横比", "补缺", "结论"][len(guide)])
        circles = "①②③④"
        for i in range(n_cols):
            cx = x0 + dim_w + i * col_w
            mark = circles[i] if i < len(circles) else str(i + 1)
            lab = clip_label(f"{mark} {guide[i]}", max(6, chars_fit(col_w - 36, 12)))
            pill_y, pill_h = ly + 6, 28
            parts.append(
                f'<rect x="{cx + 12}" y="{pill_y}" width="{col_w - 24}" height="{pill_h}" rx="6" '
                f'fill="{BG}" stroke="{products[i]["color"]}" stroke-width="1.5"/>'
            )
            parts.append(
                color_block_text(cx + col_w / 2, pill_y, pill_h, lab, size=12, fill=products[i]["color"])
            )
        next_y = ly + ladder_h + gap

    if has_insight:
        ins_y = min(next_y, safe_bottom() - ins_h)
        if caption and ins_y < ly + ladder_h + 4:
            ins_y = ly + ladder_h + 4
        if ins_y + ins_h > safe_bottom():
            ins_y = safe_bottom() - ins_h
        # Light paper + accent rail for both caption notes and insight fallback
        # (never a solid brand 总述 billboard that competes with the matrix).
        parts.append(
            f'<rect x="40" y="{ins_y}" width="1200" height="{ins_h}" rx="8" fill="{LIGHT}"/>'
        )
        parts.append(
            f'<rect x="40" y="{ins_y}" width="1200" height="{ins_h}" rx="8" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>'
        )
        parts.append(f'<rect x="40" y="{ins_y}" width="10" height="{ins_h}" fill="{ACC}"/>')
        badge = "说明" if caption else "要点"
        _badge_y, body_y = vcenter_stack_baselines(ins_y, ins_h, [12, 14], leadings=[18])
        parts.append(
            f'<rect x="62" y="{ins_y + 10}" width="44" height="22" rx="4" fill="{G2}"/>'
            f'<text x="84" y="{text_baseline_vcenter(ins_y + 10, 22, 11):.1f}" text-anchor="middle" '
            f'font-family="{e(FONT)}" font-size="11" font-weight="700" fill="{BG}">{e(badge)}</text>'
        )
        if caption:
            ins_budget = max(12, chars_fit(1080, 14))
            parts.append(
                f'<text x="120" y="{body_y:.1f}" font-family="{e(FONT)}" font-size="14" '
                f'font-weight="600" fill="{MUTED}">'
                f"{e(clip_label(str(insight or (evidence[0] if evidence else '')), ins_budget))}</text>"
            )
        else:
            overview_lines = format_point_lines(
                str(insight),
                max(16, chars_fit(1080, 13)),
                max_lines=2,
                ellipsis=False,
                rebalance=False,
                require_complete=False,
            )
            overview_lines = [ln for ln in overview_lines if ln][:2]
            if not overview_lines:
                overview_lines = ["补全 lead / insight。"]
            if len(overview_lines) == 1:
                parts.append(
                    f'<text x="120" y="{body_y:.1f}" font-family="{e(FONT)}" font-size="14" '
                    f'font-weight="600" fill="{MUTED}">{e(overview_lines[0])}</text>'
                )
            else:
                y1, y2 = vcenter_stack_baselines(ins_y, ins_h, [13, 13], leadings=[18])
                parts.append(
                    f'<text x="120" y="{y1:.1f}" font-family="{e(FONT)}" font-size="13" '
                    f'font-weight="600" fill="{MUTED}">{e(overview_lines[0])}</text>'
                )
                parts.append(
                    f'<text x="120" y="{y2:.1f}" font-family="{e(FONT)}" font-size="13" '
                    f'font-weight="600" fill="{MUTED}">{e(overview_lines[1])}</text>'
                )
    return page_svg(page_header, "\n".join(parts), page_num)


def layout_timeline_v(brief: dict, page_num: int) -> str:
    """竖向时序 — 每行阶段卡用 F-28 分层栈（阶段/关键要点），防叠字溢出。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = filled_secs(brief, cap=4)
    if len(s) < 2:
        s = (secs(brief) + [{"section_title": "阶段", "desc": ""}] * 2)[:2]
    s = s[:4]
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    n = len(s)
    avail = (band_top - 10 if insight else safe_bottom()) - top
    # Dense floor ≥4 points: fewer stages → taller rows (F-36).
    # Cap only — never max(floor, row_h) past avail (F-44 / beta M3)
    row_h = fit_row_h(avail, n, gap=8)
    if n <= 2:
        row_h = min(row_h, 240)
    elif n == 3:
        row_h = min(row_h, 180)
    else:
        row_h = min(row_h, 150)
    parts = [
        f'<rect x="72" y="{top}" width="4" height="{n * (row_h + 8) - 8:.0f}" fill="{MED}"/>'
    ]
    for i, sec in enumerate(s):
        y = top + i * (row_h + 8)
        color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
        soft = CARD_SOFT[i % len(CARD_SOFT)]
        title = sec_title(sec) or f"阶段{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        parts.append(f'<circle cx="74" cy="{y + 28:.0f}" r="10" fill="{color}"/>')
        parts.append(
            paint_layered_card(
                100,
                y,
                1140,
                row_h,
                color=color,
                soft=soft,
                title=title,
                desc=str(sec.get("desc") or ""),
                points=body_list_of(sec, 4),
                tags=[],
                badge="阶段",
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=6,
                header_h=32,
                max_desc_lines=0,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)

def layout_action_items(brief: dict, page_num: int) -> str:
    """三栏行动清单 — Owner/Due 顶条 + 勾选式要点，非普通 F-28 孪生。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = filled_secs(brief, cap=3)
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    s = s[:3]
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    card_h = fit_h(top, (band_top - 10 if insight else safe_bottom()) - top)
    parts = ["<!-- layout_kind:action -->"]
    for i, sec in enumerate(s):
        x = 40 + i * 400
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        title = sec_title(sec) or f"行动{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        owner = str(sec.get("owner") or "").strip()
        due = str(sec.get("due") or sec.get("deadline") or "").strip()
        if not owner:
            chip_tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=3)
            owner = chip_tags[0] if chip_tags else "待确认"
        if not due:
            # K01: 缺截止日期不得默认「Due 本周」，也不得拿 metric（人数/预算）冒充 Due
            due = "待确认"
        pts = body_list_of(sec, 6)
        steps = sec.get("steps") or []
        if isinstance(steps, list) and len(steps) >= len(pts):
            cleaned = []
            for st in steps:
                if isinstance(st, dict):
                    lab = str(st.get("title") or st.get("name") or "").strip()
                else:
                    lab = str(st or "").strip()
                if lab and lab.lower() != "none":
                    cleaned.append(lab)
            if cleaned:
                pts = cleaned[:6]
        # Owner/Due sticky strip under color header
        meta = (
            f'<rect x="{x + 12:.1f}" y="{top + 60:.1f}" width="356" height="40" rx="6" fill="{soft}"/>'
            f'<rect x="{x + 20:.1f}" y="{top + 68:.1f}" width="52" height="24" rx="4" fill="{color}"/>'
            f'<text x="{x + 46:.1f}" y="{top + 85:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="11" font-weight="700" fill="{BG}">OWNER</text>'
            f'<text x="{x + 82:.1f}" y="{top + 85:.1f}" font-family="{e(FONT)}" font-size="13" '
            f'font-weight="700" fill="{G1}">{e(clip_label(owner, 8))}</text>'
            f'<rect x="{x + 210:.1f}" y="{top + 68:.1f}" width="40" height="24" rx="4" fill="{ACC}"/>'
            f'<text x="{x + 230:.1f}" y="{top + 85:.1f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="11" font-weight="700" fill="{BG}">DUE</text>'
            f'<text x="{x + 260:.1f}" y="{top + 85:.1f}" font-family="{e(FONT)}" font-size="13" '
            f'font-weight="700" fill="{G1}">{e(clip_label(due, 8))}</text>'
        )
        parts.append(
            paint_layered_card(
                x,
                top,
                380,
                card_h,
                color=color,
                soft=soft,
                title=title,
                desc=ensure_end_punct(str(sec.get("desc") or "").strip()),
                points=pts,
                tags=[],  # owner/due already on meta strip
                badge="行动",
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=6,
                header_h=52,
                foot_bar_h=6,
                before_plate=meta,
                before_plate_h=48,
                max_desc_lines=2,  # 行动说明完整折行，避免半句截断
                title_size=14,
                fill_slack=True,
                slack_max_row=KP_ROW_CAP,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_icon_grid(brief: dict, page_num: int) -> str:
    """四栏图标网格 — F-28 via ``paint_layered_card`` (撑满 cell)."""
    has_lead = bool(str(brief.get("lead") or "").strip())
    s = [sec for sec in secs(brief)[:8] if (sec.get("section_title") or sec.get("desc"))]
    if not s:
        s = [{"section_title": "", "desc": ""}]
    n = len(s)
    cols = 4 if n >= 4 else max(2, n)
    rows = (n + cols - 1) // cols
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    top = lead_body_y(has_lead, without=112)
    gap = 16
    bottom = band_top - 10 if insight else safe_bottom()
    usable_h = max(280, bottom - top)
    cell_h = (usable_h - gap * max(0, rows - 1)) / max(1, rows)
    cell_w = (1200 - gap * (cols - 1)) / cols
    parts = []
    for i, sec in enumerate(s):
        r, c = divmod(i, cols)
        x = 40 + c * (cell_w + gap)
        y = top + r * (cell_h + gap)
        fuel = section_card_fuel(
            sec, brief, i, n_cols=n, n_pts=6, n_tags=2, title_fallback="", use_body_list=False
        )
        parts.append(
            paint_layered_card(
                x,
                y,
                cell_w,
                cell_h,
                color=fuel["color"],
                soft=fuel["soft"],
                title=fuel["title_raw"],
                desc=fuel["desc"],
                points=fuel["pts"],
                tags=fuel["tags"],
                badge="能力",
                idx=fuel["idx"],
                icon_name=fuel["icon"],
                max_points=6,
                header_h=48,
                title_size=14,
                icon_r=12,
                right_reserve=44,
                idx_size=11,
                pill_w=32,
                pill_h=20,
                idx_right_pad=8,
                body_inset=10,
                plate_pad=16,
                rows_pad=14,
                chip_h=22,
                chip_cw_lo=72,
                chip_cw_hi=110,
                row_font=11,
                row_min=18,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


# Quantity units that must NOT be parsed as progress % (K01 / report F01).
_PCT_QUANTITY_UNIT = re.compile(
    r"(名|人|位|周|天|日|月|年|万|亿|元|次|个|项|条|台|套|页|份|家|座|"
    r"公里|千米|米|小时|分钟|秒|期|轮|遍|场|班|组|队|级|层|档|号|倍)"
)


def _progress_pct(sec: dict) -> float | None:
    """Parse progress 0–100 only from explicit percentages. None when absent (K01/F-39).

    - ``metric`` / ``desc``: require ``%`` or ``％`` (so「2名」「6周」「8万元」never become 占比).
    - ``progress`` / ``pct`` fields: bare 0–100 number allowed when no quantity unit.
    - Callers must not clamp display values to 8–96; 0% and 100% stay exact.
    """
    def _from_explicit_pct(s: str) -> float | None:
        m = re.search(r"(\d+(?:\.\d+)?)\s*[%％]", s)
        if not m:
            return None
        return max(0.0, min(100.0, float(m.group(1))))

    for key in ("progress", "pct"):
        raw = sec.get(key)
        if raw is None:
            continue
        s = str(raw).strip()
        if not s:
            continue
        hit = _from_explicit_pct(s)
        if hit is not None:
            return hit
        if _PCT_QUANTITY_UNIT.search(s):
            continue
        m = re.fullmatch(r"(\d+(?:\.\d+)?)", s)
        if m:
            val = float(m.group(1))
            if 0.0 <= val <= 100.0:
                return val

    for key in ("metric",):
        raw = sec.get(key)
        if raw is None:
            continue
        hit = _from_explicit_pct(str(raw).strip())
        if hit is not None:
            return hit

    desc = str(sec.get("desc") or "")
    return _from_explicit_pct(desc)


def _harvey_level_from_cell(val) -> int:
    s = str(val or "").strip().lower()
    if s in ("4", "full", "●", "完全", "高", "yes", "y", "✓"):
        return 4
    if s in ("3", "¾", "◐", "较强"):
        return 3
    if s in ("2", "half", "◑", "中", "部分"):
        return 2
    if s in ("1", "¼", "◔", "弱", "低"):
        return 1
    if s in ("0", "empty", "○", "无", "no", "n", "—", "-", ""):
        return 0
    try:
        return max(0, min(4, int(round(float(s)))))
    except (TypeError, ValueError):
        return 2 if s else 0




def layout_gantt(brief: dict, page_num: int) -> str:
    """时序甘特 — 阶段色标+摘要+进度条+关键要点 chip（F-28 加厚，非单条空甘特）。"""
    from svg_icons import chevron_steps

    s = filled_secs(brief, cap=6)
    if len(s) < 2:
        s = (secs(brief) + [{"section_title": "阶段", "desc": ""}] * 2)[:2]
    s = s[:6]
    lead = brief.get("lead") or ""
    insight = resolve_page_insight(brief)
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=40)
    header = h1(brief.get("title", "")) + lead_svg(str(lead))
    top = content_top(bool(lead), with_lead=None, without=112)
    page_tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:5]
    if not page_tags:
        page_tags = [clip_label(sec_title(sec) or f"阶段{i+1}", 8) for i, sec in enumerate(s[:4])]
    parts = []
    y0 = top
    parts.append(chevron_steps(40, top, 1200, 36, page_tags, colors=list(CARD_ACCENTS), font=FONT, fg=BG))
    y0 = top + 48
    avail = (band_top - 10 if insight else safe_bottom()) - y0
    # Row height must fit in canvas (F-39/F-44) — never expand past budget
    n_rows = max(1, len(s))
    gap = 8
    row_h = fit_row_h(avail, n_rows, gap=gap, ceil=140)
    label_w = 248
    bar_x = 40 + label_w + 12
    bar_w = 1200 - label_w - 12
    for i, sec in enumerate(s):
        y = y0 + i * (row_h + gap)
        color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
        soft = CARD_SOFT[i % len(CARD_SOFT)]
        title = clip_label(sec_title(sec) or f"阶段{i + 1}", max(6, chars_fit(label_w - 40, 14)))  # 0923 J批：无条件渲染；超预算靠 validate ERROR 前置门，不截断
        desc = str(sec.get("desc") or "").strip()
        pts = points_of(sec, 4)
        stags = tags_for_chips(sec, brief, n=3, col_i=i, n_cols=len(s))
        pct = _progress_pct(sec)
        start_pct = i * (40.0 / max(1, len(s)))
        if stags and re.search(r"^\d", stags[0]):
            try:
                start_pct = max(0.0, min(80.0, float(re.search(r"(\d+)", stags[0]).group(1))))
            except Exception:
                pass
        span = max(14.0, min(100.0 - start_pct, (pct * 0.85) if pct is not None else 42.0))
        idx = f"0{i + 1}"
        # Left stage card
        parts.append(
            f'<rect x="40" y="{y:.0f}" width="{label_w}" height="{row_h:.0f}" fill="{BG}"/>'
            f'<rect x="40" y="{y:.0f}" width="{label_w}" height="{row_h:.0f}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>'
            f'<rect x="40" y="{y:.0f}" width="6" height="{row_h:.0f}" fill="{color}"/>'
            f'<rect x="56" y="{y + 10:.0f}" width="36" height="18" rx="9" fill="{soft}"/>'
            f'<text x="74" y="{y + 23:.0f}" text-anchor="middle" font-family="{e(FONT)}" '
            f'font-size="10" font-weight="700" fill="{color}">{e(idx)}</text>'
            f'<text x="100" y="{y + 24:.0f}" font-family="{e(FONT)}" font-size="11" '
            f'font-weight="700" fill="{color}">阶段</text>'
        )
        parts.append(
            title_lines(56, y + 48, title, width=label_w - 28, size=14, fill=G1, max_lines=1)
        )
        if desc:
            parts.append(
                tlines(
                    56,
                    y + 68,
                    wrap(desc, chars_fit(label_w - 32, 11))[:2],
                    size=11,
                    fill=MUTED,
                    leading=14,
                    max_lines=2,
                )
            )
        # Right track + bar + key points
        parts.append(
            f'<rect x="{bar_x}" y="{y:.0f}" width="{bar_w}" height="{row_h:.0f}" fill="{LIGHT}"/>'
            f'<rect x="{bar_x}" y="{y:.0f}" width="{bar_w}" height="{row_h:.0f}" fill="none" '
            f'stroke="{MED}" stroke-width="1"/>'
        )
        bx = bar_x + 16 + (bar_w - 32) * start_pct / 100.0
        bw = (bar_w - 32) * span / 100.0
        bar_top = y + 14
        parts.append(
            f'<rect x="{bar_x + 16:.0f}" y="{bar_top:.0f}" width="{bar_w - 32:.0f}" height="22" '
            f'rx="6" fill="{BG}"/>'
            f'<rect x="{bx:.0f}" y="{bar_top:.0f}" width="{bw:.0f}" height="22" rx="6" fill="{color}"/>'
        )
        meta = str(sec.get("metric") or (f"{pct:.0f}%" if pct is not None else f"阶段{i + 1}"))
        parts.append(
            f'<text x="{bx + 10:.0f}" y="{bar_top + 16:.0f}" font-family="{e(FONT)}" '
            f'font-size="12" font-weight="700" fill="{BG}">{e(clip_label(meta, 10))}</text>'
        )
        n_b = min(4, len(pts)) if pts else 0
        if n_b:
            body_top = y + 40
            body_bot = y + row_h - 6
            parts.append(
                f'<text x="{bar_x + 20:.0f}" y="{body_top + 10:.0f}" font-family="{e(FONT)}" '
                f'font-size="10" font-weight="700" fill="{color}">关键要点 · {n_b}</text>'
            )
            n_pt = n_b
            cols_n = 2 if bar_w >= 520 else 1
            rows_n = max(1, (n_pt + cols_n - 1) // cols_n)
            gap_t = 8.0
            tw = (bar_w - 32 - gap_t * (cols_n - 1)) / cols_n
            avail_t = max(28.0, body_bot - (body_top + 16) - 2)
            th = max(28.0, (avail_t - gap_t * (rows_n - 1)) / rows_n)
            t_budget = max(6, chars_fit(tw - 36, 12))
            b_budget = max(8, chars_fit(tw - 36, 11))
            for j, pt in enumerate(pts[:n_pt]):
                tx = bar_x + 16 + (j % cols_n) * (tw + gap_t)
                ty = body_top + 16 + (j // cols_n) * (th + gap_t)
                head, body = split_point_title_body(pt)
                t_lines = format_point_lines(head, t_budget, max_lines=1)
                b_lines = (
                    format_point_lines(body, b_budget, max_lines=2 if th >= 52 else 1) if body else []
                )
                parts.append(
                    f'<rect x="{tx:.1f}" y="{ty:.1f}" width="{tw:.1f}" height="{th:.1f}" '
                    f'rx="4" fill="{BG}"/>'
                    f'<rect x="{tx:.1f}" y="{ty + 5:.1f}" width="4" height="{max(12.0, th - 10):.1f}" '
                    f'rx="2" fill="{color}"/>'
                    f'<circle cx="{tx + 18:.1f}" cy="{ty + 14:.1f}" r="8" fill="{soft}"/>'
                    f'<text x="{tx + 18:.1f}" y="{ty + 17.5:.1f}" text-anchor="middle" '
                    f'font-family="{e(FONT)}" font-size="10" font-weight="700" fill="{color}">{j + 1}</text>'
                )
                ty_text = ty + 18
                if t_lines:
                    parts.append(
                        f'<text x="{tx + 32:.1f}" y="{ty_text:.1f}" font-family="{e(FONT)}" '
                        f'font-size="12" font-weight="700" fill="{G1}">{e(t_lines[0])}</text>'
                    )
                    ty_text += 15
                for li, line in enumerate(b_lines):
                    if ty_text + 2 > ty + th - 4:
                        break
                    parts.append(
                        f'<text x="{tx + 32:.1f}" y="{ty_text:.1f}" font-family="{e(FONT)}" '
                        f'font-size="11" fill="{MUTED}">{e(line)}</text>'
                    )
                    ty_text += 13
        elif stags:
            chip_y = y + row_h - 34
            cw = min(140, max(90, int((bar_w - 40 - 8 * (len(stags) - 1)) / max(1, len(stags)))))
            for j, tag in enumerate(stags):
                parts.append(
                    chip(
                        bar_x + 20 + j * (cw + 8),
                        chip_y,
                        cw,
                        24,
                        clip_label(tag, max(3, chars_fit(cw - 12, 11))),
                        bg=soft,
                        fg=color,
                    )
                )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def layout_eval_matrix(brief: dict, page_num: int) -> str:
    """评估矩阵 — 色头/列洗/维度 chip/Harvey 球 + 图例（轻于洞察表，重于灰条）。"""
    from svg_icons import harvey_ball, resolve_icon

    headers = [str(h) for h in (brief.get("table_headers") or []) if str(h).strip()]
    if not headers:
        headers = ["维度", "方案A", "方案B", "方案C"]
    rows: list[tuple[str, list[str]]] = []
    raw = brief.get("table_data") or brief.get("table_rows") or []
    for item in raw:
        if isinstance(item, dict):
            dim = str(item.get("dim") or item.get("name") or item.get("label") or "").strip()
            cells = item.get("cells") or item.get("values") or []
            rows.append((dim, [str(c) for c in cells]))
        elif isinstance(item, (list, tuple)):
            rows.append((str(item[0]), [str(c) for c in item[1:]]))
    if not rows:
        for sec in secs(brief)[:6]:
            dim = str(sec.get("section_title") or "")
            cells = [str(t) for t in (sec.get("tags") or sec.get("points") or [])][
                : max(1, len(headers) - 1)
            ]
            rows.append((dim, cells))

    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:4]
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=44)
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    y0 = content_top(bool(lead), with_lead=None, without=content_y0())

    n_cols = max(2, len(headers))
    n_data = n_cols - 1
    x0, total_w = 40, 1200
    dim_w = 200 if n_data >= 3 else 220
    other = (total_w - dim_w) // max(1, n_data)
    cols_w = [dim_w] + [other] * n_data
    cols_w[-1] = total_w - sum(cols_w[:-1])
    xs = [x0]
    for w in cols_w[:-1]:
        xs.append(xs[-1] + w)
    products = column_products(brief, n=n_data)

    legend_h, chip_strip = 40, (34 if tags else 0)
    table_bot = (band_top - 10) if insight else safe_bottom()
    max_table_h = fit_avail(table_bot - y0 - legend_h - chip_strip - 8)
    head_h = 64
    n_rows = max(1, min(8, len(rows)))
    while head_h > 52 and head_h + 48 * n_rows > max_table_h:
        head_h -= 4
    row_h = fit_row_h(max_table_h - head_h, n_rows, ceil=78)
    while n_rows > 2 and head_h + row_h * n_rows > max_table_h:
        n_rows -= 1
        row_h = fit_row_h(max_table_h - head_h, n_rows, ceil=78)
    rows = rows[:n_rows]
    table_h = head_h + row_h * len(rows)

    parts: list[str] = [
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="{BG}"/>',
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="none" '
        f'stroke="{MED}" stroke-width="1"/>',
    ]
    for i, p in enumerate(products):
        parts.append(
            f'<rect x="{xs[i + 1]}" y="{y0}" width="{cols_w[i + 1]}" height="{table_h}" '
            f'fill="{p["soft"]}"/>'
        )
    # header
    dim_lab = clip_label(str(headers[0]), 8)
    parts.append(f'<rect x="{x0}" y="{y0}" width="{dim_w}" height="{head_h}" fill="{G1}"/>')
    parts.append(color_block_text(x0 + dim_w / 2, y0, head_h, dim_lab, size=16, fill=BG))
    for i, p in enumerate(products):
        cx, cw = xs[i + 1], cols_w[i + 1]
        color = p["color"]
        parts.append(f'<rect x="{cx}" y="{y0}" width="{cw}" height="{head_h}" fill="{color}"/>')
        name = clip_label(p.get("name") or headers[i + 1], chars_fit(cw - 48, 16))
        parts.append(
            color_block_icon_label(
                cx,
                y0,
                cw,
                head_h,
                name,
                icon_name=resolve_icon(theme=p.get("theme"), title=name),
                fill=BG,
                size=15,
                icon_r=11,
            )
        )
    # F-25 corner_tab: only when recommend semantics exist
    rec_j = None
    for j, h in enumerate(headers[:n_cols]):
        if any(k in str(h) for k in ("推荐", "优选", "首选", "主推")):
            rec_j = j
            break
    if rec_j is None and str(brief.get("recommend") or brief.get("corner_tab") or "").strip():
        rec_j = max(1, n_cols - 1)
    tab_lab = str(brief.get("corner_tab") or brief.get("recommend") or "推荐").strip() or "推荐"
    if rec_j is not None and rec_j > 0 and tab_lab:
        parts.append(corner_tab(int(xs[rec_j]), y0, int(cols_w[rec_j]), tab_lab, fill=ACC))

    level_words = ("空", "弱", "中", "强", "满")
    for r, (dim, cells) in enumerate(rows):
        y = y0 + head_h + r * row_h
        mid = y + row_h / 2.0
        if r % 2 == 1:
            parts.append(f'<rect x="{x0}" y="{y}" width="{dim_w}" height="{row_h}" fill="{LIGHT}"/>')
        parts.append(dim_row_chip(x0, y, dim_w, row_h, dim))
        for j in range(n_data):
            val = cells[j] if j < len(cells) else ""
            cx = xs[j + 1] + cols_w[j + 1] / 2
            color = products[j]["color"] if j < len(products) else G2
            if re.fullmatch(r"[\d.]+%?", str(val).strip()) and "%" in str(val):
                parts.append(
                    color_block_text(cx, y, row_h, str(val), size=15, fill=color, weight="700")
                )
            else:
                lv = _harvey_level_from_cell(val)
                ball_r = 16 if row_h >= 56 else 13
                by = mid - (6 if row_h >= 64 else 0)
                parts.append(harvey_ball(cx, by, ball_r, lv, fill=color, empty=MED))
                if row_h >= 64:
                    parts.append(
                        f'<text x="{cx:.0f}" y="{mid + ball_r + 12:.0f}" text-anchor="middle" '
                        f'font-family="{e(FONT)}" font-size="11" fill="{MUTED}">'
                        f"{e(level_words[lv])}</text>"
                    )

    # Harvey legend
    leg_y = y0 + table_h + 8
    parts.append(f'<rect x="{x0}" y="{leg_y}" width="{total_w}" height="{legend_h}" rx="8" fill="{LIGHT}"/>')
    parts.append(
        f'<text x="{x0 + 16}" y="{leg_y + 26}" font-family="{e(FONT)}" font-size="12" '
        f'font-weight="700" fill="{G1}">Harvey 图例</text>'
    )
    for lv, word in enumerate(level_words):
        lx = x0 + 140 + lv * 100
        parts.append(harvey_ball(lx, leg_y + 20, 10, lv, fill=G2, empty=MED))
        parts.append(
            f'<text x="{lx + 16}" y="{leg_y + 25}" font-family="{e(FONT)}" font-size="12" fill="{MUTED}">'
            f"{e(word)}</text>"
        )
    if tags:
        parts.append(
            paint_chip_row(
                x0,
                leg_y + legend_h + 6,
                total_w,
                tags,
                color=G2,
                soft=CARD_SOFT[0] if CARD_SOFT else LIGHT,
                h=26,
                max_n=4,
                cw_lo=100,
                cw_hi=160,
                gap=8,
                pad=0,
                clip_size=12,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def _heat_parse_number(raw) -> float | None:
    """Parse a heat cell; never invents values for missing / non-numeric content."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s in ("[缺]", "—", "-", "N/A", "n/a"):
        return None
    s = s.replace("％", "%").replace(",", "")
    m = re.search(r"(-?\d+(?:\.\d+)?)\s*%?", s)
    if not m:
        return None
    try:
        v = float(m.group(1))
    except ValueError:
        return None
    if "%" in s or (abs(v) > 1.0 and abs(v) <= 100.0 and "." not in m.group(1) and v == int(v)):
        # "80" or "80%" as percent when clearly percentage text, else raw
        if "%" in s:
            return max(0.0, min(1.0, v / 100.0))
    if 0.0 <= v <= 1.0:
        return v
    if 1.0 < v <= 100.0:
        return max(0.0, min(1.0, v / 100.0))
    return max(0.0, min(1.0, v))


def _heat_fill(t: float, scale: str = "risk") -> str:
    """Map 0..1 → solid fill. scale=risk|seq|blue (no AGPL copy)."""
    t = max(0.0, min(1.0, float(t)))
    scale = (scale or "risk").strip().lower()
    if scale in ("seq", "blue", "sequential"):
        # light slate → primary blue
        r = int(232 + (30 - 232) * t)
        g = int(240 + (80 - 240) * t)
        b = int(248 + (164 - 248) * t)
        return f"#{r:02X}{g:02X}{b:02X}"
    # risk diverging: green → amber → red
    if t < 0.5:
        u = t * 2.0
        r = int(0x2E + (0xF9 - 0x2E) * u)
        g = int(0x7D + (0xA8 - 0x7D) * u)
        b = int(0x32 + (0x25 - 0x32) * u)
    else:
        u = (t - 0.5) * 2.0
        r = int(0xF9 + (0xC6 - 0xF9) * u)
        g = int(0xA8 + (0x28 - 0xA8) * u)
        b = int(0x25 + (0x28 - 0x25) * u)
    return f"#{r:02X}{g:02X}{b:02X}"


def _heat_text_for(t: float | None, raw) -> tuple[str, str]:
    """Return (display, fill_for_text). Missing → [缺] in risk red."""
    if t is None:
        return "[缺]", "#C00000"
    s = str(raw).strip().replace("％", "%")
    # Prefer authored percent if present
    if "%" in s:
        lab = f"{t * 100:.0f}%"
    elif re.fullmatch(r"-?\d+(?:\.\d+)?", s):
        # keep two-dp max, strip trailing zeros (0.20 → 0.2; 0.90 → 0.9)
        lab = f"{float(s):.2f}".rstrip("0").rstrip(".")
    else:
        lab = clip_label(s, 8) if s else f"{t:.2f}".rstrip("0").rstrip(".")
    return lab, (G1 if t < 0.55 else BG)


def layout_table_heat(brief: dict, page_num: int) -> str:
    """热力矩阵 — 色头/维度 chip/圆角色块格 + 色阶图例（可追溯数值，不编造）。"""
    from svg_icons import resolve_icon

    headers = [
        str(h).strip()
        for h in (brief.get("table_headers") or brief.get("column_labels") or [])
        if str(h).strip()
    ]
    if not headers:
        headers = ["", "低", "高"]
    packed: list[tuple[str, list]] = []
    raw = brief.get("table_data") or brief.get("table_rows") or []
    for item in raw:
        if isinstance(item, dict):
            dim = str(
                item.get("dim")
                or item.get("name")
                or item.get("label")
                or item.get("section_title")
                or ""
            ).strip()
            cells = item.get("cells") or item.get("values") or item.get("row") or []
            packed.append((dim, list(cells)))
        elif isinstance(item, (list, tuple)) and item:
            packed.append((str(item[0]), list(item[1:])))
    if not packed:
        for sec in secs(brief):
            dim = str(sec.get("section_title") or sec.get("title") or "").strip()
            cells = sec.get("cells") or sec.get("row")
            if isinstance(cells, (list, tuple)) and cells:
                packed.append((dim, list(cells)))
            elif "|" in (sec.get("desc") or ""):
                packed.append((dim, [p.strip() for p in str(sec["desc"]).split("|")]))
    n_val_cols = max(1, len(headers) - 1) if headers else 2
    if headers and len(headers) < 2:
        headers = list(headers) + [f"C{i}" for i in range(len(headers), 2)]
        n_val_cols = len(headers) - 1
    max_cells = max((len(c) for _, c in packed), default=n_val_cols)
    while len(headers) < max_cells + 1:
        headers.append(f"列{len(headers)}")
    n_val_cols = len(headers) - 1

    scale = str(brief.get("heat_scale") or brief.get("scale") or "risk").strip().lower()
    lead = str(brief.get("lead") or "").strip()
    insight = resolve_page_insight(brief)
    tags = [str(t).strip() for t in (brief.get("tags") or []) if str(t).strip()][:4]
    ins_h, band_top, _ = _page_chrome(insight, preferred=636, ins_h=44)
    header = h1(brief.get("title", "")) + (lead_svg(lead) if lead else "")
    y0 = content_top(bool(lead), with_lead=None, without=content_y0())

    legend_h, chip_strip = 44, (34 if tags else 0)
    x0, total_w = 40, 1200
    dim_w = 200
    n_val_cols = max(1, min(n_val_cols, max(1, (total_w - dim_w) // 80)))
    other = max(80, (total_w - dim_w) // max(1, n_val_cols))
    cols_w = [dim_w] + [other] * n_val_cols
    cols_w[-1] = total_w - sum(cols_w[:-1])
    while n_val_cols > 1 and cols_w[-1] < 60:
        n_val_cols -= 1
        other = max(80, (total_w - dim_w) // max(1, n_val_cols))
        cols_w = [dim_w] + [other] * n_val_cols
        cols_w[-1] = total_w - sum(cols_w[:-1])
    xs = [x0]
    for w in cols_w[:-1]:
        xs.append(xs[-1] + w)

    shown = packed[:12]
    n_rows = max(1, len(shown))
    head_h = 60
    table_bot = (band_top - 10) if insight else safe_bottom()
    max_table_h = fit_avail(table_bot - y0 - legend_h - chip_strip - 8)
    while head_h > 48 and head_h + 36 * n_rows > max_table_h:
        head_h -= 4
    rh = fit_row_h(max_table_h - head_h, n_rows, ceil=72)
    while n_rows > 1 and head_h + n_rows * rh > max_table_h:
        n_rows -= 1
        rh = fit_row_h(max_table_h - head_h, n_rows, ceil=72)
    shown = shown[:n_rows]
    table_h = head_h + n_rows * rh
    scale_lab = "风险色阶" if scale in ("risk", "diverging") else "序列色阶"

    parts: list[str] = [
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="{BG}"/>',
        f'<rect x="{x0}" y="{y0}" width="{total_w}" height="{table_h}" fill="none" '
        f'stroke="{MED}" stroke-width="1"/>',
    ]
    # header: dim dark + value cols accent wash toward risk end
    parts.append(f'<rect x="{x0}" y="{y0}" width="{dim_w}" height="{head_h}" fill="{G1}"/>')
    parts.append(
        color_block_text(
            x0 + dim_w / 2, y0, head_h, clip_label(headers[0] or "维度", 8), size=16, fill=BG
        )
    )
    for c in range(n_val_cols):
        cx, cw = xs[c + 1], cols_w[c + 1]
        # header tint follows column index on the scale (low→high)
        tint = _heat_fill((c + 0.5) / max(1, n_val_cols), scale)
        parts.append(f'<rect x="{cx}" y="{y0}" width="{cw}" height="{head_h}" fill="{tint}"/>')
        hlab = clip_label(headers[c + 1] if c + 1 < len(headers) else f"列{c + 1}", 8)
        ink = ink_on(tint)["title"]
        parts.append(
            color_block_icon_label(
                cx,
                y0,
                cw,
                head_h,
                hlab,
                icon_name=resolve_icon(title=hlab),
                fill=ink,
                size=15,
                icon_r=11,
            )
        )

    pad = 4  # inset rounded tiles inside each heat cell
    for r, (dim, cells) in enumerate(shown):
        y = y0 + head_h + r * rh
        mid = y + rh / 2.0
        parts.append(
            f'<rect x="{xs[0]}" y="{y}" width="{cols_w[0]}" height="{rh}" '
            f'fill="{LIGHT if r % 2 else BG}"/>'
        )
        parts.append(dim_row_chip(xs[0], y, cols_w[0], rh, dim or f"行{r + 1}"))
        for c in range(n_val_cols):
            raw_c = cells[c] if c < len(cells) else None
            t = _heat_parse_number(raw_c)
            fill = MED if t is None else _heat_fill(t, scale)
            lab, tcol = _heat_text_for(t, raw_c)
            if t is not None:
                tcol = ink_on(fill)["title"]
            cx, cw = xs[c + 1], cols_w[c + 1]
            cell_x, cell_y = cx + pad, y + pad
            cell_w, cell_h = cw - pad * 2, rh - pad * 2
            parts.append(
                f'<rect x="{cell_x}" y="{cell_y}" width="{cell_w}" height="{cell_h}" '
                f'rx="8" fill="{fill}"/>'
            )
            parts.append(
                color_block_text(
                    cell_x + cell_w / 2, cell_y, cell_h, lab, size=14, fill=tcol, weight="700"
                )
            )

    # legend
    leg_y = y0 + table_h + 8
    parts.append(f'<rect x="{x0}" y="{leg_y}" width="{total_w}" height="{legend_h}" rx="8" fill="{LIGHT}"/>')
    parts.append(
        f'<rect x="{x0 + 12}" y="{leg_y + 10}" width="72" height="24" rx="12" fill="{G2}"/>'
    )
    parts.append(
        color_block_text(x0 + 48, leg_y + 10, 24, "热力", size=12, fill=BG)
    )
    parts.append(
        f'<text x="{x0 + 96}" y="{leg_y + 28}" font-family="{e(FONT)}" font-size="12" fill="{MUTED}">'
        f"{e(scale_lab)}</text>"
    )
    bar_x, bar_w = x0 + 240, 400
    parts.append(
        f'<text x="{bar_x - 8}" y="{leg_y + 28}" text-anchor="end" font-family="{e(FONT)}" '
        f'font-size="11" fill="{DIM}">低</text>'
    )
    for i in range(24):
        tt = i / 23.0
        parts.append(
            f'<rect x="{bar_x + bar_w * i / 24:.0f}" y="{leg_y + 14}" width="{bar_w / 24 + 1:.0f}" '
            f'height="16" fill="{_heat_fill(tt, scale)}"/>'
        )
    parts.append(
        f'<text x="{bar_x + bar_w + 8}" y="{leg_y + 28}" font-family="{e(FONT)}" '
        f'font-size="11" fill="{DIM}">高</text>'
    )
    if tags:
        parts.append(
            paint_chip_row(
                x0,
                leg_y + legend_h + 6,
                total_w,
                tags,
                color=G2,
                soft=CARD_SOFT[0] if CARD_SOFT else LIGHT,
                h=26,
                max_n=4,
                cw_lo=100,
                cw_hi=160,
                gap=8,
                pad=0,
                clip_size=12,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(header, "\n".join(parts), page_num)


def _photo_caption_stack(
    x: float,
    y: float,
    w: float,
    h: float,
    title: str,
    desc: str,
    tags: list[str] | None = None,
) -> str:
    """Dense caption under 左文右图 photo: title + wrapped note + chips.

    Keeps the G1 wash used by ``_photo_caption_bar`` so raster-only smokes still match.
    """
    tags = [str(t).strip() for t in (tags or []) if str(t).strip()][:3]
    title = clip_label(str(title or "").strip() or "主画面", max(8, chars_fit(w - 36, 14)))
    dlines = format_point_lines(str(desc or "").strip(), max(10, chars_fit(w - 36, 12)), max_lines=2)
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{_hex_to_rgba(G1, 0.82)}"/>',
        f'<text x="{x + 16:.1f}" y="{y + 20:.1f}" font-family="{e(FONT)}" font-size="14" '
        f'font-weight="700" fill="{BG}">{e(title)}</text>',
    ]
    for li, line in enumerate(dlines[:2]):
        parts.append(
            f'<text x="{x + 16:.1f}" y="{y + 40 + li * 16:.1f}" font-family="{e(FONT)}" '
            f'font-size="12" fill="{BG}">{e(line)}</text>'
        )
    if tags:
        parts.append(
            paint_chip_row(
                x + 12,
                y + h - 26,
                w - 24,
                tags,
                color=G1,
                soft=BG,
                h=20,
                max_n=3,
                cw_lo=72,
                cw_hi=120,
                gap=8,
                pad=0,
                clip_size=11,
            )
        )
    return "\n".join(parts)


def _photo_caption_bar(
    x: float,
    y: float,
    w: float,
    h: float,
    label: str,
    *,
    size: int = 13,
) -> str:
    """Opaque caption strip — caller must reserve ``h`` so it never covers media labels."""
    lab = clip_label(str(label or "").strip() or "配图", max(8, chars_fit(max(40, w - 32), size)))
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{_hex_to_rgba(G1, 0.82)}"/>'
        f'<text x="{x + 16}" y="{text_baseline_vcenter(y, h, size):.1f}" font-family="{e(FONT)}" '
        f'font-size="{size}" font-weight="700" fill="{BG}">{e(lab)}</text>'
    )


def layout_text_image(brief: dict, page_num: int) -> str:
    """二栏页-左文右图 — left F-28 stack, right tall photo (classic editorial)."""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)
    left = s[0] if s else {}
    right = s[1] if len(s) > 1 else {}
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    card_bot = (band_top - 10) if insight else safe_bottom()
    panel_h = fit_h(top, card_bot - top)
    # Prefer right section img, else images[0], else left img
    slot_hrefs = assign_slot_rasters(brief, [left, right])
    photo_href = slot_hrefs[1] or slot_hrefs[0] or (raster_pool(brief, [left, right]) or [None])[0]
    color_l = CARD_ACCENTS[0] if CARD_ACCENTS else G2
    soft_l = CARD_SOFT[0] if CARD_SOFT else LIGHT
    color_r = CARD_ACCENTS[1] if len(CARD_ACCENTS) > 1 else G3
    title_l = sec_title(left) or "要点"
    iname = resolve_icon(theme=theme_for(left, 0), title=title_l)
    photo_head_h = 40.0
    cap_h = 90.0 if photo_href else 0.0
    # Left F-28: 5 wrapped points + 2-line 解读 plate (not a sparse 4-row twin)
    parts = [
        "<!-- layout_kind:text_image 解读 -->",
        paint_layered_card(
            40,
            top,
            560,
            panel_h,
            color=color_l,
            soft=soft_l,
            title=title_l,
            desc=str(left.get("desc") or ""),
            points=body_list_of(left, 5),
            tags=tags_for_chips(left, brief, n=3, col_i=0, n_cols=2),
            badge="解读",
            idx="01",
            icon_name=iname,
            max_points=5,
            header_h=52,
            title_size=14,
            card_stroke=False,
            max_desc_lines=2,
            row_min=32,
            row_font=12,
            circle_r=10,
        ),
    ]
    # Right: color header + meet photo + dense caption (title / desc / chips)
    well_x, well_w = 624, 616
    media_top = top + photo_head_h
    avail_h = fit_avail(panel_h - photo_head_h - cap_h)
    parts.append(f'<rect x="{well_x}" y="{top}" width="{well_w}" height="{panel_h}" fill="{BG}"/>')
    parts.append(
        f'<rect x="{well_x}" y="{top}" width="{well_w}" height="{photo_head_h}" fill="{color_r}"/>'
    )
    head_lab = clip_label(sec_title(right) or "主画面", chars_fit(well_w - 88, 16))
    parts.append(
        color_block_text(
            well_x + 18, top, photo_head_h, head_lab, size=16, fill=BG, anchor="start"
        )
    )
    parts.append(
        header_idx_pill(well_x, top, well_w, photo_head_h, "02", size=11, pill_w=34, pill_h=20, right_pad=12, fill=BG)
    )
    photo_sec = right if isinstance(right, dict) else left
    photo_i = 1 if slot_hrefs[1] else 0
    if photo_href:
        img_w, img_h = well_w, avail_h
        wh = probe_image_wh(photo_href)
        if wh and wh[1]:
            r = max(0.4, min(2.8, float(wh[0]) / float(wh[1])))
            if well_w / max(1.0, avail_h) > r:
                img_h = avail_h
                img_w = min(well_w, img_h * r)
            else:
                img_w = well_w
                img_h = min(avail_h, img_w / r)
        ix = well_x + (well_w - img_w) / 2
        iy = media_top + (avail_h - img_h) / 2
        parts.append(
            photo(
                int(round(ix)),
                int(round(iy)),
                int(round(img_w)),
                int(round(img_h)),
                photo_href,
                fallback_theme=theme_for(photo_sec, photo_i),
                color=color_r,
                fit="meet",
                letterbox_fill=None,
            )
        )
        parts.append(
            f'<!-- media_layout:meet img={img_w:.0f}x{img_h:.0f} well={well_w:.0f}x{avail_h:.0f} -->'
        )
        cap_y = media_top + avail_h
        cap_title = sec_title(right) or "现场主画面"
        cap_desc = str(right.get("desc") or "").strip()
        cap_tags = tags_for_chips(right, brief, n=3, col_i=1, n_cols=2)
        parts.append(_photo_caption_stack(well_x, cap_y, well_w, cap_h, cap_title, cap_desc, cap_tags))
    else:
        parts.append(
            slot_media(
                photo_sec,
                brief,
                photo_i,
                well_x,
                media_top,
                well_w,
                int(avail_h),
                color_r,
                href=None,
                use_photos=False,
                band_split=False,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)

def _hero_mid_caption_podium(
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    color: str,
    soft: str,
    title: str,
    desc: str,
    tags: list[str] | None = None,
    points: list[str] | None = None,
) -> str:
    """Solid editorial caption under 通栏 mid photo — fills leftover height under the image."""
    ink = ink_on(color)
    title = clip_label(str(title or "").strip() or "主视觉", max(6, chars_fit(w - 88, 15)))
    pts = [str(p).strip() for p in (points or []) if str(p).strip()]
    labs = [str(t).strip() for t in (tags or []) if str(t).strip()][:2]
    chip_reserve = 32.0 if labs else 10.0
    body_bot = y + h - chip_reserve
    n_desc = 4 if h >= 160 else (3 if h >= 120 else 2)
    n_desc = min(n_desc, max(1, int((body_bot - (y + 48)) / 16)))
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{color}"/>',
        f'<rect x="{x + 14:.1f}" y="{y + 12:.1f}" width="40" height="16" rx="3" fill="{ink["title"]}" opacity="0.22"/>',
        color_block_text(x + 34, y + 12, 16, "图注", size=10, fill=ink["title"]),
        f'<text x="{x + 62:.1f}" y="{y + 25:.1f}" font-family="{e(FONT)}" '
        f'font-size="15" font-weight="700" fill="{ink["title"]}">{e(title)}</text>',
    ]
    dlines = format_point_lines(str(desc or "").strip(), max(8, chars_fit(w - 28, 12)), max_lines=n_desc)
    yy = y + 48
    for li, line in enumerate(dlines[:n_desc]):
        parts.append(
            f'<text x="{x + 14:.1f}" y="{yy + li * 16:.1f}" font-family="{e(FONT)}" '
            f'font-size="12" fill="{ink["body"]}">{e(line)}</text>'
        )
    yy = y + 48 + 16 * max(1, len(dlines[:n_desc])) + 8
    if pts and yy + 36 < body_bot - 8:
        row_svg, _n = _numbered_rows(
            x + 10,
            yy,
            w - 20,
            body_bot,
            pts[:3],
            color=ink["title"],
            wash=_hex_to_rgba(ink["title"], 0.12),
            max_items=3,
            font_size=12,
            row_min=22,
            circle_r=8,
            header_dy=16,
            text_fill=ink["body"],
            num_fill=ink["title"],
            hard_bottom=body_bot,
        )
        if row_svg:
            parts.append(row_svg)
    if labs:
        parts.append(
            paint_chip_row(
                x,
                y + h - 28,
                w,
                labs,
                color=color,
                soft=BG,
                h=20,
                max_n=2,
                cw_lo=72,
                cw_hi=140,
                gap=8,
                pad=14,
                clip_size=11,
            )
        )
    return "\n".join(parts)



def _mosaic_photo_panel(
    x: float,
    y: float,
    w: float,
    h: float,
    sec: dict,
    brief: dict,
    i: int,
    color: str,
    *,
    slot_hrefs: list[str | None] | None,
    pool: list[str] | None,
) -> str:
    """Hero frame: color header + capped photo (slice/top) + KPI strip + 图注.

    Photo is no longer full-column — leftover height becomes editorial chrome.
    """
    from svg_icons import icon_centered, resolve_icon

    soft = CARD_SOFT[i % len(CARD_SOFT)] if CARD_SOFT else LIGHT
    ink = ink_on(color)
    title = sec_title(sec) or "主视觉"
    iname = resolve_icon(theme=theme_for(sec, i), title=title)
    desc = str(sec.get("desc") or "").strip()
    tags = tags_for_chips(sec, brief, n=2, col_i=i, n_cols=3)

    head_h = 40.0
    inset = 12.0
    cap_min = 96.0
    photo_max = 340.0
    photo_x = x + inset
    photo_w = w - 2 * inset
    photo_y = y + head_h + 8
    rest = fit_avail(y + h - photo_y - 8)
    photo_h = min(photo_max, fit_avail(rest - cap_min - 8))
    photo_h = max(200.0, photo_h) if rest - cap_min >= 200 else max(160.0, photo_h)
    cap_y = photo_y + photo_h + 8
    cap_h = fit_avail(y + h - cap_y)

    parts = [
        "<!-- layout_kind:photo_mosaic -->",
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{BG}"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="none" stroke="{MED}" stroke-width="1"/>',
        f'<rect x="{x}" y="{y}" width="{w}" height="{head_h}" fill="{color}"/>',
        f'<rect x="{x + 12:.1f}" y="{y + 11:.1f}" width="40" height="18" rx="3" '
        f'fill="{ink["title"]}" opacity="0.22"/>',
        color_block_text(x + 32, y + 11, 18, "主图", size=10, fill=ink["title"]),
        f'<text x="{x + 60:.1f}" y="{text_baseline_vcenter(y, head_h, 16):.1f}" '
        f'font-family="{e(FONT)}" font-size="16" font-weight="700" fill="{ink["title"]}">主视觉</text>',
    ]
    if iname:
        parts.append(icon_centered(iname, x + w - 28, y + head_h / 2, 16, fill=ink["title"]))
    parts.append(
        slot_media(
            sec,
            brief,
            i,
            int(photo_x),
            int(photo_y),
            int(photo_w),
            int(photo_h),
            color,
            slot_hrefs=slot_hrefs,
            pool=pool,
            fit="meet",
            band_split=False,
            anchor="mid",
        )
    )
    parts.append(
        f'<rect x="{photo_x:.1f}" y="{photo_y + photo_h:.1f}" width="{photo_w:.1f}" height="3" fill="{color}"/>'
    )
    parts.append(f'<!-- media_layout:mosaic img={photo_w:.0f}x{photo_h:.0f} -->')
    if cap_h >= 56:
        parts.append(
            _hero_mid_caption_podium(
                x,
                cap_y,
                w,
                cap_h,
                color=color,
                soft=soft,
                title=title,
                desc=desc,
                tags=tags,
                points=[],
            )
        )
    return "\n".join(parts)


def layout_photo_mosaic(brief: dict, page_num: int) -> str:
    """三栏页-主图配图 — 左：收小主图 + 指标/图注；右：三张场景卡。"""
    has_lead = bool(str(brief.get("lead") or "").strip())
    from svg_icons import resolve_icon

    s = secs(brief)[:3]
    while len(s) < 3:
        s.append({"section_title": "", "desc": ""})
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    slot_hrefs = assign_slot_rasters(brief, s)
    pool = raster_pool(brief, s)
    bot = (band_top - 10) if insight else safe_bottom()
    col_h = fit_h(top, bot - top)
    left_w, right_w, gap = 700, 480, 20
    rx = 40 + left_w + gap
    parts: list[str] = [
        _mosaic_photo_panel(
            40,
            top,
            left_w,
            col_h,
            s[0],
            brief,
            0,
            CARD_ACCENTS[0],
            slot_hrefs=slot_hrefs,
            pool=pool,
        ),
    ]
    n_cards = 3
    gutter = 10
    span = fit_avail(col_h - gutter * (n_cards - 1))
    each_h = fit_avail(span / n_cards)
    for i, sec in enumerate(s):
        yy = top + i * (each_h + gutter)
        h_i = each_h
        if i == n_cards - 1:
            h_i = fit_h(yy, top + col_h - yy)
        color = CARD_ACCENTS[i]
        soft = CARD_SOFT[i]
        title = sec_title(sec) or f"场景{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        parts.append(
            paint_layered_card(
                rx,
                yy,
                right_w,
                h_i,
                color=color,
                soft=soft,
                title=title,
                desc=str(sec.get("desc") or ""),
                points=body_list_of(sec, 3),
                tags=tags_for_chips(sec, brief, n=2, col_i=i, n_cols=3),
                badge="场景",
                idx=f"0{i + 1}",
                icon_name=iname,
                max_points=5,
                header_h=40,
                title_size=13,
                max_desc_lines=0,
                chip_h=20,
                chip_cw_lo=56,
                chip_cw_hi=110,
            )
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


def layout_four_split_lr(brief: dict, page_num: int) -> str:
    """四栏页-左图右文 — 3×2 六格（上三下三），格内左图右文。

    Replaces the old 4 stacked thin bands (tiny photos / empty page).
    """
    from svg_icons import icon_centered, resolve_icon

    has_lead = bool(str(brief.get("lead") or "").strip())
    s = (secs(brief)[:6] + [{"section_title": "", "desc": ""}] * 6)[:6]
    slot_hrefs = assign_slot_rasters(brief, s)
    pool = raster_pool(brief, s)
    insight = resolve_page_insight(brief)
    ins_h, band_top, top = _page_chrome(insight, preferred=636, ins_h=40, has_lead=has_lead)
    grid_bot = (band_top - 10) if insight else safe_bottom()
    cols, rows_n, gap = 3, 2, 16.0
    cell_w = (1200.0 - gap * (cols - 1)) / cols
    cell_h = fit_avail((grid_bot - top - gap * (rows_n - 1)) / rows_n)
    parts = ["<!-- layout_kind:grid_3x2 -->"]
    for i, sec in enumerate(s):
        r, c = divmod(i, cols)
        x = 40.0 + c * (cell_w + gap)
        y = top + r * (cell_h + gap)
        color = CARD_ACCENTS[i % len(CARD_ACCENTS)]
        soft = CARD_SOFT[i % len(CARD_SOFT)]
        title = sec_title(sec) or f"场景{i + 1}"
        iname = resolve_icon(theme=theme_for(sec, i), title=title)
        href = _slot_href_for(sec, brief, i, pool=pool, slot_hrefs=slot_hrefs)
        header_h = 32.0
        max_pw = min(200.0, max(148.0, cell_w * 0.48))
        max_ph = fit_avail(cell_h - header_h - 16)
        photo_w, photo_h = fit_photo_well(max_pw, max_ph, href)
        px, py = x + 8, y + header_h + 8 + max(0.0, (max_ph - photo_h) / 2.0)
        tx = px + photo_w + 10
        tw = fit_avail(x + cell_w - tx - 8)
        parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{cell_w:.1f}" height="{cell_h:.1f}" fill="{BG}"/>')
        # Title bar spans full cell (over left photo column), then accent on body only
        parts.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{cell_w:.1f}" height="{header_h:.1f}" fill="{color}"/>'
        )
        parts.append(
            f'<rect x="{x:.1f}" y="{y + header_h:.1f}" width="4" height="{fit_avail(cell_h - header_h):.1f}" '
            f'fill="{color}"/>'
        )
        parts.append(
            slot_media(
                sec,
                brief,
                i,
                int(px),
                int(py),
                int(photo_w),
                int(photo_h),
                color,
                pool=pool,
                slot_hrefs=slot_hrefs,
                fit="meet",
                band_split=False,
            )
        )
        ic_x = x + 20
        parts.append(
            f'<circle cx="{ic_x:.1f}" cy="{y + header_h / 2:.1f}" r="9" fill="{BG}" opacity="0.20"/>'
        )
        parts.append(icon_centered(iname, ic_x, y + header_h / 2, 13, fill=BG))
        parts.append(
            f'<text x="{x + 36:.1f}" y="{y + header_h / 2 + 5:.1f}" font-family="{e(FONT)}" '
            f'font-size="13" font-weight="700" fill="{BG}">'
            f'{e(clip_label(title, max(4, chars_fit(cell_w - 88, 13))))}</text>'
        )
        parts.append(
            header_idx_pill(
                x, y, cell_w, header_h, f"{i + 1:02d}", size=10, pill_w=28, pill_h=16, right_pad=8, fill=BG
            )
        )
        pts = body_list_of(sec, 3)
        body_top = y + header_h + 6
        body_bot = y + cell_h - 8
        row_svg, _n = _numbered_rows(
            tx,
            body_top,
            tw,
            body_bot,
            pts,
            color=color,
            wash=soft,
            max_items=3,
            font_size=11,
            row_min=18,
            circle_r=7,
            header_dy=14,
            hard_bottom=body_bot,
        )
        if row_svg:
            parts.append(row_svg)
        parts.append(
            f'<!-- media_layout:grid_cell col={i} img={photo_w:.0f}x{photo_h:.0f} '
            f'cell={cell_w:.0f}x{cell_h:.0f} -->'
        )
    if insight:
        parts.append(insight_band_svg(insight, y=band_top, h=ins_h))
    return page_svg(title_header(brief)[0], "\n".join(parts), page_num)


RENDERERS = {
    "二栏页-1": layout_two_col_1,
    "二栏页-2": layout_two_col_2,
    "二栏页-架构": layout_arch,
    "二栏页-宜忌": layout_do_dont,
    "二栏页-片感": layout_cinematic,
    "二栏页-指标对": layout_kpi_pair,
    "二栏页-论点": layout_two_col_2,
    "二栏页-配图": layout_two_col_1,
    "二栏页-左文右图": layout_text_image,
    "二栏页-强调": layout_two_col_2,
    "二栏页-对比": layout_compare,
    "二栏页-前后对比": layout_before_after,
    "二栏页-双竖屏": layout_dual_phone,
    "二栏页-陈述": layout_statement,
    "三栏页-1": layout_three_col_1,
    "三栏页-2": layout_three_col_2,
    "三栏页-配图": layout_three_col_photo,
    "三栏页-主图配图": layout_photo_mosaic,
    "三栏页-强调": layout_three_col_1,
    "三栏页-步骤": layout_steps,
    "三栏页-风险色": layout_risk_rag,
    "三栏页-流程": layout_flow,
    "三栏页-指标": layout_three_col_2,
    "三栏页-横幅": layout_three_col_1,
    "三栏页-漏斗": layout_funnel_stages,
    "三栏页-行动清单": layout_action_items,
    "四栏页-1": layout_four_col_1,
    "四栏页-2": layout_four_col_2,
    "四栏页-左图右文": layout_four_split_lr,
    "四栏页-矩阵": layout_four_col_1,
    "四栏页-SWOT": layout_swot,
    "四栏页-指标": layout_four_col_2,
    "四栏页-图标网格": layout_icon_grid,
    "时序演进页": layout_timeline,
    "时序演进页-标准": layout_timeline,
    "时序演进页-密阶段": layout_timeline,
    "时序演进页-竖向": layout_timeline_v,
    "时序演进页-甘特": layout_gantt,
    "表格页": layout_table,
    "表格页-全宽": layout_table,
    "表格页-洞察": layout_table_insight,
    "表格页-表说明": layout_table_insight,
    "表格页-评估矩阵": layout_eval_matrix,
    "表格页-热力": layout_table_heat,
    "图表页": layout_chart,
    "图表页-全宽": layout_chart_full,
    "图表页-双栏": layout_chart_dual,
}


def render_beta_page(brief: dict, page_num: int) -> str:
    """Backward-compatible alias."""
    return render_page(brief, page_num)


def render_page(brief: dict, page_num: int) -> str:
    if not isinstance(brief, dict):
        raise ValueError("render_page: brief must be a dict")
    variant = str(brief.get("variant") or "").strip()
    if not variant:
        raise ValueError("render_page: brief.variant is empty — rebuild page briefs")
    # Bare mother names must expand consistently with postprocess.expand_variant
    mother_defaults_beta = {
        "二栏页": "二栏页-1",
        "三栏页": "三栏页-1",
        "四栏页": "四栏页-1",
        "图表页": "图表页",
        "表格页": "表格页",
        "时序演进页": "时序演进页",
    }
    mother_defaults_non_beta = {
        "二栏页": "二栏页-配图",
        "三栏页": "三栏页-配图",
        "四栏页": "四栏页-1",
        "图表页": "图表页-全宽",
        "表格页": "表格页-洞察",
        "时序演进页": "时序演进页-标准",
    }
    tid = str(brief.get("theme") or TEMPLATE_ID or "beta")
    if variant in mother_defaults_beta or variant in mother_defaults_non_beta:
        variant = (
            mother_defaults_beta[variant]
            if tid == "beta"
            else mother_defaults_non_beta.get(variant, mother_defaults_beta.get(variant, variant))
        )
    fn = RENDERERS.get(variant)
    if not fn:
        raise ValueError(
            f"unknown layout variant {variant!r} — fix layout_raw.txt / rebuild page briefs "
            f"(do not fall back to 二栏 silently)"
        )
    brief = ensure_visual_default(apply_page_overview({**brief, "variant": variant}))
    # 0922 数字标红取消（用户拍板）：正文数字不再套红加粗，redden_data_numbers 保留不调用
    return fn(brief, page_num)


_NUM_RUN_RE = re.compile(r"\d+(?:\.\d+)?%?")
_TEXT_NODE_RE = re.compile(r"(<text[^>]*>)([^<]*)(</text>)")


def redden_data_numbers(svg: str) -> str:
    """0921 数据标红：正文/标题行内数字串（含 %、小数）→ 加粗红色 tspan。

    只动 font-size≥11 的文本（编号圆点/轴标/角标等 9–10 号装饰数字不动）；
    tspan 不带 x/y 沿原行内流式排布，不改变换行几何。
    """
    def _one(m: "re.Match[str]") -> str:
        open_tag, body, close = m.group(1), m.group(2), m.group(3)
        if not body or not _NUM_RUN_RE.search(body):
            return m.group(0)
        fs = re.search(r'font-size="([\d.]+)"', open_tag)
        if fs and float(fs.group(1)) < 11:
            return m.group(0)
        red = EMPH_RED
        body2 = _NUM_RUN_RE.sub(
            lambda nm: f'<tspan font-weight="700" fill="{red}">{nm.group(0)}</tspan>',
            body,
        )
        return open_tag + body2 + close

    return _TEXT_NODE_RE.sub(_one, svg)
