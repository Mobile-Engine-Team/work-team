#!/usr/bin/env python3
"""Shared SVG text fit — wrap / clip / point lines / color-block V-center.

``beta_layouts`` (all 6 themes via ``apply_theme``), ``svg_charts``,
``svg_icons``, and ``postprocess`` TOC must import from here — never keep a
private mid-token ``…`` cutter or a private vertical-center baseline.

Wrap contract: pack left→right until the **display width** reaches the budget
(CJK ≈ 1, ASCII ≈ 0.55). Counting raw ``len()`` made ASCII-heavy first lines
look shorter than CJK-heavy second lines (e.g. 「…68.2 亿」vs「美元，2030…」).

F-56: tune color-block vertical centering **only** via ``text_baseline_vcenter``
(and ``_VCENTER_*`` constants above it).

Also owns shared ``e`` / ``safe_color`` so SVG escape + color sanitize stay one place.
"""
from __future__ import annotations

import re
import xml.sax.saxutils as xu
from typing import Any

# Soft edges for clip only (CJK punct + space). ASCII ``.`` is NOT a break hint.
_CLIP_BREAK = set("，。；、：！？）)」』】…—- ")
# Hang CJK punct on the previous line so ``人。`` / lone ``。`` never start a wrap.
# ASCII ``.``, is excluded (decimals / F-55 width fill).
_HANG_PUNCT = set("，。；、：！？）)」』】…")
# Prefer wrapping at these; never leave them as the last glyph of a line when
# the next line continues (looks like a mid-sentence cut).
_WRAP_BREAK = set("，。；、：！？ ")
_NO_LINE_END = set("的了与和及在为对把让于以将是有从")

# Display units relative to one CJK em (matches chars_fit's CJK budget).
_ASCII_UNIT = 0.55
_SPACE_UNIT = 0.35


def e(s: Any) -> str:
    """Escape for SVG text/attrs (incl. quotes). Single source for layouts/icons/charts."""
    return xu.escape("" if s is None else str(s), {'"': "&quot;", "'": "&apos;"})


_COLOR_OK = re.compile(
    r"^(?:#[0-9A-Fa-f]{3,8}|rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)|"
    r"rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[\d.]+\s*\)|"
    r"[A-Za-z]{3,20})$"
)


def safe_color(raw, fallback: str = "#0070C0") -> str:
    """Reject attribute-injection colors; shared by icons/charts/layouts."""
    s = str(raw or "").strip()
    if s and _COLOR_OK.fullmatch(s):
        return s
    return fallback


def char_display_width(ch: str) -> float:
    """Visual width of one char in CJK-em units."""
    if not ch:
        return 0.0
    if ch == " ":
        return _SPACE_UNIT
    # Fullwidth / CJK / non-ASCII → one em
    if not ch.isascii():
        return 1.0
    return _ASCII_UNIT


def text_display_width(text: str) -> float:
    """Sum of per-char display widths."""
    return sum(char_display_width(ch) for ch in str(text or ""))


