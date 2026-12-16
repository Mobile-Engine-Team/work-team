#!/usr/bin/env python3
"""Canonical layout variant names + safe aliases (no invention of motifs)."""

from __future__ import annotations

import json
from pathlib import Path

_RECIPES = Path(__file__).resolve().parent.parent / "recipes" / "index.json"

# Chrome / non-layout_raw tokens (not content variants)
CHROME_VARIANTS = frozenset(
    {
        "cover",
        "toc",
        "closing",
        "end",
        "ending",
        "summary",
        "chapter",
        "封面",
        "封面页",
        "目录",
        "目录页",
        "结束页",
        "总结",
        "总结页",
        "收尾页",
        "收尾",
        "章节",
        "章节页",
    }
)

# page_type for chrome markers
_CHROME_PAGE_TYPE: dict[str, str] = {
    "cover": "cover",
    "封面": "cover",
    "封面页": "cover",
    "toc": "toc",
    "目录": "toc",
    "目录页": "toc",
    "closing": "ending",
    "end": "ending",
    "ending": "ending",
    "summary": "ending",
    "结束页": "ending",
    "总结": "ending",
    "总结页": "ending",
    "收尾页": "ending",
    "收尾": "ending",
    "chapter": "chapter",
    "章节": "chapter",
    "章节页": "chapter",
}

# Only map clearly equivalent English stubs → beta entry names (never invent new motifs)
VARIANT_ALIASES: dict[str, str] = {
    "section_2col": "二栏页-1",
    "section_3col": "三栏页-2",
    "section_4col": "四栏页-1",
    "side_cover": "二栏页-左文右图",
    "cards_3": "三栏页-2",
    "cards_4": "四栏页-1",
    "cards_5": "三栏页-强调",
    "table": "表格页",
    "chart": "图表页",
    "timeline": "时序演进页",
    "two_col": "二栏页-1",
    "three_col": "三栏页-2",
    "four_col": "四栏页-1",
}


_RENDERER_VARIANTS_CACHE: set[str] | None = None


def _renderer_variants() -> set[str] | None:
    """Concrete names render_page actually dispatches (RENDERERS keys); None if unknown.

    0922 B3 名单与渲染器脱节防护：variants_allow 只发渲染器认识的变体——
    recipes 曾列出渲染器不认的「二栏页-通栏配图」，选中即 render_page
    ValueError。懒加载+缓存；import 失败退化为不过滤（不比原来差）。
    """
    global _RENDERER_VARIANTS_CACHE
    if _RENDERER_VARIANTS_CACHE is None:
        try:
            from beta_layouts import RENDERERS  # lazy: heavy module, no cycle

            _RENDERER_VARIANTS_CACHE = set(RENDERERS)
        except Exception:
            return None
    return _RENDERER_VARIANTS_CACHE


