#!/usr/bin/env python3
"""用户硬约束（K02）：整本约 N 页 / 信息呈现 / 配图方案 / 封面·结论 / 品牌。

工程根可选 ``user_constraints.json``，例如::

    {
      "mode": "fast",
      "page_preset": "13-15",
      "presentation_preference": "balanced",
      "image_option": "lite",
      "visual_asset_source": "materials",
      "require_cover": true,
      "require_ending": true,
      "brand_colors": ["#1A5CFF"]
    }

    mode:
      "fast" | "quality"
      制作方式。fast 时 save_outline 走导出契约门（跳过 SVG 厚门与机械补点）；
      quality 保持原门。缺省时若大纲含 style_recipe 亦按 fast 判定。

页数档位（整本约 N 页）::

    page_preset: "11-13" | "13-15" | "16-18" | "custom"
    计页页 = 封面 + 内容页 + 尾页 + 将生成的章节插页 + 总目录/点亮目录
    （按 features + outline.chapters 计，不只扫 pages[] 壳层行）
    默认保留点亮/章节。仅 ``no_interstitial`` / ``AIPPT_NO_INTERSTITIAL`` 跳过插页。
    页数档本身不跳过插页，也不把缺 chapters 降为 WARN。
    custom 用 target_content_pages（精确）或 min/max（字段名沿用，语义为计页页）
    澄清话术只报档位数字，不向用户解释计页口径

信息呈现偏好::

    presentation_preference:
      "text" | "chart" | "balanced" | "agent"

配图只问一张数（见 SPEC §1.1）。旧文件里的 visual_asset_source 仍接受，不再单独提问，也不再分路。

    image_option:
      "none" | "lite" | "lite_candidates" | "multi" | "multi_candidates"
      none=不配图。lite* 最多 2 个内容页有图；有可用材料图时至少挂 1（目标 1–2），
      禁止整本零挂；无可用源图且生图失败/已降级才允许 0。
      multi* = 适合放图的内容页各 1 张。候选档不再向用户单列，旧值按对应档位处理。
      要配图时先匹配源图，对不上再按该页生图。

    visual_asset_source:
      "materials" | "ai" | "none"
      遗留字段。缺省不报错。

    生图连续失败只放弃剩余生图槽。已挂上的源图保留。
    禁止随意公网生图 API。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from outline_schema import get_outline_pages

CONSTRAINTS_NAME = "user_constraints.json"
SKILL_ROOT = Path(__file__).resolve().parent.parent

# 对用户档位：约 15 分钟讲述 ≈ 13–15 页（推荐）；短会 11–13，长材料 16–18。
# 「（推荐）」对应 RECOMMENDED_PAGE_PRESET。
# LIT_TOC_RESERVE 仅作内部说明：计页仍含点亮，但档位数字不再额外 +3。
LIT_TOC_RESERVE = 0
RECOMMENDED_PAGE_PRESET = "13-15"
PAGE_PRESETS: dict[str, tuple[int, int]] = {
    "11-13": (11, 13),
    "13-15": (13, 15),
    "16-18": (16, 18),
}

PRESENTATION_PREFS = frozenset({"text", "chart", "balanced", "agent"})
IMAGE_OPTIONS = frozenset(
    {"none", "lite", "lite_candidates", "multi", "multi_candidates"}
)
VISUAL_SOURCES = frozenset({"materials", "ai", "none"})
TEMPLATE_IDS = frozenset({"biz", "report", "tech"})
HTML_DELIVERIES = frozenset({"html", "网页", "网页演示"})
FAST_MODES = frozenset({"fast", "快速", "快速模式"})
QUALITY_MODES = frozenset({"quality", "质量", "质量模式"})
TEMPLATE_IDS = frozenset({"biz", "report", "tech"})
HTML_DELIVERIES = frozenset({"html", "网页", "网页演示"})
FAST_MODES = frozenset({"fast", "快速", "快速模式"})
QUALITY_MODES = frozenset({"quality", "质量", "质量模式"})

_IMAGE_SUFFIXES = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"}
)

# Keep in sync with postprocess.NON_CONTENT_PAGE_TYPES (avoid import cycle).
_TOC_TYPES = frozenset(
    {
        "toc",
        "lit_toc",
        "a_lit_toc",
        "目录",
        "点亮",
    }
)
_CHAPTER_TYPES = frozenset(
    {
        "chapter",
        "a_chapter",
        "章节",
    }
)
_COVER_TYPES = frozenset({"cover", "封面"})
_ENDING_TYPES = frozenset({"ending", "end", "closing", "结束", "封底", "尾页"})
_NON_CONTENT = _TOC_TYPES | _CHAPTER_TYPES | _COVER_TYPES | _ENDING_TYPES


def constraints_path(project: Path) -> Path:
    return Path(project) / CONSTRAINTS_NAME


def is_html_delivery(constraints: dict[str, Any]) -> bool:
    delivery = str(constraints.get("delivery") or "").strip().lower()
    return delivery in HTML_DELIVERIES


def is_fast_mode(constraints: dict[str, Any]) -> bool:
    mode = str(constraints.get("mode") or "").strip().lower()
    return mode in FAST_MODES


def is_quality_mode(constraints: dict[str, Any]) -> bool:
    mode = str(constraints.get("mode") or "").strip().lower()
    return mode in QUALITY_MODES


def resolve_mode(
    constraints: dict[str, Any] | None, outline: dict | None = None
) -> str:
    """档位判定的**唯一权威**：返回 ``"fast"`` 或 ``"quality"``。

    显式 ``mode`` 最高优先；``style_recipe`` 只是「盘上没有 mode」时的旧版
    启发式兜底。历史事故：`quality` 大纲若带 ``style_recipe`` 文本（质量档
    outline 也会写这一行做配色备注），旧的 `is_fast or bool(style_recipe or ...)`
    写法会把它判成快速档，连带跳过预算/覆盖率/选句全部质量门，超档大纲直接
    进写页（2026-10-30 trae_vs_openclaw 现场：计页 19 超出 13–15 仍发布）。
    """
    c = constraints or {}
    mode = str(c.get("mode") or c.get("generation_mode") or "").strip().lower()
    if mode in FAST_MODES:
        return "fast"
    if mode in QUALITY_MODES:
        return "quality"
    if isinstance(outline, dict) and str(outline.get("style_recipe") or "").strip():
        return "fast"
    return "quality"


def is_outline_fast(
    project: Path, outline: dict | list | None = None
) -> bool:
    """盘上约束 + 在内存的（尚未落盘的）大纲 → 是否快速档。"""
    data = outline if isinstance(outline, dict) else None
    return resolve_mode(load_user_constraints(project), data) == "fast"


def disk_assemble_mode(project: Path) -> str | None:
    """盘上 ``user_constraints.mode`` → ``fast``/``quality``；缺/坏则 None。

    assemble CLI 必须与此一致，禁止无 step0 时手填 ``--mode fast`` 发明快速档。
    """
    c = load_user_constraints(project)
    if c.get("_load_error"):
        return None
    mode = str(c.get("mode") or "").strip().lower()
    if mode in FAST_MODES:
        return "fast"
    if mode in QUALITY_MODES:
        return "quality"
    return None


def normalize_loaded_constraints(data: dict[str, Any]) -> dict[str, Any]:
    """网页演示：缺 mode 视为 quality；缺静默字段补质量档默认（仅内存，不改磁盘）。

    ``delivery=html`` + ``mode=fast`` 不在此改写——留给 ``user_constraint_errors`` 硬拦。
    """
    out = dict(data)
    if not is_html_delivery(out):
        return out
    mode = str(out.get("mode") or "").strip()
    if not mode:
        out["mode"] = "quality"
    if not str(out.get("page_preset") or "").strip() and out.get(
        "target_content_pages"
    ) is None:
        out["page_preset"] = RECOMMENDED_PAGE_PRESET
    if not str(out.get("presentation_preference") or "").strip():
        out["presentation_preference"] = "balanced"
    if not str(out.get("image_option") or "").strip():
        out["image_option"] = "lite"
    return out


def load_user_constraints(project: Path) -> dict[str, Any]:
    path = constraints_path(project)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        return {"_load_error": str(exc)}
    if not isinstance(data, dict):
        return {"_load_error": "root must be object"}
    return normalize_loaded_constraints(data)


def materials_have_usable_images(project: Path) -> bool:
    """材料图目录是否至少有一张常见后缀图片（澄清是否询问配图）。"""
    root = Path(project) / "images"
    if not root.is_dir():
        return False
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in _IMAGE_SUFFIXES:
            return True
    return False


def _page_type(page: dict) -> str:
    return str(page.get("page_type") or "").strip().lower()


def _content_pages(outline: dict | list | None) -> list[dict]:
    pages = get_outline_pages(outline) if isinstance(outline, (dict, list)) else []
    out: list[dict] = []
    for p in pages:
        if not isinstance(p, dict):
            continue
        pt = _page_type(p)
        if pt in _NON_CONTENT:
            continue
        title = str(p.get("title") or "")
        kind = str(p.get("kind") or p.get("role") or "").lower()
        if "目录" in title and kind in {"toc", "lit_toc", "chapter", "插页", ""}:
            if kind in {"toc", "lit_toc", "chapter", "插页"} or pt in _TOC_TYPES:
                continue
        out.append(p)
    return out


def _chapter_pages(outline: dict | list | None) -> list[dict]:
    pages = get_outline_pages(outline) if isinstance(outline, (dict, list)) else []
    out: list[dict] = []
    for p in pages:
        if not isinstance(p, dict):
            continue
        if _page_type(p) in _CHAPTER_TYPES:
            out.append(p)
    return out


def _toc_pages(outline: dict | list | None) -> list[dict]:
    """总目录 / 点亮目录（计入整本页数）。"""
    pages = get_outline_pages(outline) if isinstance(outline, (dict, list)) else []
    out: list[dict] = []
    for p in pages:
        if not isinstance(p, dict):
            continue
        pt = _page_type(p)
        if pt in _TOC_TYPES:
            out.append(p)
            continue
        title = str(p.get("title") or "")
        kind = str(p.get("kind") or p.get("role") or "").lower()
        if "目录" in title or "点亮" in title or kind in {"toc", "lit_toc", "a_lit_toc"}:
            out.append(p)
    return out


def _skip_ending(outline: dict | list | None, c: dict[str, Any]) -> bool:
    if c.get("require_ending") is False:
        return True
    if not isinstance(outline, dict):
        return False
    meta = outline.get("meta") if isinstance(outline.get("meta"), dict) else {}
    return meta.get("skip_ending") is True or meta.get("no_ending") is True


def _chapter_run_count(outline: dict | list | None) -> int:
    """与 postprocess.chapter_map 分组路径一致：有效 chapters + 每页合法 tag → 连续章数。"""
    if not isinstance(outline, dict):
        return 0
    defs = outline.get("chapters")
    pages = _content_pages(outline)
    if not isinstance(defs, list) or not defs or not pages:
        return 0
    tags: list[int] = []
    for page in pages:
        value = page.get("chapter")
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= len(defs):
            return 0
        tags.append(value)
    runs = 1
    for prev, cur in zip(tags, tags[1:]):
        if prev != cur:
            runs += 1
    return runs


def _theme_features(template: str) -> dict[str, Any]:
    if not template:
        return {}
    path = SKILL_ROOT / "themes" / f"{template}.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    feats = data.get("features") if isinstance(data, dict) else None
    return feats if isinstance(feats, dict) else {}


def _generated_chrome_pages(
    outline: dict | list | None,
    constraints: dict[str, Any],
    project: Path | None,
    template: str,
) -> int:
    """将要写出的点亮/章节/总目录页数（不含封面尾页）。"""
    if project is not None and wants_no_interstitial(project):
        return 0
    if constraints.get("no_interstitial") is True:
        return 0
    tid = template or str(constraints.get("template") or "")
    feats = _theme_features(tid)
    runs = _chapter_run_count(outline)
    content_n = len(_content_pages(outline))
    extra = 0
    if feats.get("lit_toc"):
        if tid == "cmint" and runs == 0:
            extra += content_n
        else:
            extra += runs
    elif feats.get("chapter") and runs:
        extra += runs
    elif not feats and runs:
        extra += runs
    if feats.get("toc"):
        chapters = outline.get("chapters") if isinstance(outline, dict) else None
        chapter_n = len(chapters) if isinstance(chapters, list) else 0
        per = int(feats.get("toc_per_page") or 10)
        if chapter_n > 0 and per > 0:
            extra += (chapter_n + per - 1) // per
        elif runs:
            extra += 1
    return extra


def count_budget_pages(
    outline: dict | list | None,
    c: dict[str, Any] | None = None,
    *,
    project: Path | None = None,
    template: str = "",
    pptxgen_fast: bool = False,
) -> int:
    """计页页：封面 + 内容 + 尾页 + 将生成的目录/点亮/章节。

    快速档 PptxGenJS 排版 PPT 只出一页目录，不加每章点亮。
    """
    constraints = c or {}
    if pptxgen_fast:
        n = len(_content_pages(outline)) + 1
        if constraints.get("require_cover") is not False:
            n += 1
        if not _skip_ending(outline, constraints):
            n += 1
        return n
    explicit = len(_chapter_pages(outline)) + len(_toc_pages(outline))
    generated = _generated_chrome_pages(outline, constraints, project, template)
    n = len(_content_pages(outline)) + max(explicit, generated)
    if constraints.get("require_cover") is not False:
        n += 1
    if not _skip_ending(outline, constraints):
        n += 1
    return n


def resolve_page_budget(c: dict[str, Any]) -> tuple[int | None, int | None]:
    """Return (min, max) 计页页 budget, or (None, None) if unset."""
    preset = str(c.get("page_preset") or "").strip()
    if preset in PAGE_PRESETS:
        return PAGE_PRESETS[preset]
    lo = c.get("target_content_pages_min")
    hi = c.get("target_content_pages_max")
    exact = c.get("target_content_pages")
    if exact is not None and lo is None and hi is None:
        try:
            n = int(exact)
            return n, n
        except (TypeError, ValueError):
            return None, None
    try:
        lo_i = int(lo) if lo is not None else None
        hi_i = int(hi) if hi is not None else None
    except (TypeError, ValueError):
        return None, None
    if lo_i is not None and hi_i is None:
        hi_i = lo_i
    if hi_i is not None and lo_i is None:
        lo_i = hi_i
    return lo_i, hi_i


def has_page_budget(project: Path) -> bool:
    """是否写了页数档或精确页数。有预算仍保留点亮，不表示跳过插页。"""
    c = load_user_constraints(project)
    if c.get("_load_error"):
        return False
    lo, hi = resolve_page_budget(c)
    return lo is not None and hi is not None


def wants_no_interstitial(project: Path) -> bool:
    """仅显式要求时跳过章节/点亮插页。页数档位默认保留目录/点亮（计入计页页）。"""
    env = os.getenv("AIPPT_NO_INTERSTITIAL", "").strip().lower()
    if env in {"1", "true", "yes", "on"}:
        return True
    c = load_user_constraints(project)
    if c.get("_load_error"):
        return False
    return c.get("no_interstitial") is True


def compact_chrome(project: Path) -> bool:
    """仅显式跳过插页时，≥4 页缺 chapters 降为 WARN。页数档位不触发。"""
    return wants_no_interstitial(project)


def user_constraint_errors(
    project: Path,
    outline: dict | list | None,
    *,
    template: str = "",
    pptxgen_fast: bool = False,
) -> list[str]:
    c = load_user_constraints(project)
    if not c:
        return []
    if c.get("_load_error"):
        return [f"user_constraints.json unreadable: {c['_load_error']}"]

    errors: list[str] = []

    # 生成模式仅排版适用；网页固定质量写页，禁止 fast。
    if is_html_delivery(c) and is_fast_mode(c):
        errors.append(
            "user_constraints: delivery=html 禁止 mode=fast — "
            "网页演示固定质量写页（mode=quality）；请用 "
            "scripts/step0_commit.py --delivery html 重写约束"
        )

    tid = str(c.get("template") or "").strip().lower()
    if tid and tid not in TEMPLATE_IDS:
        errors.append(
            f"user_constraints.template={tid!r} must be "
            f"biz|report|tech"
        )

    preset = str(c.get("page_preset") or "").strip()
    if preset and preset not in PAGE_PRESETS and preset != "custom":
        errors.append(
            f"user_constraints.page_preset={preset!r} must be "
            f"11-13|13-15|16-18|custom"
        )

    lo, hi = resolve_page_budget(c)
    if lo is not None and hi is not None:
        if lo < 1 or hi < lo:
            errors.append(
                f"user_constraints page budget invalid: min={lo} max={hi}"
            )
        else:
            counted = count_budget_pages(
                outline,
                c,
                project=project,
                template=template,
                pptxgen_fast=pptxgen_fast,
            )
            if counted < lo or counted > hi:
                scope = (
                    "含封面、一页目录、内容、尾页，不含每章点亮"
                    if pptxgen_fast
                    else "含封面/目录或点亮/内容/尾页/章节"
                )
                n_content = len(_content_pages(outline))
                # 上限从 count_budget_pages 自身拆出来（不复制算式）：
                # 非内容开销 = 计页 − 内容页，内容页上限 = hi − 该开销。
                cap = hi - (counted - n_content)
                errors.append(
                    f"user_constraints 整本计页页须在 {lo}–{hi} "
                    f"（{scope}），"
                    f"当前计页页={counted}（内容页约 {n_content}；"
                    f"内容页上限={cap}）—"
                    f"合并内容页使整本落入档位后再 save_outline；"
                    f"禁止进写页；禁止编造句子凑页；禁止删目录"
                )

    pref = c.get("presentation_preference")
    if pref is not None and str(pref) not in PRESENTATION_PREFS:
        errors.append(
            f"user_constraints.presentation_preference={pref!r} must be "
            f"text|chart|balanced|agent"
        )

    img = c.get("image_option")
    if img is not None and str(img) not in IMAGE_OPTIONS:
        errors.append(
            f"user_constraints.image_option={img!r} must be "
            f"none|lite|lite_candidates|multi|multi_candidates"
        )

    src = c.get("visual_asset_source")
    if src is not None and str(src) not in VISUAL_SOURCES:
        errors.append(
            f"user_constraints.visual_asset_source={src!r} must be "
            f"materials|ai|none"
        )

    if c.get("require_cover") is True:
        title = ""
        if isinstance(outline, dict):
            title = str(outline.get("title") or "").strip()
            meta = outline.get("meta") if isinstance(outline.get("meta"), dict) else {}
            if not title:
                title = str(meta.get("title") or meta.get("cover_title") or "").strip()
        if not title or title in ("未命名演示",):
            errors.append(
                "user_constraints.require_cover but deck title empty/未命名演示 — "
                "set top-level title (or meta.cover_title) for封面"
            )

    if c.get("require_ending") is True and isinstance(outline, dict):
        meta = outline.get("meta") if isinstance(outline.get("meta"), dict) else {}
        if meta.get("skip_ending") is True or meta.get("no_ending") is True:
            errors.append(
                "user_constraints.require_ending but meta.skip_ending/no_ending=true"
            )

    brands = c.get("brand_colors")
    if brands is not None:
        if not isinstance(brands, list) or not brands:
            errors.append(
                "user_constraints.brand_colors must be a non-empty list of hex colors"
            )
        else:
            bad = [b for b in brands if not isinstance(b, str) or not str(b).strip()]
            if bad:
                errors.append("user_constraints.brand_colors contains empty entries")

    return errors


def is_page_budget_error(msg: str) -> bool:
    """计页/页数预算类错误（整本 DECK_SCOPE，非单页 Hard）。"""
    text = str(msg or "")
    return any(token in text for token in ("计页页", "page budget", "page_preset"))


def user_chose_image_count(project: Path) -> bool:
    """用户已选配图张数。此时不再按抽出图张数设挂图地板。"""
    c = load_user_constraints(project)
    if not c or c.get("_load_error"):
        return False
    return str(c.get("image_option") or "") in IMAGE_OPTIONS


def user_constraint_warnings(project: Path, outline: dict | list | None) -> list[str]:
    c = load_user_constraints(project)
    if not c or c.get("_load_error"):
        return []
    warns: list[str] = []
    brands = c.get("brand_colors")
    if isinstance(brands, list) and brands:
        warns.append(
            "user_constraints.brand_colors set — keep accents aligned; "
            "do not silently replace with stock template palette (K02)"
        )
    if wants_no_interstitial(project):
        warns.append(
            "compact chrome: chapter/lit_toc interstitial pages skipped "
            "(AIPPT_NO_INTERSTITIAL or user_constraints.no_interstitial)"
        )
    if (
        not materials_have_usable_images(project)
        and str(c.get("image_option") or "none") not in {"", "none"}
    ):
        warns.append("材料无可用图：要配图的页改走生图")
    pref = str(c.get("presentation_preference") or "")
    if pref == "chart":
        warns.append(
            "presentation_preference=chart：内容页优先数据/对比/流程版式"
        )
    elif pref == "text":
        warns.append(
            "presentation_preference=text：内容页优先文本/图标加文字"
        )
    elif pref == "balanced":
        warns.append(
            "presentation_preference=balanced：文字页与图/数据页交替"
        )
    elif pref == "agent":
        warns.append(
            "presentation_preference=agent（Soft）：按材料规划——"
            "合适页配图；有表/数则加 chart/table；不硬拦占比"
        )
    return warns