def clip_label(text, max_chars: int = 14, *, soft_cut: bool = False) -> str:
    """Fit into ``max_chars`` CJK-em. Never adds ``…``.

    Default ``soft_cut=False``: if the full string does not fit, return ``""``
    (caller should drop the item / draw fewer 要点 / wrap with ``format_point_lines``).
    ``soft_cut=True`` is only for tiny chrome badges that must show *something*.
    """
    s = str(text or "").strip()
    if not s:
        return s
    budget = float(max(1, int(max_chars)))
    if text_display_width(s) <= budget + 1e-6:
        return s
    if not soft_cut:
        return ""
    if budget <= 2:
        return s[: max(1, int(budget))]
    target = budget
    out = ""
    for ch in s:
        if text_display_width(out + ch) > target + 1e-6:
            break
        out += ch
    if not out:
        out = s[:1]
    for k in range(len(out) - 1, max(0, len(out) // 2) - 1, -1):
        if out[k] in _CLIP_BREAK:
            return out[: k + 1].rstrip()
    if out and out[-1].isascii() and (out[-1].isalnum() or out[-1] in "._%+-/"):
        j = len(out)
        while j > 0 and s[j - 1].isascii() and (s[j - 1].isalnum() or s[j - 1] in "._%+-/"):
            j -= 1
        if j >= max(2, len(out) // 2):
            return s[:j].rstrip()
    return out.rstrip()


def fit_one_line_size(
    text: str,
    width_px: float,
    size: float,
    *,
    min_size: float = 12.0,
) -> float:
    """Shrink font size until ``text`` fits on one line in ``width_px`` (CJK-em budget)."""
    s = str(text or "").strip()
    if not s:
        return float(size)
    sz = float(size)
    lo = max(8.0, float(min_size))
    need = text_display_width(s)
    while sz > lo + 0.05:
        if need <= float(chars_fit(width_px, sz)) + 0.5:
            return round(sz, 1)
        sz -= 0.5
    return lo


def fit_complete_one_line(
    text: str,
    width_px: float,
    size: float,
    *,
    min_size: float = 12.0,
) -> tuple[str, float]:
    """Full string + fitted size for a single line (page titles).

    Never soft-cuts: if ``min_size`` is still too large, keep shrinking to a hard
    floor so the complete title stays on one line.
    """
    s = str(text or "").strip()
    if not s:
        return "", float(size)
    sz = fit_one_line_size(s, width_px, size, min_size=min_size)
    if text_display_width(s) <= float(chars_fit(width_px, sz)) + 0.5:
        return s, sz
    hard = min(float(min_size), 10.0)
    sz = fit_one_line_size(s, width_px, size, min_size=hard)
    if text_display_width(s) <= float(chars_fit(width_px, sz)) + 0.5:
        return s, sz
    # Absolute floor — still return the full string (may slightly overflow).
    sz = fit_one_line_size(s, width_px, size, min_size=8.0)
    return s, sz


def chars_fit(width: float, size: float = 14) -> int:
    """CJK-em budget for a text run of given px width/size.

    Uses ≥1.0×size so dense CJK lines stay inside cards (0.95 was optimistic → overflow).
    """
    return max(4, int(width / max(8.0, size * 1.02)))


def _number_continues(cur: str, text: str, i: int) -> bool:
    """True if text[i] continues a number already ending ``cur`` (incl. decimals)."""
    if i >= len(text) or not cur:
        return False
    nxt = text[i]
    if cur.endswith(".") and nxt.isdigit():
        return True
    if cur[-1].isdigit() and nxt.isdigit():
        return True
    if cur[-1].isdigit() and nxt == "." and i + 1 < len(text) and text[i + 1].isdigit():
        j = len(cur) - 1
        while j >= 0 and cur[j].isdigit():
            j -= 1
        if j >= 0 and cur[j] == ".":
            return False
        return True
    return False


# Allow short decimal overflow (e.g. ``68.2``) past line budget; not long digit IDs.
_MAX_NUM_OVERFLOW_EM = 4.0


def _take_number_overflow(cur: str, cur_w: float, text: str, i: int, budget: float) -> tuple[str, float, int]:
    """Append continued number chars up to ``budget + _MAX_NUM_OVERFLOW_EM``."""
    limit = budget + _MAX_NUM_OVERFLOW_EM
    while i < len(text) and _number_continues(cur, text, i):
        w = char_display_width(text[i])
        if cur_w + w > limit + 1e-6:
            break
        cur += text[i]
        cur_w += w
        i += 1
    return cur, cur_w, i


def _take_hang_punct(cur: str, cur_w: float, text: str, i: int) -> tuple[str, float, int]:
    """Keep trailing CJK/ASCII punct on the current line (no lone ``。`` wrap)."""
    while i < len(text) and text[i] in _HANG_PUNCT:
        cur += text[i]
        cur_w += char_display_width(text[i])
        i += 1
    return cur, cur_w, i


def _split_wrap_line(cur: str, budget: float) -> tuple[str, str]:
    """Prefer a punct break only in the tail of a filled line.

    Keep >=85% filled; only retreat within the last ~1.5 CJK-em of ``cur`` so we
    never snap back to a mid-line colon/semicolon (looks like early wrap).
    0922：容差 4em→1.5em——4em 回退在 ASCII 混排行上视觉「没填满就换行」
    （实测行尾空 2-4 字宽），用户不接受；1.5em 保住「行首不带标点」本意。
    """
    if not cur:
        return cur, ""
    min_keep = max(2.0, budget * 0.85)
    total = text_display_width(cur)
    best = -1
    acc = 0.0
    for i, ch in enumerate(cur):
        acc += char_display_width(ch)
        if ch not in _WRAP_BREAK:
            continue
        if acc + 1e-6 < min_keep:
            continue
        # Punct must sit near the overflow edge (not mid-line).
        if total - acc > 1.5 + 1e-6:
            continue
        best = i
    if best >= 0 and best < len(cur) - 1:
        left = cur[: best + 1].rstrip()
        right = cur[best + 1 :].lstrip()
        if left and right:
            return left, right
    return cur, ""


def _park_line_end_particles(line: str) -> tuple[str, str]:
    """Move trailing 的/与/和… onto the next line so wrap lines do not look cut."""
    s = str(line or "")
    moved = ""
    while s and s[-1] in _NO_LINE_END and text_display_width(s) > 3.0:
        moved = s[-1] + moved
        s = s[:-1]
    if not s:
        return line, ""
    return s, moved


_LATIN_TOKEN_CH = re.compile(r"[A-Za-z0-9_.\-/=+]")


def _rewind_latin_token(cur: str, cur_w: float, text: str, i: int) -> tuple[str, float, int]:
    """0922 拉丁词整体性：断点落在词内 → 整词退回下一行开头。

    实证（cmit 0922）：`…ruamel.yaml配置c` / `onftest.yml…`——wrap 按显示宽度
    逐字符切，ASCII 词被劈成两半，视觉即「内容缺失」。仅当行尾 token 含字母、
    且下一待取字符仍属同一 token 时回退；纯数字/小数走 _number_continues 专路
    不受影响；token 独占整行（词比行还长）不回退（避免无限回退）。
    """
    if i >= len(text) or not _LATIN_TOKEN_CH.match(text[i]):
        return cur, cur_w, i
    j = len(cur)
    while j > 0 and _LATIN_TOKEN_CH.match(cur[j - 1]):
        j -= 1
    if j >= len(cur) or j <= 0:
        return cur, cur_w, i
    token = cur[j:]
    if not re.search(r"[A-Za-z]", token):
        return cur, cur_w, i
    w = text_display_width(token)
    return cur[:j].rstrip(), cur_w - w, i - len(token)


def wrap(text: str, n: int) -> list[str]:
    """Fill each line to ``n`` CJK-em of **display width**, then wrap (F-55).

    Packs left→right by visual width so ASCII-heavy lines keep taking characters
    until they match a CJK line's rendered length. Prefers punctuation breaks
    and never ends a continued line on 的/与/和 (reads as a sudden cut).
    """
    text = (text or "").strip()
    budget = float(max(4, int(n)))
    if not text:
        return []
    lines: list[str] = []
    cur = ""
    cur_w = 0.0
    i = 0

    def _commit(line: str, carry: str = "") -> str:
        kept, park = _park_line_end_particles(line)
        lines.append(kept)
        rest = park + carry
        return rest

    while i < len(text):
        ch = text[i]
        w = char_display_width(ch)
        # Still room (or empty line must take at least one char)
        if cur and cur_w + w > budget + 1e-6:
            # Finish short number if stopping here would split 68.|2
            if _number_continues(cur, text, i):
                cur, cur_w, i = _take_number_overflow(cur, cur_w, text, i, budget)
                cur, cur_w, i = _rewind_latin_token(cur, cur_w, text, i)
                cur, cur_w, i = _take_hang_punct(cur, cur_w, text, i)
                left, rest = _split_wrap_line(cur, budget)
                cur = _commit(left, rest)
                cur_w = text_display_width(cur)
                while i < len(text) and text[i] == " ":
                    i += 1
                continue
            cur, cur_w, i = _rewind_latin_token(cur, cur_w, text, i)
            cur, cur_w, i = _take_hang_punct(cur, cur_w, text, i)
            left, rest = _split_wrap_line(cur, budget)
            cur = _commit(left, rest)
            cur_w = text_display_width(cur)
            while i < len(text) and text[i] == " ":
                i += 1
            continue
        cur += ch
        cur_w += w
        i += 1
        if cur_w + 1e-6 >= budget:
            cur, cur_w, i = _take_number_overflow(cur, cur_w, text, i, budget)
            cur, cur_w, i = _rewind_latin_token(cur, cur_w, text, i)
            cur, cur_w, i = _take_hang_punct(cur, cur_w, text, i)
            left, rest = _split_wrap_line(cur, budget)
            cur = _commit(left, rest)
            cur_w = text_display_width(cur)
            while i < len(text) and text[i] == " ":
                i += 1
    if cur:
        lines.append(cur)
    return lines


def mark_truncated(line: str, budget: int) -> str:
    """Fit ``line`` into ``budget`` CJK-em without an ellipsis marker (overflow dropped)."""
    s = str(line or "").rstrip().rstrip("…")
    target = float(max(2, int(budget)))
    out = ""
    for ch in s:
        if text_display_width(out + ch) > target + 1e-6:
            break
        out += ch
    if not out:
        out = s[:1] if s else ""
    return out.rstrip()


def _rebalance_short_last(lines: list[str]) -> list[str]:
    """Pull one char from the previous line when the last wrap is a 1-em widow (``墙``)."""
    if len(lines) < 2:
        return lines
    last, prev = lines[-1], lines[-2]
    last_w = text_display_width(last)
    if last_w > 1.2 or len(prev) < 3:
        return lines
    lines[-2] = prev[:-1]
    lines[-1] = prev[-1:] + last
    return lines


def format_point_lines(
    text: str,
    width_chars: int,
    *,
    max_lines: int = 2,
    rebalance: bool = True,
    ellipsis: bool = False,
    require_complete: bool | None = None,
) -> list[str]:
    """Prefer up to ``max_lines`` wrapped lines.

    Default: no ``…``, and ``require_complete=True`` when ``ellipsis=False`` —
    if the full string needs more than ``max_lines``, return ``[]`` so callers
    drop the block / draw fewer 要点 instead of mid-sentence cuts.
    ``ellipsis=True`` / ``require_complete=False`` are only for tiny chrome.
    """
    s = str(text or "").strip()
    if not s:
        return []
    budget = max(4, int(width_chars))
    if max_lines <= 0:
        return []
    complete = (not ellipsis) if require_complete is None else bool(require_complete)
    if max_lines <= 1:
        if text_display_width(s) <= float(budget) + 1e-6:
            return [s]
        if ellipsis:
            return [mark_truncated(s, budget)]
        if complete:
            return []
        out = ""
        for ch in s:
            if text_display_width(out + ch) > float(budget) + 1e-6:
                break
            out += ch
        return [out] if out else []
    full = wrap(s, budget)
    if not full:
        return []
    if len(full) > max_lines:
        if ellipsis:
            lines = full[:max_lines]
            lines[-1] = mark_truncated(lines[-1], budget)
            if rebalance:
                lines = _rebalance_short_last(lines)
            return lines
        if complete:
            return []
        lines = full[:max_lines]
        if rebalance:
            lines = _rebalance_short_last(lines)
        return lines
    lines = list(full)
    if rebalance:
        lines = _rebalance_short_last(lines)
    return lines


def text_fits_lines(text: str, width_chars: int, max_lines: int) -> bool:
    """True when ``text`` wraps into at most ``max_lines`` at ``width_chars``."""
    s = str(text or "").strip()
    if not s:
        return True
    if max_lines <= 0:
        return False
    return len(wrap(s, max(4, int(width_chars)))) <= int(max_lines)


# Terminal sentence punctuation (CJK + common ASCII). Closing quotes may trail the mark.
_END_SENT = frozenset("。！？；….!?;")
_END_CLOSE = frozenset("）」』】\"'”’")


def ensure_end_punct(text: str, mark: str = "。") -> str:
    """Ensure prose ends with sentence punctuation (句末加标点).

    Skips empty strings. If the last non-closing-quote char is already terminal
    punct, returns unchanged. Used for desc / 要点正文 / lead / quote — not
    short titles (冒号前标题不加句号).
    """
    s = str(text or "").strip()
    if not s:
        return s
    i = len(s) - 1
    while i >= 0 and s[i] in _END_CLOSE:
        i -= 1
    if i >= 0 and s[i] in _END_SENT:
        return s
    if s[-1] in _END_SENT:
        return s
    return s + mark


def strip_end_punct(text: str) -> str:
    """Remove trailing sentence punct (and following closers). For short titles."""
    s = str(text or "").strip()
    if not s:
        return s
    while s and s[-1] in _END_CLOSE:
        s = s[:-1].rstrip()
    while s and s[-1] in _END_SENT:
        s = s[:-1].rstrip()
    return s


# 「标题。：正文」— sentence mark wrongly glued before the colon separator.
_PUNCT_BEFORE_COLON = re.compile(r"[。！？；….!?;]+([：:])")


def repair_punct_before_colon(text: str) -> str:
    """Fix ``标题。：正文`` → ``标题：正文`` (句号只在句尾，不在冒号后)."""
    return _PUNCT_BEFORE_COLON.sub(r"\1", str(text or ""))


def format_point_prose(pt: str) -> str:
    """Normalize a ``标题：正文`` point: title bare, body/slogan ends with punct."""
    s = repair_punct_before_colon(str(pt or "").strip())
    if not s:
        return s
    parts = re.split(r"[：:]", s, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        head = strip_end_punct(parts[0].strip())
        body = ensure_end_punct(parts[1].strip())
        return f"{head}：{body}"
    return ensure_end_punct(s)


def pack_desc_then_points(
    desc: str,
    n_points: int,
    *,
    desc_budget: int,
    desc_cap: int,
    stack_avail: float,
    desc_lh: float,
    plate_chrome: float,
    row_min: float,
    header_dy: float = 16.0,
    min_points: int = 0,
) -> tuple[list[str], int]:
    """Show complete ``desc`` first; shrink 要点 count so remaining stack still fits.

    Engine-wide packing (all card variants): never ellipsis desc to keep extra bullets.
    ``min_points`` keeps at least that many 关键要点 (omit desc rather than drop below).
    """
    full = wrap(str(desc or "").strip(), max(4, int(desc_budget))) if desc and desc_cap else []
    target = max(0, int(n_points))
    floor = max(0, min(int(min_points), target))
    avail = max(0.0, float(stack_avail))
    lh = max(1.0, float(desc_lh))
    chrome = max(0.0, float(plate_chrome))
    rmin = max(12.0, float(row_min))
    cap = max(0, int(desc_cap))
    if full:
        for n_try in range(target, floor - 1, -1):
            need_rows = (header_dy + n_try * rmin) if n_try else 0.0
            remain = avail - need_rows - (8.0 if n_try else 0.0)
            max_dl = 0
            if remain >= chrome + lh:
                max_dl = min(cap, int((remain - chrome) / lh))
            if len(full) <= max_dl:
                return list(full), n_try
        # Cannot show the full desc at fixed size with ≥min_points — omit desc.
        if avail >= header_dy + rmin and target:
            return [], max(floor, min(target, int((avail - header_dy) / rmin)))
        return [], 0
    if avail >= header_dy + rmin and target:
        return [], max(floor, min(target, int((avail - header_dy) / rmin)))
    return [], 0


# --- Surface contrast + caption clearance (layout-agnostic; no deck-specific copy) ---

_HEX6 = re.compile(r"^#?(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$")


def parse_hex_rgb(color: str) -> tuple[int, int, int] | None:
    """Parse ``#RRGGBB`` / ``#RGB`` short form / bare hex; None if not solid hex."""
    s = str(color or "").strip()
    if not _HEX6.match(s):
        return None
    if s.startswith("#"):
        s = s[1:]
    if len(s) == 3:  # short form #RGB → #RRGGBB
        s = "".join(c * 2 for c in s)
    return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)


def relative_luminance(color: str) -> float:
    """WCAG relative luminance in 0..1.

    Parses ``#RRGGBB`` (and short forms) and ``rgb()/rgba()``. Truly unknown
    inputs (named colors, malformed) → 1.0 (treat as light → dark ink), since
    this app's surfaces are mostly light. Previously ANY non-``#RRGGBB`` input
    returned 1.0, which made ``ink_on("rgb(20,20,20)")`` / ``ink_on("black")``
    pick dark ink on a near-black fill = invisible text (0811 N3).
    """
    rgb = parse_hex_rgb(color)
    if rgb is None:
        m = re.match(
            r"rgba?\(\s*([0-9]+)\s*[,\s]\s*([0-9]+)\s*[,\s]\s*([0-9]+)",
            str(color or "").strip(),
        )
        if not m:
            return 1.0
        rgb = (int(m.group(1)), int(m.group(2)), int(m.group(3)))

    def _lin(c: int) -> float:
        x = c / 255.0
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    r, g, b = (_lin(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def is_dark_surface(color: str, *, threshold: float = 0.42) -> bool:
    """True when solid fill is dark enough that light ink is required."""
    return relative_luminance(color) < float(threshold)


def caption_clears(
    obstacle_bottom: float,
    baseline_y: float,
    *,
    clear: float = 28.0,
) -> bool:
    """True when a caption baseline sits clear of content above it.

    ``clear`` is px from obstacle bottom → baseline (covers ascent + air).
    Use for any panel footer / chain / legend — not one layout.
    """
    return float(obstacle_bottom) + float(clear) <= float(baseline_y)


def secondary_label_fits(
    *,
    primary_line_count: int,
    secondary: str,
    occupied: list[str] | tuple[str, ...] = (),
    hub_r: float,
    min_r: float = 34.0,
) -> bool:
    """Gate a hub/center secondary label — geometry + de-dupe only.

    Skip when primary already wraps, radius is tight, or secondary repeats an
    occupied satellite / primary string.
    """
    s = str(secondary or "").strip()
    if not s or int(primary_line_count) != 1:
        return False
    if float(hub_r) < float(min_r):
        return False
    occ = {str(x).strip() for x in occupied if str(x).strip()}
    return s not in occ


# Chevron rail geometry (timeline / arrow strips) — index must clear the V-notch
CHEVRON_NOSE = 28.0


def chevron_idx_x(
    x: float,
    *,
    notched: bool,
    nose: float = CHEVRON_NOSE,
    pad: float = 10.0,
    flat_pad: float = 18.0,
) -> float:
    """X for a left-edge index on a chevron band.

    Notched segments (i>0) cut a V of depth ``nose``; placing the index at a
    flat ``x+18`` puts it in the cutout (invisible / covered by prior tip).
    """
    return float(x) + (float(nose) + float(pad) if notched else float(flat_pad))


def chevron_title_width(
    w: float,
    *,
    notched: bool,
    nose: float = CHEVRON_NOSE,
    flat_side: float = 28.0,
) -> float:
    """Wrap budget for a centered title inside a chevron (reserve notch + tip)."""
    left = float(nose) + 24.0 if notched else float(flat_side)
    right = float(nose) + 8.0
    return max(48.0, float(w) - left - right)


# --- F-56 color-block vertical center (SINGLE SOURCE — tune only here) ---------
# SVG y = baseline. Vendor PPT converter: box_top ≈ baseline − 0.85×size.
# Glyph optic mid ≈ baseline − 0.35×size. Put optic on block cy → k = 0.35.
# Tall headers only: mild PPT bias so YaHei does not read high in PPT.

_VCENTER_OPTIC_K = 0.35
_VCENTER_TALL_K = 0.42  # headers / chevrons (h ≥ 2.5×size)
_VCENTER_TALL_RATIO = 2.5


def text_baseline_vcenter(block_y: float, block_h: float, size: float = 14) -> float:
    """SVG text baseline so glyphs sit in the vertical middle of a color rect.

    **Tune only this function** (and ``_VCENTER_*`` above). Used by chips,
    概要/行动 badges, color headers, funnel bars, icon chips — all templates.
    """
    h = max(1.0, float(block_h))
    size = max(6.0, float(size))
    y0 = float(block_y)
    cy = y0 + h * 0.5
    # Small pills (概要/行动/chip): pure geometric. Tall headers: slight PPT bias.
    k = _VCENTER_TALL_K if h >= size * _VCENTER_TALL_RATIO else _VCENTER_OPTIC_K
    raw = cy + size * k
    # Keep ascent/descent inside the block
    lo = y0 + size * 0.70
    hi = y0 + h - size * 0.12
    if hi < lo:
        return cy + size * _VCENTER_OPTIC_K
    return min(max(raw, lo), hi)


def text_optic_vcenter(block_y: float, block_h: float, size: float = 14) -> float:
    """Ink-center Y matching ``text_baseline_vcenter`` — align icons to this."""
    size = max(6.0, float(size))
    return text_baseline_vcenter(block_y, block_h, size) - size * _VCENTER_OPTIC_K


def vcenter_stack_baselines(
    block_y: float,
    block_h: float,
    sizes: list[float],
    *,
    leadings: list[float] | None = None,
) -> list[float]:
    """Baselines for a multi-line stack optically centered in a color rect (F-56).

    Use for table headers like 「风险描述」+「核心风险」— never hand-roll
    ``head_h * 0.38`` which leaves the title top-heavy.
    """
    sizes_f = [max(6.0, float(s)) for s in (sizes or [])]
    n = len(sizes_f)
    if n == 0:
        return []
    if n == 1:
        return [text_baseline_vcenter(block_y, block_h, sizes_f[0])]
    leads = list(leadings) if leadings is not None else []
    while len(leads) < n - 1:
        a, b = sizes_f[len(leads)], sizes_f[len(leads) + 1]
        leads.append(max(14.0, max(a, b) * 0.85 + 4.0))
    leads = [float(x) for x in leads[: n - 1]]
    span = sum(leads)
    y0 = float(block_y)
    h = max(1.0, float(block_h))
    cy = y0 + h * 0.5
    # Same tall-header bias as single-line helper
    if h >= sizes_f[0] * _VCENTER_TALL_RATIO:
        cy = cy + sizes_f[0] * (_VCENTER_TALL_K - _VCENTER_OPTIC_K)
    # Mid of first/last optic == cy
    b0 = cy - span / 2.0 + _VCENTER_OPTIC_K * (sizes_f[0] + sizes_f[-1]) / 2.0
    out = [b0]
    for lead in leads:
        out.append(out[-1] + lead)
    return out
