#!/usr/bin/env python3
"""快速档大纲验收：只认 pptxgen 导出契约，不走 SVG 厚门。

大纲层默认关闭密度/选句硬门；质量档仍可拦挂图槽/真表。
本模块仅在 user_constraints.mode=fast（或显式 fast 标志）时由
outline_revision.validate_draft / save_outline 调用。
"""

from __future__ import annotations

import re
from typing import Any

from variant_util import is_chrome_page

# 与 assemble_html_deck / pptxgen_fast_deck.mjs MOTIF_MAP 对齐
_FAST_MOTIFS = frozenset(
    {
        "statement",
        "emphasize",
        "compare",
        "process",
        "icon_grid",
        "photo",
        "v_steps",
        "table_wide",
        "table",
        "kpi",
        "matrix",
        "system",
    }
)

_CHARTISH_MOTIFS = frozenset(
    {"compare", "table", "table_wide", "kpi", "emphasize", "matrix"}
)
_TEXT_MOTIFS = frozenset({"statement", "process", "icon_grid", "v_steps"})

# 无图时禁止的 SVG 照片槽变体（快速导出不读 variant，但仍会误导写稿）
_PHOTO_SLOT_VARIANTS_ZERO_IMG = frozenset(
    {
        "二栏页-1",
        "二栏页-左文右图",
        "四栏页-1",
    }
)

# 字数/条数：仅写作指引，不设 Soft WARN（见 SKILL；脚本不校验页字/条字/条数区间）。
_PAD_TABLE_RE = ("收盘报到", "当日下跌了", "单季营收", "累计营收", "公司披露的")

# SVG/中文变体名 → 快速 page_motif（避免首稿写错词表导致整本重写）
_VARIANT_MOTIF_ALIASES: dict[str, str] = {
    # 英文已合法
    **{m: m for m in _FAST_MOTIFS},
    # 中文母型 / 常见变体
    "陈述": "statement",
    "陈述页": "statement",
    "二栏页-陈述": "statement",
    "强调": "emphasize",
    "强调页": "emphasize",
    "三栏页-强调": "emphasize",
    "三栏页-1": "emphasize",
    "三栏页-指标": "kpi",
    "对比": "compare",
    "对比页": "compare",
    "二栏页-对比": "compare",
    "二栏页-前后对比": "compare",
    "二栏页-宜忌": "compare",
    "流程": "process",
    "流程页": "process",
    "三栏页-流程": "process",
    "三栏页-步骤": "process",
    "时序演进页": "process",
    "时序演进页-标准": "process",
    "图标": "icon_grid",
    "图标网格": "icon_grid",
    "四栏页-2": "icon_grid",
    "四栏页-图标": "icon_grid",
    "照片": "photo",
    "配图": "photo",
    "二栏页-1": "photo",
    "二栏页-左文右图": "photo",
    "二栏页-配图": "photo",
    "三栏页-主图配图": "photo",
    "四栏页-1": "photo",
    "竖向步骤": "v_steps",
    "步骤页": "v_steps",
    "表格": "table",
    "表格页": "table",
    "表格页-洞察": "table",
    "表格页-热力": "table_wide",
    "宽表": "table_wide",
    "对照表": "table_wide",
    "kpi": "kpi",
    "指标": "kpi",
    "指标页": "kpi",
    "三栏页-kpi": "kpi",
    "矩阵": "matrix",
    "矩阵页": "matrix",
    "四栏页-矩阵": "matrix",
    "系统": "system",
    "系统图": "system",
    "架构": "system",
    "架构页": "system",
    "二栏页-架构": "system",
    "architecture": "system",
}