def load_allowed_variants() -> set[str]:
    try:
        data = json.loads(_RECIPES.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        data = {}
    out: set[str] = set()
    for key in ("beta_variants", "non_beta_variants"):
        for name in data.get(key) or []:
            if isinstance(name, str) and name.strip():
                out.add(name.strip())
    mothers = {
        str(name).strip()
        for name in (data.get("mothers") or {})
        if isinstance(name, str) and name.strip()
    }
    out |= mothers
    if not out:
        out = set(VARIANT_ALIASES.values())
    # B3：具体变体名必须渲染器认识；母名（二栏页/三栏页…）由 render_page 展开，保留
    rv = _renderer_variants()
    if rv:
        out = {v for v in out if v in mothers or v in rv}
    return out


# ── 同骨架变体家庭（相邻版式单调防护的唯一权威）──────────────────────────
# 「骨架」= 渲染器函数（`beta_layouts.RENDERERS` 的键值）：同一个函数就是同一套
# 卡墙，**换变体名不算换版式**——二栏页-2 / 二栏页-论点 / 二栏页-强调 同出
# layout_two_col_2，三栏页-强调 / 三栏页-横幅 同出 layout_three_col_1，
# 表格页 / 表格页-全宽 同出 layout_table。相邻两页落在同一骨架即视为同款。
#
# 每个家庭按「内容可行度」排序（第一位是该母题最常用的一款）。换版建议只在
# 同家庭内挑**骨架不同、槽数与素材兼容**的变体，见 `save_outline._swap_fits`：
# 不允许把纯文页推成表格页/配图页，也不允许推槽数不匹配的变体（会裁内容/留空槽）。
SKELETON_SWAP_FAMILIES: tuple[tuple[str, ...], ...] = (
    # A|B 对打 / 前后对比 / 宜忌 / 双竖屏 / 洞察表
    ("二栏页-对比", "二栏页-前后对比", "二栏页-宜忌", "二栏页-双竖屏", "表格页-洞察"),
    # 流程 / 步骤 / 漏斗 / 行动清单 / 时间线家族
    (
        "三栏页-流程",
        "三栏页-步骤",
        "三栏页-漏斗",
        "三栏页-行动清单",
        "时序演进页",
        "时序演进页-标准",
        "时序演进页-密阶段",
        "时序演进页-竖向",
        "时序演进页-甘特",
    ),
    # 指标
    ("三栏页-指标", "二栏页-指标对", "四栏页-指标"),
    # 卡片网格 / 矩阵 / SWOT
    ("四栏页-图标网格", "四栏页-矩阵", "四栏页-SWOT", "四栏页-2", "四栏页-1"),
    # 图文（需挂图）
    ("二栏页-左文右图", "三栏页-主图配图", "三栏页-配图", "二栏页-配图", "四栏页-左图右文"),
    # 数据表 / 图表（需真表或图表数据）
    (
        "表格页",
        "表格页-洞察",
        "表格页-全宽",
        "表格页-表说明",
        "表格页-评估矩阵",
        "表格页-热力",
        "图表页",
        "图表页-全宽",
        "图表页-双栏",
    ),
    # 架构
    ("二栏页-架构",),
    # 陈述 / 论点 / 片感 / 纯卡片墙（兜底家庭，最后匹配）
    (
        "二栏页-陈述",
        "二栏页-论点",
        "二栏页-片感",
        "二栏页-强调",
        "二栏页-1",
        "二栏页-2",
        "三栏页-1",
        "三栏页-2",
        "三栏页-强调",
        "三栏页-横幅",
    ),
)

_RENDERER_MAP_CACHE: dict[str, str] | None = None


def _renderer_map() -> dict[str, str] | None:
    """变体 → 渲染器函数名；渲染器不可用时返回 None（退化按变体名比）。"""
    global _RENDERER_MAP_CACHE
    if _RENDERER_MAP_CACHE is None:
        try:
            from beta_layouts import RENDERERS  # 懒加载：重模块，且与内核无环

            _RENDERER_MAP_CACHE = {
                name: getattr(fn, "__name__", str(fn)) for name, fn in RENDERERS.items()
            }
        except Exception:  # noqa: BLE001 — 缺件时宁可退化也不拦整本
            return None
    return _RENDERER_MAP_CACHE


def _canonical_hint(raw: str) -> str:
    """变体别名 → 渲染器认识的正式名（认不出原样返回）。"""
    rmap = _renderer_map()
    if not rmap or raw in rmap:
        return raw
    return VARIANT_ALIASES.get(raw.lower().replace(" ", "_")) or VARIANT_ALIASES.get(raw) or raw


def variant_skeleton(raw: str | None) -> str:
    """变体 → 骨架键（渲染器函数名）。认不出（母名/外来名）时退化为变体名本身。"""
    v = _canonical_hint(str(raw or "").strip())
    if not v:
        return ""
    rmap = _renderer_map()
    return rmap.get(v, v) if rmap else v


def skeleton_swap_candidates(raw: str | None) -> list[str]:
    """同家庭里**骨架不同**的替代变体（不含当前变体所在的骨架）。

    未按 `allowed` / 槽数 / 素材过滤，调用方负责收口（见 `save_outline`）。
    """
    v = _canonical_hint(str(raw or "").strip())
    if not v:
        return []
    family: tuple[str, ...] = ()
    for fam in SKELETON_SWAP_FAMILIES:
        if v in fam:
            family = fam
            break
    if not family:
        return []
    seen: set[str] = {variant_skeleton(v)}
    out: list[str] = []
    for name in family:
        sk = variant_skeleton(name)
        if sk in seen:
            continue
        seen.add(sk)
        out.append(name)
    return out


def _chrome_key(raw: str) -> str | None:
    v = raw.strip()
    if v in CHROME_VARIANTS:
        return v
    low = v.lower().replace(" ", "_")
    if low in CHROME_VARIANTS:
        return low
    return None


_ENDING_PAGE_TYPES = frozenset(
    {
        "summary",
        "closing",
        "ending",
        "end",
        "结束页",
        "总结",
        "总结页",
        "收尾",
        "收尾页",
    }
)


def _list_has_text(vals: object) -> bool:
    if isinstance(vals, str):
        return bool(vals.strip())
    if isinstance(vals, list):
        return any(str(x).strip() for x in vals if not isinstance(x, dict)) or any(
            isinstance(x, dict) and any(str(v).strip() for v in x.values() if not isinstance(v, (dict, list)))
            for x in vals
        )
    return False


def page_has_renderable_body(page: dict) -> bool:
    """Real slide body. Titles alone do not count."""
    if not isinstance(page, dict):
        return False
    if page.get("table_data") or page.get("table_rows"):
        return True
    chart = page.get("chart")
    if isinstance(chart, dict) and (
        chart.get("series") or chart.get("panels") or chart.get("groups")
    ):
        return True
    if _list_has_text(page.get("points")):
        return True
    for sec in page.get("sections") or []:
        if isinstance(sec, str):
            continue
        if not isinstance(sec, dict):
            continue
        for key in ("desc", "content", "body", "text"):
            if str(sec.get(key) or "").strip():
                return True
        for key in ("points", "steps", "tags"):
            if _list_has_text(sec.get(key)):
                return True
    return False


def is_ending_family_page(page: dict) -> bool:
    if not isinstance(page, dict):
        return False
    pt = str(page.get("page_type") or "").strip()
    if pt.lower() in _ENDING_PAGE_TYPES or pt in _ENDING_PAGE_TYPES:
        return True
    for key in ("variant", "layout", "page_motif", "motif", "role", "page_role"):
        raw = page.get(key)
        if not isinstance(raw, str):
            continue
        ck = _chrome_key(raw)
        if ck and _CHROME_PAGE_TYPE.get(ck) == "ending":
            return True
    return False


def summary_body_should_stay(page: dict) -> bool:
    """Ending/summary marker plus real body — keep in pages[], do not feed render_end."""
    return is_ending_family_page(page) and page_has_renderable_body(page)


def _legal_content_variant(page: dict) -> str | None:
    for key in ("variant", "layout"):
        raw = page.get(key)
        if isinstance(raw, str) and raw.strip() and not _chrome_key(raw):
            return raw.strip()
    return None


def coerce_chrome_page(page: dict) -> bool:
    """If page uses 封面页/总结页/cover/summary 等，改为 page_type chrome，清掉伪 variant.

    Does **not** rewrite title/points/images — structure only.
    Returns True when coerced.
    """
    if not isinstance(page, dict):
        return False
    changed = False
    # Summary/closing with real body stays a content page. Cover/TOC still coerce.
    # Do not invent a content variant — missing/chrome variant stays for validate ERROR.
    if summary_body_should_stay(page):
        pt0 = str(page.get("page_type") or "").strip()
        if pt0.lower() in _ENDING_PAGE_TYPES or pt0 in _ENDING_PAGE_TYPES:
            page.pop("page_type", None)
            changed = True
        if not _legal_content_variant(page):
            page["_no_default_variant"] = True
            changed = True
        return changed
    # already typed (closing/summary/end → ending)
    pt = str(page.get("page_type") or "").strip().lower()
    if pt in {"cover", "toc", "ending", "end", "chapter", "closing", "summary"}:
        if pt in {"summary", "closing", "end"}:
            page["page_type"] = "ending"
            changed = True
        for key in ("variant", "layout", "page_motif", "motif"):
            raw = page.get(key)
            if isinstance(raw, str) and _chrome_key(raw):
                page.pop(key, None)
                changed = True
            elif raw in (None, "") and key == "variant":
                # chrome 页不需要 variant；清掉空字段避免下游误检
                page.pop(key, None)
                changed = True
        return changed

    for key in ("variant", "layout", "page_motif", "motif", "role", "page_role"):
        raw = page.get(key)
        if not isinstance(raw, str):
            continue
        ck = _chrome_key(raw)
        if not ck:
            continue
        page["page_type"] = _CHROME_PAGE_TYPE.get(ck, "cover")
        if key in ("variant", "layout", "page_motif", "motif"):
            page.pop(key, None)
        changed = True
        break
    return changed


def is_chrome_page(page: dict) -> bool:
    if not isinstance(page, dict):
        return True
    role = str(page.get("role") or page.get("page_role") or page.get("page_type") or "").strip().lower()
    if role in {"cover", "toc", "ending", "end", "chapter", "closing", "summary"}:
        return True
    for key in ("variant", "layout", "page_motif", "motif"):
        raw = page.get(key)
        if isinstance(raw, str) and _chrome_key(raw):
            return True
    return False


def normalize_variant(raw: str | None, allowed: set[str] | None = None) -> tuple[str | None, str | None]:
    """Return (canonical_or_None_if_chrome, error_or_None)."""
    if raw is None:
        return None, "missing variant"
    v = str(raw).strip()
    if not v:
        return None, "empty variant"
    if _chrome_key(v):
        return None, None  # chrome: omit from layout_raw
    allowed = allowed or load_allowed_variants()
    if v in allowed:
        return v, None
    low = v.lower().replace(" ", "_")
    alias = VARIANT_ALIASES.get(low) or VARIANT_ALIASES.get(v)
    if alias and alias in allowed:
        return alias, None
    sample = "、".join(sorted(allowed)[:12])
    return None, f"非法变体 {v!r}（封面/总结用 page_type，勿当 variant）。入口例：{sample}…"


def default_content_variant(allowed: set[str] | None = None) -> str:
    """Safe fallback content variant (glue only — does not invent motifs)."""
    allowed = allowed or load_allowed_variants()
    for cand in ("二栏页-1", "三栏页-1", "三栏页-2", "四栏页-1"):
        if cand in allowed:
            return cand
    return sorted(allowed)[0] if allowed else "二栏页-1"


def emit_variants_allowlist(project: Path, *, short_n: int = 16) -> tuple[Path, str]:
    """Write variants_allow.txt under project; return (path, short_csv for stdout).

    Pure glue — does not change layout strategy or invent page content.
    """
    allowed = sorted(load_allowed_variants())
    path = project / "variants_allow.txt"
    path.write_text("\n".join(allowed) + "\n", encoding="utf-8")
    # Prefer common beta entry names first for the short banner
    prefer = [
        "二栏页-1",
        "二栏页-2",
        "二栏页-左文右图",
        "二栏页-配图",
        "三栏页-1",
        "三栏页-2",
        "三栏页-强调",
        "四栏页-1",
        "四栏页-2",
        "表格页",
        "表格页-洞察",
        "图表页",
        "图表页-全宽",
        "时序演进页",
        "时序演进页-标准",
        "二栏页-对比",
    ]
    short = [v for v in prefer if v in set(allowed)]
    for v in allowed:
        if len(short) >= short_n:
            break
        if v not in short:
            short.append(v)
    return path, ",".join(short[:short_n])


def rebalance_chapter_spans(data: dict, *, max_per: int = 4) -> list[str]:
    """Split oversized chapters so each has ≤max_per content pages.

    Keeps every page body intact; only rewrites ``page.chapter`` + ``chapters[]`` titles.
    First/last chapter may be 1 page; middle chapters prefer 2–max_per.
    """
    notes: list[str] = []
    pages = data.get("pages") or data.get("slides") or []
    if not isinstance(pages, list):
        return notes
    chapters_in = data.get("chapters") if isinstance(data.get("chapters"), list) else []

    # content pages in deck order
    content_idx: list[int] = []
    for i, p in enumerate(pages):
        if isinstance(p, dict) and not is_chrome_page(p):
            content_idx.append(i)
    if len(content_idx) < 4:
        return notes

    # group by existing chapter id (None → bucket 0)
    groups: dict[int, list[int]] = {}
    order: list[int] = []
    for i in content_idx:
        ch = pages[i].get("chapter")
        key = int(ch) if isinstance(ch, int) else 0
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(i)

    new_chapters: list[dict] = []
    new_id = 1
    for key in order:
        idxs = groups[key]
        title = ""
        if isinstance(key, int) and 1 <= key <= len(chapters_in):
            ch_obj = chapters_in[key - 1]
            if isinstance(ch_obj, dict):
                title = str(ch_obj.get("title") or "").strip()
            elif isinstance(ch_obj, str):
                title = ch_obj.strip()
        if not title:
            t0 = pages[idxs[0]].get("title") if idxs else ""
            title = str(t0 or f"第{new_id}章").strip()

        # split into chunks of max_per
        chunks = [idxs[s : s + max_per] for s in range(0, len(idxs), max_per)]
        for ci, chunk in enumerate(chunks):
            ch_title = title if ci == 0 else f"{title}（续{ci}）"
            new_chapters.append({"title": ch_title})
            for pi in chunk:
                pages[pi]["chapter"] = new_id
            if len(idxs) > max_per:
                notes.append(
                    f"autofix: chapter was {len(idxs)} pages → split '{ch_title}' "
                    f"as chapter {new_id} ({len(chunk)} pages)"
                )
            new_id += 1

    data["chapters"] = new_chapters
    # ensure contiguous 1..N already
    return notes