def _alias_to_motif(raw: str) -> str:
    """把中文变体名 / 大小写别名收成快速 page_motif；无法识别则返回清洗后原串。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    low = text.lower()
    if low in _FAST_MOTIFS:
        return low
    if text in _VARIANT_MOTIF_ALIASES:
        return _VARIANT_MOTIF_ALIASES[text]
    if low in _VARIANT_MOTIF_ALIASES:
        return _VARIANT_MOTIF_ALIASES[low]
    # 前缀母型：二栏页-xxx → 按整串或母型试
    for key, motif in _VARIANT_MOTIF_ALIASES.items():
        if text.startswith(key) or low.startswith(key.lower()):
            return motif
    return low


# 快速英文 motif → 预检可识别的中文变体（只为过 SVG 词表门；导出仍读 page_motif）
_MOTIF_DEFAULT_VARIANT: dict[str, str] = {
    "statement": "二栏页-陈述",
    "compare": "二栏页-对比",
    "kpi": "三栏页-指标",
    "emphasize": "三栏页-强调",
    "process": "三栏页-流程",
    "table": "表格页",
    "table_wide": "表格页-热力",
    "matrix": "四栏页-矩阵",
    "icon_grid": "四栏页-图标网格",
    "photo": "二栏页-左文右图",
    "v_steps": "三栏页-步骤",
    "system": "二栏页-架构",
}


def bridge_fast_motifs_for_precheck(data: dict) -> list[str]:
    """快速档：英文 ``page_motif`` 写入对应中文 ``variant``，避免 precheck「非法变体」。"""
    notes: list[str] = []
    for i, page in enumerate(data.get("pages") or [], 1):
        if not isinstance(page, dict) or is_chrome_page(page):
            continue
        raw = str(
            page.get("page_motif")
            or page.get("variant")
            or page.get("layout")
            or page.get("motif")
            or ""
        ).strip()
        motif = _alias_to_motif(raw)
        if motif not in _FAST_MOTIFS:
            continue
        page["page_motif"] = motif
        want = _MOTIF_DEFAULT_VARIANT.get(motif, "")
        cur = str(page.get("variant") or "").strip()
        if want and cur != want:
            page["variant"] = want
            notes.append(f"P{i}: fast motif {motif!r} → variant {want!r}")
    return notes


def normalize_outline_motifs(data: dict) -> list[str]:
    """就地归一每页 ``page_motif``（可从 variant/layout 推断）。返回改动说明。"""
    notes: list[str] = []
    for i, page in enumerate(data.get("pages") or [], 1):
        if not isinstance(page, dict) or is_chrome_page(page):
            continue
        before = str(
            page.get("page_motif") or page.get("page_type") or page.get("motif") or ""
        ).strip()
        variant = str(page.get("variant") or page.get("layout") or "").strip()
        candidate = before or variant
        motif = _alias_to_motif(candidate)
        if not motif:
            continue
        if motif not in _FAST_MOTIFS:
            # variant 再试一次（before 是垃圾中文时）
            motif2 = _alias_to_motif(variant)
            if motif2 in _FAST_MOTIFS:
                motif = motif2
            else:
                continue
        if before.lower() != motif:
            page["page_motif"] = motif
            src = before or variant or "(empty)"
            notes.append(f"P{i}: page_motif {src!r} → {motif!r}")
        else:
            page["page_motif"] = motif
    return notes


def _motif_of(page: dict) -> str:
    raw = page.get("page_motif") or page.get("page_type") or page.get("motif") or ""
    return _alias_to_motif(str(raw))


def _content_pages(data: dict) -> list[tuple[int, dict]]:
    out: list[tuple[int, dict]] = []
    for i, page in enumerate(data.get("pages") or [], 1):
        if isinstance(page, dict) and not is_chrome_page(page):
            out.append((i, page))
    return out


def _section_count(page: dict) -> int:
    secs = page.get("sections")
    if not isinstance(secs, list):
        return 0
    return sum(1 for s in secs if isinstance(s, dict))


def _hung_image_count(page: dict) -> int:
    n = 0
    imgs = page.get("images")
    if isinstance(imgs, list):
        n += sum(1 for x in imgs if str(x or "").strip())
    for sec in page.get("sections") or []:
        if isinstance(sec, dict) and str(sec.get("img") or "").strip():
            n += 1
    return n


def _table_ok(page: dict) -> list[str]:
    headers = page.get("table_headers")
    data = page.get("table_data") or page.get("table_rows")
    errs: list[str] = []
    if not isinstance(headers, list) or len([h for h in headers if str(h or "").strip()]) < 3:
        errs.append("table 页需要 table_headers（≥3 列真实列名）")
    if not isinstance(data, list) or len(data) < 1:
        errs.append("table 页需要 table_data（至少 1 行）")
    return errs


def _section_points(sec: dict) -> list[str]:
    """栏内要点：与 pptxgen_fast_deck.pageCards → sectionPoints 同口径。"""
    pts = [str(p).strip() for p in (sec.get("points") or []) if str(p or "").strip()]
    if not pts:
        pts = [str(c).strip() for c in (sec.get("cells") or []) if str(c or "").strip()]
    if not pts:
        desc = str(sec.get("desc") or "").strip()
        if desc:
            parts = desc.split("|") if "|" in desc else re.split(r"[。；]", desc)
            pts = [p.strip() for p in parts if p.strip()]
    return pts


# 快速档每栏可落条数（实测各抽屉容量；与 scripts/pptxgen/layouts.mjs 一致）。
# 超出部分导出时按高度裁掉，必须在大纲阶段拆页，不能等成稿丢字。
_MOTIF_BULLET_CAP: dict[str, int] = {
    "statement": 4,
    "compare": 4,
    "emphasize": 4,
    "kpi": 3,
    "process": 3,
    "icon_grid": 4,
    "v_steps": 3,
    "matrix": 3,
    "system": 3,
    "photo": 4,
}
# 带图页：左文右图只容 2 栏；3 栏会被压成每栏 1 条
_HUNG_SECTION_CAP = 2


def _density_errors(content: list[tuple[int, dict]]) -> list[str]:
    """快速档容量硬门：栏数×每栏条数超出抽屉落位 → 拆页（禁止导出静默裁字）。"""
    errs: list[str] = []
    for pi, page in content:
        motif = _motif_of(page)
        if motif in {"table", "table_wide"}:
            continue
        secs = [s for s in (page.get("sections") or []) if isinstance(s, dict)]
        if not secs:
            continue
        hung = _hung_image_count(page)
        if hung and len(secs) > _HUNG_SECTION_CAP:
            errs.append(
                f"P{pi}: 带图页 {len(secs)} 栏 > {_HUNG_SECTION_CAP} 栏 — "
                f"左文右图每栏只剩 1 条，拆成两页或去掉多余栏"
            )
        cap = _MOTIF_BULLET_CAP.get(motif)
        if not cap:
            continue
        for si, sec in enumerate(secs, 1):
            n = len(_section_points(sec))
            if n > cap:
                errs.append(
                    f"P{pi}: 第{si}栏 {n} 条 > {motif} 容量 {cap} 条 — "
                    f"拆页或合并要点（导出只按卡高落 {cap} 条）"
                )
    return errs


# 导出侧会裁多栏；多出 → 机械裁切，不足 → Soft（不挡发布）
_MOTIF_SECTION_CAP: dict[str, int] = {
    "compare": 2,
    "emphasize": 3,
    "kpi": 3,
}
_MOTIF_SECTION_MIN: dict[str, int] = {
    "compare": 2,
    "emphasize": 3,
    "kpi": 3,
    "process": 3,
    "icon_grid": 3,
    "matrix": 3,
    "system": 3,
    "statement": 1,
    "photo": 1,
    "v_steps": 1,
}


def heal_fast_section_capacity(data: dict) -> list[str]:
    """多栏裁到 motif 容量（导出本就会裁，不必 Hard 打回）。"""
    notes: list[str] = []
    for pi, page in _content_pages(data):
        motif = _motif_of(page)
        cap = _MOTIF_SECTION_CAP.get(motif)
        if not cap:
            continue
        secs = page.get("sections")
        if not isinstance(secs, list):
            continue
        dict_secs = [s for s in secs if isinstance(s, dict)]
        if len(dict_secs) <= cap:
            continue
        page["sections"] = dict_secs[:cap]
        notes.append(
            f"P{pi}: {motif} 栏数 {len(dict_secs)}→{cap}（裁多留先；不挡发布）"
        )
    return notes


def heal_fast_table_pages(data: dict) -> list[str]:
    """缺真表结构的 table 页 Soft 降级为 compare/statement，避免卡死发布。"""
    notes: list[str] = []
    for pi, page in _content_pages(data):
        motif = _motif_of(page)
        if motif not in {"table", "table_wide"}:
            continue
        missing = _table_ok(page)
        if not missing:
            continue
        n = _section_count(page)
        if n >= 2:
            new_motif = "compare"
        else:
            new_motif = "statement"
        page["page_motif"] = new_motif
        want = _MOTIF_DEFAULT_VARIANT.get(new_motif, "")
        if want:
            page["variant"] = want
        # 裁到新 motif 容量，避免紧接着再被栏数 Soft 刷屏
        cap = _MOTIF_SECTION_CAP.get(new_motif)
        secs = page.get("sections")
        if cap and isinstance(secs, list):
            dict_secs = [s for s in secs if isinstance(s, dict)]
            if len(dict_secs) > cap:
                page["sections"] = dict_secs[:cap]
        notes.append(
            f"P{pi}: table 缺真表（{'; '.join(missing)}）→ Soft demote {new_motif}"
        )
    return notes


def _section_capacity_warns(motif: str, n: int, label: str) -> list[str]:
    """栏数不足 Soft（多出已由 heal 裁掉）。"""
    if motif in {"table", "table_wide"}:
        return []
    minimum = _MOTIF_SECTION_MIN.get(motif)
    if minimum is None:
        if n < 1:
            return [f"{label}: 建议至少 1 个 section（当前 {n}；不挡发布）"]
        return []
    if n < minimum:
        hint = ""
        if motif == "process":
            hint = "；≥4 画痛点墙"
        return [
            f"{label}: {motif} 建议 ≥{minimum} 栏（当前 {n}{hint}；不挡发布）"
        ]
    return []


# Soft 项统一收尾：非 P0 不挡交付——禁止因此整本 rewrite
_SOFT_NO_REWRITE = "ACT=Soft 不挡发布：禁 rewrite 整本大纲；仅 ERROR 点名页可 patch"


def _chart_preference_warns(preference: str, motifs: list[str]) -> list[str]:
    """呈现偏好 Soft（不硬拦、不触发整本改 motif）。"""
    if preference != "chart" or not motifs:
        return []
    total = len(motifs)
    chart_n = sum(1 for m in motifs if m in _CHARTISH_MOTIFS)
    warns: list[str] = []
    if chart_n / total < 0.6:
        warns.append(
            f"presentation_preference=chart 建议数据/对比/时间线≥60%，"
            f"当前 {chart_n}/{total}（compare/table/kpi/emphasize/matrix；不挡发布）"
        )
    for i in range(1, len(motifs)):
        if motifs[i] in _TEXT_MOTIFS and motifs[i - 1] in _TEXT_MOTIFS:
            warns.append(
                f"presentation_preference=chart 建议避免连续纯文本页型"
                f"（P 内容序 {i}–{i + 1} 为 {motifs[i - 1]}/{motifs[i]}；不挡发布）"
            )
            break
    return warns


# 同族可换 page_motif（快速档）：换完内容语义仍成立，且导出会落到**不同版式**。
# 顺序=推荐优先；能不能换由 _motif_swap_options 收口：真表/挂图/裁切上限是硬约束，
# 栏数不足只标「补栏」（导出侧对栏数不足本来只是 Soft）。
_MOTIF_SWAP: dict[str, tuple[str, ...]] = {
    "compare": ("table", "matrix", "kpi", "icon_grid", "statement"),
    "statement": ("icon_grid", "kpi", "compare", "process", "table"),
    "process": ("v_steps", "emphasize", "icon_grid", "statement"),
    "icon_grid": ("matrix", "kpi", "compare", "statement", "table"),
    "kpi": ("icon_grid", "matrix", "compare", "emphasize"),
    "emphasize": ("process", "icon_grid", "kpi", "statement"),
    "matrix": ("icon_grid", "compare", "kpi", "table"),
    "table": ("compare", "kpi", "icon_grid", "statement"),
    "table_wide": ("compare", "kpi", "icon_grid", "table"),
    "photo": ("statement", "icon_grid", "compare"),
    "v_steps": ("process", "emphasize", "icon_grid"),
    "system": ("icon_grid", "statement", "process"),
}

# 导出会落到同一版式的 motif 组（换名不换版，不能当替代）
_SAME_LAYOUT_GROUPS: tuple[frozenset[str], ...] = (
    frozenset({"table", "table_wide"}),
)


def _same_layout_motif(a: str, b: str) -> bool:
    if a and a == b:
        return True
    return any(a in grp and b in grp for grp in _SAME_LAYOUT_GROUPS)


def _motif_swap_options(page: dict, cur: str) -> list[tuple[str, bool]]:
    """该页可改成的 page_motif：(页型, 是否需要补栏位)，不需要补栏的排前面。

    只排除**会让成片坏掉**的：没有 `table_data` 却推表格/图表页（会被 heal 打回，
    来回死循环）、没有挂图却推 photo（导出回落成对比栏）、栏数超过该页型的裁切
    上限（`_MOTIF_SECTION_CAP` 会静默截断内容）。栏数**不足**只标记「补栏」——
    导出侧对此本来只是 Soft，补不补由写页时决定。
    """
    n = _section_count(page)
    has_table = bool(page.get("table_data") or page.get("table_rows"))
    has_img = _hung_image_count(page) > 0
    opts: list[tuple[str, bool]] = []
    for cand in _MOTIF_SWAP.get(cur, ()):
        if _same_layout_motif(cand, cur):
            continue
        cap = _MOTIF_SECTION_CAP.get(cand)
        if cap is not None and n and n > cap:
            continue
        if cand in {"table", "table_wide"} and not has_table:
            continue
        if cand == "photo" and not has_img:
            continue
        opts.append((cand, bool(n and n < _MOTIF_SECTION_MIN.get(cand, 0))))
    opts.sort(key=lambda item: item[1])
    return opts


def _adjacent_motif_errors(content: list[tuple[int, dict]]) -> list[str]:
    """相邻内容页同版式 → Hard（快速档版式由 page_motif 决定）。

    与质量档的分工：快速档只有 `page_motif` 能改（variant 会被 motif 派生覆盖），
    所以拦在 motif 上，并给出可行替代页型。标「补栏」的是要先把该页从 2 栏补到
    3 栏以上才换得动的（栏数不足在导出侧只是 Soft，所以仍然算可行路径）。
    """
    errs: list[str] = []
    prev_motif = ""
    for pos, (pi, page) in enumerate(content):
        motif = _motif_of(page)
        if not motif:
            prev_motif = ""
            continue
        if _same_layout_motif(motif, prev_motif):
            nxt = ""
            if pos + 1 < len(content):
                nxt = _motif_of(content[pos + 1][1])
            opts = [
                (cand, need_more)
                for cand, need_more in _motif_swap_options(page, motif)
                if not _same_layout_motif(cand, nxt)
            ]
            if opts:
                names = [
                    f"{cand}（补栏）" if need_more else cand for cand, need_more in opts[:3]
                ]
                tail = (
                    "（「补栏」= 该页型要 3 栏以上，先补一节再换；只改这一页）"
                    if any(need_more for _, need_more in opts[:3])
                    else "（只改这一页）"
                )
                errs.append(
                    f"P{pi} 与上一张内容页同为 {motif}（快速档都出同一版式）— "
                    f"相邻同版是同款卡墙；把本页 page_motif 改成 {'、'.join(names)} "
                    f"后重跑 save_outline{tail}"
                )
            else:
                # 表里没有可行页型时宁可只提示：改不动还硬拦，只会让 Agent 空转
                print(
                    f"WARN: P{pi} 与上一张内容页同为 {motif} — 本页栏数/素材下没有"
                    f"可换页型，建议合并这两页或重分栏（不拦）"
                )
        prev_motif = motif
    return errs


def _visual_floor_warns(content: list[tuple[int, dict]]) -> list[str]:
    """纯字页 Soft：内容页宜有非纯字锚（表/图/多栏/kpi）。"""
    warns: list[str] = []
    for pi, page in content:
        motif = _motif_of(page)
        if motif not in {"statement"}:
            continue
        if _hung_image_count(page) > 0:
            continue
        n = _section_count(page)
        if n >= 2:
            continue
        warns.append(
            f"P{pi}: statement 且无挂图/单栏 — 建议加色块栏、图标或改 compare/kpi"
            f"（效果 Soft；不挡发布）"
        )
    return warns


def fast_export_contract_errors(
    data: dict,
    *,
    preference: str = "",
    image_option: str = "",
) -> list[str]:
    """快速档 Hard：motif 可映射 / chapters（栏数·缺表 Soft/heal）。

    调用前就地归一中文变体名 → 英文 ``page_motif``；多栏裁切、缺表降级。
    呈现偏好、无图照片槽、字数密度、栏数不足 → Soft（见 warns）。
    ``preference`` / ``image_option`` 保留签名兼容；Hard 侧不再消费。
    """
    _ = (preference, image_option)
    for note in normalize_outline_motifs(data):
        print(f"WARN: fast-motif-normalize {note}")
    for note in heal_fast_table_pages(data):
        print(f"WARN: fast-heal {note}")
    for note in heal_fast_section_capacity(data):
        print(f"WARN: fast-heal {note}")

    errs: list[str] = []
    content = _content_pages(data)
    if not content:
        return ["pages[] 无内容页"]

    chapters = data.get("chapters")
    n_ch = len(chapters) if isinstance(chapters, list) else 0
    if len(content) >= 4 and n_ch < 2:
        errs.append("内容页≥4 时需要 chapters（≥2）")

    for pi, page in content:
        label = f"P{pi}"
        motif = _motif_of(page)
        if not motif:
            errs.append(
                f"{label}: 缺少 page_motif（statement/compare/table/kpi/…；"
                f"也可写中文变体名由脚本归一）"
            )
            continue
        if motif not in _FAST_MOTIFS:
            errs.append(
                f"{label}: page_motif={motif!r} 不在快速导出映射内 "
                f"（{', '.join(sorted(_FAST_MOTIFS))}）"
            )
            continue
        page["page_motif"] = motif

    errs.extend(_adjacent_motif_errors(content))
    errs.extend(_density_errors(content))
    return errs


def fast_export_contract_warns(
    data: dict,
    *,
    preference: str = "",
    image_option: str = "",
) -> list[str]:
    """轻约束 Soft：呈现/版式变化/无图槽等；字数/条数不进 Soft。永不升 ERROR。"""
    warns: list[str] = []
    content = _content_pages(data)
    motifs: list[str] = []
    zero_img = str(image_option or "").strip().lower() in {
        "",
        "none",
        "lite",
        "lite_candidates",
    }

    for pi, page in content:
        label = f"P{pi}"
        motif = _motif_of(page)
        if motif in _FAST_MOTIFS:
            motifs.append(motif)
            warns.extend(
                _section_capacity_warns(motif, _section_count(page), label)
            )

        lead = str(page.get("lead") or page.get("insight") or "").strip()
        if len("".join(lead.split())) < 8:
            warns.append(f"{label}: 建议补一句 lead/insight 作页脚结论")
        if motif in {"table", "table_wide"}:
            rows = page.get("table_data") or page.get("table_rows") or []
            if isinstance(rows, list):
                for row in rows:
                    if not isinstance(row, (list, tuple)):
                        continue
                    for cell in row:
                        cell_s = str(cell or "")
                        if any(pad in cell_s for pad in _PAD_TABLE_RE):
                            warns.append(
                                f"{label}: 表格单元格含注水套话，改自然短语（不挡发布）"
                            )
                            break
                    else:
                        continue
                    break

        variant = str(page.get("variant") or page.get("layout") or "").strip()
        hung = _hung_image_count(page)
        if zero_img and hung == 0 and variant in _PHOTO_SLOT_VARIANTS_ZERO_IMG:
            warns.append(
                f"{label}: 无挂图仍用 {variant} — 建议改 icon_grid/compare/statement"
                f"（导出仍认 page_motif；不挡发布）"
            )

    warns.extend(_chart_preference_warns(str(preference or "").strip().lower(), motifs))
    warns.extend(_visual_floor_warns(content))
    return warns


def is_project_fast_mode(project: Any) -> bool:
    """读 user_constraints.mode；仅在盘上缺 mode 时才看 outline.style_recipe。

    档位判定统一委托 ``user_constraints.resolve_mode``（单一权威）：显式
    ``mode=quality`` 的项目即使 outline 带 ``style_recipe`` 也**不再**被判成
    快速档。
    """
    from pathlib import Path

    from user_constraints import load_user_constraints, resolve_mode

    root = Path(project)
    constraints = load_user_constraints(root)
    outline_data: dict | None = None
    outline = root / "outline.json"
    if outline.is_file():
        try:
            import json

            data = json.loads(outline.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                outline_data = data
        except (OSError, json.JSONDecodeError, TypeError):
            pass
    return resolve_mode(constraints, outline_data) == "fast"


def collect_fast_outline_validate(
    project: Any, data: dict
) -> tuple[list[str], list[str]]:
    """快速档 validate_outline / validate_layout / patch 复检共用。

    Hard：pptxgen 导出契约（motif/栏/表/chapters）。
    Soft：约页口径（精确目标 ±3 不提示）、呈现偏好、挂图、字数、版式变化。
    Soft 永不升 ERROR、禁整本 rewrite；覆盖率/选句/密度已关。
    """
    from pathlib import Path

    from user_constraints import (
        count_budget_pages,
        load_user_constraints,
        resolve_page_budget,
        user_constraint_errors,
    )

    root = Path(project)
    constraints = load_user_constraints(root)
    preference = str(constraints.get("presentation_preference") or "")
    image_option = str(constraints.get("image_option") or "")
    errors = fast_export_contract_errors(
        data, preference=preference, image_option=image_option
    )
    warnings = list(
        fast_export_contract_warns(
            data, preference=preference, image_option=image_option
        )
    )

    lo, hi = resolve_page_budget(constraints)
    counted = count_budget_pages(
        data, constraints, project=root, pptxgen_fast=True
    )

    for item in user_constraint_errors(root, data, pptxgen_fast=True):
        is_page = any(token in item for token in ("计页页", "page budget"))
        is_pref = "presentation_preference" in item
        if is_page:
            # 约口径：精确目标 ±3 不提示（「约 10 页」含壳常见 10–13）
            if lo is not None and hi is not None and lo == hi:
                if abs(counted - lo) <= 3:
                    continue
                warnings.append(
                    f"约 {lo} 页口径（含封面/目录/内容/尾），当前计页页={counted} — "
                    f"Soft 不挡发布，禁 rewrite 大纲凑页"
                )
            else:
                warnings.append(
                    f"{item} — Soft 不挡发布，禁 rewrite 大纲凑页"
                )
            continue
        if is_pref:
            warnings.append(f"{item} — Soft 不挡发布")
            continue
        errors.append(item)

    hung_pages = sum(1 for _, page in _content_pages(data) if _hung_image_count(page) > 0)
    img_dir = root / "images"
    exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
    material_n = 0
    if img_dir.is_dir():
        material_n = sum(
            1 for p in img_dir.iterdir() if p.is_file() and p.suffix.lower() in exts
        )

    if image_option in {"lite", "lite_candidates"}:
        if hung_pages == 0 and material_n > 0:
            warnings.append(
                f"image_option={image_option} 材料图可用 {material_n} 张但挂图内容页=0 — "
                f"宜挂 1–2 个内容页（page.images）；Soft 不挡发布"
            )
    elif image_option in {"multi", "multi_candidates"} and hung_pages == 0:
        warnings.append(
            f"image_option={image_option} 当前挂图内容页=0 — "
            "宜写 .temp/image-plan 并为合适页挂源图/生图（page.images）；"
            "Soft 不挡发布"
        )

    if warnings and not errors:
        print(f"WARN: {_SOFT_NO_REWRITE}")
        warnings.append(_SOFT_NO_REWRITE)

    return errors, warnings
