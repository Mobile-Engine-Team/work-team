#!/usr/bin/env python3
"""ai-ppt-skill postprocess — outline/layout/chrome/spec_lock/convert helpers.

All paths in CLI examples should use forward slashes on Windows.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import xml.sax.saxutils as xu
from datetime import datetime
from pathlib import Path

from text_fit import e, clip_label, wrap, chars_fit, text_display_width, text_baseline_vcenter
from outline_schema import canonicalize_pages_key, get_outline_pages
from variant_util import coerce_chrome_page, summary_body_should_stay

SKILL_ROOT = Path(__file__).resolve().parent.parent
THEMES_DIR = SKILL_ROOT / "themes"
RECIPES_DIR = SKILL_ROOT / "recipes"
TEMPLATES = ("biz", "report", "tech")
# custom 文字风格（本版澄清不上架、实现保留）；不并入 TEMPLATES，避免六模板烟测/资产循环误扫
CUSTOM_TEMPLATE = "custom"
ALLOWED_TEMPLATES = TEMPLATES + (CUSTOM_TEMPLATE,)

# Cover / TOC / ending are chrome — never consume layout_raw slots or scaffold as content.
# Do NOT include section/chapter here: agents may label real content that way; those pages
# would be silently dropped (scaffold_all does not auto-call render_chapter).
NON_CONTENT_PAGE_TYPES = frozenset(
    {
        "cover",
        "toc",
        "ending",
        "end",
        "closing",
        "summary",
        "封面",
        "目录",
        "结束页",
    }
)
_NON_CONTENT_PAGE_TYPES_L = frozenset(t.lower() for t in NON_CONTENT_PAGE_TYPES)


def is_non_content_page(page: dict | None) -> bool:
    if not isinstance(page, dict):
        return False
    # Summary/closing that already has body stays in the deck (F1).
    if summary_body_should_stay(page):
        return False
    pt = str(page.get("page_type") or "").strip().lower()
    return pt in _NON_CONTENT_PAGE_TYPES_L


def content_pages(outline: dict | list | None) -> list[dict]:
    """Pages that map 1:1 to layout_raw lines and scaffold indices.

    Cover / TOC belong to render_cover / render_toc, not outline.pages + layout_raw.
    Accepts top-level ``pages`` or legacy ``slides`` (same list SSOT).
    Coerces string pages / string sections so consumers don't AttributeError (F-43/H4).
    """
    if isinstance(outline, list):
        pages = outline
    elif isinstance(outline, dict):
        pages = get_outline_pages(outline)
    else:
        pages = []
    out: list[dict] = []
    for p in pages:
        if isinstance(p, str):
            t = p.strip()
            if not t:
                continue
            out.append({"title": t, "sections": [{"section_title": t, "desc": t}]})
            continue
        if not isinstance(p, dict) or is_non_content_page(p):
            continue
        page = dict(p)
        secs = page.get("sections")
        if isinstance(secs, list):
            norm = []
            for s in secs:
                if isinstance(s, str):
                    ss = s.strip()
                    if ss:
                        norm.append({"section_title": ss, "desc": ss})
                elif isinstance(s, dict):
                    norm.append(s)
            page["sections"] = norm
        elif secs is not None and not isinstance(secs, list):
            page["sections"] = []
        out.append(page)
    return out


def chapter_map(outline: dict | list | None) -> list[tuple[dict, list[int]]]:
    """Chapters as [(meta, [1-based content page indices])], a contiguous cover of 1..n.

    meta = {"no": k, "title": str, "lead": str}. Valid ``outline.chapters`` defs plus a
    valid int ``chapter`` tag on every content page → grouped consecutive runs (meta from
    chapters[tag-1]). Anything else (absent / malformed / any bad tag) → legacy 1:1
    fallback: one chapter per page, title/lead from the page itself — byte-compatible
    with pre-F-82 chrome output. Malformed input is validate_outline's ERROR; renderers
    degrade to legacy, never crash (F-82).
    """
    pages = content_pages(outline)
    defs = outline.get("chapters") if isinstance(outline, dict) else None
    tags: list[int | None] = [None] * len(pages)
    if isinstance(defs, list) and defs:
        tags = []
        for p in pages:
            v = p.get("chapter")
            ok = isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= len(defs)
            tags.append(v if ok else None)
    if tags and all(t is not None for t in tags):
        out: list[tuple[dict, list[int]]] = []
        run_tag = tags[0]
        idxs = [1]
        for i, t in enumerate(tags[1:], 2):
            if t == run_tag:
                idxs.append(i)
                continue
            out.append((_chapter_meta(defs[run_tag - 1], run_tag), idxs))
            run_tag = t
            idxs = [i]
        out.append((_chapter_meta(defs[run_tag - 1], run_tag), idxs))
        return out
    # Legacy 1:1 — one chapter per content page (pre-F-82 behavior)
    return [
        (
            {"no": i, "title": str(p.get("title") or ""), "lead": str(p.get("lead") or "")},
            [i],
        )
        for i, p in enumerate(pages, 1)
    ]


def _chapters_grouped(outline: dict | list | None) -> bool:
    """True iff chapter_map took the grouped path (valid chapters + all tags).

    Same predicate as chapter_map's grouping branch, exposed for gates that
    must not fire on the legacy 1:1 fallback (single-column TOC, non-cmint
    lit_toc chrome — both chapter-level features, kept off legacy decks for
    byte-stable output).
    """
    if not isinstance(outline, dict):
        return False
    defs = outline.get("chapters")
    if not isinstance(defs, list) or not defs:
        return False
    pages = content_pages(outline)
    return all(
        isinstance(p.get("chapter"), int)
        and not isinstance(p.get("chapter"), bool)
        and 1 <= p.get("chapter") <= len(defs)
        for p in pages
    ) and bool(pages)


def _chapter_meta(d: dict | str, no: int) -> dict:
    if isinstance(d, str):
        return {"no": no, "title": d.strip(), "lead": ""}
    return {
        "no": no,
        "title": str((d.get("title") if isinstance(d, dict) else "") or "").strip(),
        "lead": str((d.get("lead") if isinstance(d, dict) else "") or "").strip(),
    }


def _chapter_structure_errors(
    outline: dict | list | None,
    *,
    compact_chrome: bool = False,
) -> tuple[list[str], list[str]]:
    """F-82 chapter grouping gates, shared by validate_outline and validate_layout.

    ≥4 content pages: ``outline.chapters`` + per-page ``chapter`` tags are ERROR
    (missing chapters → engine legacy 1:1 = one lit_toc per page — forbidden).
    Chapter count 2–6 and 2–4 pages per chapter (first/last may be 1) are ERROR
    at ≥4 pages (were WARN). <4 content pages stay legacy-exempt.

    K02 ``compact_chrome``: 仅显式 no_interstitial / AIPPT_NO_INTERSTITIAL。
    缺 chapters 降为 WARN（插页已跳过）。页数档位不触发：计页含点亮，默认保留点亮。
    """
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(outline, dict):
        return errors, warnings
    pages = content_pages(outline)
    n_pages = len(pages)
    defs = outline.get("chapters")
    missing = defs is None or not isinstance(defs, list) or not defs
    miss_msg = (
        "content pages ≥4 but outline.chapters missing/empty — must write "
        "chapters[{title,lead?}] (2–6 chapters) and every content page "
        "chapter:1..N contiguous; otherwise engine falls back to legacy 1:1 "
        "(one lit_toc per content page). Forbidden."
    )
    if n_pages >= 4 and missing:
        if compact_chrome:
            warnings.append(
                miss_msg + " (显式 no_interstitial：WARN only, K02)"
            )
            return errors, warnings
        errors.append(miss_msg)
        return errors, warnings
    bad_shape = "outline.chapters present but empty/malformed — ignored (legacy 1:1 grouping)"
    if missing:
        if defs is not None:
            warnings.append(bad_shape)
        return errors, warnings
    clean: list[dict] = []
    for d in defs:
        if isinstance(d, str):
            clean.append({"title": d, "lead": ""})
        elif isinstance(d, dict):
            clean.append(d)
        else:
            if n_pages >= 4:
                errors.append(miss_msg)
            else:
                warnings.append(bad_shape)
            return errors, warnings
    for k, d in enumerate(clean, 1):
        if not str(d.get("title") or "").strip():
            errors.append(f"chapters[{k}].title empty — chapter divider / TOC needs a title")
    tags: list[int | None] = []
    for i, p in enumerate(pages, 1):
        v = p.get("chapter")
        if isinstance(v, bool) or not isinstance(v, int):
            errors.append(
                f"P{i}: page.chapter={v!r} must be int 1..{len(clean)} "
                f"(fill every page contiguously)"
            )
            tags.append(None)
        elif not 1 <= v <= len(clean):
            errors.append(f"P{i}: page.chapter={v!r} out of range (1..{len(clean)})")
            tags.append(None)
        else:
            tags.append(v)
    if any(t is None for t in tags):
        return errors, warnings
    runs: list[int] = []
    lengths: list[int] = []
    for t in tags:
        if runs and runs[-1] == t:
            lengths[-1] += 1
        else:
            runs.append(t)
            lengths.append(1)
    if runs != list(range(1, len(clean) + 1)):
        errors.append(
            f"page.chapter not contiguous 1..{len(clean)} in order "
            f"(runs={runs}; every chapter needs one non-empty run)"
        )
        return errors, warnings
    if n_pages >= 4:
        if not 2 <= len(clean) <= 6:
            errors.append(
                f"{len(clean)} chapters — decks with ≥4 content pages must use 2–6 chapters"
            )
        for k, ln in zip(runs, lengths):
            if 2 <= ln <= 4:
                continue
            if ln == 1 and k in (1, len(clean)):
                continue  # opening/closing chapter may be a single page (F-82)
            errors.append(
                f"chapter {k} covers {ln} pages — must be 2–4 per chapter "
                f"(first/last may be 1)"
            )
    return errors, warnings


if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def esc(text: str) -> str:
    # Delegate to the single-source text_fit.e so SVG/XML attribute interpolation
    # escapes quotes too (& < > " '). The old local xu.escape omitted quotes,
    # which left href="..." / font-family="..." attribute boundaries breakable
    # (0811 §8 N5 / F-60 O4). Kept as a thin alias to avoid touching ~60 call
    # sites (and to avoid corrupting the `desc(` substring a global rename hit).
    return e(text)


def read_text(path: Path) -> str:
    """Read text tolerating PowerShell UTF-8 BOM."""
    return path.read_text(encoding="utf-8-sig")


def repair_json_inner_quotes(text: str) -> str:
    """Fix ASCII \" used as Chinese quotation marks inside JSON string values.

    True curly quotes (U+201C/U+201D) are already JSON-safe. The failure mode is
    hand-written outline.json with unescaped U+0022 inside Chinese prose, e.g.
    ``"desc": "从"逻辑推理"到执行"`` — the inner ASCII quotes terminate the string.

    Heuristic: while inside a JSON string, a ``\"`` is a terminator only if the
    next non-space char is one of ``,]}:`` (or EOF); otherwise replace with
    paired curly ``“`` / ``”`` (alternating within that string).
    """
    out: list[str] = []
    i = 0
    n = len(text)
    in_string = False
    cn_open = False
    while i < n:
        ch = text[i]
        if in_string and ch == "\\" and i + 1 < n:
            out.append(ch)
            out.append(text[i + 1])
            i += 2
            continue
        if ch == '"':
            if not in_string:
                in_string = True
                cn_open = False
                out.append(ch)
                i += 1
                continue
            j = i + 1
            while j < n and text[j] in " \t\r\n":
                j += 1
            if j >= n or text[j] in ",]}:":
                in_string = False
                cn_open = False
                out.append(ch)
            else:
                if cn_open:
                    out.append("\u201d")
                    cn_open = False
                else:
                    out.append("\u201c")
                    cn_open = True
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def sanitize_prose_quotes(value: str) -> str:
    """Replace ASCII double quotes inside already-parsed prose with paired curly quotes."""
    if '"' not in value:
        return value
    out: list[str] = []
    cn_open = False
    for ch in value:
        if ch != '"':
            out.append(ch)
            continue
        if cn_open:
            out.append("\u201d")
            cn_open = False
        else:
            out.append("\u201c")
            cn_open = True
    return "".join(out)


def _sanitize_json_strings(obj):
    if isinstance(obj, str):
        return sanitize_prose_quotes(obj)
    if isinstance(obj, list):
        return [_sanitize_json_strings(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _sanitize_json_strings(v) for k, v in obj.items()}
    return obj


def read_json(path: Path, *, repair: bool = True):
    """Load JSON; optionally repair unescaped ASCII quotes in Chinese prose."""
    raw = read_text(path)
    try:
        return json.loads(raw)
    except json.JSONDecodeError as first_err:
        if not repair:
            raise
        fixed = repair_json_inner_quotes(raw)
        try:
            data = json.loads(fixed)
        except json.JSONDecodeError:
            raise first_err
        # Persist repair so later steps / agents see valid JSON
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"WARN: repaired unescaped quotes in {path}", file=sys.stderr)
        return data


def write_json(path: Path, data) -> None:
    """Write JSON with UTF-8; ASCII quotes inside strings are escaped by dumps."""
    if isinstance(data, dict):
        for p in data.get("pages") or []:
            if isinstance(p, dict):
                p.pop("_no_default_variant", None)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def normalize_template_id(raw: str | None, *, default: str = "biz") -> str:
    """Lowercase + basename whitelist for CLI/env/template.txt (F-45 / M7)."""
    s = str(raw or default).strip() or default
    if ".." in s.replace("\\", "/"):
        raise SystemExit(f"ERROR: invalid template id: {raw!r}")
    name = Path(s).name.lower().removesuffix(".json")
    if not re.fullmatch(r"[a-z0-9_-]+", name or ""):
        raise SystemExit(f"ERROR: invalid template id: {raw!r}")
    # 公众版三模板；旧六模板 id 映射到套用关系
    aliases = {
        "cmint": "biz",
        "cmit": "biz",
        "simple": "report",
        "cmext": "report",
        "beta": "tech",
        "pulse": "tech",
    }
    name = aliases.get(name, name)
    if name not in TEMPLATES and name != CUSTOM_TEMPLATE:
        raise SystemExit(
            f"ERROR: template must be one of {TEMPLATES}, got {raw!r}"
        )
    return name


def load_theme(template: str) -> dict:
    name = normalize_template_id(template)
    path = (THEMES_DIR / f"{name}.json").resolve()
    try:
        path.relative_to(THEMES_DIR.resolve())
    except ValueError as ex:
        raise SystemExit(f"ERROR: theme path escapes themes/: {template!r}") from ex
    if not path.is_file():
        raise SystemExit(f"ERROR: theme not found: {path}")
    return read_json(path)


def load_recipe_index() -> dict:
    return read_json(RECIPES_DIR / "index.json")


def load_recipe(recipe_id: str) -> dict:
    return read_json(RECIPES_DIR / f"{recipe_id}.json")


def mother_of_variant(variant: str) -> str:
    if "-" in variant:
        return variant.split("-", 1)[0]
    return variant


def recipe_for_variant(variant: str) -> tuple[dict, dict]:
    idx = load_recipe_index()
    mother = mother_of_variant(variant)
    rid = idx["mothers"].get(mother)
    if not rid:
        raise SystemExit(f"ERROR: unknown mother for variant {variant!r}")
    recipe = load_recipe(rid)
    flags = recipe.get("variants", {}).get(variant, {})
    return recipe, flags


def asset_href(project: Path, theme: dict, key: str) -> str | None:
    rel = (theme.get("assets") or {}).get(key)
    if not rel:
        return None
    # Prefer project-relative copy under assets/; fall back to skill root.
    candidates = [
        project / rel,
        SKILL_ROOT / rel,
        project / "assets" / Path(rel).name,
    ]
    for c in candidates:
        if not c.is_file():
            continue
        try:
            return Path("..", c.relative_to(project)).as_posix()
        except ValueError:
            # Skill-root only: stage into project so SVG never embeds absolute disk paths
            dst = project / rel
            try:
                dst.parent.mkdir(parents=True, exist_ok=True)
                if not dst.is_file() or dst.stat().st_size != c.stat().st_size:
                    import shutil

                    shutil.copy2(c, dst)
                return Path("..", Path(rel)).as_posix()
            except OSError as exc:
                print(f"WARN: could not stage asset {rel}: {exc}", file=sys.stderr)
                return None
    return None


def svg_open(role: str, font: str) -> str:
    return (
        f'<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
        f'viewBox="0 0 1280 720" width="1280" height="720" '
        f'data-pptx-page-role="{role}">\n'
    )


def bg_group(theme: dict, href: str | None) -> str:
    c = theme["colors"]
    parts = ['  <g id="bg">\n', f'    <rect width="1280" height="720" fill="{c["bg"]}"/>\n']
    if href:
        parts.append(
            f'    <image href="{esc(href)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice"/>\n'
        )
    parts.append("  </g>\n")
    return "".join(parts)


# ---------- spec_lock ----------

def write_spec_lock(project: Path, template: str) -> Path:
    theme = load_theme(template)
    c = theme["colors"]
    t = theme["type"]
    # 跨 OS：优先用户上传 PPTX 模板 theme 字体，否则按宿主 OS 回退栈（见 template_fonts）
    try:
        from template_fonts import resolve_project_font_family

        font, font_src = resolve_project_font_family(project, theme["font_family"])
        if font_src is not None:
            print(
                f"NOTE: typography.font_family from template {font_src.name}",
                file=sys.stderr,
            )
    except Exception as exc:
        font = theme["font_family"]
        print(f"WARN: template font resolve skipped ({exc})", file=sys.stderr)
    content = f"""# Execution Lock

## canvas
- viewBox: 0 0 1280 720
- format: PPT 16:9

## colors
- bg: {c.get("bg", "#FFFFFF")}
- primary: {c.get("primary", "#0070C0")}
- accent: {c.get("accent", c.get("primary", "#0070C0"))}
- secondary_accent: {c.get("secondary_accent", "#5B9BD5")}
- text: {c.get("text", "#333333")}
- text_secondary: {c.get("text_secondary", "#666666")}
- border: {c.get("border", "#CCCCCC")}
- red: {c.get("red", "#C00000")}

## typography
- font_family: {font}
- title_family: {font}
- body_family: {font}
- code_family: Consolas, "Courier New", monospace
- body: {t.get("body", 16)}
- title: {t.get("title", 32)}
- subtitle: {t.get("subtitle", 16)}
- annotation: 12
- cover_title: {t.get("cover_title", 44)}

## pptx_structure
- mode: flat

## template
- name: {template}
"""
    out = project / "spec_lock.md"
    out.write_text(content, encoding="utf-8")
    return out


# ---------- outline ----------

def _materialize_table_page(page: dict) -> None:
    """Ensure table pages expose cells both as table_data and pipe-desc sections."""
    raw = page.get("table_data") or page.get("table_rows")
    if not isinstance(raw, list) or not raw:
        # promote section.cells → table_data for scaffold
        built = []
        for s in page.get("sections") or []:
            cells = s.get("cells") or s.get("row")
            if isinstance(cells, (list, tuple)) and cells:
                built.append({"dim": s.get("section_title") or s.get("title") or "", "cells": list(cells)})
            elif "|" in (s.get("desc") or ""):
                parts = [p.strip() for p in s["desc"].split("|")]
                built.append({"dim": s.get("section_title") or "", "cells": parts})
        if built:
            page["table_data"] = built
            raw = built
        else:
            return
    secs = []
    for item in raw:
        if isinstance(item, dict):
            dim = str(item.get("dim") or item.get("section_title") or item.get("title") or "维度")
            cells = item.get("cells") or item.get("row") or item.get("values") or []
            if not cells and item.get("desc"):
                cells = [p.strip() for p in str(item["desc"]).split("|")]
            cells = [str(c) for c in cells]
        elif isinstance(item, (list, tuple)) and item:
            dim = str(item[0])
            cells = [str(c) for c in item[1:]]
        else:
            continue
        secs.append(
            {
                "section_title": dim[:28],
                "desc": " | ".join(cells) if cells else dim,
                "cells": cells,
            }
        )
    if secs:
        page["sections"] = secs
    # Do NOT invent table_headers here — missing headers must fail validate_layout
    # (auto 列1/列2/列3 would bypass the weak-engine guard and look as wrong as 方案A/B/C).


_MOTHER_DEFAULT_VARIANT = {
    "二栏页": "二栏页-1",
    "三栏页": "三栏页-1",
    "四栏页": "四栏页-1",
    "图表页": "图表页",
    "表格页": "表格页",
    "时序演进页": "时序演进页",
}

# Non-beta fusion defaults when bare mother is written.
# Must NOT default to photo-slot variants (配图/指标) — that forces F-32
# when the agent only meant "N-column cards" and hung count ≠ photo slots.
# Must also stay inside recipes/index.json ``non_beta_variants`` (no 三栏页-1).
_MOTHER_DEFAULT_NON_BETA = {
    "二栏页": "二栏页-陈述",
    "三栏页": "三栏页-强调",
    "四栏页": "四栏页-图标网格",
    "图表页": "图表页-全宽",
    "表格页": "表格页-洞察",
    "时序演进页": "时序演进页-标准",
}


def normalize_page_table(page: dict) -> int:
    """0921 表格字段别名归一（活单 ses_f3b9bb522 实证）：弱模型把真实表格写成
    ``table:{headers,rows}``（自然模式），门/渲染层只认 ``table_headers`` /
    ``table_data``——字段错位被当「缺数据」打回，5 页表格批修空耗 20-40min。
    机械搬运（原样照抄不改写）：
    - ``table.headers/columns`` → ``table_headers``；``table.rows/data`` → ``table_data``
    - ``sections[].heading`` → ``section_title``（读侧容错同口径，防标题丢渲染）
    - 表格页 ``lead/insight`` 空薄时照抄本页 subtitle 或最长 point（门要 ≥16 字
      总览；抄已有句，不编造）
    调用点=save 预检（_precheck_outline）与 patch 复检（patch_outline._finalize）。
    """
    if not isinstance(page, dict):
        return 0
    n = 0
    t = page.get("table")
    if isinstance(t, dict):
        h = t.get("headers") or t.get("header") or t.get("columns")
        if h and not (page.get("table_headers") or page.get("column_labels")):
            page["table_headers"] = [str(x) for x in h]
            n += 1
        r = t.get("rows") or t.get("data")
        if r and not (page.get("table_data") or page.get("table_rows")):
            page["table_data"] = r
            n += 1
    # 0923 G批(C)：稀疏表格源头修剪（ses 09-55-47 实证：宿主表格常带 4-6 个
    # 空数据格；渲染层空格守卫(v1.2.4)保不崩，此处再修剪保版面不浪费空行空列）。
    # 机械规则：全空行整行删；表头空且该列全部单元格空 → 删列（表头镜像同步）。
    # 只删「完全无内容」的行/列，非空格一律原样保留（照抄不改编）。
    rows = page.get("table_data")
    if isinstance(rows, list) and rows:

        def _cells(r):
            return list(r) if isinstance(r, (list, tuple)) else [r]

        def _blank(x):
            return not str(x if x is not None else "").strip()

        keep_rows = [r for r in rows if isinstance(r, str) or not all(_blank(c) for c in _cells(r))]
        if keep_rows and len(keep_rows) != len(rows):
            page["table_data"] = keep_rows
            rows = keep_rows
            n += 1
        grid = [_cells(r) for r in rows if isinstance(r, (list, tuple))]
        hdr = page.get("table_headers")
        if isinstance(hdr, list) and hdr and grid:
            width = max(len(cs) for cs in grid)
            drop_idx = [
                j
                for j in range(min(len(hdr), width))
                if _blank(hdr[j])
                and all(j >= len(cs) or _blank(cs[j]) for cs in grid)
            ]
            if drop_idx:
                page["table_headers"] = [h for j, h in enumerate(hdr) if j not in drop_idx]
                page["table_data"] = [
                    [c for j, c in enumerate(cs) if j not in drop_idx]
                    if isinstance(r, (list, tuple))
                    else r
                    for r, cs in zip(rows, (_cells(r) for r in rows))
                ]
                n += 1
    for s in page.get("sections") or []:
        if isinstance(s, dict) and not (s.get("section_title") or s.get("title")):
            hd = str(s.get("heading") or "").strip()
            if hd:
                s["section_title"] = hd
                n += 1
    if "表格" in str(page.get("variant") or ""):
        lead = str(page.get("lead") or "").strip()
        insight = str(page.get("insight") or page.get("quote") or "").strip()
        if len(lead) < 16 and len(insight) < 36:
            src = str(page.get("subtitle") or "").strip()
            if len(src) < 16:
                pts = [
                    str(p.get("text") if isinstance(p, dict) else p)
                    for s in (page.get("sections") or [])
                    if isinstance(s, dict)
                    for p in (s.get("points") or [])
                ]
                src = max(pts, key=len) if pts else ""
            if len(src) >= 16:
                page["lead"] = src
                n += 1
    return n


def _table_page_errors(variant: str, page: dict, page_label: str) -> list[str]:
    """Shared table-page contract checks for validate_layout."""
    errors: list[str] = []
    mother = mother_of_variant(variant)
    if mother == "图表页":
        metrics = page.get("metrics") or []
        chart = page.get("chart") if isinstance(page.get("chart"), dict) else {}
        has_chart = bool(chart.get("series") or chart.get("panels") or chart.get("groups"))
        try:
            from svg_charts import groups_from_chart

            has_chart = has_chart or bool(groups_from_chart(chart))
        except Exception:
            pass
        real_metrics = [
            m for m in metrics
            if isinstance(m, dict)
            and str(m.get("value") or "").strip() not in ("", "[缺]", "—", "-")
            and re.search(r"\d", str(m.get("value") or ""))
        ]
        # 有源图、没有 chart.series 时，这页按照片计，不算缺图。
        imgs = page.get("images") or []
        has_src_img = any(
            isinstance(x, str) and ("/" in x or x.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")))
            for x in imgs
        )
        if (
            variant in ("图表页-全宽", "图表页-双栏", "图表页")
            and not has_chart
            and len(real_metrics) < 2
            and not has_src_img
        ):
            errors.append(
                f"{page_label}: {variant!r} needs chart.series/panels, ≥2 numeric metrics, "
                f"or source images[] — do not invent chart values from prose."
            )
        # Dual column: each side needs its own series/groups, or enough page series to split,
        # or a source image — otherwise a column falls back to vector illust (not a real chart)
        if variant == "图表页-双栏":
            panels = list(chart.get("panels") or []) if isinstance(chart, dict) else []
            page_series = list(chart.get("series") or []) if isinstance(chart, dict) else []
            page_groups = list(chart.get("groups") or []) if isinstance(chart, dict) else []
            n_img = sum(
                1
                for x in imgs
                if isinstance(x, str)
                and ("/" in x or x.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")))
            )

            def _panel_ok(p) -> bool:
                if not isinstance(p, dict):
                    return False
                return bool(p.get("series") or p.get("groups") or p.get("img") or p.get("image"))

            left_ok = (_panel_ok(panels[0]) if len(panels) >= 1 else False) or bool(
                page_series or page_groups or n_img >= 1 or len(real_metrics) >= 1
            )
            right_ok = (
                (_panel_ok(panels[1]) if len(panels) >= 2 else False)
                or len(page_series) >= 4
                or len(page_groups) >= 2
                or n_img >= 2
                or (len(panels) >= 1 and _panel_ok(panels[0]) and n_img >= 1)
            )
            if not left_ok or not right_ok:
                errors.append(
                    f"{page_label}: 图表页-双栏 needs chart.panels[0] and panels[1] each with "
                    f"series/groups (or ≥4 page series / ≥2 groups to split, or 2 source images) — "
                    f"otherwise a column falls back to vector illust instead of a real chart."
                )
        return errors
    if mother != "表格页":
        return errors
    has = (
        page.get("table_data")
        or page.get("table_rows")
        or any("|" in (s.get("desc") or "") for s in (page.get("sections") or []))
        or any(s.get("cells") for s in (page.get("sections") or []))
    )
    if not has:
        errors.append(
            f"{page_label}: {variant!r} needs table_data or desc cells split by '|' "
            f"(otherwise SVG shows [缺] placeholders)."
        )
    headers = page.get("table_headers") or page.get("column_labels")
    if not headers:
        errors.append(
            f"{page_label}: {variant!r} needs table_headers (or column_labels) — "
            f"otherwise columns fall back to 方案A/B/C and look wrong for any real comparison."
        )
    elif isinstance(headers, list) and len(headers) >= 2:
        # Reject auto-placeholder headers (列1/列2…) — not explicitly authored names
        tail = [str(h).strip() for h in headers[1:]]
        if tail and all(re.fullmatch(r"列\d+", h) for h in tail):
            errors.append(
                f"{page_label}: {variant!r} table_headers look like auto placeholders {tail} — "
                f"use real column names from the source (products/options)."
            )
    rows = page.get("table_data") or page.get("table_rows") or []
    if isinstance(rows, list) and rows:
        missing = 0
        total = 0
        for row in rows:
            cells = row.get("cells") if isinstance(row, dict) else (row[1:] if isinstance(row, list) else [])
            if not isinstance(cells, list):
                continue
            for c in cells:
                total += 1
                if c is None or str(c).strip() in ("", "[缺]", "—", "-"):
                    missing += 1
        if total and missing / total >= 0.25:
            errors.append(
                f"{page_label}: {variant!r} table_data has many empty/[缺] cells "
                f"({missing}/{total}) — fill cells before scaffold."
            )
    # 表格页-洞察 / 对照表：必须有内容总览（lead/insight），单元格写清论点论据，避免空表
    if "热力" not in (variant or "") and "评估矩阵" not in (variant or ""):
        lead = str(page.get("lead") or "").strip()
        insight = str(page.get("insight") or page.get("quote") or "").strip()
        if len(lead) < 16 and len(insight) < 36:
            errors.append(
                f"{page_label}: {variant!r} needs 内容总览 — write lead≥16 or insight≥36 "
                f"（论点+路径说明），禁止只扔一张空表"
            )
        # Prefer argumentative cells (≥12 chars each on average when present)
        long_cells = 0
        cell_n = 0
        for row in rows if isinstance(rows, list) else []:
            cells = row.get("cells") if isinstance(row, dict) else (row[1:] if isinstance(row, list) else [])
            if not isinstance(cells, list):
                continue
            for c in cells:
                s = str(c or "").strip()
                if not s or s in ("[缺]", "—", "-"):
                    continue
                cell_n += 1
                if len(s) >= 12:
                    long_cells += 1
        if cell_n >= 4 and long_cells < max(2, cell_n // 2):
            errors.append(
                f"{page_label}: {variant!r} table cells too thin ({long_cells}/{cell_n} ≥12字) — "
                f"expand each cell with 论点/建设动作/验收结果，勿只写关键词"
            )
        # Optional 论据 points on sections help fill 总述 band
        fuel_pts = 0
        for sec in page.get("sections") or []:
            if not isinstance(sec, dict):
                continue
            fuel_pts += sum(1 for p in (sec.get("points") or []) if str(p).strip())
        if "洞察" in (variant or "") and fuel_pts == 0 and len(insight) < 48:
            errors.append(
                f"{page_label}: {variant!r} needs section points（论据）or a longer insight≥48字 "
                f"— 总述条要能讲清「为什么这样排阶段」"
            )
        # 论点|论据|验收 structure (形态硬门，保观感密度)
        if "洞察" in (variant or ""):
            hdrs = " ".join(str(h) for h in (headers if isinstance(headers, list) else []))
            blob_pts = []
            for sec in page.get("sections") or []:
                if isinstance(sec, dict):
                    blob_pts.extend(str(p) for p in (sec.get("points") or []))
            ev = page.get("evidence") if isinstance(page.get("evidence"), list) else []
            has_arg_shape = (
                any(k in hdrs for k in ("论点", "论据", "验收", "建设", "结果"))
                or any(("论点" in p or "论据" in p or "验收" in p) for p in blob_pts)
                or ("论点" in insight)
                or bool(ev)
            )
            if not has_arg_shape:
                errors.append(
                    f"{page_label}: {variant!r} needs 论点/论据形态 — "
                    f"table_headers 含「论点/论据/验收/建设/结果」，或 sections.points 写「论点：…/论据：…」，"
                    f"或 page.evidence[] / insight 含论点；禁止关键词空表"
                )
    if variant == "表格页-热力":
        # ≥2×2 parseable numeric cells; never invent 0–1 (F-25 / G11)
        heat_rows: list[list] = []
        src = page.get("table_data") or page.get("table_rows") or []
        for row in src if isinstance(src, list) else []:
            if isinstance(row, dict):
                cells = row.get("cells") or row.get("values") or row.get("row") or []
                heat_rows.append(list(cells) if isinstance(cells, list) else [])
            elif isinstance(row, (list, tuple)) and len(row) >= 2:
                heat_rows.append(list(row[1:]))
        if not heat_rows:
            for s in page.get("sections") or []:
                if not isinstance(s, dict):
                    continue
                cells = s.get("cells") or s.get("row")
                if isinstance(cells, (list, tuple)) and cells:
                    heat_rows.append(list(cells))
                elif "|" in (s.get("desc") or ""):
                    heat_rows.append([p.strip() for p in str(s["desc"]).split("|")])
        n_rows = len(heat_rows)
        n_cols = max((len(r) for r in heat_rows), default=0)

        def _heat_ok(c) -> bool:
            if c is None:
                return False
            s = str(c).strip()
            if not s or s in ("[缺]", "—", "-"):
                return False
            return bool(re.search(r"\d", s))

        num_count = sum(1 for r in heat_rows for c in r if _heat_ok(c))
        if n_rows < 2 or n_cols < 2 or num_count < 4:
            errors.append(
                f"{page_label}: 表格页-热力 needs ≥2×2 numeric cells in table_data "
                f"(got rows={n_rows}, min_cols={n_cols}, numeric≈{num_count}) — "
                f"do not invent heat values."
            )
    return errors


# ---------------------------------------------------------------------------
# Grounding (L1/L2): numbers from source; optional evidence quotes; no invention
# ---------------------------------------------------------------------------

_GROUND_NUM_RE = re.compile(
    r"(?<![A-Za-z_])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(%|％|亿|万)?"
)
_GROUND_ON_ENV = "AIPPT_GROUNDING"


def grounding_enabled() -> bool:
    # 默认关闭（弱引擎优先成片观感与耗时）；AIPPT_GROUNDING=1 显式开启
    if os.getenv(_GROUND_ON_ENV, "").strip().lower() in {"1", "true", "yes", "on"}:
        return True
    return False


def _norm_ground_num(whole: str, frac: str | None, suffix: str | None) -> str:
    w = whole.replace(",", "")
    token = f"{w}.{frac}" if frac else w
    suf = (suffix or "").replace("％", "%")
    return token + suf


def extract_grounding_numbers(text: str) -> set[str]:
    """Numeric tokens worth grounding (%, 亿/万, decimals, or ≥10)."""
    out: set[str] = set()
    for m in _GROUND_NUM_RE.finditer(str(text or "")):
        token = _norm_ground_num(m.group(1), m.group(2), m.group(3))
        suf = m.group(3) or ""
        try:
            base = float(token.rstrip("%亿万"))
        except ValueError:
            continue
        if not suf and "." not in token and base < 10:
            continue
        out.add(token)
        out.add(token.rstrip("%亿万"))
    return out


def load_grounding_corpus(project: Path | None) -> str:
    """Concatenate source-of-truth text for number/quote checks."""
    if project is None:
        return ""
    chunks: list[str] = []
    for name in ("source.txt", "input.txt", "search_results.txt", "excerpts.json"):
        p = project / name
        if p.is_file():
            try:
                chunks.append(p.read_text(encoding="utf-8-sig"))
            except OSError:
                pass
    tj = project / "tables.json"
    if tj.is_file():
        try:
            chunks.append(tj.read_text(encoding="utf-8-sig"))
        except OSError:
            pass
    return "\n".join(chunks)


def _walk_numeric_claim_blobs(page: dict) -> list[tuple[str, str]]:
    """Return (where, text) blobs that must not invent numbers."""
    out: list[tuple[str, str]] = []
    metrics = page.get("metrics") or []
    if isinstance(metrics, list):
        for i, m in enumerate(metrics):
            if isinstance(m, dict):
                out.append((f"metrics[{i}]", json.dumps(m, ensure_ascii=False)))
            else:
                out.append((f"metrics[{i}]", str(m)))
    chart = page.get("chart") if isinstance(page.get("chart"), dict) else {}
    if chart:
        out.append(("chart", json.dumps(chart, ensure_ascii=False)))
    for key in ("table_data", "table_rows"):
        rows = page.get(key)
        if isinstance(rows, list) and rows:
            out.append((key, json.dumps(rows, ensure_ascii=False)))
    for j, sec in enumerate(page.get("sections") or [], 1):
        if not isinstance(sec, dict):
            continue
        cells = sec.get("cells") or sec.get("row")
        if cells:
            out.append((f"S{j}.cells", json.dumps(cells, ensure_ascii=False)))
    return out


def _number_in_allowed(token: str, allowed: set[str]) -> bool:
    bare = token.rstrip("%亿万")
    if token in allowed or bare in allowed:
        return True
    for a in allowed:
        if bare == a.rstrip("%亿万"):
            return True
    return False


def grounding_number_errors(
    page: dict,
    page_label: str,
    *,
    corpus: str,
    variant: str | None = None,
) -> list[str]:
    """ERROR invented numbers on chart/table/metrics when a source corpus exists."""
    if not grounding_enabled():
        return []
    corpus = str(corpus or "")
    if len(corpus.strip()) < 40:
        return []
    allowed = extract_grounding_numbers(corpus)
    if not allowed:
        return []
    blobs = _walk_numeric_claim_blobs(page)
    if not blobs:
        return []
    bad: list[str] = []
    for where, blob in blobs:
        for token in sorted(extract_grounding_numbers(blob)):
            if _number_in_allowed(token, allowed):
                continue
            bad.append(f"{where}:{token}")
    if not bad:
        return []
    shown = ", ".join(bad[:6])
    more = f" (+{len(bad) - 6})" if len(bad) > 6 else ""
    _ = variant  # reserved for future mother-scoped messages
    return [
        f"{page_label}: 数字不在源文/tables.json 里 — {shown}{more}. "
        f"只准用 source_map 点名 L 行/tables.json 已有数字；缺数就换掉图表/表格变体，"
        f"禁止现编、禁止回读 source.txt (AIPPT_GROUNDING=1 才启用本检查)."
    ]


def grounding_evidence_errors(
    page: dict,
    page_label: str,
    *,
    corpus: str,
    variant: str | None = None,
) -> list[str]:
    """L2: validate evidence[] quotes; require overlap on table/chart when corpus exists."""
    if not grounding_enabled():
        return []
    errors: list[str] = []
    corpus_compact = re.sub(r"\s+", "", str(corpus or ""))
    ev = page.get("evidence")
    if isinstance(ev, list) and ev:
        for i, item in enumerate(ev):
            if isinstance(item, str):
                quote = item.strip()
            elif isinstance(item, dict):
                quote = str(
                    item.get("quote") or item.get("text") or item.get("excerpt") or ""
                ).strip()
            else:
                quote = ""
            if len(quote) < 8:
                errors.append(f"{page_label}: evidence[{i}] quote too short (<8)")
                continue
            q = re.sub(r"\s+", "", quote)
            if corpus_compact and len(corpus_compact) >= 40:
                hit = q in corpus_compact or any(
                    q[j : j + 12] in corpus_compact for j in range(0, max(1, len(q) - 11))
                )
                if not hit:
                    errors.append(
                        f"{page_label}: evidence[{i}] quote not found in source corpus — "
                        f"paste 原文摘录, do not invent citations"
                    )
    v = variant or ""
    mother = mother_of_variant(v) if v else ""
    if mother in ("表格页", "图表页") and len(corpus_compact) >= 200:
        insight = str(page.get("insight") or page.get("quote") or page.get("lead") or "").strip()
        signals: list[str] = []
        if isinstance(ev, list) and ev:
            signals.append("evidence")
        if page.get("quote"):
            signals.append("quote")
        pc = re.sub(r"\s+", "", insight)
        if len(pc) >= 12 and any(pc[j : j + 12] in corpus_compact for j in range(0, max(1, len(pc) - 11))):
            signals.append("overview_overlap")
        for sec in page.get("sections") or []:
            if not isinstance(sec, dict):
                continue
            for p in sec.get("points") or []:
                ppc = re.sub(r"\s+", "", str(p))
                if len(ppc) >= 12 and any(
                    ppc[j : j + 12] in corpus_compact for j in range(0, max(1, len(ppc) - 11))
                ):
                    signals.append("points_overlap")
                    break
            if "points_overlap" in signals:
                break
        if not signals:
            errors.append(
                f"{page_label}: {v or mother} lacks grounding signal — add evidence[].quote "
                f"from 原文, or make lead/insight/points share ≥12字连续原文片段"
            )
    return errors


def page_grounding_errors(
    page: dict,
    page_label: str,
    *,
    corpus: str,
    variant: str | None = None,
) -> list[str]:
    errs = grounding_number_errors(page, page_label, corpus=corpus, variant=variant)
    errs.extend(grounding_evidence_errors(page, page_label, corpus=corpus, variant=variant))
    return errs


def validate_grounding(project: Path) -> int:
    """Standalone grounding gate (numbers + evidence)."""
    outline_path = project / "outline.json"
    if not outline_path.is_file():
        print("ERROR: missing outline.json", file=sys.stderr)
        return 1
    data = read_json(outline_path)
    corpus = load_grounding_corpus(project)
    layout_path = project / "layout_raw.txt"
    layout_lines: list[str] = []
    if layout_path.is_file():
        layout_lines = [
            ln.strip()
            for ln in layout_path.read_text(encoding="utf-8-sig").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
    errors: list[str] = []
    warnings: list[str] = []
    if len(corpus.strip()) < 80:
        warnings.append("no source.txt/tables.json corpus — grounding number checks skipped")
    content = content_pages(data)
    for i, page in enumerate(content, 1):
        variant = layout_lines[i - 1] if i - 1 < len(layout_lines) else str(
            page.get("variant") or page.get("layout") or ""
        )
        errors.extend(
            page_grounding_errors(page, f"P{i}", corpus=corpus, variant=variant or None)
        )
    for w in warnings:
        print(f"WARN: {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    print(f"OK: grounding {len(content)} content pages")
    return 0


def expand_variant(variant: str, template: str | None = None) -> str:
    """Map bare mother names to a concrete renderable variant for this template."""
    if variant not in _MOTHER_DEFAULT_VARIANT and variant not in _MOTHER_DEFAULT_NON_BETA:
        return variant
    if template and template != "beta":
        return _MOTHER_DEFAULT_NON_BETA.get(variant, _MOTHER_DEFAULT_VARIANT.get(variant, variant))
    return _MOTHER_DEFAULT_VARIANT.get(variant, variant)


def _is_icon_token_name(value: str) -> bool:
    """Bare icon name (network) vs file path (../images/a.png). Aligned with beta_layouts."""
    s = (value or "").strip()
    if not s or s.lower() in ("null", "none", "n/a", "-", "—", "na"):
        return False  # placeholder handled separately
    if "/" in s or "\\" in s:
        return False
    low = s.lower()
    if any(low.endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp")):
        return False
    return True  # bare token → icon, not raster path


def _promote_icon_img_fields(page: dict) -> None:
    """Move mistaken ``img: "network"`` → ``image``; strip icon tokens from images[]."""
    placeholders = {"", "null", "none", "n/a", "-", "—", "na"}
    for key in ("images", "fallback_images"):
        arr = page.get(key)
        if not isinstance(arr, list):
            continue
        cleaned = []
        for item in arr:
            if item is None:
                continue
            if isinstance(item, dict):
                # Agent hang shape — keep object; basename check below
                bn = _image_ref_basename(item)
                if not bn:
                    continue
                if _is_icon_token_name(bn):
                    continue
                cleaned.append(item)
                continue
            raw = str(item).strip()
            if not raw or raw.lower() in placeholders:
                continue
            if _is_icon_token_name(raw):
                continue  # drop icon tokens from path lists
            cleaned.append(item)
        page[key] = cleaned
    for s in page.get("sections") or []:
        if not isinstance(s, dict):
            continue
        img = s.get("img")
        if img is None:
            continue
        if isinstance(img, dict):
            bn = _image_ref_basename(img)
            if not bn or _is_icon_token_name(bn):
                if bn and _is_icon_token_name(bn) and not s.get("image") and not s.get("icon"):
                    s["image"] = bn
                s["img"] = None
            continue
        raw = str(img).strip()
        if not raw or raw.lower() in placeholders:
            s["img"] = None
            continue
        if _is_icon_token_name(raw):
            if not s.get("image") and not s.get("icon"):
                s["image"] = raw
            s["img"] = None


# --- F-24 aggressive autofix (dense / layered / structured only — never flatten) ---

_AUTOFIX_VISUAL_VARIANTS = (
    "配图",
    "左文右图",
    "左图右文",
    "架构",
    "片感",
    "图表",
    "飞轮",
    "流程",
    "强调",
    "行动清单",
)
# F-28/F-29 layered card stack — all card mothers; exclude chart/table/arch specials.
_AUTOFIX_IMG_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


def _variant_wants_layered_card(variant: str | None) -> bool:
    """True when scaffold uses F-28/F-29 layered-card chrome (every card input)."""
    v = str(variant or "")
    if not v:
        return False
    # Special structures — not the card-stack family
    if any(k in v for k in ("图表", "表格", "架构", "热力", "评估矩阵", "指标对")):
        return False
    # All 二/三/四栏 + 时序 card variants (incl. 竖向/甘特/宜忌/前后对比/SWOT/…)
    if v.startswith(("二栏页", "三栏页", "四栏页", "时序演进页")):
        return True
    return False


def density_profile() -> str:
    """F-31: default ``baseline``（大纲轻约束）；``dense`` = 旧卡族地板，需 ``AIPPT_DENSITY_PROFILE=dense``.

    Override: ``AIPPT_DENSITY_PROFILE=baseline|dense``.
    """
    p = (os.environ.get("AIPPT_DENSITY_PROFILE") or "baseline").strip().lower()
    if p in ("baseline", "base", "legacy", "f30"):
        return "baseline"
    return "dense"


def autofix_enabled() -> bool:
    return os.getenv("AIPPT_NO_AUTOFIX", "").strip().lower() not in {
        "1",
        "true",
        "yes",
    }


def _heading_pain_good(text: str) -> tuple[bool, bool]:
    t = str(text or "").strip()
    pain = any(k in t for k in ("痛点", "问题", "忌", "Don't", "不要", "禁止", "风险"))
    good = any(k in t for k in ("宜做", "宜 ", "期望", "建议", "应该", "Do", "诉求"))
    if t in ("宜", "宜做", "Do", "Do's", "应做"):
        good = True
        pain = False
    if t in ("忌", "忌做", "Don't", "勿"):
        pain = True
        good = False
    return pain, good


def dodont_headings_swapped(left: str, right: str) -> bool:
    """True when left reads 痛点/忌 and right reads 期望/宜 (F-23 / F-24)."""
    left_pain, left_good = _heading_pain_good(left)
    right_pain, right_good = _heading_pain_good(right)
    return bool(left_pain and not left_good and right_good and not right_pain)


def _page_wants_dodont(page: dict, variant: str | None = None) -> bool:
    v = variant or str(page.get("variant") or page.get("layout") or "")
    if "宜忌" in v:
        return True
    title = str(page.get("title") or "")
    return any(k in title for k in ("宜忌", "宜与忌", "Do's", "Don't", "宜与忌"))


def _swap_page_sections01(page: dict) -> bool:
    secs = page.get("sections")
    if not isinstance(secs, list) or len(secs) < 2:
        return False
    secs[0], secs[1] = secs[1], secs[0]
    return True


def _split_desc_fuel(desc: str, *, max_n: int = 4) -> list[str]:
    """Split long desc into list fuel — additive density, never invents facts."""
    s = str(desc or "").strip()
    if len(s) < 16:
        return []
    parts = re.split(r"[；;。\n]+", s)
    out: list[str] = []
    for p in parts:
        t = p.strip(" ·・、，,")
        if len(t) >= 8:
            out.append(t[:80])
        if len(out) >= max_n:
            break
    return out if len(out) >= 2 else []


def _image_ref_basename(value) -> str | None:
    """Basename of an outline image ref; None for empty / URL / data URI.

    Accepts plain strings or ``{file|src|name|path|href}`` objects (agent hang shape).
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
    s = str(value).strip().replace("\\", "/")
    if not s or s.lower().startswith(("data:", "http://", "https://")):
        return None
    name = Path(s).name.strip()
    return name or None


def page_hung_image_names(page: dict) -> set[str]:
    """Basenames referenced by page ``img`` / ``images`` / ``fallback_images`` / ``section.img``.

    Uses Path.name equality — never substring match on ``json.dumps(page)``
    (avoids ``img.png`` ⊆ ``otherimg.png``, ``1.png`` ⊆ ``11.png``).
    """
    names: set[str] = set()
    if not isinstance(page, dict):
        return names
    for cand in (
        [page.get("img")]
        + list(page.get("images") or [])
        + list(page.get("fallback_images") or [])
    ):
        bn = _image_ref_basename(cand)
        if bn:
            names.add(bn)
    for sec in page.get("sections") or []:
        if not isinstance(sec, dict):
            continue
        for cand in (
            [sec.get("img")]
            + list(sec.get("images") or [])
            + list(sec.get("fallback_images") or [])
        ):
            bn = _image_ref_basename(cand)
            if bn:
                names.add(bn)
    return names


def _page_blob_has_image_names(page: dict, names: list[str]) -> bool:
    """True if page mounts any of ``names`` by Path basename (autofix + gates)."""
    if not names:
        return False
    hung = page_hung_image_names(page)
    return any(n in hung for n in names)


def _page_has_any_mount(page: dict) -> bool:
    if page.get("images"):
        return True
    for s in page.get("sections") or []:
        if not isinstance(s, dict):
            continue
        if str(s.get("img") or s.get("image") or "").strip():
            # icon tokens are not mounts
            raw = str(s.get("img") or s.get("image") or "").strip()
            if "." in Path(raw).name:
                return True
    return False


def _disk_images(project: Path) -> list[str]:
    img_dir = project / "images"
    if not img_dir.is_dir():
        return []
    names = []
    for f in sorted(img_dir.iterdir()):
        if not f.is_file() or f.name.startswith("~$"):
            continue
        if f.suffix.lower() in _AUTOFIX_IMG_EXTS:
            names.append(f.name)
    return names


def _load_img_desc_map(project: Path | None) -> dict[str, str] | None:
    """``img_desc.json`` name → caption string.

    None when the file is absent/unreadable (VL never ran — legacy fuel path);
    dict (possibly missing entries) when VL ran — a missing entry is a VL
    failure and, per「无图意不硬塞」, must NOT be force-mounted.
    """
    if project is None:
        return None
    f = project / "img_desc.json"
    if not f.is_file():
        return None
    try:
        raw = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    out: dict[str, str] = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            d = v.get("desc") if isinstance(v, dict) else v
            if isinstance(d, str) and d.strip():
                out[str(k)] = d.strip()
    return out


def _load_img_desc_source_map(project: Path | None) -> dict[str, str]:
    """``img_desc.json`` name → ``desc_source`` (``filename`` | ``vl`` | \"\")."""
    if project is None:
        return {}
    f = project / "img_desc.json"
    if not f.is_file():
        return {}
    try:
        raw = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    out: dict[str, str] = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(v, dict):
                src = str(v.get("desc_source") or "").strip().lower()
                if src:
                    out[str(k)] = src
    return out


def _text_keywords(text: str) -> set[str]:
    """CJK bigrams + ≥3-char ASCII tokens (light, stopword-free set overlap)."""
    s = str(text or "")
    words = set(re.findall(r"[A-Za-z][A-Za-z0-9_+-]{2,}", s))
    cjk = "".join(re.findall(r"[一-鿿]", s))
    for i in range(len(cjk) - 1):
        words.add(cjk[i : i + 2])
    return words


_DESC_GATE_STOP = {
    "数据", "模式", "展示", "包含", "界面", "页面", "支持", "可以", "通过",
    "进行", "情况", "相关", "信息", "系统", "平台", "管理", "一个", "以及",
}


def _img_desc_matches_page(
    desc_map: dict[str, str],
    img_name: str,
    page: dict,
    *,
    min_hits: int = 2,
    no_desc_ok: bool = True,
    desc_source: str | None = None,
) -> bool:
    """F-93 gate: image caption must share keywords with the page text.

    Strong blob only (title / insight / section_titles / points — not descs:
    long descs collect incidental bigrams like 数据/模式 that passed a
    database-schema screenshot onto an unrelated page). Stop-bigrams are
    dropped; ``min_hits=2`` so a lone generic hit doesn't pass either.
    OPT-VL-01: ``desc_source=filename`` raises to ``min_hits=3`` to avoid
    document-title tokens false-matching every page.
    ``no_desc_ok``: VL failure (desc missing while img_desc.json exists) →
    False — 无图意不硬塞.
    """
    desc = desc_map.get(str(img_name))
    if not desc:
        return no_desc_ok
    need = 3 if (desc_source or "").strip().lower() == "filename" else min_hits
    blob = [
        str(page.get("title") or ""),
        str(page.get("insight") or ""),
    ]
    for s in page.get("sections") or []:
        if isinstance(s, dict):
            blob.append(str(s.get("section_title") or ""))
            blob.extend(str(x) for x in (s.get("points") or []))
    dk = _text_keywords(desc) - _DESC_GATE_STOP
    pk = _text_keywords(" ".join(blob)) - _DESC_GATE_STOP
    return len(dk & pk) >= need


def _img_mount_audit(project: Path, data: dict) -> list[str]:
    """F-96: advisory WARNs for hand-mounted images whose VL desc shares no
    keyword with the page.

    The F-93 gate only covers images autofix ADDS; agent hand-mounts bypass
    it. Same keyword machinery, softer bar (``min_hits=1`` — flag only
    zero-topical-connection gross mismatches, never borderline mounts);
    WARN only, validate rc unaffected.
    """
    out: list[str] = []
    desc_map = _load_img_desc_map(project)
    if not desc_map:
        return out
    src_map = _load_img_desc_source_map(project)
    for i, p in enumerate(get_outline_pages(data), 1):
        if not isinstance(p, dict) or is_non_content_page(p):
            continue
        for name in sorted(page_hung_image_names(p)):
            if name not in desc_map:
                continue  # VL failure — nothing to judge
            # filename-source already stricter (min_hits=3); audit still uses 1 for VL
            hits = 3 if src_map.get(name) == "filename" else 1
            if not _img_desc_matches_page(
                desc_map,
                name,
                p,
                no_desc_ok=False,
                min_hits=hits,
                desc_source=src_map.get(name),
            ):
                out.append(
                    f"P{i}: mounted {name} desc shares no keyword with page "
                    f"「{str(p.get('title') or '')[:12]}」— verify this mount (F-96 audit)"
                )
    return out


def _heal_href_extension(svg_dir: Path, href: str) -> str | None:
    """F-94: same-stem sibling with a different image extension, or None.

    Only unambiguous stems (exactly one candidate) heal — a.png + a.jpg both
    on disk is agent's choice, not ours.
    """
    norm = str(href).replace("\\", "/")
    name = norm.rsplit("/", 1)[-1]
    if "." not in name:
        return None
    ref_dir = (svg_dir / norm).resolve().parent
    if not ref_dir.is_dir():
        return None
    stem = name.rsplit(".", 1)[0]
    cands = [
        f.name
        for f in ref_dir.iterdir()
        if f.is_file()
        and f.name.rsplit(".", 1)[0] == stem
        and f.name != name
        and f.suffix.lower() in _AUTOFIX_IMG_EXTS
    ]
    if len(cands) != 1:
        return None
    head = norm.rsplit("/", 1)[0]
    return (head + "/" if head else "") + cands[0]


def _heal_page_image_exts(page: dict, stem_map: dict[str, str]) -> None:
    """F-94: rewrite outline refs whose basename is absent but same-stem exists.

    ``images/`` dirs commonly mix .png/.jpg; agents guess extensions and
    convert would silently strip the mount. Heal the ref instead of losing
    the image.
    """

    def fix(value):
        s = str(value or "").strip()
        if not s or s.lower().startswith(("data:", "http://", "https://")):
            return value
        norm = s.replace("\\", "/")
        name = norm.rsplit("/", 1)[-1]
        if "." not in name:
            return value
        stem = name.rsplit(".", 1)[0]
        fixed = stem_map.get(stem)
        if not fixed or fixed == name:
            return value
        print(
            f"WARN: image ref ext healed: {name} → {fixed} (file on disk)",
            file=sys.stderr,
        )
        head = norm.rsplit("/", 1)[0]
        return (head + "/" if head else "") + fixed

    for key in ("img",):
        v = page.get(key)
        if isinstance(v, str) and v.strip():
            page[key] = fix(v)
    for key in ("images", "fallback_images"):
        arr = page.get(key)
        if isinstance(arr, list):
            page[key] = [fix(x) if isinstance(x, str) else x for x in arr]
    for s in page.get("sections") or []:
        if isinstance(s, dict):
            v = s.get("img")
            if isinstance(v, str) and v.strip():
                s["img"] = fix(v)


def _build_disk_stem_map(project: Path) -> dict[str, str]:
    """stem → disk filename for unambiguous same-stem extension healing."""
    stem_map: dict[str, str] = {}
    dup: set[str] = set()
    for n in _disk_images(project):
        st = n.rsplit(".", 1)[0]
        if st in stem_map:
            dup.add(st)
        stem_map[st] = n
    for st in dup:
        stem_map.pop(st, None)
    return stem_map


def _mount_min_pages(n_imgs: int, n_content: int) -> int:
    if n_imgs <= 0:
        return 0
    min_pages = 1
    if n_imgs >= 4 and n_content >= 6:
        min_pages = 2
    if n_imgs >= 8 and n_content >= 8:
        min_pages = 3
    return min_pages


def _canonical_variant_for_hung(
    hung: int,
    current: str,
    allowed: set[str] | None = None,
    *,
    nsec: int = 0,
) -> str | None:
    """Pick a concrete variant whose photo slots == hung (F-32 mechanical).

    Does not invent body copy — only renames ``page.variant`` to an allowlisted
    face that already matches the hung count (same rule validate ERROR prints).

    Never prefer a 0-slot face when hung>0 (that used to rewrite 主图配图→强调
    so hung rasters never paint). hung=1 + ≥3 sections → 主图配图 (3 text + 1 photo).
    """
    if hung < 0:
        return None
    allowed = allowed if allowed is not None else set()
    mother = mother_of_variant(current) if current else ""
    by_n: dict[int, list[str]] = {
        0: [
            f"{mother}-强调" if mother else "",
            f"{mother}-步骤" if mother else "",
            f"{mother}-陈述" if mother else "",
            f"{mother}-1" if mother else "",
            "二栏页-陈述",
            "二栏页-强调",
            "三栏页-强调",
            "三栏页-步骤",
            "三栏页-风险色",
            "三栏页-漏斗",
            "三栏页-行动清单",
            "三栏页-1",
            "四栏页-图标网格",
            "二栏页-1",
        ],
        1: [
            "二栏页-左文右图",
            "二栏页-架构",
            "三栏页-主图配图",
        ],
        2: [
            "二栏页-配图",
            "二栏页-片感",
            "二栏页-宜忌",
            "二栏页-对比",
            "二栏页-前后对比",
            "二栏页-双竖屏",
            "二栏页-1",
        ],
        3: ["三栏页-配图", "三栏页-流程", "三栏页-指标", "三栏页-2"],
        4: ["四栏页-1", "四栏页-图标网格"],
        6: ["四栏页-左图右文"],
    }
    # hung=1: pick face by section count (主图配图 needs 3 text cards)
    if hung == 1 and nsec >= 3:
        by_n[1] = [
            "三栏页-主图配图",
            "二栏页-左文右图",
            "二栏页-架构",
        ]
    elif hung == 1 and nsec == 2:
        by_n[1] = [
            "二栏页-左文右图",
            "二栏页-架构",
        ]
    elif hung == 1:
        by_n[1] = [
            "二栏页-架构",
            "二栏页-左文右图",
        ]
    # hung=2 + ≥3 sections: no 2-slot×3-section face — do not fall back to 强调
    if hung == 2 and nsec >= 3:
        by_n[2] = [
            "二栏页-配图",
            "二栏页-片感",
            "二栏页-宜忌",
            "二栏页-对比",
            "二栏页-前后对比",
        ]
    cands = [c for c in by_n.get(hung, []) if c]
    if mother and not (nsec >= 3 and hung == 1):
        cands = [c for c in cands if c.startswith(mother)] + [
            c for c in cands if not c.startswith(mother)
        ]
    elif mother and nsec >= 3 and hung == 1:
        cands = [c for c in cands if c.startswith("三栏") or c.startswith(mother)] + [
            c for c in cands if not (c.startswith("三栏") or c.startswith(mother))
        ]
    for cand in cands:
        if allowed and cand not in allowed:
            continue
        slots = _PHOTO_SLOT_VARIANTS.get(cand)
        if slots is None:
            slots = _photo_slot_count(cand, page=None)
        if hung == 0:
            if cand in ("二栏页-对比", "二栏页-前后对比"):
                continue
            if slots == 0:
                return cand
        elif slots == hung:
            return cand
    return None


def _autofix_f32_slot_variants(
    pages: list,
    notes: list[str],
    *,
    layout_lines: list[str] | None = None,
    template: str | None = None,
) -> None:
    """When slots≠hung, rewrite variant to an allowlisted N-slot face (no body invent)."""
    try:
        from variant_util import load_allowed_variants

        allowed = load_allowed_variants()
    except Exception:
        allowed = set()
    # Restrict to template recipe allowlist — beta-only faces (三栏页-1) fail simple validate
    try:
        idx = load_recipe_index()
        if template == "beta":
            recipe_ok = set(idx.get("beta_variants") or [])
        elif template:
            recipe_ok = set(idx.get("non_beta_variants") or [])
        else:
            recipe_ok = set(idx.get("beta_variants") or []) | set(
                idx.get("non_beta_variants") or []
            )
        if recipe_ok:
            allowed = (allowed & recipe_ok) if allowed else recipe_ok
    except Exception:
        pass
    c_i = -1
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        c_i += 1
        raw = ""
        if layout_lines is not None and c_i < len(layout_lines):
            raw = str(layout_lines[c_i] or "").strip()
        if not raw:
            raw = str(
                page.get("variant") or page.get("layout") or page.get("page_motif") or ""
            ).strip()
        if not raw:
            continue
        expanded = expand_variant(raw, template)
        hung = len(page_hung_image_names(page))
        slots = _photo_slot_count(expanded, page=page)
        nsec = len(
            [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
        )
        # Drop beta-only leftovers on non-beta templates (e.g. 三栏页-1 on simple)
        if allowed and expanded and expanded not in allowed:
            alt = _canonical_variant_for_hung(hung, expanded, allowed, nsec=nsec)
            if alt and alt in allowed:
                page["variant"] = alt
                if layout_lines is not None and c_i < len(layout_lines):
                    layout_lines[c_i] = alt
                notes.append(
                    f"P{i + 1}: autofix recipe {expanded!r}→{alt!r} (template={template!r})"
                )
                raw = alt
                expanded = alt
                slots = _photo_slot_count(expanded, page=page)
        # Always materialize bare mother names to a concrete allowlisted face
        if raw in _MOTHER_DEFAULT_VARIANT or raw in _MOTHER_DEFAULT_NON_BETA:
            concrete = expand_variant(raw, template)
            if concrete != raw:
                # If mother default photo-slots mismatch hung, pick F-32 face instead
                # (including 0-slot default + hung>0 — must rematch so rasters paint)
                if _photo_slot_count(concrete, page=page) != hung:
                    alt = _canonical_variant_for_hung(
                        hung, concrete, allowed, nsec=nsec
                    )
                    if alt:
                        concrete = alt
                page["variant"] = concrete
                if layout_lines is not None and c_i < len(layout_lines):
                    layout_lines[c_i] = concrete
                notes.append(
                    f"P{i + 1}: autofix mother {raw!r}→{concrete!r} (hung={hung})"
                )
                raw = concrete
                expanded = concrete
                slots = _photo_slot_count(expanded, page=page)
        if slots == hung:
            continue
        # 0-slot + hung>0 must rematch (never leave 强调 with unused rasters)
        target = _canonical_variant_for_hung(hung, expanded or raw, allowed, nsec=nsec)
        if not target or target in {raw, expanded}:
            continue
        page["variant"] = target
        if layout_lines is not None and c_i < len(layout_lines):
            layout_lines[c_i] = target
        notes.append(
            f"P{i + 1}: autofix slots {raw!r}→{target!r} (hung={hung}, was_slots={slots})"
        )


def _rotation_candidates_for_hung(hung: int, nsec: int) -> list[str]:
    """Ordered alt faces for consecutive-identical diversify (slots must == hung)."""
    if hung <= 0:
        pool = [
            "三栏页-强调",
            "三栏页-步骤",
            "三栏页-风险色",
            "三栏页-漏斗",
            "三栏页-行动清单",
            "二栏页-强调",
            "二栏页-陈述",
            "二栏页-论点",
            "四栏页-图标网格",
            "三栏页-1",
            "二栏页-1",
        ]
        if nsec >= 4:
            pool = ["四栏页-图标网格", "四栏页-1"] + pool
        elif nsec >= 3:
            pool = [c for c in pool if c.startswith("三栏") or "图标" in c] + [
                c for c in pool if not (c.startswith("三栏") or "图标" in c)
            ]
        elif nsec <= 2:
            pool = [c for c in pool if c.startswith("二栏")] + [
                c for c in pool if not c.startswith("二栏")
            ]
        return pool
    if hung == 1:
        if nsec >= 3:
            return [
                "三栏页-主图配图",
                "二栏页-左文右图",
                "二栏页-架构",
            ]
        if nsec == 2:
            return [
                "二栏页-左文右图",
                "二栏页-架构",
            ]
        return [
            "二栏页-架构",
            "二栏页-左文右图",
        ]
    if hung == 2:
        return [
            "二栏页-配图",
            "二栏页-片感",
            "二栏页-宜忌",
            "二栏页-对比",
            "二栏页-前后对比",
            "二栏页-双竖屏",
        ]
    if hung == 3:
        return ["三栏页-配图", "三栏页-流程", "三栏页-指标", "三栏页-2"]
    if hung == 4:
        return ["四栏页-1", "四栏页-图标网格", "四栏页-2"]
    if hung >= 6:
        return ["四栏页-左图右文"]
    return []


def _autofix_consecutive_variants(
    pages: list,
    notes: list[str],
    *,
    layout_lines: list[str] | None = None,
    template: str | None = None,
) -> None:
    """Rotate consecutive identical concrete variants (same hung / section fit)."""
    if layout_lines is None or len(layout_lines) < 2:
        return
    try:
        from variant_util import load_allowed_variants

        allowed = load_allowed_variants()
    except Exception:
        allowed = set()
    try:
        idx = load_recipe_index()
        if template == "beta":
            recipe_ok = set(idx.get("beta_variants") or [])
        elif template:
            recipe_ok = set(idx.get("non_beta_variants") or [])
        else:
            recipe_ok = set(idx.get("beta_variants") or []) | set(
                idx.get("non_beta_variants") or []
            )
        if recipe_ok:
            allowed = (allowed & recipe_ok) if allowed else recipe_ok
    except Exception:
        pass

    content: list[tuple[int, dict]] = [
        (i, p)
        for i, p in enumerate(pages)
        if isinstance(p, dict) and not is_non_content_page(p)
    ]
    for c_i in range(1, min(len(layout_lines), len(content))):
        cur = str(layout_lines[c_i] or "").strip()
        prev = str(layout_lines[c_i - 1] or "").strip()
        if not cur or cur != prev:
            continue
        page_i, page = content[c_i]
        hung = len(page_hung_image_names(page))
        nsec = len(
            [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
        )
        forbid = {cur, prev}
        if c_i + 1 < len(layout_lines):
            nxt = str(layout_lines[c_i + 1] or "").strip()
            if nxt:
                forbid.add(nxt)
        picked: str | None = None
        for cand in _rotation_candidates_for_hung(hung, nsec):
            if cand in forbid:
                continue
            if allowed and cand not in allowed:
                continue
            if _photo_slot_count(cand, page=page) != hung:
                continue
            if page_slot_errors(cand, page, f"P{page_i + 1}"):
                continue
            # Skip faces that would flip image/text columns into dense ERROR
            if content_density_errors(page, f"P{page_i + 1}", variant=cand):
                continue
            picked = cand
            break
        if not picked:
            continue
        page["variant"] = picked
        layout_lines[c_i] = picked
        notes.append(
            f"P{page_i + 1}: autofix consecutive {cur!r}→{picked!r} "
            f"(avoid twin of L{c_i}/{c_i + 1})"
        )


def _autofix_dense_column_variants(
    pages: list,
    notes: list[str],
    *,
    layout_lines: list[str] | None = None,
    template: str | None = None,
) -> None:
    """If current face fails dense (e.g. 通栏配图 on 左文右图 fuel), rematch same hung."""
    try:
        from variant_util import load_allowed_variants

        allowed = load_allowed_variants()
    except Exception:
        allowed = set()
    try:
        idx = load_recipe_index()
        if template == "beta":
            recipe_ok = set(idx.get("beta_variants") or [])
        elif template:
            recipe_ok = set(idx.get("non_beta_variants") or [])
        else:
            recipe_ok = set(idx.get("beta_variants") or []) | set(
                idx.get("non_beta_variants") or []
            )
        if recipe_ok:
            allowed = (allowed & recipe_ok) if allowed else recipe_ok
    except Exception:
        pass
    c_i = -1
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        c_i += 1
        raw = ""
        if layout_lines is not None and c_i < len(layout_lines):
            raw = str(layout_lines[c_i] or "").strip()
        if not raw:
            raw = str(
                page.get("variant") or page.get("layout") or page.get("page_motif") or ""
            ).strip()
        if not raw:
            continue
        expanded = expand_variant(raw, template)
        dens = content_density_errors(page, f"P{i + 1}", variant=expanded)
        if not dens:
            continue
        hung = len(page_hung_image_names(page))
        nsec = len(
            [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
        )
        forbid = {raw, expanded}
        picked: str | None = None
        for cand in _rotation_candidates_for_hung(hung, nsec):
            if cand in forbid:
                continue
            if allowed and cand not in allowed:
                continue
            if _photo_slot_count(cand, page=page) != hung:
                continue
            if page_slot_errors(cand, page, f"P{i + 1}"):
                continue
            if content_density_errors(page, f"P{i + 1}", variant=cand):
                continue
            picked = cand
            break
        if not picked:
            continue
        page["variant"] = picked
        if layout_lines is not None and c_i < len(layout_lines):
            layout_lines[c_i] = picked
        notes.append(
            f"P{i + 1}: autofix dense-face {expanded!r}→{picked!r} "
            f"(column fuel mismatch)"
        )


def _autofix_hang_more_user_images(
    project: Path | None,
    pages: list,
    notes: list[str],
    *,
    layout_lines: list[str] | None = None,
    template: str | None = None,
) -> None:
    """Mount idle eligible user rasters onto absorbable 0-slot pages (slots==hung).

    Raises hang coverage toward ``must_hang_floor(eligible, n_content=…)`` and
    clears idle≥2 absorbable ERROR when possible — never invents body copy.
    Prefer keyword-matching idle images (same gate as coverage autofix).
    用户已选配图张数时不再补挂。
    """
    if project is None:
        return
    try:
        from user_constraints import user_chose_image_count

        if user_chose_image_count(Path(project)):
            return
    except Exception:
        pass
    try:
        from image_eligibility import list_eligible_names, must_hang_floor
    except Exception:
        return
    try:
        from variant_util import load_allowed_variants

        allowed = load_allowed_variants()
    except Exception:
        allowed = set()
    try:
        idx = load_recipe_index()
        if template == "beta":
            recipe_ok = set(idx.get("beta_variants") or [])
        elif template:
            recipe_ok = set(idx.get("non_beta_variants") or [])
        else:
            recipe_ok = set(idx.get("beta_variants") or []) | set(
                idx.get("non_beta_variants") or []
            )
        if recipe_ok:
            allowed = (allowed & recipe_ok) if allowed else recipe_ok
    except Exception:
        pass

    eligible = list_eligible_names(Path(project), include_unused=False)
    if len(eligible) < 3:
        return
    content = [p for p in pages if isinstance(p, dict) and not is_non_content_page(p)]
    if not content:
        return
    capacity = _hang_capacity_page_count(content, layout_lines, template)
    floor = must_hang_floor(len(eligible), n_content=capacity)
    hung: set[str] = set()
    for p in content:
        hung |= page_hung_image_names(p)
    idle = [n for n in eligible if n not in hung]
    if not idle:
        return
    desc_map = _load_img_desc_map(Path(project))
    src_map = _load_img_desc_source_map(Path(project))

    def _try_mount(page: dict, face: str, name: str) -> bool:
        """Mount ``name`` + set variant; True if dense/slots OK (else rollback)."""
        rel = f"../images/{name}"
        prev_imgs = page.get("images")
        prev_var = page.get("variant")
        prev_secs = None
        secs = page.get("sections")
        if isinstance(secs, list):
            prev_secs = [dict(s) if isinstance(s, dict) else s for s in secs]

        imgs = list(prev_imgs) if isinstance(prev_imgs, list) else []
        if rel not in imgs and name not in imgs and f"images/{name}" not in imgs:
            imgs.append({"file": name, "slot": "img"})
        page["images"] = imgs
        if isinstance(secs, list) and secs:
            if "左文右图" in face and len(secs) >= 2 and isinstance(secs[1], dict):
                if not _image_ref_basename(secs[1].get("img")):
                    secs[1]["img"] = rel
            else:
                for sec in secs:
                    if isinstance(sec, dict) and not _image_ref_basename(sec.get("img")):
                        sec["img"] = rel
                        break
        page["variant"] = face
        if page_slot_errors(face, page, "P?"):
            ok = False
        else:
            dens = content_density_errors(page, "P?", variant=face)
            ok = not dens
        if not ok:
            page["images"] = prev_imgs
            page["variant"] = prev_var
            if prev_secs is not None:
                page["sections"] = prev_secs
            return False
        return True

    def _pick_idle_for_page(page: dict) -> str | None:
        """First idle raster that passes keyword gate (or any if no desc map)."""
        if desc_map is None:
            return idle[0] if idle else None
        for cand_name in idle:
            if _img_desc_matches_page(
                desc_map,
                cand_name,
                page,
                no_desc_ok=False,
                desc_source=src_map.get(cand_name),
            ):
                return cand_name
        return None

    c_i = -1
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        c_i += 1
        if len(hung) >= floor and len(idle) < 2:
            break
        if not idle:
            break
        raw = ""
        if layout_lines is not None and c_i < len(layout_lines):
            raw = str(layout_lines[c_i] or "").strip()
        if not raw:
            raw = str(page.get("variant") or page.get("layout") or "").strip()
        expanded = expand_variant(raw, template)
        if _photo_slot_count(expanded, page=page) > 0:
            continue
        if not _page_can_absorb_photo(page, expanded):
            continue
        nsec = len(
            [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
        )
        name = _pick_idle_for_page(page)
        if not name:
            continue
        picked: str | None = None
        for cand in _rotation_candidates_for_hung(1, nsec):
            if allowed and cand not in allowed:
                continue
            if _photo_slot_count(cand, page=page) != 1:
                continue
            if page_slot_errors(cand, page, f"P{i + 1}"):
                continue
            # Mount first — dense on photo faces ERROR "needs 1 hung" before mount
            if _try_mount(page, cand, name):
                picked = cand
                break
        if not picked:
            continue
        idle.remove(name)
        hung.add(name)
        if layout_lines is not None and c_i < len(layout_lines):
            layout_lines[c_i] = picked
        notes.append(
            f"P{i + 1}: autofix hang-more {expanded!r}→{picked!r} + {name!r} "
            f"(user stock; hung={len(hung)}/{floor})"
        )


def _merge_overflow_sections(page: dict, slots: int, label: str, notes: list[str]) -> None:
    """槽位溢出节的机械并节：points/steps/tags/subsections/desc 全保留，只弃用节标题。

    目标节=「最后一个合并后 ≤6 条的节」（六档软上限——不与选句/版面容量门互踩）；
    容不下就整体放弃（半成品状态最伤：并了一半比不并还难渲染）。
    """
    secs = [s for s in (page.get("sections") or []) if isinstance(s, dict)]
    overflow = len(secs) - slots
    if overflow <= 0:
        return
    keep, tail = secs[:slots], secs[slots:]
    consumed: list[str] = []
    for src in tail:
        src_fuel = _section_list_fuel(src)
        target = None
        for dst in reversed(keep):
            if _section_list_fuel(dst) + src_fuel <= 6:
                target = dst
                break
        if target is None:
            return  # 容不下：整体放弃，残留走 WARN 路径
        if src.get("points"):
            target["points"] = list(target.get("points") or []) + [
                p for p in src.get("points") if str(p).strip()
            ]
        if src.get("steps"):
            target["steps"] = list(target.get("steps") or []) + list(src.get("steps"))
        if src.get("tags"):
            target["tags"] = list(target.get("tags") or []) + [
                t for t in src.get("tags") if str(t).strip()
            ]
        if src.get("subsections"):
            target["subsections"] = list(target.get("subsections") or []) + list(
                src.get("subsections")
            )
        src_desc = str(src.get("desc") or "").strip()
        if src_desc:
            target["desc"] = f"{str(target.get('desc') or '').strip()} {src_desc}".strip()
        consumed.append(
            str(src.get("section_title") or src.get("title") or "").strip() or "?"
        )
    page["sections"] = keep
    notes.append(
        f"{label}: autofix 槽位并节 {overflow} 节（内容全保留进保留节；"
        f"被吞节标题弃用留痕: {'、'.join(consumed)}）"
    )


def _autofix_slot_alignment(
    pages: list,
    layout_lines: list[str] | None,
    template: str | None,
    notes: list[str],
) -> None:
    """槽位对齐三级链——脚本做规划，模型不做计数活。

    「节数==槽数==挂图数」是弱模型解不动的全局约束交集（每轮修一维破一维）。
    这里机械完成两级：
    ① 同挂图数下换到槽位门+密度门都干净的可用变体（纯重贴版式，内容零改动）；
    ② 溢出方向预算内机械并节（``_merge_overflow_sections``）；
    ③ 两级都失败→留给 page_slot_errors 的 WARN 路径（validate/scaffold 同口径放行：
       空卡渲染跳过、溢出节弃用，损失由 WARN 可见）。挂图红线（0-slot 挂图/零图
       交付）不在此处触碰——那是 photo 门的地盘。
    """
    allowed: set[str] | None = None
    try:
        idx = load_recipe_index()
        key = "beta_variants" if (template or "").strip() == "beta" else "non_beta_variants"
        allowed = set(idx[key])
    except Exception:  # noqa: BLE001 — 索引缺席时不限制候选（validate 仍硬校验）
        allowed = None
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        c_idx = sum(
            1 for p in pages[:i] if isinstance(p, dict) and not is_non_content_page(p)
        )
        variant = ""
        if layout_lines and c_idx < len(layout_lines):
            variant = str(layout_lines[c_idx] or "").strip()
        if not variant:
            variant = str(page.get("variant") or "").strip()
        if not variant:
            continue
        slots = _slots_for_variant(variant)
        if slots is None:
            continue
        raw_secs = page.get("sections") or []
        if any(not isinstance(s, dict) for s in raw_secs):
            continue  # 非 dict 节归 schema heal；并节绝不碰（防丢内容）
        nsec = len(raw_secs)
        if nsec == slots:
            continue
        label = f"P{i + 1}"
        hung = len(page_hung_image_names(page))
        # ① 换 variant：同挂图数候选池里挑槽位干净且密度不回归的。不回归而非
        # 零错误——页面的薄点/desc 缺口在现变体下本就存在，不是换版式造成的；
        # 只要求候选不比现变体更差（换到多相槽变体但没图可挂=更差，会被拦下）。
        cur_dens = len(content_density_errors(page, label, variant=variant))
        for cand in _rotation_candidates_for_hung(hung, nsec):
            if cand == variant or (allowed is not None and cand not in allowed):
                continue
            if page_slot_errors(cand, page, page_label=label):
                continue
            if photo_slot_coverage_errors(page, cand, label):
                continue  # 挂图红线候选同样要干净：1 图挂 2 槽换到另一 2 槽变体=白换
            if len(content_density_errors(page, label, variant=cand)) > cur_dens:
                continue  # 不消费波数（无 project）：候选试探
            page["variant"] = cand
            if layout_lines and c_idx < len(layout_lines):
                layout_lines[c_idx] = cand
            notes.append(
                f"{label}: autofix 槽位对齐换 variant {variant!r}→{cand!r}"
                f"（挂图 {hung} 张、{nsec} 节==槽，内容零改动）"
            )
            break
        else:
            # ② 机械并节（仅溢出方向；欠槽方向无机械解——不发明节，留 WARN）
            if nsec > slots:
                _merge_overflow_sections(page, slots, label, notes)


def autofix_outline(
    project: Path | None,
    data: dict,
    *,
    layout_lines: list[str] | None = None,
    template: str | None = None,
) -> list[str]:
    """Mutate outline for weak engines: swap 宜忌, mount images, thicken structure.

    Density / hierarchy / structural complexity: only **add** layers (points, tags,
    visual, image refs). Never delete bullets or invent KPI numbers. Sole exception:
    slot-overflow mechanical merge (``_autofix_slot_alignment``) drops only section
    *titles* — every point/step/tag/desc survives in the merged section, and the
    dropped titles are logged in notes.
    Disable with ``AIPPT_NO_AUTOFIX=1`` (schema peel/hoist still runs).
    """
    notes: list[str] = []
    if not isinstance(data, dict):
        return notes
    # Always-on schema heal (not gated by AIPPT_NO_AUTOFIX)
    notes.extend(heal_outline_schema(data, layout_lines=layout_lines))
    pages = get_outline_pages(data)
    if not isinstance(pages, list) or not pages:
        return notes
    data["pages"] = pages

    if not autofix_enabled():
        return notes

    tpl = (template or "").strip() or None
    if not tpl and project is not None:
        try:
            tpath = Path(project) / "template.txt"
            if tpath.is_file():
                tpl = tpath.read_text(encoding="utf-8").strip() or None
        except OSError:
            tpl = None

    # --- 宜忌栏序 + 结构加厚 (per page) ---
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        label = f"P{i + 1}"
        v = None
        if layout_lines is not None:
            # content-index: layout lines map only to content pages — approximate by
            # walking content order
            pass
        variant = ""
        if layout_lines:
            # map content page index
            c_idx = sum(
                1
                for p in pages[:i]
                if isinstance(p, dict) and not is_non_content_page(p)
            )
            if c_idx < len(layout_lines):
                variant = layout_lines[c_idx]

        if _page_wants_dodont(page, variant or None):
            secs = [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
            if len(secs) >= 2:
                left = _section_heading(secs[0])
                right = _section_heading(secs[1])
                if dodont_headings_swapped(left, right) and _swap_page_sections01(page):
                    notes.append(
                        f"{label}: autofix 宜忌 swapped sections "
                        f"({right!r}←left, {left!r}→right) — 左宜右忌"
                    )

        # Additive: empty list fuel → split desc into points (keep desc prose as layer 1)
        need_fuel = _density_need_for_variant(variant or None)
        for j, sec in enumerate(page.get("sections") or []):
            if not isinstance(sec, dict):
                continue
            has_list = bool(
                any(str(x).strip() for x in (sec.get("points") or []))
                or any(str(x).strip() for x in (sec.get("steps") or []) if not isinstance(x, dict))
                or any(str(x).strip() for x in (sec.get("tags") or []))
            )
            if has_list:
                # promote tags from surplus points without dropping points (extra hierarchy)
                pts = [str(x).strip() for x in (sec.get("points") or []) if str(x).strip()]
                tags = [str(t).strip() for t in (sec.get("tags") or []) if str(t).strip()]
                if len(pts) >= 3 and not tags:
                    # shortest 2 points as chips — still keep all points
                    ranked = sorted(pts, key=len)[:2]
                    sec["tags"] = [t[:12] for t in ranked]
                    notes.append(f"{label}:s{j}: autofix tags↑ from points (keep all bullets)")
                # F-31 dense: top-up points from desc/tags when under need (never invent, never drop)
                if _section_list_fuel(sec) < need_fuel and _variant_wants_layered_card(variant):
                    pts2 = list(pts)
                    for item in _split_desc_fuel(str(sec.get("desc") or "")):
                        if len(pts2) >= need_fuel:
                            break
                        if item and item not in pts2:
                            pts2.append(item)
                    # Do not append bare short tags as points — they become hollow slogans.
                    for t in tags:
                        if len(pts2) >= need_fuel:
                            break
                        if not t or t in pts2 or len(t) < _POINT_TITLE_BODY_MIN_BODY:
                            continue
                        pts2.append(t)
                    if len(pts2) > len(pts):
                        sec["points"] = pts2
                        notes.append(
                            f"{label}:s{j}: autofix points↑ dense ({len(pts)}→{len(pts2)}, need≥{need_fuel})"
                        )
                # Anti-hollow: promote long no-colon bullets to 标题：正文 (never invent copy)
                cur = list(sec.get("points") or [])
                promoted: list = []
                n_prom = 0
                for item in cur:
                    new_item, changed = _promote_point_to_title_body(item)
                    promoted.append(new_item)
                    if changed:
                        n_prom += 1
                if n_prom:
                    sec["points"] = promoted
                    notes.append(f"{label}:s{j}: autofix points→标题：正文 ({n_prom})")
                continue
            fuel = _split_desc_fuel(str(sec.get("desc") or ""))
            if fuel:
                promoted_fuel = []
                for item in fuel:
                    new_item, _changed = _promote_point_to_title_body(item)
                    promoted_fuel.append(new_item)
                sec["points"] = promoted_fuel
                # keep full desc for middle layer; optionally shorten only if extremely long
                d0 = str(sec.get("desc") or "").strip()
                if len(d0) > 120 and fuel[0] in d0:
                    # leave desc intact for richness
                    pass
                notes.append(f"{label}:s{j}: autofix points←desc ({len(fuel)} items)")

        # Decorative vector (visual=infographic / illust) is off by default
        # (_no_vector_media). Do not autofix-write visual: hang 文档图/联网图,
        # or keep a 0-slot face + dense; engine fills empty media with a soft plate.

        # F-28: do not invent a bottom insight rail; 总览 is title-under ``lead``.

    # --- slot alignment（节数==槽数 机械化；必须在挂图 mount 之前——换 variant
    # 改变相槽位数，mount pass 按新 variant 挂图才不自相矛盾）---
    _autofix_slot_alignment(pages, layout_lines, tpl, notes)

    # --- image mount coverage ---
    if project is not None:
        disk = _disk_images(project)
        content = [p for p in pages if isinstance(p, dict) and not is_non_content_page(p)]
        if disk and content:
            mounted = sum(1 for p in content if _page_blob_has_image_names(p, disk))
            need = _mount_min_pages(len(disk), len(content))
            if mounted < need:
                # F-93: pool of disk images NOT mounted on any page deck-wide.
                # Old `disk[img_i % len(disk)]` round-robin remounted an image
                # already hung elsewhere (twin violation, F-32) and ignored
                # content fit. Exhausted pool ⇒ stop mounting (idle soft-WARN
                # territory, F-64) — never force a duplicate to fill quota.
                already_mounted = set()
                for p in content:
                    already_mounted |= page_hung_image_names(p)
                pool = [n for n in disk if n not in already_mounted]
                # F-93: img_desc.json (VL captions) gate — an image whose
                # description shares no keyword with the page text is content
                # mismatch; skip it rather than hard-mount (先槽后图).
                desc_map = _load_img_desc_map(project)
                src_map = _load_img_desc_source_map(project)
                img_i = 0
                # candidates with preferred variants first
                ordered: list[tuple[int, dict]] = []
                for ci, p in enumerate(content):
                    vv = ""
                    if layout_lines and ci < len(layout_lines):
                        vv = layout_lines[ci]
                    score = 0
                    if any(k in vv for k in _AUTOFIX_VISUAL_VARIANTS):
                        score += 2
                    if p.get("table_data") or p.get("table_rows"):
                        score -= 1  # low priority for pure tables
                    if _page_blob_has_image_names(p, disk):
                        score -= 10
                    ordered.append((score, p))
                ordered.sort(key=lambda x: -x[0])
                for oi, (score, p) in enumerate(ordered):
                    if mounted >= need or img_i >= len(pool):
                        break
                    if score < 0 and mounted > 0:
                        # Only skip while unprocessed positive-score candidates remain
                        if any(s > 0 for s, _ in ordered[oi + 1 :]):
                            continue
                    if _page_blob_has_image_names(p, disk):
                        continue
                    name = pool[img_i]
                    if desc_map is not None and not _img_desc_matches_page(
                        desc_map,
                        name,
                        p,
                        no_desc_ok=False,
                        desc_source=src_map.get(name),
                    ):
                        # Content mismatch / VL failure: try later pool images
                        # this page, else leave the page unmounted (soft skip).
                        alt = next(
                            (
                                n
                                for n in pool[img_i + 1 :]
                                if _img_desc_matches_page(
                                    desc_map,
                                    n,
                                    p,
                                    no_desc_ok=False,
                                    desc_source=src_map.get(n),
                                )
                            ),
                            None,
                        )
                        if alt is None:
                            if mounted < need:
                                notes.append(
                                    f"autofix mount floor-fallback (no VL keyword match): "
                                    f"{name} → page title={p.get('title')!r}"
                                )
                                # keep ``name`` — hang floor over idle (F-64 soft)
                            else:
                                notes.append(
                                    f"autofix mount skip: no content-matching image for "
                                    f"page title={p.get('title')!r} — leave idle"
                                )
                                continue
                        else:
                            name = alt
                            pool.remove(alt)
                    else:
                        img_i += 1
                    # SVG is under svg_output/ — must use ../images/ (bare images/ 404s)
                    rel = f"../images/{name}"
                    imgs = p.get("images")
                    if not isinstance(imgs, list):
                        imgs = []
                    # User's existing mounts are the floor — never drop them (0811 M5/F-55).
                    base_len = len(imgs)
                    bare = f"images/{name}"
                    if rel not in imgs and bare not in imgs and name not in imgs:
                        imgs.append(rel)
                    # Rewrite legacy bare mounts to sibling-of-svg path
                    imgs = [
                        (f"../{x}" if isinstance(x, str) and x.startswith("images/") else x)
                        for x in imgs
                    ]
                    # Soft cap extras only — never truncate below existing mounts (F-41/F-55)
                    if len(imgs) > max(6, base_len):
                        imgs = imgs[: max(6, base_len)]
                    p["images"] = imgs
                    # hang on first empty section.img for slot layouts
                    for sec in p.get("sections") or []:
                        if not isinstance(sec, dict):
                            continue
                        if _image_ref_basename(sec.get("img")):
                            continue
                        sec["img"] = rel
                        break
                    mounted += 1
                    notes.append(
                        f"autofix mount {rel} → page title={p.get('title')!r}"
                    )

    # F-32: slots must equal hung — mechanical variant rename only (no body invent)
    _autofix_f32_slot_variants(pages, notes, layout_lines=layout_lines, template=tpl)
    # Rematch faces that flip image/text columns into dense ERROR (通栏↔左文右图)
    _autofix_dense_column_variants(pages, notes, layout_lines=layout_lines, template=tpl)
    # Diversify consecutive identical concrete faces when a dense-safe alt exists
    _autofix_consecutive_variants(pages, notes, layout_lines=layout_lines, template=tpl)
    # Hang more user-provided eligible rasters onto absorbable 0-slot pages
    _autofix_hang_more_user_images(
        project, pages, notes, layout_lines=layout_lines, template=tpl
    )

    for n in notes:
        print(f"WARN: {n}", file=sys.stderr)
    return notes


def _section_has_body(sec: object) -> bool:
    """True when a section carries real body. Titles alone do not count."""
    if isinstance(sec, str):
        return False
    if not isinstance(sec, dict):
        return False
    for key in ("desc", "content", "body", "text"):
        if str(sec.get(key) or "").strip():
            return True
    for key in ("points", "steps", "tags"):
        vals = sec.get(key)
        if isinstance(vals, list) and any(str(x).strip() for x in vals if not isinstance(x, (dict, list))):
            return True
        if isinstance(vals, str) and vals.strip():
            return True
        if isinstance(vals, list) and any(
            isinstance(x, dict) and any(str(v).strip() for v in x.values() if isinstance(v, str))
            for x in vals
        ):
            return True
    return False


def _parse_page_points(pts: list) -> list[tuple[str, str]]:
    """Normalize page.points entries to (title, body) pairs."""
    out: list[tuple[str, str]] = []
    for pt in pts:
        if isinstance(pt, dict):
            title = str(
                pt.get("title") or pt.get("section_title") or pt.get("label") or pt.get("t") or ""
            ).strip() or "要点"
            body = str(
                pt.get("body")
                or pt.get("desc")
                or pt.get("content")
                or pt.get("text")
                or pt.get("d")
                or ""
            ).strip()
            out.append((title, body))
            continue
        if not isinstance(pt, str) or not pt.strip():
            continue
        s = pt.strip()
        if "：" in s:
            a, b = s.split("：", 1)
        elif ":" in s:
            a, b = s.split(":", 1)
        else:
            a, b = "要点", s
        out.append((a.strip() or "要点", b.strip()))
    return out


_POINT_HEAD_KEYS = ("title", "section_title", "label", "head", "t")
_POINT_BODY_KEYS = ("text", "desc", "body", "content", "d")


def _point_dict_to_str(pt: dict) -> str | None:
    """Flatten a dict-shaped point (host models write {t,d}/{title,desc}…) to text.

    0922 E批：宿主把要点写成 {t:标题, d:正文} 对象——识别层只认 title/desc，
    渲染器静默丢弃 → 整页空壳但回执 PASS（task 17-18-27 实证）。已知键在
    归一层机械搬平；拼不出文本的（未知键/全空）原样留给 validate 记 ERROR。
    """
    head = ""
    for k in _POINT_HEAD_KEYS:
        v = pt.get(k)
        if isinstance(v, str) and v.strip():
            head = v.strip()
            break
    body = ""
    for k in _POINT_BODY_KEYS:
        v = pt.get(k)
        if isinstance(v, str) and v.strip():
            body = v.strip()
            break
    if head and body and not body.startswith(head):
        return f"{head}：{body}"
    return body or head or None


def normalize_points_shapes(data: dict) -> int:
    """Flatten dict-shaped points (sections[].points / page.points) to strings."""
    pages = get_outline_pages(data)
    if not isinstance(pages, list):
        return 0
    n = 0
    for page in pages:
        if not isinstance(page, dict):
            continue
        holders: list[list] = []
        pts = page.get("points")
        if isinstance(pts, list):
            holders.append(pts)
        for sec in page.get("sections") or []:
            if isinstance(sec, dict) and isinstance(sec.get("points"), list):
                holders.append(sec["points"])
        for lst in holders:
            for i, pt in enumerate(lst):
                if isinstance(pt, dict):
                    flat = _point_dict_to_str(pt)
                    if flat is not None:
                        lst[i] = flat
                        n += 1
    return n


def _slot_range_for_variant(variant: str) -> tuple[int | None, int | None]:
    """Return (lo, hi) display slots mirroring page_slot_errors; (None, None) if flexible."""
    slots = _slots_for_variant(variant) if variant else None
    if slots is None:
        return None, None
    mother = mother_of_variant(variant)
    if variant == "二栏页-架构" or mother == "时序演进页" or "图标网格" in (variant or ""):
        if "图标网格" in (variant or ""):
            return 4, 8
        if "甘特" in (variant or ""):
            return 2, 6
        return 2, slots
    return slots, slots


def _target_section_count(variant: str, n_points: int) -> int:
    """How many sections to emit when hoisting page.points (never invent padding)."""
    if n_points <= 0:
        return 0
    lo, hi = _slot_range_for_variant(variant)
    if lo is None:
        for k in (8, 6, 4, 3, 2):
            if k <= n_points:
                return k
        return n_points
    if n_points <= hi:
        return n_points  # underfill OK — validate will ask to thicken or switch variant
    return hi


def _hoist_page_points_to_sections(page: dict, *, variant: str | None = None) -> bool:
    """When sections are empty/hollow but page.points has items, pack into sections.

    Boxes by variant slot capacity (overflow → last section.points). Does not invent
    empty cards to pad underfill. Returns True when page was mutated.
    """
    if not isinstance(page, dict) or is_non_content_page(page):
        return False
    if page.get("table_data") or page.get("table_rows"):
        return False
    chart = page.get("chart")
    if isinstance(chart, dict) and (
        chart.get("series") or chart.get("panels") or chart.get("groups")
    ):
        return False
    secs = page.get("sections") or []
    if any(_section_has_body(s) for s in secs):
        return False
    pts = page.get("points")
    if not isinstance(pts, list) or not pts:
        return False
    parsed = _parse_page_points(pts)
    if not parsed:
        return False
    v = (variant or str(page.get("variant") or page.get("layout") or "")).strip()
    n_target = _target_section_count(v, len(parsed))
    n_target = max(1, min(n_target, len(parsed)))
    new_secs: list[dict] = []
    if n_target >= len(parsed):
        for title, body in parsed:
            point = f"{title}：{body}" if body and title and not body.startswith(title) else (body or title)
            sec: dict = {"section_title": title, "desc": body if body else title}
            # Keep points so dense card check does not see got 0 after hoist (F2 follow-up).
            if point.strip():
                sec["points"] = [point.strip()]
            new_secs.append(sec)
    else:
        for i in range(n_target - 1):
            title, body = parsed[i]
            point = f"{title}：{body}" if body and title and not body.startswith(title) else (body or title)
            sec_i: dict = {"section_title": title, "desc": body if body else title}
            if point.strip():
                sec_i["points"] = [point.strip()]
            new_secs.append(sec_i)
        title, body = parsed[n_target - 1]
        overflow = parsed[n_target:]
        sec = {"section_title": title, "desc": body if body else title}
        packed: list[str] = []
        head = f"{title}：{body}" if body and title and not body.startswith(title) else (body or title)
        if head.strip():
            packed.append(head.strip())
        for t, b in overflow:
            if b and t and not b.startswith(t):
                packed.append(f"{t}：{b}")
            else:
                packed.append(b or t)
        if packed:
            sec["points"] = packed
        new_secs.append(sec)
    page["sections"] = new_secs
    page.pop("points", None)
    # page.desc often duplicates lead — park as lead when empty
    if (
        str(page.get("desc") or "").strip()
        and not str(page.get("lead") or "").strip()
        and not str(page.get("insight") or "").strip()
    ):
        page["lead"] = str(page.pop("desc")).strip()
    return True


def _strip_non_content_pages(data: dict) -> list[str]:
    """Remove cover/toc/ending(/closing) from pages[]; return labels stripped."""
    pages = get_outline_pages(data)
    if not isinstance(pages, list):
        return []
    kept: list = []
    stripped: list[str] = []
    for i, p in enumerate(pages, 1):
        if isinstance(p, dict) and is_non_content_page(p):
            stripped.append(f"P{i}:{p.get('page_type') or '?'}")
            continue
        kept.append(p)
    if stripped:
        data["pages"] = kept
    return stripped


def _canonical_image_refs(page: dict) -> int:
    """Rewrite bare-basename / ``images/`` image mounts to ``../images/<name>``.

    SVGs live under svg_output/, so a bare ``s1_x.png`` href 404s next to the
    slide and convert silently drops the photo (0919 tech run lost 4/12 mounts
    while validate stayed green — hang counting uses Path.name equality).
    Icon tokens (no dot), URLs, and off-tree paths (assets/…) pass through.
    """
    fixed = 0

    def canon(value):
        nonlocal fixed
        if isinstance(value, dict):
            changed = False
            for key in ("file", "src", "name", "path", "href", "url"):
                raw = value.get(key)
                if isinstance(raw, str):
                    new = canon(raw)
                    if new != raw:
                        value[key] = new
                        changed = True
            if changed:
                fixed += 1
            return value
        if not isinstance(value, str):
            return value
        s = value.strip()
        if not s or ":" in s or "." not in s:
            return value  # empty / URL / icon token
        norm = s.replace("\\", "/")
        name = norm.split("/")[-1]
        if norm.startswith("../images/") or "/" not in norm:
            out = f"../images/{name}"
        elif norm.startswith("images/"):
            out = f"../{norm}"
        else:
            return value  # off-tree path — don't guess
        if out != s:
            fixed += 1
        return out

    for key in ("images", "fallback_images"):
        refs = page.get(key)
        if isinstance(refs, list) and refs:
            seen: set[str] = set()
            kept: list = []
            for x in refs:
                cx = canon(x)
                sig = str((cx.get("file") if isinstance(cx, dict) else cx) or "")
                if sig and sig in seen:
                    fixed += 1
                    continue  # bare twin of an already-canonical mount
                if sig:
                    seen.add(sig)
                kept.append(cx)
            page[key] = kept
    for sec in page.get("sections") or []:
        if isinstance(sec, dict) and sec.get("img") is not None:
            sec["img"] = canon(sec["img"])
    if page.get("img") is not None:
        page["img"] = canon(page["img"])
    return fixed


def heal_outline_schema(
    data: dict,
    *,
    layout_lines: list[str] | None = None,
) -> list[str]:
    """Always-on schema heal shared by autofix / save / patch.

    - slides→pages canonicalize
    - closing/summary/end → ending + strip chrome from pages[]
    - hollow page.points → sections (slot-boxed; no invented copy)
    """
    notes: list[str] = []
    if not isinstance(data, dict):
        return notes
    if canonicalize_pages_key(data):
        notes.append("schema: slides→pages")
    pages = get_outline_pages(data)
    if not isinstance(pages, list) or not pages:
        return notes
    data["pages"] = pages
    for page in pages:
        if isinstance(page, dict):
            coerce_chrome_page(page)
    stripped = _strip_non_content_pages(data)
    if stripped:
        notes.append(f"schema: stripped chrome pages {', '.join(stripped)}")
        pages = get_outline_pages(data)
        data["pages"] = pages
    n_flat = normalize_points_shapes(data)
    if n_flat:
        notes.append(
            f"schema: dict points flattened to text ×{n_flat}（{{t,d}} 形要点搬平为「标题：正文」，不再空壳）"
        )
    for i, page in enumerate(pages):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        variant = ""
        if layout_lines:
            c_idx = sum(
                1
                for p in pages[:i]
                if isinstance(p, dict) and not is_non_content_page(p)
            )
            if c_idx < len(layout_lines):
                variant = layout_lines[c_idx]
        if not variant:
            variant = str(page.get("variant") or page.get("layout") or "")
        if _hoist_page_points_to_sections(page, variant=variant or None):
            nsec = len(page.get("sections") or [])
            notes.append(
                f"P{i + 1}: page.points→sections ({nsec} slots"
                f"{f', variant={variant!r}' if variant else ''})"
            )
        nimg = _canonical_image_refs(page)
        if nimg:
            notes.append(f"P{i + 1}: image refs → ../images/ canonical ({nimg})")
    return notes


def sync_layout_raw(project: Path, data: dict | None = None) -> list[str]:
    """Rewrite layout_raw.txt from content page.variant after chrome peel.

    Host Write of layout_raw is banned — only scripts call this.
    """
    if data is None:
        path = project / "outline.json"
        if not path.is_file():
            return []
        data = read_json(path)
    pages = get_outline_pages(data)
    lines: list[str] = []
    for p in pages:
        if not isinstance(p, dict) or is_non_content_page(p):
            continue
        v = str(p.get("variant") or p.get("layout") or "").strip()
        if v:
            lines.append(v)
    if not lines:
        return []
    out = project / "layout_raw.txt"
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return lines


def hollow_points_pages(data: dict) -> list[int]:
    """1-based content indices where sections are hollow but page.points exist."""
    out: list[int] = []
    pages = get_outline_pages(data)
    n = 0
    for p in pages:
        if not isinstance(p, dict) or is_non_content_page(p):
            continue
        n += 1
        secs = p.get("sections") or []
        if any(_section_has_body(s) for s in secs):
            continue
        pts = p.get("points")
        if isinstance(pts, list) and any(
            (isinstance(x, str) and x.strip()) or isinstance(x, dict) for x in pts
        ):
            out.append(n)
    return out


def _chapter_runs_detail(project: Path) -> str:
    """0923 I批：contiguity ERROR 的 runs→页段明细（"ch1=P1-P4, ch2=P5-P7,…"）。

    宿主无需自算哪段回退——照明细把回退段页的 chapter 归位即可。读不到
    outline.json（缺件/坏盘）返回空串，ACT 退化为通用写法。
    """
    try:
        data = read_json(project / "outline.json")
        chs = [p.get("chapter") for p in (data.get("pages") or []) if isinstance(p, dict)]
    except Exception:  # noqa: BLE001 — hint 是增益件，任何读失败都不拦主流程
        return ""
    segs: list[str] = []
    start = 0
    for i in range(1, len(chs) + 1):
        if i == len(chs) or chs[i] != chs[start]:
            a, b = start + 1, i
            segs.append(f"ch{chs[start]}=P{a}" + (f"-P{b}" if b > a else ""))
            start = i
    return ", ".join(segs)[:400]


def _chapter_balance_hints(project: Path) -> list[str]:
    """0923 K批：covers ERROR 的机械解法——孤单章(中段 1 页)从邻章划入相邻页。

    写死示例页号会被弱引擎照抄（16-03-39 auto 实证）。outline.json 就在手里：
    中段孤单章 k ← 页数较多邻章（≥3 页，划完仍 ≥2）的相邻页划入，章数不变
    （并入会消章引发回退重编号，划入不会）。超限章(>4)无机械单页解，不在此
    出答案。读不到 outline.json 返回空，ACT 退化为通用写法。
    """
    try:
        data = read_json(project / "outline.json")
        chs = [p.get("chapter") for p in (data.get("pages") or []) if isinstance(p, dict)]
        n_ch = len(data.get("chapters") or [])
    except Exception:  # noqa: BLE001 — hint 是增益件，任何读失败都不拦主流程
        return []
    if not chs or not n_ch:
        return []
    segs: list[tuple[int, int, int]] = []  # (chapter, start_idx0, end_idx0_exclusive)
    start = 0
    for i in range(1, len(chs) + 1):
        if i == len(chs) or chs[i] != chs[start]:
            segs.append((chs[start], start, i))
            start = i
    out: list[str] = []
    for si, (k, a, b) in enumerate(segs):
        if b - a != 1 or k in (1, n_ch):
            continue  # 首末章允许 1 页；非孤单章不处理
        for nsi, donor in ((si - 1, a), (si + 1, a + 2)):  # 1-based 相邻页
            if not 0 <= nsi < len(segs):
                continue
            nk, na, nb = segs[nsi]
            if nb - na >= 3:
                out.append(
                    f"ch{k}=P{a + 1} 孤单章 ← 邻章 ch{nk} 划入相邻页 P{donor}: "
                    f'pages 加 {{"{donor}":{{"chapter":{k}}}}}（只改 chapter 字段，'
                    "title/sections 原样保留）"
                )
                break
    return out


def emit_validate_patch_hints(project: Path, combined: str) -> None:
    """Parse ERROR: P{n}[: / .S{j}[.p{k}]] → validate_last.txt + PATCH= lines (no auto-merge).

    0920: 正则须认识 ``P3.S1:`` / ``P3.S1.p2:`` 形（要点选句门/容量门的消息形态）——
    旧正则只认 ``P3:``，这类 ERROR 从不进 PATCH 路由块（PATCH=COVERAGE 同类教训）。
    """

    def _field_hint(err_line: str) -> str:
        low = err_line.lower()
        if "image" in low or "挂图" in err_line or "img" in low:
            return "images"
        if "point" in low or "dense" in low or "要点" in err_line or "空心" in err_line:
            return "points"
        if "variant" in low or "layout" in low or "变体" in err_line:
            return "variant"
        if "chapter" in low or "章" in err_line:
            return "chapter"
        if "section" in low or "栏" in err_line:
            return "sections"
        if "chart" in low or "table" in low or "表" in err_line:
            return "chart/table"
        if "page_type" in low or "chrome" in low:
            return "page_type"
        return "fields"

    by_page: dict[int, list[str]] = {}
    for m in re.finditer(r"ERROR:\s*P(\d+)(?:\.S\d+(?:\.p\d+)?)?:\s*(.+)", combined):
        n = int(m.group(1))
        msg = m.group(2).strip()
        by_page.setdefault(n, []).append(msg)
    # 0923 G批(B)：render gate failed=渲染器异常（引擎 bug 或已热修待重验），
    # 不是内容问题——从字段路由拆出，避免误导模型改 sections/表格内容
    # （ses 09-55-47 实证：v1.2.4 热修前 4 页 render gate failed 被当 fields 补丁）。
    render_lines: dict[int, list[str]] = {}
    for pn in list(by_page):
        keep = [x for x in by_page[pn] if "render gate failed" not in x]
        moved = [x for x in by_page[pn] if "render gate failed" in x]
        if moved:
            render_lines[pn] = moved
        if keep:
            by_page[pn] = keep
        else:
            del by_page[pn]
    lines_out: list[str] = []
    # 0919 recovery anchor: after a compaction this file is the authoritative
    # remaining-ERROR list — re-orient HERE instead of re-reading outline.json or
    # source.txt full text (补句 lines already carry the source verbatim).
    lines_out.append(
        "ANCHOR: 本文件=剩余 ERROR 权威清单；压缩/续跑恢复先读本文件，"
        "禁止重读 outline.json / source.txt 全文（补句行已带原句）。"
    )
    # 0922 E批：补丁波越界重写（未点名页换 variant/重写 sections）纯烧时——
    # 把范围纪律放进路由文件本体，不只靠 stderr HINT。
    lines_out.append(
        "SCOPE: 只修点名 ERROR 涉及的页/字段；未点名的 variant/sections/points 一律不动"
        "（越界重写=烧时不加分，还可能引入新 ERROR）。"
    )
    scripts = Path(__file__).resolve().parent
    # 覆盖率/保真不再进 PATCH 路由（Agent 静默；不为 coverage 开补丁波）。
    # 0922 E批：章级 ERROR（"chapter 2 covers 1 pages" / "need chapters[{title}]"）
    # 无 P<n> 前缀——旧路由落进「no P<n> ERROR lines parsed」死胡同，模型只能整本
    # 重写。章均衡用 patch 的 pages[].chapter / 根级 chapters 就能表达，给具体写法。
    ch_lines = [
        ln.strip()
        for ln in combined.splitlines()
        if ln.strip().startswith("ERROR")
        and "chapter" in ln
        and ("covers" in ln or "need chapters" in ln or "not contiguous" in ln)
    ]
    if ch_lines:
        lines_out.append("PATCH=CHAPTER 章均衡（章级 ERROR 无 P<n> 前缀，按章归并，不是重写页）")
        for cl in ch_lines[:4]:
            lines_out.append(f"  ERR: {cl.removeprefix('ERROR: ')[:200]}")
        if any("not contiguous" in ln for ln in ch_lines):
            # 0923 I批：章号回退（runs=[1,2,3,4,3,4]）此前无路由 → "no P<n>
            # ERROR lines parsed" 死胡同（ses 13-21-19 auto 实证绕 3 轮）。
            # 唯一正确动作=改回退段页的 chapter 字段，附 runs→页段明细供照抄。
            runs_detail = _chapter_runs_detail(project)
            lines_out.append(
                "  ACT=章号回退：每章恰好一段连续页（runs=1..N 依次）。回退段的页在 "
                '_patch_all.json 的 pages 里加 {"12":{"chapter":3}} 形条目'
                "（只改 chapter 字段，title/sections 原样保留）"
                + (f"；runs 明细: {runs_detail}" if runs_detail else "")
            )
        elif any("covers" in ln for ln in ch_lines):
            # 0923 K批：写死示例 {"7":{"chapter":2}} 被 auto 照抄到错误页号
            # （16-03-39 实证：孤单章是 ch3=P9，模型照示例打了本就合规的 P7）。
            # 页号纯机械可算——直接给答案，弱引擎零思考照抄即对。
            mech = _chapter_balance_hints(project)
            runs_detail = _chapter_runs_detail(project)
            tail = f"；runs 明细: {runs_detail}" if runs_detail else ""
            if mech:
                lines_out.append("  ACT=机械解法（页号已算好，照抄勿改）: " + "；".join(mech) + tail)
                lines_out.append(
                    "  超限章(>4页)按通用法：该章边缘一页划给相邻薄章"
                    '（{"页号":{"chapter":目标章}} 形条目，只改 chapter 字段）'
                )
            else:
                lines_out.append(
                    "  ACT=超限/孤单章的页并入邻章：在 _patch_all.json 的 pages 里加 "
                    '{"页号":{"chapter":目标章}} 形条目（只改 chapter 字段，title/sections 原样保留）'
                    + tail
                )
        else:
            lines_out.append(
                "  ACT=补根级章名：_patch_all.json 顶层加 "
                '"chapters":[{"title":"…"},{"title":"…"}]（≥2 章），'
                "并给每个内容页 pages[].chapter 归属（1 起）"
            )
        if not by_page:
            batch = project / "_patch_all.json"
            lines_out.append(
                f'  WRITE=宿主 Write "{batch}"（≤12KB JSON；章均衡瘦身形，'
                "只含 pages[].chapter / 根级 chapters，别的字段不写）"
            )
            lines_out.append(
                f"  NEXT={sys.executable} {scripts / 'patch_outline.py'} "
                f'--project "{project}" --patch-file "{batch}"'
            )
    # 0923 G批(B)：渲染器异常专路——唯一正确动作=重跑（引擎可能已热修），
    # 复现才上报引擎 bug；改内容既烧时又掩盖 bug。
    if render_lines:
        rpages = ",".join(f"P{k}" for k in sorted(render_lines))
        lines_out.append(
            f"PATCH=RENDER 重验（{rpages}：render gate failed=渲染器异常，不是内容问题）"
        )
        for pn in sorted(render_lines):
            for msg in render_lines[pn][:2]:
                lines_out.append(f"  ERR: P{pn}: {msg[:160]}")
        lines_out.append(
            "  ACT=这些页的内容没错——禁止改 sections/points/table_data/variant；"
            "直接重跑文末 THEN= 命令（重跑 validate；渲染引擎可能已热修，重跑即过）；"
            "复现才把上方 ERR 行原样上报引擎维护方（引擎 bug，附 outline.json 对应页）"
        )
    if by_page and len(by_page) >= 2:
        # 0919 single-route: with N per-page blocks the weak model walked them
        # one-by-one (P3 → P7 → P9 …, ~30 min on the 0919 cmint run) and never
        # took the batch HINT printed below them. Emit ONE batch block — the only
        # WRITE/NEXT pair — so exactly one route exists.
        ordered = sorted(by_page)
        fields = "+".join(sorted({_field_hint(x) for n in ordered for x in by_page[n]}))
        batch = project / "_patch_all.json"
        lines_out.append(
            f"PATCH=ALL 批修（{len(ordered)} 页：{','.join(f'P{n}' for n in ordered)} {fields}）"
        )
        shown = 0
        for n in ordered:
            for msg in by_page[n]:
                if shown >= 8:
                    break
                lines_out.append(f"  ERR: P{n}: {msg[:160]}")
                shown += 1
        lines_out.append(
            f'  WRITE=宿主 Write "{batch}" 一次批修（瘦身形 '
            '{"pages":{"3":{"sections":{"<节标题>":{"points":[…]}}}}}——'
            "sections 按节标题 keyed，只写要改的节与字段，desc/img 等未提字段自动保留；"
            "增删节/改标题才用 sections 列表整组替换（对象带全字段）；≤12KB；"
            "禁止逐页 Write _patch_pN / 禁止 --stdin / PS 管道）"
        )
        lines_out.append(
            f"  NEXT={sys.executable} {scripts / 'patch_outline.py'} "
            f'--project "{project}" --patch-file "{batch}"'
        )
    elif by_page:
        for n in sorted(by_page):
            hints = sorted({_field_hint(x) for x in by_page[n]})
            hint = "+".join(hints)
            patch_path = project / f"_patch_p{n}.json"
            lines_out.append(f"PATCH=P{n} {hint}")
            for msg in by_page[n][:3]:
                lines_out.append(f"  ERR: {msg[:160]}")
            lines_out.append(
                f'  WRITE=宿主 Write "{patch_path}" （≤12KB JSON；瘦身形 '
                '{"sections":{"<节标题>":{"points":[…]}}}——按节标题 keyed，只写要改的节与字段，'
                "desc/img 等未提字段自动保留；增删节/改标题才用 sections 列表整组替换"
                "（对象带全字段）；禁止 --stdin / PS 管道）"
            )
            lines_out.append(
                f"  NEXT={sys.executable} {scripts / 'patch_outline.py'} "
                f'--project "{project}" --page {n} --merge-file "{patch_path}"'
            )
    else:
        if ch_lines or render_lines:
            # 章级/渲染块已带具体动作——这里不再落「no P<n> parsed」死胡同文案
            pass
        else:
            lines_out.append("PATCH=(no P<n> ERROR lines parsed — see stderr above)")
    lines_out.append(
        f'THEN={sys.executable} {scripts / "pipeline_tail.py"} --project "{project}"'
    )
    text = "\n".join(lines_out) + "\n"
    try:
        (project / "validate_last.txt").write_text(text, encoding="utf-8")
    except OSError as ex:
        print(f"WARN: could not write validate_last.txt: {ex}", file=sys.stderr)
    print(text, end="", flush=True)
    print(
        "HINT: 禁止 --stdin；禁止整本 save_outline / outline.part*。"
        "内容缺口只按点名 L 行/source_map 对应 P 段原句照抄，禁止凭记忆编、禁止重读 source.txt 全文。",
        file=sys.stderr,
    )


def normalize_outline(path: Path) -> None:
    data = read_json(path)
    if "pages" not in data and "sections" in data:
        data["pages"] = data.pop("sections")
    canonicalize_pages_key(data)
    pages0 = get_outline_pages(data)
    if isinstance(pages0, list):
        data["pages"] = pages0
    # Hoist meta.title when top-level is still the placeholder (weak-engine common miss).
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    top_title = (data.get("title") or "").strip()
    if (not top_title or top_title == "未命名演示") and meta.get("title"):
        data["title"] = str(meta["title"]).strip()
        if not data.get("speaker") and meta.get("speaker"):
            data["speaker"] = str(meta["speaker"]).strip()
        if meta.get("date"):
            data["date"] = str(meta["date"]).strip()
    data.setdefault("title", "未命名演示")
    data.setdefault("speaker", "")
    data.setdefault("date", datetime.now().strftime("%Y-%m-%d"))
    # F-82: sanitize top-level chapters defs (str → {"title": s}; "no" is order, not a field)
    ch_defs = data.get("chapters")
    if ch_defs is not None:
        if isinstance(ch_defs, list):
            clean_defs: list = []
            dropped = 0
            for d in ch_defs:
                if isinstance(d, str):
                    clean_defs.append({"title": d})
                elif isinstance(d, dict):
                    d.pop("no", None)
                    clean_defs.append(d)
                else:
                    dropped += 1
            if dropped:
                print(f"WARN: dropped {dropped} malformed chapters entries", file=sys.stderr)
            data["chapters"] = clean_defs
        else:
            data.pop("chapters", None)
            print("WARN: chapters malformed — dropped (legacy 1:1 grouping)", file=sys.stderr)
    pages = get_outline_pages(data)
    data["pages"] = pages
    # F-94: stem → on-disk filename (unambiguous) for extension healing
    stem_map = _build_disk_stem_map(path.parent)
    for i, p in enumerate(pages):
        if isinstance(p, str):
            pages[i] = {"title": p, "sections": [{"section_title": p, "desc": p}]}
            continue
        # closing/summary/封面页 markers → page_type chrome (structure only)
        coerce_chrome_page(p)
        # F-82: tolerate loose chapter tags ("2" → 2, 2.0 → 2); junk → drop key
        v = p.get("chapter")
        if v is not None:
            if isinstance(v, str) and v.strip().isdigit():
                p["chapter"] = int(v.strip())
            elif isinstance(v, float) and v.is_integer():
                p["chapter"] = int(v)
            elif isinstance(v, bool) or not isinstance(v, int):
                p.pop("chapter", None)
        # Missing/blank pages[].title must stay blank so validate can ERROR.
        # Do not invent 「第N页」 — that used to become a silent empty header.
        # table materialization before section defaults
        if p.get("table_data") or p.get("table_rows") or p.get("page_type") == "table":
            _materialize_table_page(p)
        # Flatten section_right into sections (agents often put arch modules there)
        secs = list(p.get("sections") or [])
        right = p.get("section_right") or p.get("modules") or p.get("right_sections")
        if isinstance(right, list) and right:
            for s in right:
                if isinstance(s, str):
                    secs.append({"section_title": s, "desc": s})
                elif isinstance(s, dict):
                    secs.append(s)
            p.pop("section_right", None)
            p.pop("modules", None)
            p.pop("right_sections", None)
            p["sections"] = secs
        # Hollow: page.points + empty sections → box by variant slots
        if _hoist_page_points_to_sections(
            p, variant=str(p.get("variant") or p.get("layout") or "") or None
        ):
            secs = list(p.get("sections") or [])
            print(
                f"WARN: P{i+1}: hoisted page.points → {len(secs)} sections",
                file=sys.stderr,
            )
        secs = list(p.get("sections") or [])
        if not secs and p.get("desc"):
            secs = [{"section_title": p["title"], "desc": p["desc"]}]
        norm_secs = []
        for s in secs:
            if isinstance(s, str):
                norm_secs.append({"section_title": s, "desc": s})
            else:
                # Empty string must not block promotion from ``title`` (setdefault won't)
                if not str(s.get("section_title") or "").strip():
                    s["section_title"] = str(s.get("title") or "要点").strip() or "要点"
                s.setdefault("desc", s.get("content", s.get("section_title", "")))
                if "points" in s and isinstance(s["points"], str):
                    s["points"] = [s["points"]]
                norm_secs.append(s)
        p["sections"] = norm_secs
        _promote_icon_img_fields(p)
        # F-93b: agents write section.image (path) — renderers read section.img
        for s in p.get("sections") or []:
            if not (isinstance(s, dict) and not str(s.get("img") or "").strip()):
                continue
            raw = str(s.get("image") or "").strip()
            if raw and Path(raw.replace("\\", "/")).suffix.lower() in _AUTOFIX_IMG_EXTS:
                s["img"] = raw
                s.pop("image", None)
                print(
                    f"WARN: section.image → img alias healed: {raw} "
                    f"(renderers read section.img)",
                    file=sys.stderr,
                )
        # F-94: heal ref extensions to files actually on disk
        _heal_page_image_exts(p, stem_map)
    # Cover/toc/ending are chrome — strip from pages so layout_raw stays content-only.
    kept: list[dict] = []
    stripped = []
    for i, p in enumerate(pages, 1):
        if is_non_content_page(p):
            stripped.append(f"P{i}:{p.get('page_type') or '?'}")
            # Promote cover fields into meta when useful
            if str(p.get("page_type") or "").lower() in ("cover", "封面"):
                meta = data.get("meta")
                if not isinstance(meta, dict):
                    meta = {}
                    data["meta"] = meta
                if p.get("title") and (
                    not (data.get("title") or "").strip()
                    or str(data.get("title") or "").strip() == "未命名演示"
                ):
                    data["title"] = p.get("title")
                if p.get("title") and not (meta.get("title") or "").strip():
                    meta["title"] = p.get("title")
                if p.get("subtitle") and not (meta.get("subtitle") or "").strip():
                    meta["subtitle"] = p.get("subtitle")
                if p.get("date") and not (meta.get("date") or "").strip():
                    meta["date"] = p.get("date")
            continue
        kept.append(p)
    if stripped:
        print(
            f"WARN: stripped non-content pages from outline.pages ({', '.join(stripped)}) — "
            f"use meta + render_cover / render_toc; layout_raw is content-only",
            file=sys.stderr,
        )
    data["pages"] = kept
    # F-24: thicken / mount / swap before disk write (AIPPT_NO_AUTOFIX=1 to skip)
    layout_path = path.parent / "layout_raw.txt"
    layout_lines = None
    if layout_path.is_file():
        layout_lines = [
            ln.strip()
            for ln in layout_path.read_text(encoding="utf-8").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
    autofix_outline(path.parent, data, layout_lines=layout_lines)
    data = _sanitize_json_strings(data)
    from pipeline_state import stamp_outline
    stamp_outline(data, "postprocess")  # provenance + content digest
    write_json(path, data)
    print(f"OK: normalized {path}")


def _section_list_fuel(sec: dict) -> int:
    """Count explicit list items Agent must supply for dense motifs (never invented)."""
    n = 0
    for p in sec.get("points") or []:
        if str(p).strip():
            n += 1
    for key in ("steps", "tags", "cards"):
        raw = sec.get(key)
        if isinstance(raw, list):
            n += sum(1 for x in raw if str(x).strip())
        elif isinstance(raw, dict):
            n += sum(1 for x in raw.values() if str(x).strip())
    # Nested cards (风险色 etc.) are real structure, not invented filler
    for sub in sec.get("subsections") or []:
        if not isinstance(sub, dict):
            if str(sub).strip():
                n += 1
            continue
        if str(sub.get("title") or sub.get("desc") or "").strip():
            n += 1
    return n


# Dense card points must be 「短标题：说明正文」— slogan-only rows paint as empty title stacks.
_POINT_TITLE_BODY_MIN_BODY = 20  # 正文至少约两行可填字宽，避免标题下只剩半句（autofix 晋升口径）
_POINT_PROMOTE_SEPS = ("→", "—", "－", "，", ",", "、", "；", ";")

# 0922 C 批：desc 图注/编号碎片探针。
_DESC_JUNK_RE = re.compile(
    r"^(?:图|表|附图|截图|示意图)\s*\d*\s*[：:]|(?:^\d+\s*[.、)）]|^（\d+）)"
)


def _point_has_title_body(pt) -> bool:
    """True when a point carries both a short title and real body prose."""
    if isinstance(pt, dict):
        head = str(pt.get("title") or pt.get("label") or "").strip()
        body = str(pt.get("text") or pt.get("desc") or pt.get("body") or "").strip()
        if head and len(body) >= _POINT_TITLE_BODY_MIN_BODY:
            return True
        # Single-field dict with embedded 「标题：正文」
        only = head or body
        return _point_has_title_body(only) if only else False
    s = str(pt or "").strip()
    if not s:
        return False
    for sep in ("：", ":"):
        if sep in s:
            left, right = s.split(sep, 1)
            if left.strip() and len(right.strip()) >= _POINT_TITLE_BODY_MIN_BODY:
                return True
    return False


def _promote_point_to_title_body(raw):
    """Lift long no-colon prose into 「标题：正文」 without inventing product copy.

    Short slogans (不足以当正文) are left unchanged for ``_point_format_errors``.
    Returns ``(new_value, changed)``.
    """
    if _point_has_title_body(raw):
        return raw, False
    if isinstance(raw, dict):
        head = str(raw.get("title") or raw.get("label") or "").strip()
        body = str(raw.get("text") or raw.get("desc") or raw.get("body") or "").strip()
        only = head or body
        if not only:
            return raw, False
        promoted, changed = _promote_point_to_title_body(only)
        if not changed:
            return raw, False
        out = dict(raw)
        if "：" in str(promoted) or ":" in str(promoted):
            left, right = re.split(r"[：:]", str(promoted), maxsplit=1)
            out["title"] = left.strip()
            out["text"] = right.strip()
            out.pop("desc", None)
            out.pop("body", None)
            out.pop("label", None)
        return out, True
    s = str(raw or "").strip()
    if len(s) < _POINT_TITLE_BODY_MIN_BODY:
        return raw, False
    for sep in _POINT_PROMOTE_SEPS:
        if sep not in s:
            continue
        left, right = s.split(sep, 1)
        left, right = left.strip(), right.strip()
        if 2 <= len(left) <= 14 and len(right) >= _POINT_TITLE_BODY_MIN_BODY:
            return f"{left}：{right}", True
    # 0922 C 批：已带 2–14 字冒号标题的短正文不再套「要点：」——双重标题
    # （「要点：知识库管理：…」ses 14-05-56 实证）只污染文案；短正文留密度门点名。
    for sep in ("：", ":"):
        if sep in s:
            left, right = s.split(sep, 1)
            if 2 <= len(left.strip()) <= 14 and right.strip():
                return s, False
    # Keep original prose as body; neutral title avoids hollow title-only zebra.
    return f"要点：{s}", True


def _points_gate_exempt(variant: str, sec_i: int) -> bool:
    """要点门豁免位（save 预检 / validate_outline / 骨架生成同一规则）：
    左文右图·左图右文的 S2 = 右侧配图题注板、通栏配图的 S1 = 大图区。"""
    if ("左文右图" in variant or "左图右文" in variant) and sec_i == 2:
        return True
    if "通栏配图" in variant and sec_i == 1:
        return True
    return False


def _sec_render_surface(variant: str | None, sec_i: int) -> str:
    """渲染面映射（0921 补厚单实证）：节在成片上的实际内容面。

    outline 字段≠渲染面——门只看字段会放过「写了但模板不画」的空卡：
    - ``photo_caption``：只有 desc 一个内容面（points 不渲染）——左文右图·左图右文
      S2 = 右栏照片图注板（2 行），缺 desc = 幽灵空卡（0921 P11.S2 实证）；
    - ``hero_note``：desc 画左侧主图图注（约 3 行，该节最大画面）——主图配图 S1；
    - ``card``：常规卡面（desc 总述 plate + points 按高度装填）。
    密度评分（autofix 换版式候选）从这里取面，防两处口径漂移。
    """
    v = str(variant or "")
    if ("左文右图" in v or "左图右文" in v) and sec_i == 2:
        return "photo_caption"
    if "主图配图" in v and sec_i == 1:
        return "hero_note"
    return "card"


def _density_need_for_variant(variant: str | None) -> int:
    """结构性变体的点数地板；叙述性变体=0（0920-2 有几条算几条）。

    只有「版面按条目切格子」的变体才设地板（格子空=视觉残缺，模型照抄源句能填）；
    纯叙述/配图/横幅变体的密度由 desc 与选句门（宽度/行预算）兜住，不强制凑条——
    弱模型凑不出第 4 条时只会编造或稀释（反复打回的绕圈主驱动）。
    F-31 dense 强制 ≥4 的 override 已撤：dense 不改变格子数，机械抬地板=教模型注水。
    """
    v = variant or ""
    # validate_outline 无 variant：软地板；validate_layout 按变体重判
    if not v:
        return 2
    # 四档结构族（步骤链/卡片阵少一条就空格子）
    if any(k in v for k in ("飞轮", "流程", "行动清单", "架构")):
        return 4
    # 三档结构族
    if any(k in v for k in ("宜忌", "步骤", "风险色", "对比", "前后对比", "SWOT", "漏斗", "图标网格")):
        return 3
    # 四栏=四卡片每卡 2 条已满；图表/时序/指标=数据自带密度
    if "四栏" in v or any(k in v for k in ("图表", "时序", "指标")):
        return 2
    # 陈述/强调/论点/横幅/片感/配图/矩阵/三栏/二栏…：有几条算几条（禁凑数稀释）
    return 0


def _min_desc_chars(variant: str | None) -> int:
    """Very short desc still looks empty even with bullets — soft floor."""
    v = variant or ""
    # F-28 layered cards need desc for 定位/阶段/价值/概要 plates (check before generic 时序/四栏=0)
    if _variant_wants_layered_card(v) or any(
        k in v for k in ("前后对比", "片感", "宜忌", "步骤", "强调", "论点", "SWOT", "漏斗", "配图")
    ):
        floor = 24
    elif any(k in v for k in ("飞轮", "流程", "行动清单", "架构")):
        floor = 36
    elif any(k in v for k in ("图表", "时序", "指标", "表格", "四栏")):
        floor = 0
    else:
        floor = 20
    # F-31 dense: card-family desc ≥36
    if density_profile() == "dense" and _variant_wants_layered_card(v) and floor > 0:
        floor = max(floor, 36)
    return floor


def content_fill_gate(
    max_y: float,
    *,
    hard_y: float = 500.0,
    min_content_y: float = 560.0,
) -> str | None:
    """F-31d G13 proxy: empty-lower-half ERROR vs yellow-zone WARN.

    Returns ``\"ERROR\"``, ``\"WARN:G13\"``, or ``None`` (pass). Geometry lives in
    ``regress_delivery`` (L3); this helper is shared so validate docs / smokes
    use the same bands (Spec §3.4). Never invent content to clear the gate.
    """
    if max_y < hard_y:
        return "ERROR"
    if max_y < min_content_y:
        return "WARN:G13"
    return None


def _lead_chain_len(text: str) -> int | None:
    """Count steps in arrow chains like 感知→决策→执行→验证. None if not a chain."""
    s = str(text or "").strip()
    if not s:
        return None
    parts = re.split(r"\s*(?:→|->|⇒|›|➡)\s*", s)
    parts = [p.strip(" ·・、，,") for p in parts if p.strip(" ·・、，,")]
    if len(parts) < 3:
        return None
    # Reject prose that merely contains one arrow mid-sentence
    if any(len(p) > 16 for p in parts):
        return None
    # Year/date timelines are not stage chains (e.g. 2024→2025→2026)
    if all(re.fullmatch(r"(?:19|20)\d{2}(?:[./\-年]\d{0,2})?", p) for p in parts):
        return None
    return len(parts)


def lead_slot_errors(page: dict, page_label: str = "P?", *, variant: str | None = None) -> list[str]:
    """Lead/title arrow-chain step count must fit the chosen variant slots.

    Prefers ``lead``; also checks ``title`` when it is a short stage chain
    (e.g. 感知→决策→执行→验证) so agents cannot hide a 4-step story in the title.
    """
    errors: list[str] = []
    lead = str(page.get("lead") or "")
    title = str(page.get("title") or "")
    n_chain = _lead_chain_len(lead) or _lead_chain_len(title)
    if not n_chain:
        return errors
    nsec = len(page.get("sections") or [])
    slots = _slots_for_variant(variant) if variant else None
    capacity = slots if slots is not None else nsec
    src = "lead" if _lead_chain_len(lead) else "title"
    if capacity and n_chain > capacity:
        hint = (
            "use 时序演进页-* / 四栏页-* for 4 steps, or drop a step from lead/title — "
            "do not merge stages into one card to silence the mismatch"
        )
        errors.append(
            f"{page_label}: {src} lists {n_chain} steps but layout holds {capacity} "
            f"(variant={variant or 'n/a'}, sections={nsec}) — {hint}"
        )
    elif nsec and n_chain > nsec and not variant:
        errors.append(
            f"{page_label}: {src} lists {n_chain} steps but outline has {nsec} sections — "
            f"align count or pick matching variant (时序/四栏 for 4)"
        )
    return errors


def motif_variant_warnings(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """Warn when page_motif disagrees with the concrete layout_raw variant."""
    warnings: list[str] = []
    motif = str(page.get("page_motif") or page.get("motif") or "").strip().lower()
    v = variant or ""
    if motif in ("do_dont", "dodont", "宜忌", "do-dont") and "宜忌" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — "
            f"use 二栏页-宜忌 (or clear motif); 二栏页-对比 is A|B compare, not 宜/忌"
        )
    if motif in ("compare", "对比", "vs", "versus"):
        if "前后对比" in v:
            warnings.append(
                f"{page_label}: page_motif={motif!r} but variant is {v!r} — "
                f"A|B options use 二栏页-对比; transformation use 二栏页-前后对比"
            )
        elif "对比" not in v:
            warnings.append(
                f"{page_label}: page_motif={motif!r} but variant is {v!r} — "
                f"use 二栏页-对比 (not 二栏页-宜忌); for before→after use 二栏页-前后对比"
            )
    if motif in ("before_after", "before-after", "前后", "前后对比", "as_is_to_be") and "前后对比" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 二栏页-前后对比"
        )
    if motif in ("swot", "SWOT") and "SWOT" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 四栏页-SWOT"
        )
    if motif in ("statement", "陈述", "claim", "pull_quote") and "陈述" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 二栏页-陈述"
        )
    if motif in ("funnel", "漏斗", "conversion") and "漏斗" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 三栏页-漏斗 (or 图表页 with chart.type=funnel)"
        )
    if motif in ("flywheel", "飞轮", "闭环", "cycle") and "架构" not in v and "配图" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 二栏页-架构 / 二栏页-配图"
        )
    if motif in ("action_items", "行动", "行动清单", "todo") and "行动清单" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 三栏页-行动清单"
        )
    if motif in ("icon_grid", "图标网格", "icon_grid") and "图标网格" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 四栏页-图标网格"
        )
    if motif in ("gantt", "甘特") and "甘特" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 时序演进页-甘特"
        )
    if motif in ("eval_matrix", "评估矩阵", "harvey") and "评估矩阵" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — use 表格页-评估矩阵"
        )
    if motif in ("steps", "step", "步骤", "流程") and "步骤" not in v and "流程" not in v and "时序" not in v:
        warnings.append(
            f"{page_label}: page_motif={motif!r} but variant is {v!r} — prefer 三栏页-步骤 / 时序演进页-*"
        )
    return warnings


# F-31a: page_role ↔ variant conflicts (WARN only; Spec appendix A minimal set)
_PAGE_ROLE_CONFLICTS: dict[str, tuple[str, ...]] = {
    "compare": ("宜忌",),
    "risk": ("宜忌",),
    "process": ("四栏页-指标",),
    "metrics": ("二栏页-陈述",),
    "action": ("SWOT",),
    "evidence": ("风险色",),
    "opening": ("评估矩阵",),
    "closing": ("评估矩阵",),
}


# Variants that paint N per-column raster slots via assign_slot_rasters / slot_media.
# Keep in sync with beta_layouts.RENDERERS (F-32). Not listed → 0 (no twin gate).
_PHOTO_SLOT_VARIANTS: dict[str, int] = {
    "二栏页-1": 2,
    "二栏页-配图": 2,
    "二栏页-片感": 2,
    "二栏页-宜忌": 2,
    "二栏页-对比": 2,  # dynamic: 2 when hung>0 else 0 (see _photo_slot_count)
    "二栏页-前后对比": 2,  # dynamic: same
    "二栏页-通栏配图": 1,
    "二栏页-双竖屏": 2,
    "二栏页-架构": 1,  # layout_arch single left visual
    "二栏页-左文右图": 1,  # single tall right photo
    "三栏页-2": 3,
    "三栏页-配图": 3,
    "三栏页-主图配图": 1,  # left main photo only; right = text cards
    "三栏页-指标": 3,  # renderer = layout_three_col_2（配图三栏，非 KPI）
    "三栏页-流程": 3,
    "图表页-双栏": 2,  # prefer_image / no-series photo fallbacks
    # layout_four_col_1 shared painter — beta mother default is 四栏页-1
    "四栏页-1": 4,
    "四栏页-左图右文": 6,
    "四栏页-矩阵": 0,
}


def _photo_slot_count(variant: str, page: dict | None = None) -> int:
    """How many photo slots a variant paints (F-32 twin + F-62 fit gates).

    ``二栏页-对比`` / ``二栏页-前后对比``：有挂图时 2 槽（顶图对照）；纯文大纲 0 槽兼容旧稿。
    """
    v = (variant or "").strip()
    if v in ("二栏页-对比", "二栏页-前后对比"):
        if isinstance(page, dict):
            try:
                from beta_layouts import raster_pool

                hung = len(raster_pool(page, list(page.get("sections") or [])))
            except ImportError:
                hung = 0
            return 2 if hung > 0 else 0
        return 2
    if v in _PHOTO_SLOT_VARIANTS:
        return _PHOTO_SLOT_VARIANTS[v]
    # Single-hero editorial pages (not twin-gated)
    if "左文右图" in v or "通栏配图" in v or "上图下文" in v:
        return 1
    if "双竖屏" in v:
        return 2
    if "架构" in v:
        return 1
    # Fuzzy: expanded names only — do NOT match 强调/步骤/前后对比 (handled above)
    if v.startswith("二栏页") and any(k in v for k in ("配图", "片感", "宜忌")) and "通栏" not in v:
        return 2
    if v.startswith("三栏页") and any(k in v for k in ("配图", "流程", "主图")) and "步骤" not in v:
        return 3
    if "图表页-双栏" in v:
        return 2
    # 四栏页 / 四栏页-1 / 配图 → 4 槽；左图右文 → 3×2 六格
    if v in ("四栏页", "四栏页-1") or (v.startswith("四栏页") and "配图" in v):
        return 4
    if "左图右文" in v:
        return 6
    return 0


def _page_has_chart_fuel(page: dict) -> bool:
    """True when chart.series/panels/groups can fill a 图表页 without rasters."""
    if not isinstance(page, dict):
        return False
    chart = page.get("chart") if isinstance(page.get("chart"), dict) else {}
    return bool(chart.get("series") or chart.get("panels") or chart.get("groups"))


def _zero_slot_hint(n_have: int) -> str:
    """Agent-facing fallback variants when rasters are short."""
    if n_have <= 0:
        # 0921 去「表」：无图页换表格变体=版面有了内容填不出（表格真数缺席时
        # validate 必拦，整波返工）——0 槽逃生口只留纯文字版式
        return "强调/步骤/风险色/图标网格/对比/陈述"
    if n_have == 1:
        return "二栏页-左文右图 / 架构 / 三栏页-主图配图（1 槽）"
    if n_have == 2:
        return "二栏页-配图/片感/宜忌/对比/前后对比/双竖屏（2 槽）或降到 1 槽/0 槽"
    if n_have == 3:
        return "三栏页-配图/流程/指标（3 槽）或降到 2/1/0 槽"
    return "四栏页-1（4）/左图右文（6）或降到更少槽的变体"


def photo_slot_coverage_errors(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """ERROR when photo-slot count ≠ distinct hung rasters (F-32 hard · exact match).

    Rule: pick layout by image count — ``slots == hung`` on that page.
    Shortfall → empty bands (forbidden). Excess → unused hung (forbidden; rematch
    to a higher-slot variant or split across pages).
    Chart pages with real ``chart.series/panels`` skip this gate (vector charts are fuel).

    0-slot + hung>0 is also ERROR (F-62 hard) — rasters never paint on 强调/步骤.
    """
    if not isinstance(page, dict):
        return []
    v = (variant or "").strip()
    n = _photo_slot_count(v, page=page)
    if v.startswith("图表页") and _page_has_chart_fuel(page):
        return []
    try:
        from beta_layouts import assign_slot_rasters, raster_pool
    except ImportError:
        return []
    sections = list(page.get("sections") or [])
    pool = raster_pool(page, sections)
    hung = len(pool)
    hint = _zero_slot_hint(hung)
    if n <= 0:
        if hung > 0:
            return [
                f"{page_label}: {hung} hung image(s) on 0-slot variant {v!r} — "
                f"rasters will not paint; rematch to {hint} (F-32/F-62 · no idle hung)"
            ]
        return []
    if hung == n:
        # Belt: assignment must fill every slot (no None → soft plate)
        secs_n = list(sections)[:n]
        while len(secs_n) < n:
            secs_n.append({})
        hrefs = assign_slot_rasters(page, secs_n)
        if any(h is None or not str(h).strip() for h in hrefs[:n]):
            return [
                f"{page_label}: variant {v!r} has empty photo slot(s) after assign — "
                f"hang {n} distinct section.img/images[] (F-32 · no empty photo bands)"
            ]
        filled = [h for h in hrefs[:n] if h]
        if len(filled) != len(set(filled)):
            return [
                f"{page_label}: twin raster in slot assignment — each photo slot needs a "
                f"distinct image (F-32); fix section.img / images[]"
            ]
        return []
    if hung <= 0:
        return [
            f"{page_label}: variant {v!r} needs {n} photo slot(s) but page has 0 hung "
            f"images — pick a 0-slot layout ({hint}) or hang exactly {n} distinct "
            f"section.img/images[] (F-32 · slots-must-match-imgs; no empty bands)"
        ]
    if hung < n:
        return [
            f"{page_label}: only {hung} distinct hung image(s) for {n} photo slots on "
            f"{v!r} — switch to a {hung}-slot variant ({hint}) or hang {n - hung} more "
            f"distinct imgs (F-32 · slots-must-match-imgs); do not leave empty photo bands"
        ]
    # hung > n
    return [
        f"{page_label}: {hung} hung image(s) but variant {v!r} has only {n} photo "
        f"slot(s) — exact match required; trim to {n} imgs or pick a {hung}-slot "
        f"variant ({_zero_slot_hint(hung)}) (F-32 · slots-must-match-imgs)"
    ]


def twin_raster_slot_warnings(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """Deprecated soft twin check — twins are ERROR in ``photo_slot_coverage_errors``.

    Kept as empty stub so call sites stay stable.
    """
    _ = (page, variant, page_label)
    return []


# 大纲发布层非 P0 不挡交付（形态/薄单元格/挂图槽 → Soft）。
# 缺 table_data / table_headers 仍 Hard（成片会大片 [缺]，属关键内容缺失）。
_SOFT_TABLE_GATE_MARKERS = (
    "needs 内容总览",
    "table cells too thin",
    "needs section points",
    "needs 论点/论据形态",
    "many empty/[缺] cells",
    "look like auto placeholders",
)


def split_table_page_gate(errs: list[str]) -> tuple[list[str], list[str]]:
    """把 ``_table_page_errors`` 结果拆成 (hard, soft)。"""
    hard: list[str] = []
    soft: list[str] = []
    for e in errs:
        if any(m in e for m in _SOFT_TABLE_GATE_MARKERS):
            soft.append(e)
        else:
            hard.append(e)
    return hard, soft


def outline_publish_soft_notes(
    *,
    photo_errs: list[str] | None = None,
    table_errs: list[str] | None = None,
) -> list[str]:
    """大纲发布可打印的 Soft 清单（挂图槽全 Soft + 表格形态 Soft）。"""
    notes: list[str] = []
    for e in photo_errs or []:
        notes.append(f"挂图槽 Soft 不挡发布 — {e}")
    _hard, soft = split_table_page_gate(table_errs or [])
    for e in soft:
        notes.append(f"表格形态 Soft 不挡发布 — {e}")
    return notes


def photo_slot_fit_warnings(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """Legacy soft fit signals. 0-slot+hung is now ERROR via ``photo_slot_coverage_errors``.

    Kept as empty stub so call sites stay stable.
    """
    _ = (page, variant, page_label)
    return []


_RASTER_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


def _list_raster_names(dir_path: Path) -> list[str]:
    """Basenames of raster files in one directory (non-recursive; skips ``_unused`` children)."""
    if not dir_path.is_dir():
        return []
    return [
        f.name
        for f in dir_path.iterdir()
        if f.is_file()
        and f.suffix.lower() in _RASTER_SUFFIXES
        and not f.name.startswith("~$")
        and not f.name.startswith(".")
    ]


def zero_hung_source_image_errors(project: Path, outline: dict) -> list[str]:
    """ERROR when **eligible** document rasters exist but the outline hangs none.

    Dirty rasters (logo / QR / tiny / decorative — see ``image_eligibility``) do
    **not** count. Closes the speed bypass of dumping every *eligible* raster into
    ``images/_unused/`` so F-64 never sees stock.
    """
    from image_eligibility import list_eligible_names
    from user_constraints import user_chose_image_count

    if user_chose_image_count(project):
        return []
    hung_names: set[str] = set()
    hung_pages = 0
    for p in content_pages(outline):
        if not isinstance(p, dict):
            continue
        page_hung = page_hung_image_names(p)
        if page_hung:
            hung_names |= page_hung
            hung_pages += 1
    if hung_pages > 0 or hung_names:
        return []
    eligible_root = list_eligible_names(project, include_unused=False)
    eligible_all = list_eligible_names(project, include_unused=True)
    ban = (
        "有 ≥3 张**可挂**文档图（已排除 logo/二维码/过小装饰图）却零挂载——"
        "必须预挂/语义挂图；禁止为省 VL/省事把相关图全部挪 images/_unused/"
    )
    if len(eligible_root) >= 3:
        return [
            f"images/ has {len(eligible_root)} eligible raster(s) but 0 hung — {ban}"
        ]
    # Root emptied into _unused while eligible stock ≥3
    if len(eligible_all) >= 3 and len(eligible_root) == 0:
        n_unused_eligible = len(eligible_all)
        return [
            f"images/_unused/ holds {n_unused_eligible} eligible raster(s) and outline "
            f"hangs 0 — {ban} (dirty-only stock ignored; unused-folder bypass forbidden)"
        ]
    return []


def idle_source_image_errors(
    project: Path,
    outline: dict,
    *,
    layout_lines: list[str] | None = None,
    template: str = "beta",
) -> list[str]:
    """Hang user-provided eligible rasters — floor + idle absorb.

    # Audit: F-64 / F-64b (ticket ids stay in comments only — never agent ERROR text)

    - Eligible = document rasters minus dirty (logo/QR/tiny/decorative).
    - Floor = min(eligible, max(6, n_content)) when content pages known;
      else min(eligible, 6). Never below the old min(eligible,6) floor.
    - ERROR if hung_eligible < floor when eligible ≥ 3.
    - Idle≥2 while ≥1 absorbable 0-slot content page remains → ERROR
      (源图充足优先配图页 — hang more correctly, do not leave stock idle).
    - Extra hung beyond VL_MAX may use filename/size stubs. VL_MAX only caps API.
    """
    from image_eligibility import list_eligible_names, must_hang_floor
    from user_constraints import user_chose_image_count

    if user_chose_image_count(project):
        return []
    eligible = list_eligible_names(project, include_unused=False)
    if len(eligible) < 3:
        return []
    eligible_set = set(eligible)
    pages = [p for p in content_pages(outline) if isinstance(p, dict)]
    hung_names: set[str] = set()
    photo_pages = 0
    absorbable_zero = 0
    for i, p in enumerate(pages):
        hung_names |= page_hung_image_names(p) & eligible_set
        v = ""
        if layout_lines is not None and i < len(layout_lines):
            v = expand_variant(layout_lines[i], template)
        if not v:
            v = expand_variant(
                str(p.get("variant") or p.get("layout") or "").strip(), template
            )
        slots = _photo_slot_count(v, page=p)
        if slots > 0:
            photo_pages += 1
        elif _page_can_absorb_photo(p, v):
            absorbable_zero += 1
    floor = must_hang_floor(
        len(eligible),
        n_content=_hang_capacity_page_count(pages, layout_lines, template),
    )
    hung_n = len(hung_names)
    idle_n = len(eligible) - hung_n
    errors: list[str] = []
    if hung_n < floor:
        errors.append(
            f"eligible images={len(eligible)}, hung={hung_n}, must_hang≥{floor} "
            f"(min(eligible, max(6, absorbable_or_photo_pages)); VL_MAX separate — "
            f"hang user stock first, VL stubs OK beyond 6). "
            f"photo-slot pages={photo_pages}, absorbable_0slot={absorbable_zero}. "
            f"Pre-hang by filename; after VL only patch ERROR pages. "
            f"Dirty logo/QR/tiny do not count. slots==imgs; do not dump related into _unused."
        )
    # still idle while 0-slot pages can become photo pages (audit F-64b)
    if idle_n >= 2 and absorbable_zero >= 1:
        errors.append(
            f"{idle_n} idle eligible user image(s) with {absorbable_zero} "
            f"0-slot content page(s) that can absorb photos — upgrade those pages to "
            f"photo-slot variants (左文右图/通栏/主图配图/配图…) and hang "
            f"(slots==hung; no body invent; prefer user file stock over empty 强调/步骤)"
        )
    return errors


def _hang_capacity_page_count(
    pages: list,
    layout_lines: list[str] | None,
    template: str | None,
) -> int:
    """Content pages that already have photo slots or can absorb a 1-slot face."""
    n = 0
    for i, p in enumerate(pages):
        if not isinstance(p, dict):
            continue
        v = ""
        if layout_lines is not None and i < len(layout_lines):
            v = expand_variant(layout_lines[i], template)
        if not v:
            v = expand_variant(
                str(p.get("variant") or p.get("layout") or "").strip(), template
            )
        if _photo_slot_count(v, page=p) > 0 or _page_can_absorb_photo(p, v):
            n += 1
    return n


def _page_can_absorb_photo(page: dict, variant: str) -> bool:
    """True when a 0-slot content page can become a 1-slot photo face without inventing body."""
    if not isinstance(page, dict):
        return False
    v = (variant or "").strip()
    if v.startswith("表格页") or v.startswith("图表页"):
        return False
    if page.get("table_data") or page.get("table_rows"):
        return False
    if _page_has_chart_fuel(page):
        return False
    nsec = len([s for s in (page.get("sections") or []) if isinstance(s, (dict, str))])
    if nsec < 1:
        return False
    return True


def page_role_variant_warnings(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """F-31a: WARN when page_role disagrees with layout_raw variant (never ERROR in v1)."""
    role = str(page.get("page_role") or page.get("role") or "").strip().lower()
    if not role or role in ("other", "agenda"):
        return []
    v = variant or ""
    needles = _PAGE_ROLE_CONFLICTS.get(role)
    if not needles:
        return []
    for needle in needles:
        if needle in v:
            return [
                f"{page_label}: page_role={role!r} conflicts with variant {v!r} — "
                f"pick a matching layout (see planning.md / F-31 Spec appendix A)"
            ]
    return []


def _section_heading(sec: dict | str) -> str:
    if isinstance(sec, str):
        return sec.strip()
    if not isinstance(sec, dict):
        return ""
    return str(sec.get("section_title") or sec.get("title") or "").strip()


_PAGE_TITLE_PLACEHOLDER_RE = re.compile(
    r"^(?:"
    r"第\s*\d+\s*页"
    r"|P\s*\d+"
    r"|Page\s*\d+"
    r"|Slide\s*\d+"
    r"|标题|页标题|未命名(?:演示)?"
    r"|Untitled|Title"
    r"|请输入标题|点击添加标题|内容页"
    r")$",
    re.I,
)


def page_chrome_title_errors(page: dict, page_label: str = "P?") -> list[str]:
    """Content-page chrome title must be real text (not empty / 第N页).

    ``section_title`` is the card heading. Empty ``pages[].title`` yields a blank
    ``<g id="header">`` and the PPT looks like every page title is missing.
    """
    title_s = str(page.get("title") or "").strip()
    if not title_s:
        return [
            f"{page_label}: title is empty — write pages[].title (page chrome / 页眉). "
            f"section_title is the card heading, not the page title (F-35)"
        ]
    if _PAGE_TITLE_PLACEHOLDER_RE.fullmatch(title_s):
        return [
            f"{page_label}: title {title_s!r} is a placeholder — write a real page title "
            f"(F-35)"
        ]
    return []


def layout_semantics_errors(page: dict, variant: str, page_label: str = "P?") -> list[str]:
    """Hard ERROR gates: 宜忌栏序、假「对比N」、标题与变体语义冲突（F-23）."""
    errors: list[str] = []
    v = variant or ""

    for key in ("column_tags", "table_headers", "column_labels"):
        vals = page.get(key) or []
        if not isinstance(vals, list):
            continue
        for item in vals:
            s = str(item or "").strip()
            if re.fullmatch(r"对比\s*[1-9]", s):
                errors.append(
                    f"{page_label}: {key} has placeholder {s!r} — use real column names "
                    f"(never default 对比N)"
                )

    title = str(page.get("title") or "")
    title_s = title.strip()
    errors.extend(page_chrome_title_errors(page, page_label))
    if "对比" in v and "前后对比" not in v and any(
        k in title for k in ("宜忌", "宜与忌", "Do's", "Don't")
    ):
        errors.append(
            f"{page_label}: title suggests 宜忌 but variant is 二栏页-对比 — switch to 二栏页-宜忌"
        )
    if "宜忌" in v and (
        " VS " in title.upper() or " vs " in title or ("对比" in title and "宜忌" not in title)
    ):
        errors.append(
            f"{page_label}: title suggests compare but variant is 二栏页-宜忌 — switch to 二栏页-对比"
        )

    # 左=宜(绿) / 右=忌(红)：痛点写在左、期望写在右 = 语义反了（0807-5/cmit P3）
    # After F-24 autofix this should be rare; still hard-fail if unfixed.
    if "宜忌" in v:
        secs = [s for s in (page.get("sections") or []) if isinstance(s, (dict, str))]
        if len(secs) >= 2:
            left = _section_heading(secs[0])
            right = _section_heading(secs[1])
            if dodont_headings_swapped(left, right):
                errors.append(
                    f"{page_label}: 二栏页-宜忌 section order looks swapped "
                    f"(left={left!r} 痛点/忌-like, right={right!r} 期望/宜-like) — "
                    f"left must be 宜, right must be 忌 (run normalize_outline autofix)"
                )
    return errors


def layout_svg_gate_errors(
    page: dict, variant: str, template: str, page_label: str = "P?"
) -> list[str]:
    """Dry-render content pages — stub 占位/对比N / empty 洞察 must ERROR before scaffold.

    0923 K批：stub 检查扩到全部内容变体。二栏页-陈述/前后对比 单 section、
    三栏页-* 少 section 时渲染器画「补全 points[]」占位——此前只在 convert 的
    svg_quality_lite 拦（16-03-14/16-03-39 实证：validate 全绿、出片被拦，
    弱引擎在步骤4 无法自救造 section）。前置到 validate：早三个阶段点名，
    模型把现有 points 重分区成足数 sections 即可，禁新造内容。
    """
    fam_gated = any(k in (variant or "") for k in ("表格", "图表"))
    if not fam_gated and not (variant or "").strip():
        return []
    try:
        from beta_layouts import apply_theme, render_page, restore_theme, snapshot_theme
    except ImportError:
        return []
    theme = load_theme(template)
    snap = snapshot_theme()
    svg = ""
    try:
        apply_theme(template, theme, bg_href=None)
        brief = dict(page) if isinstance(page, dict) else {"title": str(page), "sections": []}
        brief["variant"] = variant
        brief["theme"] = template
        norm_secs = []
        for s in brief.get("sections") or []:
            if isinstance(s, dict):
                s = dict(s)
                if not str(s.get("section_title") or "").strip():
                    t = str(s.get("title") or "").strip()
                    if t:
                        s["section_title"] = t
                norm_secs.append(s)
            else:
                norm_secs.append({"section_title": str(s), "desc": str(s)})
        brief["sections"] = norm_secs
        try:
            svg = render_page(brief, 1)
        except (SystemExit, ValueError, KeyError, TypeError, AttributeError) as exc:
            if fam_gated:
                return [f"{page_label}: render gate failed — {exc}"]
            return []  # 0923 K批：非表格/图表 dry-render 失败静默——只扩 stub 检查不扩硬错
        except Exception as exc:  # noqa: BLE001 — gate must not crash validate
            if fam_gated:
                return [f"{page_label}: render gate failed — {exc}"]
            return []
    finally:
        restore_theme(snap)
    errors: list[str] = []
    if re.search(r"补全\s*(?:points|desc|tags|sections)", svg, re.I):
        errors.append(
            f"{page_label}: 变体「{variant}」渲染出补全占位 stub — sections 数不足"
            "该变体槽位（二栏页-陈述/前后对比 等 2 栏变体需 2 sections、三栏页-* 需 3）："
            "把现有 points 原样重分区成足数 sections（每节配短标题，内容禁新造）后重验"
        )
    if re.search(r">对比[1-6]</text>", svg) or re.search(
        r">[①②③④⑤⑥]\s*对比[1-6]<", svg
    ):
        errors.append(
            f"{page_label}: rendered placeholder 对比N — bind table_headers / column_tags "
            f"(never default 对比N)"
        )
    if ">洞察</text>" in svg or ">总述</text>" in svg:
        marker = ">总述</text>" if ">总述</text>" in svg else ">洞察</text>"
        after = svg.split(marker, 1)[-1][:500]
        if not re.search(r"<text[^>]*>[^<\s][^<]{2,}</text>", after):
            errors.append(
                f"{page_label}: empty 总述/洞察 band in render — omit strip when no insight/quote"
            )
    return errors


def _section_fuel_errors(
    page: dict,
    page_label: str = "P?",
    *,
    variant: str | None = None,
    project: Path | None = None,
) -> list[str]:
    """节级点数/desc 门 —— save_outline 前移与 validate 同源（SSOT 单一实现）。

    有几条算几条：点数地板只对结构族开口（``_density_need_for_variant``
    >0 —— 格子会空才必须凑齐）；叙述族不逼条数，密度由 desc 与选句门兜住。
    desc 门只在 fuel≤2 的真空心开口，文案=照抄整句（自然够长）——禁数字数，
    微阈值（差一两个字过线）只会诱发一轮轮无效补字。表页/真图表页豁免同旧规。
    """
    # 大纲轻约束：密度硬门默认关闭（设 AIPPT_LEGACY_OUTLINE_GATES=1 恢复）
    if (os.environ.get("AIPPT_LEGACY_OUTLINE_GATES") or "").strip() not in {
        "1", "true", "yes", "on",
    }:
        return []
    errors: list[str] = []
    pt = str(page.get("page_type") or "").lower()
    mother = mother_of_variant(variant) if variant else ""
    if (
        page.get("table_data")
        or page.get("table_rows")
        or page.get("table_headers")
        or pt in ("table", "表格")
        or mother == "表格页"
    ):
        return errors

    chart = page.get("chart") if isinstance(page.get("chart"), dict) else {}
    # Only real 图表页 with chart fuel waives list-fuel. Do NOT use page_type=chart /
    # empty metrics / hung images — those falsely skip dense on 左文右图/强调.
    has_chart_fuel = bool(
        (mother == "图表页" or str(variant or "").startswith("图表页"))
        and _page_has_chart_fuel(page)
    )
    if has_chart_fuel:
        return errors

    need = _density_need_for_variant(variant)
    min_desc = _min_desc_chars(variant)
    # F-31 dense: chips (tags) do not satisfy the points floor — count points/steps/subs only
    dense_card = density_profile() == "dense" and bool(variant) and _variant_wants_layered_card(variant)

    secs = page.get("sections") or []
    v = str(variant or "")
    # 0922 C 批：同页 desc 重复登记（两节总述一模一样=照抄同一条池句）
    seen_descs: dict[str, int] = {}
    # 左文右图 S2 = right photo caption plate (no card stack). Skip list-fuel only.
    # 通栏配图 S1 = hero image; dense applies to later commentary sections.
    skip_list_fuel_secs: set[int] = set()
    if "左文右图" in v or "左图右文" in v:
        skip_list_fuel_secs.add(2)
    if "通栏配图" in v:
        skip_list_fuel_secs.add(1)

    for j, sec in enumerate(secs, 1):
        if not isinstance(sec, dict):
            continue
        if sec.get("cells") or sec.get("row"):
            continue
        if variant and "指标对" in variant and j == 1 and sec.get("metric"):
            continue
        if j in skip_list_fuel_secs:
            continue
        if dense_card:
            fuel = sum(1 for p in (sec.get("points") or []) if str(p).strip())
            fuel += sum(
                1
                for x in (sec.get("steps") or [])
                if (str(x).strip() if not isinstance(x, dict) else str(x.get("title") or x.get("desc") or "").strip())
            )
            for sub in sec.get("subsections") or []:
                if isinstance(sub, dict):
                    if str(sub.get("title") or sub.get("desc") or "").strip():
                        fuel += 1
                elif str(sub).strip():
                    fuel += 1
        else:
            fuel = _section_list_fuel(sec)
        desc = (sec.get("desc") or "").strip()
        # 0922 C 批：desc 质量门——图注/编号碎片混进总述（ses 14-05-56 实证
        # 「图2：豆包…」「2.豆包…」类照抄）与同页两节一模一样 desc。
        if len(desc) >= 6:
            if _DESC_JUNK_RE.match(desc):
                errors.append(
                    f"{page_label}.S{j}: desc 是图注/编号碎片（「{desc[:16]}…」）— "
                    f"换 source_map 对应 P 段正文整句，禁图注/编号行照抄"
                )
            elif len(desc) >= 12 and desc in seen_descs:
                errors.append(
                    f"{page_label}.S{j}: desc 与 S{seen_descs[desc]} 一模一样 — "
                    f"每节总述各写一句（对应 P 段不同原句照抄，禁同句复用）"
                )
            else:
                seen_descs[desc] = j
        # 覆盖率/选句/密度：写作指引，不设脚本门。
        # 本函数仅存 autofix 评分用途。
        # 全空节：叙述族（need=0）归 schema heal 管不点名（同旧规）；结构族
        # （need>0）0922 C 批起必须点名——原跳过口径让 P1/P6 三节空架子静默出片。
        if len(desc) < 5 and fuel == 0 and not need:
            continue
        if need and fuel < need:
            kind = "points/steps/subsections" if dense_card else "points/steps/tags/subsections"
            errors.append(
                f"{page_label}.S{j}: 结构格子缺条 — {v or '本页'} 需 ≥{need} 条{kind}"
                f"（现 {fuel} 条，格子会空）"
            )
        elif min_desc and len(desc) < min_desc:
            errors.append(
                f"{page_label}.S{j}: desc 空薄（{len(desc)} 字，条目 {fuel} 条）"
            )
    return errors


def content_density_errors(
    page: dict,
    page_label: str = "P?",
    *,
    variant: str | None = None,
    project: Path | None = None,
    sections_as_warnings: bool = False,
) -> list[str]:
    """Require real list fuel from source — engine will not invent bullets/KPI copy.

    节级缺口抽到 ``_section_fuel_errors``（save_outline 前移与 autofix 候选评估
    同一份）。``sections_as_warnings=True``（validate_outline / validate_layout 用）：
    节级缺口降 WARN 不拦、不进 PATCH 提示——内容/格式类 ERROR 只活在 save 期
    （源文在手=抄写题）；validate 期模型手里没全文，逼它补只会凭记忆编。
    降 WARN 时不传 project，不消耗打回波数。页级检查
    （enrichment / 挂图 / 片感 / 宜忌配对）仍走 ERROR。
    """
    errors: list[str] = []
    if sections_as_warnings:
        for e in _section_fuel_errors(page, page_label, variant=variant):
            print(f"WARN: [validate 降级·save 期已拦] {e}", file=sys.stderr)
    else:
        errors.extend(
            _section_fuel_errors(page, page_label, variant=variant, project=project)
        )
    variant = variant or ""
    secs = page.get("sections") or []

    # Page-level enrichment: avoid "two titles + thin cards" with no chips/insight/quote
    if variant and (
        _variant_wants_layered_card(variant)
        or any(
            k in variant
            for k in (
                "强调",
                "论点",
                "配图",
                "二栏页-2",
                "横幅",
                "宜忌",
                "前后对比",
                "SWOT",
                "漏斗",
                "飞轮",
                "流程",
                "行动清单",
                "架构",
                "三栏页-2",
            )
        )
    ):
        page_tags = [t for t in (page.get("tags") or []) if str(t).strip()]
        sec_tags = sum(
            1
            for s in secs
            if isinstance(s, dict)
            for t in (s.get("tags") or [])
            if str(t).strip()
        )
        has_enrich = bool(
            str(page.get("insight") or "").strip()
            or str(page.get("quote") or "").strip()
            or str(page.get("lead") or "").strip()
            or len(page_tags) >= 2
            or sec_tags >= 2
        )
        if not has_enrich:
            errors.append(
                f"{page_label}: {variant} needs page/section tags (≥2) or insight/quote/lead "
                f"— add chips or a title-under 总览 so the page is not two titles + empty cards"
                + (" (F-28 layered card)" if _variant_wants_layered_card(variant) else "")
            )

    # Visual fuel: photo-slot variants must hang rasters (see photo_slot_coverage_errors).
    # Decorative infographic is off by default — 0-slot faces (强调/步骤/…) use dense text only.
    if variant and _photo_slot_count(variant, page=page) > 0:
        has_raster = bool(page.get("images") or page.get("fallback_images")) or any(
            isinstance(s, dict) and (s.get("img") or s.get("images")) for s in secs
        )
        if not has_raster and not (
            str(variant).startswith("图表页") and _page_has_chart_fuel(page)
        ):
            n = _photo_slot_count(variant, page=page)
            errors.append(
                f"{page_label}: {variant} needs {n} hung image(s) — mount "
                f"images[]/section.img or switch to a 0-slot layout "
                f"(F-32 · layout-by-image-count); do not use empty photo bands"
            )

    if variant and "片感" in variant:
        page_tags = [t for t in (page.get("tags") or []) if str(t).strip()]
        rich = any(_section_list_fuel(s) >= 3 for s in secs if isinstance(s, dict))
        if len(page_tags) < 2 and not rich:
            errors.append(
                f"{page_label}: 二栏页-片感 needs page tags (≥2) or each section ≥3 points/tags "
                f"— write real chip/point labels (dense); do not use decorative vector / visual:infographic"
            )
    if variant and ("宜忌" in variant or "对比" in variant or "前后对比" in variant):
        for j, sec in enumerate(secs, 1):
            if not isinstance(sec, dict):
                continue
            fuel = _section_list_fuel(sec)
            desc = (sec.get("desc") or "").strip()
            if fuel < 2 and len(desc) < 20:
                errors.append(
                    f"{page_label}.S{j}: {variant} needs ≥2 points/tags/steps (or a long desc) "
                    f"— empty columns leave a blank lower half"
                )
    return errors


# 0923 J批：轨道标签型版式的栏标题字数预算（与 beta_layouts 各 chars_fit 预算
# 对齐；超预算渲染会截断兜底，这里是前置提醒让模型写 outline 时就缩短）
_RAIL_TITLE_BUDGETS = {
    "三栏页-步骤": 30,  # layout_steps: chars_fit(368, 11)
    "三栏页-漏斗": 15,  # layout_funnel_stages: chars_fit(w*0.42, 15)
    "时序演进页-甘特": 14,  # layout_gantt: chars_fit(label_w-40, 14)
}
_TAG_BUDGET = 14  # icon 药丸 tag 预算（药丸实宽普遍 chars_fit(cw-32,13)≈15-17，取安全下限）


def validate_outline(path: Path) -> int:
    data = read_json(path)
    project = path.parent
    # 快速档：禁止 SVG 厚门硬拦 + autofix 改 variant（烧 patch、不改 pptxgen 成片）
    try:
        from fast_outline_gate import (
            collect_fast_outline_validate,
            is_project_fast_mode,
        )

        _fast = is_project_fast_mode(project) or bool(
            str(data.get("style_recipe") or "").strip()
        )
    except Exception:  # noqa: BLE001
        _fast = False
    if _fast:
        schema_changed = canonicalize_pages_key(data)
        if schema_changed:
            from pipeline_state import stamp_outline

            stamp_outline(data, "postprocess")
            write_json(path, data)
            data = read_json(path)
        pages = get_outline_pages(data)
        if not pages:
            print("ERROR: outline has no pages", file=sys.stderr)
            return 1
        from user_constraints import compact_chrome as _uc_compact

        errors, warnings = collect_fast_outline_validate(project, data)
        ch_errs, ch_warns = _chapter_structure_errors(
            data, compact_chrome=_uc_compact(project)
        )
        errors.extend(ch_errs)
        warnings.extend(ch_warns)
        for w in warnings:
            print(f"WARN: {w}", file=sys.stderr)
        if errors:
            for e in errors:
                print(f"ERROR: {e}", file=sys.stderr)
            emit_validate_patch_hints(
                project, "\n".join(f"ERROR: {e}" for e in errors)
            )
            return 1
        print(
            "OK: fast mode — validate_outline 仅导出契约硬拦"
            "（已跳过 SVG 覆盖率/密度/变体 autofix）",
            file=sys.stderr,
        )
        return 0

    layout_path = path.parent / "layout_raw.txt"
    layout_lines = None
    if layout_path.is_file():
        layout_lines = [
            ln.strip()
            for ln in layout_path.read_text(encoding="utf-8").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
    schema_changed = canonicalize_pages_key(data)
    if autofix_outline(path.parent, data, layout_lines=layout_lines) or schema_changed:
        from pipeline_state import stamp_outline
        stamp_outline(data, "postprocess")  # provenance + content digest
        write_json(path, data)
        data = read_json(path)
    pages = get_outline_pages(data)
    if not pages:
        print("ERROR: outline has no pages", file=sys.stderr)
        return 1
    errors = []
    warnings = []
    _outline_ground_corpus = load_grounding_corpus(path.parent)
    if (data.get("title") or "").strip() in ("", "未命名演示"):
        warnings.append("deck title is 未命名演示 — set top-level title or meta.title before render_cover")
    for i, p in enumerate(pages, 1):
        if is_non_content_page(p):
            errors.append(
                f"P{i}: page_type={p.get('page_type')!r} must not be in outline.pages — "
                f"use meta + render_cover / render_toc / render_end (run normalize_outline to strip)"
            )
            continue
        secs = p.get("sections") or []
        nsec = len(secs)
        pt = str(p.get("page_type") or "").lower()
        has_table = bool(p.get("table_data") or p.get("table_rows") or pt in ("table", "表格"))
        chart = p.get("chart") if isinstance(p.get("chart"), dict) else {}
        has_chart = bool(
            chart.get("series") or chart.get("panels") or chart.get("groups") or pt in ("chart", "图表")
        )
        # Architecture only by explicit type/motif — never by「架构」in title alone
        # (would false-ERROR chart pages titled「系统架构对比」)
        motif = str(p.get("page_motif") or p.get("motif") or "").lower()
        is_arch = pt in ("architecture", "架构") or motif in ("architecture", "arch", "架构")
        # Exact slot match is validate_layout's job; outline only gates a sane range.
        if has_table:
            if nsec and not (1 <= nsec <= 8):
                errors.append(f"P{i}: table page sections should be 1–8 (got {nsec})")
        elif has_chart:
            if not (1 <= nsec <= 5):
                errors.append(f"P{i}: chart page needs 1–5 sections (got {nsec})")
        elif is_arch:
            if not (2 <= nsec <= 4):
                errors.append(
                    f"P{i}: architecture needs 2–4 sections (left + modules, got {nsec}); "
                    f"put modules in sections[] (section_right is merged by normalize_outline)"
                )
        elif not (1 <= nsec <= 8):
            errors.append(
                f"P{i}: need 1–8 sections (got {nsec}); "
                f"exact slot count enforced at validate_layout"
            )
        elif nsec not in (2, 3, 4, 6, 8):
            warnings.append(
                f"P{i}: {nsec} sections — pick a matching layout_raw variant "
                f"(validate_layout enforces slots; see layout-data-contract.md)"
            )
        for t in (p.get("tags") or []):  # 页级 tags 同走药丸预算（chips 两源之一）
            t = str(t).strip()
            if len(t) > _TAG_BUDGET:
                errors.append(
                    f"P{i}: tag「{t}」{len(t)} 字超药丸预算 {_TAG_BUDGET} 字 — "
                    f"提炼压缩（如「统一管控平台建设」→「管控平台」），禁止截断"
                )
        for j, s in enumerate(secs, 1):
            if not isinstance(s, dict):
                continue
            if s.get("cells") or s.get("row"):
                continue
            page_variant = str(
                p.get("variant")
                or p.get("layout")
                or (
                    layout_lines[i - 1]
                    if layout_lines is not None and (i - 1) < len(layout_lines)
                    else ""
                )
                or ""
            )
            # 左文右图 S2 / 通栏配图 S1 = photo caption plate — no dense desc/points floor here
            if _points_gate_exempt(page_variant, j):
                continue
            desc = (s.get("desc") or "").strip()
            # 时机论：desc 空薄/选句格式是内容门，只活在 save 期（源文在手）。
            # validate 期降 WARN——不拦、不进 PATCH 提示（save 已拦过，这里是残留可见性）。
            if len(desc) < 5:
                warnings.append(f"P{i}.S{j}: desc too short (save 期门)")
            # 0923 J批(用户拍板)：轨道标签超预算=ERROR，一律模型提炼压缩（保语义
            # 改写），渲染器禁止截断兜底——超预算标题渲染为空会被 svg_quality_lite
            # 拦 convert，两级门都指向同一个动作：压缩标题
            rail_cap = _RAIL_TITLE_BUDGETS.get(page_variant)
            sec_title_len = len(str(s.get("title") or s.get("dim") or "").strip())
            if rail_cap and sec_title_len > rail_cap:
                errors.append(
                    f"P{i}.S{j}: 栏标题 {sec_title_len} 字超「{page_variant}」轨道预算 "
                    f"{rail_cap} 字 — patch 时提炼压缩标题到 {rail_cap} 字内（保关键语义的"
                    "改写，如「场景一：运行时安全防护」→「运行时防护」；禁止截断省略）"
                )
            # 0923 J批(红线)：icon 药丸 tag 超预算=ERROR（渲染不截断，超预算药丸
            # 被空标签守卫丢弃=静默丢内容，必须前置逼模型提炼）
            for t in (s.get("tags") or []):
                t = str(t).strip()
                if len(t) > _TAG_BUDGET:
                    errors.append(
                        f"P{i}.S{j}: tag「{t}」{len(t)} 字超药丸预算 {_TAG_BUDGET} 字 — "
                        f"提炼压缩（如「统一管控平台建设」→「管控平台」），禁止截断"
                    )
            # Anti-hollow: catch slogan-only points before layout_raw exists
            # 覆盖率/选句/密度：写作指引，不设脚本门。
        # Real density: points/steps/tags from source (no engine invention)
        layout_v = (
            layout_lines[i - 1]
            if layout_lines is not None and (i - 1) < len(layout_lines)
            else None
        )
        errors.extend(
            page_grounding_errors(
                p,
                f"P{i}",
                corpus=_outline_ground_corpus,
                variant=str(p.get("variant") or p.get("layout") or layout_v or "") or None,
            )
        )
        errors.extend(lead_slot_errors(p, page_label=f"P{i}"))
        # Title claims N items but sections/table rows differ (e.g. 四大挑战 with 3 sections)
        title = str(p.get("title") or "")
        implied = None
        for pat, n in (
            (r"四[大项个条栏步]", 4),
            (r"三[大项个条栏步]", 3),
            (r"五[大项个条栏步]", 5),
            (r"两[大项个条栏步]|双[栏项]", 2),
        ):
            if re.search(pat, title):
                implied = n
                break
        if implied is not None:
            nsec = len(secs)
            nrows = len(p.get("table_data") or p.get("table_rows") or [])
            count = nrows if (p.get("table_data") or p.get("table_rows")) else nsec
            if count and count != implied:
                warnings.append(
                    f"P{i}: title suggests {implied} items but outline has {count} "
                    f"sections/rows — thicken outline or rename title"
                )
        # table completeness hints
        is_table = (
            p.get("page_type") == "table"
            or p.get("table_data")
            or p.get("table_rows")
            or p.get("table_headers")
        )
        if is_table:
            has_structured = bool(p.get("table_data") or p.get("table_rows"))
            has_pipe = any("|" in (s.get("desc") or "") for s in secs)
            has_cells = any(s.get("cells") or s.get("row") for s in secs)
            if not (has_structured or has_pipe or has_cells):
                errors.append(
                    f"P{i}: table page needs table_data (or desc with '|' cells); "
                    "plain paragraphs become [缺] placeholders in SVG"
                )
    # F-82: chapter grouping (总分结构) gates — K02 compact when user_constraints set
    from user_constraints import (
        compact_chrome as _uc_compact,
        user_constraint_errors,
        user_constraint_warnings,
    )

    ch_errs, ch_warns = _chapter_structure_errors(
        data, compact_chrome=_uc_compact(path.parent)
    )
    errors.extend(ch_errs)
    warnings.extend(ch_warns)
    errors.extend(user_constraint_errors(path.parent, data))
    warnings.extend(user_constraint_warnings(path.parent, data))
    # Zero-hung is an effect accident (incl. dumping all rasters into _unused)
    errors.extend(zero_hung_source_image_errors(path.parent, data))
    # Source images present but never / barely mounted → sparse decks (F-20)
    img_dir = path.parent / "images"
    if img_dir.is_dir():
        disk_imgs = _list_raster_names(img_dir)
        if disk_imgs:
            disk_set = set(disk_imgs)
            content_pages = [p for p in pages if not is_non_content_page(p)]
            hung_names: set[str] = set()
            mounted_pages = 0
            for p in content_pages:
                page_hung = page_hung_image_names(p) & disk_set
                if page_hung:
                    mounted_pages += 1
                    hung_names |= page_hung
            if mounted_pages == 0:
                # ≥3 already ERROR'd by zero_hung_source_image_errors (root or _unused)
                if len(disk_imgs) < 3:
                    warnings.append(
                        f"images/ has {len(disk_imgs)} file(s) but no page references them — "
                        f"set page images[] or section.img (e.g. ../images/{disk_imgs[0]}) "
                        f"on 配图/架构/片感/图表页; otherwise deck looks empty of source photos"
                    )
            else:
                # 用户已选配图档（含 lite≤2 页）时，不再用「盘图张数→最少挂几页」硬地板
                # （与 idle_source_image_errors / user_chose_image_count 同口径）。
                from user_constraints import user_chose_image_count

                if not user_chose_image_count(path.parent):
                    # Coverage floor: with enough assets, spread across pages (not one lonely mount)
                    min_pages = 1
                    if len(disk_imgs) >= 4 and len(content_pages) >= 6:
                        min_pages = 2
                    if len(disk_imgs) >= 8 and len(content_pages) >= 8:
                        min_pages = 3
                    if mounted_pages < min_pages:
                        errors.append(
                            f"images/ has {len(disk_imgs)} file(s) but only {mounted_pages} page(s) mount them "
                            f"(need ≥{min_pages}) — hang 源图 on 配图/架构/片感/对比 pages; "
                            f"unmounted pages: hang 文档图/联网检索图, or switch to 0-slot + dense; "
                            f"do not use decorative vector / visual:infographic"
                        )
                # Idle files still on disk after some mounts → hard ERROR when stock is rich
                # （内部已对 user_chose_image_count 直接放行）
                errors.extend(
                    idle_source_image_errors(path.parent, data, layout_lines=None)
                )
    # F-96 mount audit (advisory; after autofix so its own mounts are judged too)
    warnings.extend(_img_mount_audit(path.parent, data))
    # 覆盖率/选句/密度：写作指引，不设脚本门；
    # 离线诊断走 CLI coverage_gate.py（fabricated_numbers 数据真实性红线仍在）。
    for w in warnings:
        print(f"WARN: {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        emit_validate_patch_hints(
            path.parent, "\n".join(f"ERROR: {e}" for e in errors)
        )
        return 1
    print(f"OK: outline {len(pages)} pages")
    return 0


# Variant display slots — when outline sections exceed slots, content is dropped/blank.
# Do NOT "fix" by inventing duplicate pages; thicken fields or pick matching variant once.
_VARIANT_SLOTS = {
    "二栏页-1": 2,
    "二栏页-2": 2,
    "二栏页-配图": 2,
    "二栏页-左文右图": 2,
    "二栏页-强调": 2,
    "二栏页-对比": 2,
    "二栏页-前后对比": 2,
    "二栏页-陈述": 2,
    "二栏页-宜忌": 2,
    "二栏页-论点": 2,
    "二栏页-片感": 2,
    "二栏页-指标对": 2,
    "二栏页-架构": 4,  # left + up to 3 modules
    "三栏页-1": 3,
    "三栏页-2": 3,
    "三栏页-配图": 3,
    "三栏页-主图配图": 3,  # left main photo + up to 3 right text cards (photo slots still 1)
    "三栏页-强调": 3,
    "三栏页-指标": 3,
    "三栏页-步骤": 3,
    "三栏页-流程": 3,
    "三栏页-风险色": 3,
    "三栏页-横幅": 3,
    "三栏页-漏斗": 3,
    "三栏页-行动清单": 3,
    "四栏页-1": 4,
    "四栏页-2": 4,
    "四栏页-左图右文": 6,
    "四栏页-矩阵": 4,
    "四栏页-SWOT": 4,
    "四栏页-指标": 4,
    "四栏页-图标网格": 4,
    "时序演进页": 4,
    "时序演进页-标准": 4,
    "时序演进页-密阶段": 4,
    "时序演进页-竖向": 4,
    "时序演进页-甘特": 4,
}


def _slots_for_variant(variant: str) -> int | None:
    if variant in _VARIANT_SLOTS:
        return _VARIANT_SLOTS[variant]
    mother = mother_of_variant(variant)
    defaults = {"二栏页": 2, "三栏页": 3, "四栏页": 4, "时序演进页": 4}
    return defaults.get(mother)  # chart/table → None (flexible)


def _slot_hint(slots: int) -> str:
    return {2: "二栏页-*", 3: "三栏页-*", 4: "四栏页-* / 时序演进页-*", 6: "四栏页-左图右文"}.get(
        slots, f"{slots}-slot variant"
    )


def page_slot_errors(variant: str, page: dict, page_label: str = "P?") -> list[str]:
    """Hard capacity checks shared by validate_layout and scaffold.

    insight / tags never fill a card slot. Empty cards are skipped in render —
    underfill must be fixed in outline or by picking a matching variant, never by
    hand-editing SVG.
    """
    errors: list[str] = []
    nsec = len(page.get("sections") or [])
    slots = _slots_for_variant(variant)
    mother = mother_of_variant(variant)
    if slots is None:
        return errors
    # Flexible skeletons: architecture packs left+modules; timeline/gantt 2–6; icon grid 4–8
    # 主图配图: 1 photo + 2–3 right text cards (slots dict = 3 max)
    if (
        variant == "二栏页-架构"
        or variant == "三栏页-主图配图"
        or mother == "时序演进页"
        or "图标网格" in (variant or "")
    ):
        if "图标网格" in (variant or ""):
            lo, hi = 4, 8
        elif variant == "三栏页-主图配图":
            lo, hi = 2, 3
        elif "甘特" in (variant or ""):
            lo, hi = 2, 6
        else:
            lo, hi = 2, slots
        if nsec < lo:
            errors.append(
                f"{page_label}: {variant!r} needs ≥{lo} sections (got {nsec}) — "
                f"put left panel + right modules in sections[] "
                f"(section_right is merged by normalize_outline). "
                f"Do not hand-edit SVG."
            )
        elif nsec > hi:
            errors.append(
                f"{page_label}: {variant!r} shows ≤{hi} slots but outline has {nsec} sections — "
                f"extra content will be dropped. Move overflow into insight/points "
                f"OR pick a matching variant once (do not duplicate pages / hand-edit SVG)."
            )
        return errors
    if nsec > slots:
        errors.append(
            f"{page_label}: variant {variant!r} shows {slots} slots but outline has {nsec} sections — "
            f"extra content will be dropped. Keep layout; move overflow into insight/points "
            f"OR pick a {_slot_hint(nsec)} once (do not duplicate pages / hand-edit SVG)."
        )
    elif nsec < slots:
        errors.append(
            f"{page_label}: {variant!r} needs exactly {slots} sections (got {nsec}). "
            f"Empty cards are skipped — insight does NOT fill a slot. "
            f"Fix before scaffold: add section(s) in outline.json OR switch layout_raw to "
            f"{_slot_hint(nsec)}. Never hand-edit svg_output to invent cards."
        )
    return errors


# ---------- layout ----------

_CARD_FAMILY_VARIANTS = frozenset(
    {
        "二栏页-1",
        "二栏页-2",
        "二栏页-配图",
        "二栏页-左文右图",
        "二栏页-强调",
        "二栏页-论点",
        "三栏页-1",
        "三栏页-2",
        "三栏页-配图",
        "三栏页-主图配图",
        "三栏页-强调",
        "三栏页-横幅",
        "四栏页-1",
        "四栏页-2",
        "四栏页-左图右文",
        "四栏页-指标",
    }
)

# Soft length caps (WARN only; never delete points) — F-25d / F-64
# Dense floor (F-31) is desc≥36 on card family — soft caps must sit ABOVE that floor.
# Sweet spot for card ``desc``: 36–100 chars. Soft WARN ≠ ERROR; do not strip points to clear.
_CHAR_BUDGET_DEFAULT = {
    "title": 28,
    "section_title": 16,
    "desc": 120,
    "point": 80,
    "tag": 12,
}
_CHAR_BUDGET_BY_VARIANT = {
    # Was desc:80 — fought dense≥36 and caused needless rewrite churn (F-64).
    "二栏页-陈述": {"title": 22, "section_title": 12, "desc": 100},
    "二栏页-片感": {"title": 20, "desc": 72},
    "表格页-热力": {"title": 24, "desc": 100},
}


def card_family_ratio_warning(lines: list[str]) -> str | None:
    """Return WARN message when pure-card variants dominate the deck. Soft only."""
    if len(lines) < 6:
        return None
    n_card = sum(1 for v in lines if v in _CARD_FAMILY_VARIANTS)
    ratio = n_card / len(lines)
    if ratio > 0.5:
        return (
            f"card-family ratio {ratio:.0%} ({n_card}/{len(lines)}) > 50% — "
            f"diversify (对比/时序/表图/SWOT/宜忌/漏斗…)"
        )
    return None


def char_budget_warnings(page: dict, variant: str, label: str = "P?") -> list[str]:
    """Soft character budget — WARN only, never strip list fuel (F-19 / F-25 / F-64).

    point 软上限按变体族派生（strategy.md 阈值动态派生：斑马行宽 120 / 窄 80 /
    栏式 84），宽度表单一来源在 ``beta_layouts.point_line_budget``。
    """
    bud = {**_CHAR_BUDGET_DEFAULT, **_CHAR_BUDGET_BY_VARIANT.get(variant or "", {})}
    out: list[str] = []
    try:
        from beta_layouts import point_line_budget as _plb
    except Exception:  # noqa: BLE001
        _plb = None
    t = str(page.get("title") or "")
    if len(t) > bud["title"]:
        out.append(
            f"{label}: title len {len(t)}>{bud['title']} (char_budget WARN; soft only — "
            f"shorten if ellipsis, do NOT delete points)"
        )
    for j, sec in enumerate(page.get("sections") or [], 1):
        if not isinstance(sec, dict):
            continue
        st = str(sec.get("section_title") or sec.get("title") or "")
        if len(st) > bud["section_title"]:
            out.append(
                f"{label}.S{j}: section_title len {len(st)}>{bud['section_title']} "
                f"(char_budget WARN; soft — prefer ≤{bud['section_title']} for chrome)"
            )
        d = str(sec.get("desc") or "")
        if len(d) > bud["desc"]:
            out.append(
                f"{label}.S{j}: desc len {len(d)}>{bud['desc']} (char_budget WARN; "
                f"dense floor≥36, soft cap={bud['desc']}, sweet 36–{bud['desc']} — "
                f"trim only if SVG ellipsis; never delete points to clear this WARN)"
            )
        pts_list = sec.get("points") or []
        point_cap = bud["point"]
        if _plb is not None and pts_list:
            _cpl, _lb, point_cap = _plb(variant, n_points=len(pts_list))
        for pi, p in enumerate(pts_list, 1):
            ps = str(p or "")
            if len(ps) > point_cap:
                out.append(
                    f"{label}.S{j}.p{pi}: point len {len(ps)}>{point_cap} "
                    f"(char_budget WARN; soft — 标题：正文，标题宜短、正文可到软上限；"
                    f"超容量会先被容量门拦下)"
                )
        for ti, tg in enumerate(sec.get("tags") or [], 1):
            ts = str(tg or "")
            if len(ts) > bud["tag"]:
                out.append(
                    f"{label}.S{j}.tag{ti}: tag len {len(ts)}>{bud['tag']} "
                    f"(char_budget WARN; soft)"
                )
    return out


def validate_layout(project: Path, template: str) -> int:
    outline = read_json(project / "outline.json")
    # 快速档：layout_raw / 变体槽位是 SVG 路径；pptxgen 只认 page_motif，厚门硬拦会误烧回合
    try:
        from fast_outline_gate import (
            collect_fast_outline_validate,
            is_project_fast_mode,
        )

        _fast = is_project_fast_mode(project) or bool(
            str(outline.get("style_recipe") or "").strip()
        )
    except Exception:  # noqa: BLE001
        _fast = False
    if _fast:
        from user_constraints import compact_chrome as _uc_compact

        errors, warnings = collect_fast_outline_validate(project, outline)
        ch_errs, ch_warns = _chapter_structure_errors(
            outline, compact_chrome=_uc_compact(project)
        )
        errors.extend(ch_errs)
        warnings.extend(ch_warns)
        for w in warnings:
            print(f"WARN: {w}", file=sys.stderr)
        if errors:
            for e in errors:
                print(f"ERROR: {e}", file=sys.stderr)
            emit_validate_patch_hints(
                project, "\n".join(f"ERROR: {e}" for e in errors)
            )
            return 1
        print(
            "OK: fast mode — validate_layout 跳过 SVG 变体/槽位硬拦"
            f"（template={template}；成片由 assemble --mode fast 验收）",
            file=sys.stderr,
        )
        return 0

    raw = read_text(project / "layout_raw.txt")
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    # F-24: self-heal before gates (idempotent; preserves density layers)
    notes = autofix_outline(project, outline, layout_lines=lines, template=template)
    schema_changed = canonicalize_pages_key(outline)
    if notes or schema_changed:
        from pipeline_state import stamp_outline
        stamp_outline(outline, "postprocess")  # provenance + content digest
        write_json(project / "outline.json", outline)
        outline = read_json(project / "outline.json")
        # Keep layout_raw in lockstep with autofix variant renames (F-32 etc.)
        try:
            lines = sync_layout_raw(project, outline)
        except Exception as ex:
            print(f"WARN: sync_layout_raw after autofix: {ex}", file=sys.stderr)
    all_pages = get_outline_pages(outline)
    pages = content_pages(outline)
    n = len(pages)
    idx = load_recipe_index()
    allowed = set(idx["beta_variants"] if template == "beta" else idx["non_beta_variants"])
    errors = []
    warnings = []
    ground_corpus = load_grounding_corpus(project)
    for i, p in enumerate(all_pages, 1):
        if is_non_content_page(p):
            errors.append(
                f"P{i}: page_type={p.get('page_type')!r} in outline.pages — "
                f"remove it (normalize_outline); cover/toc are not layout_raw rows"
            )
    if len(lines) != n:
        errors.append(
            f"layout lines {len(lines)} != content pages {n} "
            f"(outline.pages must be content-only; cover/toc via render_cover/render_toc)"
        )
    # F-82: structural chapter ERRORs gate scaffold too (WARNs stay outline-side)
    from user_constraints import compact_chrome as _uc_compact, user_constraint_errors

    ch_errs, _ch_warns = _chapter_structure_errors(
        outline, compact_chrome=_uc_compact(project)
    )
    errors.extend(ch_errs)
    errors.extend(user_constraint_errors(project, outline))
    mothers = []
    for i, v in enumerate(lines):
        if v not in allowed:
            # soft: accept mother-only names by expanding to a concrete variant
            if v in idx["mothers"]:
                mothers.append(v)
                expanded = expand_variant(v, template)
                warnings.append(
                    f"L{i+1}: mother-only {v!r} treated as {expanded!r}; prefer full variant name"
                )
                if i < len(pages):
                    page = pages[i]
                    for se in page_slot_errors(expanded, page, page_label=f"P{i+1}"):
                        warnings.append(f"[autofix 两级未能对齐·渲染跳空卡/弃溢出节] {se}")
                    errors.extend(_table_page_errors(expanded, page, f"P{i+1}"))
                    errors.extend(
                        page_grounding_errors(
                            page, f"P{i+1}", corpus=ground_corpus, variant=expanded
                        )
                    )
                    errors.extend(lead_slot_errors(page, f"P{i+1}", variant=expanded))
                    errors.extend(layout_semantics_errors(page, expanded, f"P{i+1}"))
                    errors.extend(layout_svg_gate_errors(page, expanded, template, f"P{i+1}"))
                    errors.extend(photo_slot_coverage_errors(page, expanded, f"P{i+1}"))
                    warnings.extend(motif_variant_warnings(page, expanded, f"P{i+1}"))
                    warnings.extend(page_role_variant_warnings(page, expanded, f"P{i+1}"))
                    warnings.extend(twin_raster_slot_warnings(page, expanded, f"P{i+1}"))
                    warnings.extend(photo_slot_fit_warnings(page, expanded, f"P{i+1}"))
                continue
            errors.append(f"L{i+1}: unknown variant {v!r}")
            mothers.append(mother_of_variant(v))
            continue
        mothers.append(mother_of_variant(v))
        if i < len(pages):
            page = pages[i]
            for se in page_slot_errors(v, page, page_label=f"P{i+1}"):
                warnings.append(f"[autofix 两级未能对齐·渲染跳空卡/弃溢出节] {se}")
            errors.extend(_table_page_errors(v, page, f"P{i+1}"))
            errors.extend(
                page_grounding_errors(page, f"P{i+1}", corpus=ground_corpus, variant=v)
            )
            errors.extend(lead_slot_errors(page, f"P{i+1}", variant=v))
            errors.extend(layout_semantics_errors(page, v, f"P{i+1}"))
            errors.extend(layout_svg_gate_errors(page, v, template, f"P{i+1}"))
            errors.extend(photo_slot_coverage_errors(page, v, f"P{i+1}"))
            warnings.extend(motif_variant_warnings(page, v, f"P{i+1}"))
            warnings.extend(page_role_variant_warnings(page, v, f"P{i+1}"))
            warnings.extend(twin_raster_slot_warnings(page, v, f"P{i+1}"))
            warnings.extend(photo_slot_fit_warnings(page, v, f"P{i+1}"))
    from collections import Counter
    mc = Counter(mothers)
    for m, c in mc.items():
        if c > 3:
            # Soft — hard ERROR caused endless step4 patch thrash when autofix
            # repeatedly picks the same safe 0-slot face (强调). Diversify is advisory.
            warnings.append(f"mother {m} used {c} times (>3) — diversify layout family")
    for i in range(1, len(lines)):
        if lines[i] == lines[i - 1]:
            # Soft: autofix rotates when a dense-safe alt exists; remaining twins WARN
            # (hard ERROR caused thrash when only one hung=1 face fits column fuel)
            warnings.append(
                f"L{i+1}: consecutive identical variant {lines[i]!r} — diversify"
            )
        m_prev, m_cur = mother_of_variant(lines[i - 1]), mother_of_variant(lines[i])
        if m_prev and m_cur and m_prev == m_cur:
            msg = (
                f"L{i+1}: consecutive same mother {m_cur!r} "
                f"({lines[i - 1]!r} → {lines[i]!r}) — diversify layout family"
            )
            # 表格/图表连续两页观感几乎相同，硬失败；其它母题仅警告（金标允许三栏/二栏相邻变体）
            if m_cur in ("表格页", "图表页"):
                errors.append(msg)
            else:
                warnings.append(msg)
    msg = card_family_ratio_warning(lines)
    if msg:
        warnings.append(msg)
    errors.extend(zero_hung_source_image_errors(project, outline))
    errors.extend(
        idle_source_image_errors(project, outline, layout_lines=lines, template=template)
    )
    for i, v in enumerate(lines):
        if i < len(pages):
            warnings.extend(char_budget_warnings(pages[i], v, f"P{i+1}"))
    for w in warnings:
        print(f"WARN: {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        emit_validate_patch_hints(
            project, "\n".join(f"ERROR: {e}" for e in errors)
        )
        return 1
    print(f"OK: layout {len(lines)} variants")
    return 0


def build_page_briefs(project: Path, template: str) -> None:
    if validate_layout(project, template) != 0:
        raise SystemExit(
            "build_page_briefs refused: validate_layout failed — fix outline.json / layout_raw.txt first"
        )
    raw = read_text(project / "layout_raw.txt")
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    outline = read_json(project / "outline.json")
    pages = content_pages(outline)
    _prune_stale_page_artifacts(project, len(pages))
    theme = load_theme(template)
    layout_dir = project / "layout"
    layout_dir.mkdir(parents=True, exist_ok=True)
    meta = []
    for i, (page, variant) in enumerate(zip(pages, lines), 1):
        variant = expand_variant(variant, template)
        recipe, flags = recipe_for_variant(variant)
        brief = {
            "page": i,
            "variant": variant,
            "mother": recipe["mother"],
            "recipe_id": recipe["id"],
            "flags": flags,
            "frames": recipe["frames"],
            "theme": template,
            "colors": theme["colors"],
            "type": theme["type"],
            "font_family": theme["font_family"],
            "title": page.get("title", ""),
            "sections": [
                (
                    {
                        **s,
                        "section_title": (
                            str(s.get("section_title") or "").strip()
                            or str(s.get("title") or "").strip()
                            or "要点"
                        ),
                    }
                    if isinstance(s, dict)
                    else {"section_title": str(s), "desc": str(s)}
                )
                for s in (page.get("sections") or [])
            ],
            "lead": page.get("lead", ""),
            "quote": page.get("quote", ""),
            "insight": page.get("insight", ""),
            "caption": page.get("caption", ""),
            "images": page.get("images", []),
            "fallback_images": page.get("fallback_images", []),
            "visual": page.get("visual", ""),
            "metrics": page.get("metrics", []),
            "tags": page.get("tags", []),
            "table_headers": page.get("table_headers"),
            "table_data": page.get("table_data") or page.get("table_rows"),
            "column_labels": page.get("column_labels"),
            "column_tags": page.get("column_tags"),
            "chart": page.get("chart"),
            "prefer_image": page.get("prefer_image"),
        }
        md = layout_dir / f"page_{i}.md"
        md.write_text(
            f"# Page {i}: {page.get('title','')}\n\n"
            f"- variant: `{variant}`\n"
            f"- recipe: `{recipe['id']}`\n"
            f"- flags: `{json.dumps(flags, ensure_ascii=False)}`\n\n"
            f"## Sections\n\n"
            + "\n".join(
                f"- **{esc(s.get('section_title',''))}**: {s.get('desc','')}"
                for s in page.get("sections", [])
            )
            + "\n\n## Frames (absolute px on 1280×720)\n\n```json\n"
            + json.dumps(recipe["frames"], ensure_ascii=False, indent=2)
            + "\n```\n\n"
            f"## Theme colors\n\n```json\n{json.dumps(theme['colors'], ensure_ascii=False, indent=2)}\n```\n",
            encoding="utf-8",
        )
        (layout_dir / f"page_{i}.json").write_text(
            json.dumps(brief, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        meta.append({"page": i, "variant": variant, "recipe_id": recipe["id"]})
    (layout_dir / "layout.json").write_text(
        json.dumps({"template": template, "pages": meta}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"OK: wrote {len(meta)} page briefs under layout/")

# ---------- chrome SVG renderers ----------

def _wrap_title(title: str, width: int = 14) -> list[str]:
    """Wrap preferring punctuation/spaces so English tokens stay intact when possible.

    Double em-dashes (——) are a single soft break — never leave「火了—」+「—从」on adjacent lines.
    """
    text = str(title or "").strip()
    if not text:
        return [""]
    # Collapse —— / –– / -- into one break marker (not rendered)
    text = re.sub(r"(?:——|––|--)+", "\u0001", text)
    lines: list[str] = []
    cur = ""
    for ch in text:
        if ch == "\u0001":
            if cur.strip():
                lines.append(cur.strip())
                cur = ""
            continue
        cur += ch
        soft = ch in " ：:，,、。.!？?；;/-—→➞ "
        if len(cur) >= width and soft:
            # Don't carry a dangling dash onto the next line as a twin break
            line = cur.rstrip("—–- ").strip()
            if line:
                lines.append(line)
            cur = ""
        elif len(cur) >= width + 6:
            lines.append(cur.strip())
            cur = ""
    if cur.strip():
        lines.append(cur.strip())
    return lines or [""]


def _wrap_title_to_px(
    title: str, size: int, max_px: float, *, bold: bool = True, max_lines: int = 3
) -> list[str]:
    """按微软雅黑墨迹宽度折行，停在 max_px 内；超行数时末行截断。"""
    text = str(title or "").strip()
    if not text:
        return [""]
    try:
        from PIL import Image, ImageDraw, ImageFont

        face = ImageFont.truetype(
            r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
            int(size),
        )
        probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))

        def width_of(sample: str) -> float:
            box = probe.textbbox((0, 0), sample, font=face)
            return float(box[2] - box[0])
    except OSError:
        def width_of(sample: str) -> float:
            return float(sum(size if ord(ch) > 127 else size * 0.6 for ch in sample))

    if width_of(text) <= max_px:
        return [text]
    lines: list[str] = []
    cur = ""
    for ch in text:
        trial = cur + ch
        if cur and width_of(trial) > max_px:
            lines.append(cur.rstrip())
            cur = ch if ch.strip() else ""
        else:
            cur = trial
    if cur.strip():
        lines.append(cur.strip())
    keep = lines or [""]
    limit = max(1, int(max_lines))
    if len(keep) > limit:
        keep = keep[:limit]
        keep[-1] = clip_label(keep[-1], max(4, len(keep[-1])))
    return keep


# 基准 pptx 页尺寸 10in×5.625in（960×540 @96dpi）。技能画布 1280×720，比例 4/3。
_GOLD_S = 1280 / 960


def _gold_x(n: float) -> float:
    return float(n) * _GOLD_S


def _gold_font(pt: float) -> int:
    """把基准稿的磅值映射到 1280 画布上同等占页比例。"""
    return max(10, round(float(pt) * 96 / 72 * _GOLD_S))


def _gold_ctr_baseline(box_y: float, box_h: float, size: float) -> float:
    """单行文字在基准文本框里垂直居中时的 SVG 基线。"""
    return _gold_x(box_y + box_h / 2.0) + float(size) * 0.35


def _gold_top_baseline(box_y: float, size: float) -> float:
    """单行文字顶对齐基准文本框时的 SVG 基线。"""
    return _gold_x(box_y) + float(size) * 0.82


def _slide_px(pt: float) -> int:
    """1280×720（13.333×7.5 英寸）页上的磅值 → SVG 字号。不再乘 4/3。"""
    return max(10, round(float(pt) * 96 / 72))


def _chrome_font(template: str, theme: dict) -> str:
    """cmext 封面、目录、章节、尾页与内容页同一款字体。"""
    if template != "cmext":
        return "Microsoft YaHei, sans-serif"
    raw = str(theme.get("font_family") or "方正兰亭大黑简体")
    face = raw.split(",")[0].strip().strip("'\"")
    return face or "方正兰亭大黑简体"


def _box_top_baseline(box_y: float, size: float) -> float:
    return float(box_y) + float(size) * 0.82


def _box_ctr_baseline(box_y: float, box_h: float, size: float) -> float:
    return float(box_y) + float(box_h) / 2.0 + float(size) * 0.35


def _box_bottom_baseline(box_y: float, box_h: float, size: float) -> float:
    return float(box_y) + float(box_h) - float(size) * 0.21


def _cmext_fit_bottom(
    title: str,
    box_w: float,
    box_y: float,
    box_h: float,
    *,
    floor_y: float,
    start_pt: float,
) -> tuple[list[str], int, float, float]:
    """底对齐文本框。行顶碰到标志时缩小字号，标题保持完整。"""
    size = _slide_px(start_pt)
    floor_size = _slide_px(36)
    while True:
        budget = max(6, int(box_w / float(size)))
        lines = (wrap(title, budget) or [title])[:3]
        leading = float(size)
        last_y = _box_bottom_baseline(box_y, box_h, size)
        first_top = last_y - (len(lines) - 1) * leading - size * 0.82
        if first_top >= floor_y or size <= floor_size:
            return lines, size, last_y, leading
        size -= 2


def _yahei_baseline_box(size: int, sample: str, *, bold: bool) -> tuple[float, float]:
    """墨迹相对基线的上、下沿。常规 msyh，加粗 msyhbd。"""
    try:
        from PIL import Image, ImageDraw, ImageFont

        path = r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc"
        font = ImageFont.truetype(path, int(size))
    except OSError:
        return (-float(size) * 0.80, float(size) * 0.18)
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    box = probe.textbbox((0, 0), sample, font=font, anchor="ls")
    return float(box[1]), float(box[3])


def _chrome_latest_date() -> str:
    """封面/尾页日期：始终用生成当天（最新日期），不读源材料日期。"""
    now = datetime.now()
    return f"{now.year}年{now.month}月{now.day}日"


_COVER_PRESENTER_PLACEHOLDERS = frozenset(
    {"", "汇报人", "演讲人", "未知", "暂无", "-", "—", "–", "N/A", "n/a", "na", "None", "null"}
)


def _cover_presenter(outline: dict, meta: dict | None = None) -> str:
    """封面汇报人：有真实姓名才返回；缺省/占位不写「汇报人」。"""
    meta = meta if isinstance(meta, dict) else {}
    for key in ("speaker", "presenter", "author"):
        for src in (outline, meta):
            raw = str(src.get(key) or "").strip()
            if raw and raw not in _COVER_PRESENTER_PLACEHOLDERS:
                return raw
    return ""


def render_cover(project: Path, template: str) -> Path:
    """各模板封面几何以 themes 与壳层脚本为准。"""
    theme = load_theme(template)
    outline = read_json(project / "outline.json")
    meta = outline.get("meta") if isinstance(outline.get("meta"), dict) else {}
    title = (outline.get("title") or "").strip()
    meta_title = (meta.get("title") or "").strip()
    # Prefer richer meta title on cover (agents often put short brand in top-level title)
    if meta_title and (not title or title == "未命名演示" or len(meta_title) > len(title) + 2):
        title = meta_title
    if not title or title == "未命名演示":
        title = (content_pages(outline) or [{}])[0].get("title") or title or "未命名演示"
    subtitle = (meta.get("subtitle") or outline.get("subtitle") or "").strip()
    speaker = _cover_presenter(outline, meta)
    date = _chrome_latest_date()
    c = theme["colors"]
    font = _chrome_font(template, theme)
    href = asset_href(project, theme, "cover") or asset_href(project, theme, "slide_bg")
    parts = [svg_open("cover", font), bg_group(theme, href), '  <g id="cover-content">\n']
    primary = c.get("primary", "#0070C0")
    deep = c.get("deep", primary)
    text_sec = c.get("text_secondary", "#333333")

    if template == "beta":
        # Match official beta CSS / render_end: photo @0.6 + wedge polygons + white date
        href_cover = asset_href(project, theme, "cover") or asset_href(project, theme, "slide_bg")
        g2, g4, g1 = primary, c.get("secondary_accent", "#8AABC8"), deep
        # Rebuild bg: clipped photo (not full-bleed opaque) + decor wedges under content
        parts = [
            svg_open("cover", font),
            '  <g id="bg">\n',
            f'    <rect width="1280" height="720" fill="{c.get("white", c.get("bg", "#FFFFFF"))}"/>\n',
        ]
        if href_cover:
            parts.append(
                f'    <image href="{esc(href_cover)}" x="0" y="0" width="1280" height="540" '
                f'preserveAspectRatio="xMidYMid slice" opacity="0.4"/>\n'
            )
        parts.append("  </g>\n")
        parts.append('  <g id="decor">\n')
        parts.append(f'    <polygon points="0,420 1280,280 1280,720 0,720" fill="{g4}"/>\n')
        parts.append(f'    <polygon points="0,520 900,720 0,720" fill="{g2}"/>\n')
        parts.append(
            f'    <polygon points="780,720 1280,420 1280,720" fill="{c.get("white", "#FFFFFF")}"/>\n'
        )
        parts.append("  </g>\n")
        parts.append('  <g id="cover-content">\n')
        # 基准：36pt 加粗 #2F6FB0，左起；长标题在空格处换行
        lines = _wrap_title(title, 10)[:3]
        size = _gold_font(36)
        leading = int(size * 1.15)
        # 标题整体上移一截，仍落在蓝色斜面里。
        y0 = _gold_x(316) + size * 0.82 - 20
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="{_gold_x(30):.0f}" y="{y0 + i * leading:.0f}" '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="#2F6FB0">{esc(line)}</text>\n'
            )
        if date or speaker:
            side_pt = _gold_font(20)
        if date:
            parts.append(
                f'    <text x="{_gold_x(45):.0f}" y="{_gold_x(448) + side_pt * 0.82:.0f}" '
                f'font-family="{esc(font)}" font-size="{side_pt}" font-weight="700" '
                f'fill="#FFFFFF">{esc(date)}</text>\n'
            )
        if speaker:
            parts.append(
                f'    <text x="{_gold_x(930):.0f}" y="{_gold_x(481) + side_pt * 0.8:.0f}" '
                f'text-anchor="end" font-family="{esc(font)}" font-size="{side_pt}" '
                f'font-weight="700" fill="#1A3A5F">{esc(speaker)}</text>\n'
            )
    elif template == "cmext":
        # 对外模板页已是 1280×720。封面：白标、66pt 加粗白字底对齐、线下日期 24pt。
        logo = asset_href(project, theme, "logo")
        if logo:
            parts.append(
                f'    <image href="{esc(logo)}" x="18" y="19" width="277" height="114" '
                f'preserveAspectRatio="xMidYMid meet"/>\n'
            )
        lines, size, last_y, leading = _cmext_fit_bottom(
            title, 1206.2, 194.8, 120.9, floor_y=134.0, start_pt=66
        )
        # 标题 66pt，与样张字号一致，加粗。标题、渐变线、日期共用左缘。
        # 线在标题墨迹下 33px，日期在线下 32px，和样张单行标题的间距相同。
        left = 35
        _ink_top, ink_bottom = _yahei_baseline_box(size, "国", bold=True)
        y0 = last_y - (len(lines) - 1) * leading
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="{left}" y="{y0 + i * leading:.0f}" '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="#FFFFFF">{esc(line)}</text>\n'
            )
        line_y = last_y + ink_bottom + 33
        line_href = asset_href(project, theme, "cover_line")
        if line_href:
            parts.append(
                f'    <image href="{esc(line_href)}" x="{left}" y="{line_y:.0f}" '
                f'width="1005" height="2" preserveAspectRatio="none"/>\n'
            )
        if date:
            ds = _slide_px(24)
            date_top, _date_bottom = _yahei_baseline_box(ds, "日", bold=False)
            date_y = line_y + 34 - date_top
            parts.append(
                f'    <text x="{left}" y="{date_y:.0f}" '
                f'font-family="{esc(font)}" font-size="{ds}" font-weight="400" '
                f'fill="#FFFFFF">{esc(date)}</text>\n'
            )
    elif template == "cmint":
        # 封面标题 40pt 加粗微软雅黑，居中。换行后仍是 40pt。汇报人、日期沿用原位。
        size = 40 * 96 / 72
        lines = _wrap_title(title, max(8, int(1160 / size)))[:3]
        leading = int(size * 1.2)
        y0 = _gold_x(190)
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="640" y="{y0 + i * leading:.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="#0070C0">{esc(line)}</text>\n'
            )
        meta_font = "SimHei, Microsoft YaHei, sans-serif"
        ms = _gold_font(20)
        y = _gold_x(340)
        if speaker:
            parts.append(
                f'    <text x="640" y="{y:.0f}" text-anchor="middle" font-family="{esc(meta_font)}" '
                f'font-size="{ms}" font-weight="700" fill="#0070C0">{esc(speaker)}</text>\n'
            )
            y += ms * 1.35
        if date:
            parts.append(
                f'    <text x="640" y="{y:.0f}" text-anchor="middle" font-family="{esc(meta_font)}" '
                f'font-size="{ms}" font-weight="700" fill="#0070C0">{esc(date)}</text>\n'
            )
    elif template in ("tech", "biz", "report"):
        # 封面：大标题 + 副题 + 日期胶囊（无眉题/短横线/装饰圆）
        accent = c.get("accent", primary)
        white = c.get("white", "#FFFFFF")
        ink = c.get("text", "#181818")
        centered = template == "tech"
        left = 80
        size = _slide_px(48 if template == "biz" else 54)
        max_w = 1000 if centered else 720
        lines = _wrap_title_to_px(title, size, max_w)[:3]
        leading = int(size * 1.15)
        y0 = 220
        anchor = ' text-anchor="middle"' if centered else ""
        tx = 640 if centered else left
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="{tx}" y="{y0 + i * leading:.0f}"{anchor} '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="{ink}">{esc(line)}</text>\n'
            )
        if subtitle:
            sy = y0 + len(lines) * leading + 16
            parts.append(
                f'    <text x="{tx}" y="{sy:.0f}"{anchor} font-family="{esc(font)}" '
                f'font-size="20" font-weight="400" fill="{text_sec}">{esc(subtitle[:48])}</text>\n'
            )
        pill_bits = [f"汇报人 {speaker}" if speaker else "", date]
        pill_bits = [x for x in pill_bits if x]
        if pill_bits:
            pill_text = "  ·  ".join(pill_bits)
            # 胶囊内日期：固定 16px（勿用 _gold_font，16→28 会撑破 40 高胶囊）
            # shell_html 换算：HTML top = SVG基线 − 0.8×字号；据此反推基线使文案在胶囊内居中
            ps = 16.0
            ph = 40.0
            pad_x = 32.0
            ascent = 0.8  # 与 shell_html.TEXT_ASCENT 同口径
            try:
                from PIL import ImageFont

                face = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", int(ps))
                text_w = float(face.getlength(pill_text))
            except OSError:
                text_w = float(
                    sum(ps if ord(ch) > 127 else ps * 0.55 for ch in pill_text)
                )
            pw = min(900.0, max(140.0, text_w + pad_x * 2))
            px0 = (1280 - pw) / 2 if centered else float(left)
            py0 = 520.0
            # 目标 HTML top = 胶囊顶 + (高 − 字号)/2 → 水平/垂直都落在胶囊内
            pill_text_y = py0 + (ph - ps) / 2.0 + ascent * ps
            parts.append(
                f'    <rect x="{px0:.0f}" y="{py0:.0f}" width="{pw:.0f}" height="{ph:.0f}" '
                f'rx="{ph / 2:.0f}" fill="{accent}"/>\n'
                f'    <text x="{px0 + pw / 2:.0f}" y="{pill_text_y:.0f}" text-anchor="middle" '
                f'dominant-baseline="alphabetic" '
                f'font-family="{esc(font)}" font-size="{ps:.0f}" font-weight="700" fill="{white}">'
                f"{esc(pill_text)}</text>\n"
            )
    elif template == "simple":
        # 封面标题 54pt 加粗微软雅黑，居中。换行后仍是 54pt。日期沿用原位。
        size = _slide_px(54)
        lines = _wrap_title(title, max(8, int(1160 / size)))[:3]
        leading = int(size * 1.2)
        y0 = _gold_x(220)
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="640" y="{y0 + i * leading:.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="#0070C0">{esc(line)}</text>\n'
            )
        if date:
            ds = _gold_font(18)
            parts.append(
                f'    <text x="640" y="{_gold_x(414):.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{ds}" font-weight="700" '
                f'fill="#2E75B6">{esc(date)}</text>\n'
            )
    elif template == "cmit":
        # 封面标题 36pt 加粗微软雅黑，居中。换行后仍是 36pt。汇报人、日期沿用原位。
        size = _slide_px(36)
        lines = _wrap_title(title, max(8, int(1160 / size)))[:3]
        leading = int(size * 1.25)
        y0 = _gold_x(210)
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="640" y="{y0 + i * leading:.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{size}" font-weight="700" '
                f'fill="#0070BF">{esc(line)}</text>\n'
            )
        if speaker:
            parts.append(
                f'    <text x="640" y="{_gold_x(332):.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{_gold_font(18)}" font-weight="400" '
                f'fill="#3A3D3A">{esc(speaker)}</text>\n'
            )
        if date:
            parts.append(
                f'    <text x="640" y="{_gold_x(440):.0f}" text-anchor="middle" '
                f'font-family="{esc(font)}" font-size="{_gold_font(16)}" font-weight="400" '
                f'fill="#3A3D3A">{esc(date)}</text>\n'
            )
    else:
        # fallback left stack (should not hit beta — handled above)
        lines = _wrap_title(title, 16)[:3]
        size = theme["type"].get("cover_title", 44)
        y0 = 400 if len(lines) > 1 else 420
        for i, line in enumerate(lines):
            parts.append(
                f'    <text x="80" y="{y0 + i * 52}" font-family="{esc(font)}" font-size="{size}" '
                f'font-weight="700" fill="{primary}">{esc(line)}</text>\n'
            )
        meta_line = " · ".join(x for x in (speaker, date) if x)
        if meta_line:
            parts.append(
                f'    <text x="80" y="{y0 + len(lines) * 52 + 20}" font-family="{esc(font)}" '
                f'font-size="18" fill="{c.get("text_secondary", "#666666")}">{esc(meta_line)}</text>\n'
            )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out = project / "svg_output" / "00_cover.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


def render_end(project: Path, template: str) -> Path:
    theme = load_theme(template)
    outline = read_json(project / "outline.json")
    c = theme["colors"]
    font = _chrome_font(template, theme)
    out = project / "svg_output" / "99_ending.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    date = _chrome_latest_date()
    primary = c.get("primary", "#0070C0")

    # Beta official end page = cover geometry +「感谢聆听！」+ 最新日期
    if template == "beta":
        href = asset_href(project, theme, "cover") or asset_href(project, theme, "background")
        g2, g4 = c["primary"], c.get("secondary_accent", "#8AABC8")
        img = ""
        if href:
            img = (
                f'    <image href="{esc(href)}" x="0" y="0" width="1280" height="540" '
                f'preserveAspectRatio="xMidYMid slice" opacity="0.4"/>\n'
            )
        date_pt = _gold_font(18)
        svg = (
            f'<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
            f'viewBox="0 0 1280 720" width="1280" height="720" data-pptx-page-role="ending">\n'
            f'  <g id="bg">\n'
            f'    <rect width="1280" height="720" fill="{c.get("white", "#FFFFFF")}"/>\n'
            f"{img}"
            f"  </g>\n"
            f'  <g id="decor">\n'
            f'    <polygon points="0,420 1280,280 1280,720 0,720" fill="{g4}"/>\n'
            f'    <polygon points="0,520 900,720 0,720" fill="{g2}"/>\n'
            f'    <polygon points="780,720 1280,420 1280,720" fill="{c.get("white", "#FFFFFF")}"/>\n'
            f"  </g>\n"
            f'  <g id="end-content">\n'
            f'    <text x="{_gold_x(940):.0f}" y="{_gold_x(447):.0f}" text-anchor="end" '
            f'font-family="{esc(font)}" font-size="{_gold_font(33)}" font-weight="700" '
            f'fill="#2F6FB0">感谢聆听！</text>\n'
            f'    <text x="{_gold_x(940):.0f}" y="{_gold_x(480):.0f}" text-anchor="end" '
            f'font-family="{esc(font)}" font-size="{date_pt}" font-weight="700" '
            f'fill="#2F6FB0">{esc(date)}</text>\n'
            f'    <text x="640" y="{_gold_x(528):.0f}" text-anchor="middle" '
            f'font-family="{esc(font)}" font-size="{_gold_font(9)}" font-weight="400" '
            f'fill="#000000">以上内容均为AI生成，仅供参考</text>\n'
            f"  </g>\n"
            f'  <g id="footer"></g>\n'
            f"</svg>\n"
        )
        out.write_text(svg, encoding="utf-8")
        print(f"OK: {out} (beta cover-style end)")
        return out

    if template == "cmext":
        # 尾页：彩色标志；感谢聆听 72pt 加粗 #0085D0 底对齐；日期 24pt 在线下方。
        href = asset_href(project, theme, "end") or asset_href(project, theme, "cover")
        parts = [svg_open("ending", font), bg_group(theme, href), '  <g id="end-content">\n']
        logo = asset_href(project, theme, "logo_color")
        if logo:
            parts.append(
                f'    <image href="{esc(logo)}" x="18" y="19" width="277" height="114" '
                f'preserveAspectRatio="xMidYMid meet"/>\n'
            )
        # 72pt 加粗 / 24pt 常规 #0085D0。线在「感谢聆听」墨迹下 41px，日期在线下 32px。
        left = 110
        line_y = 315.0
        end_pt = _slide_px(72)
        _end_top, end_bottom = _yahei_baseline_box(end_pt, "感", bold=True)
        parts.append(
            f'    <text x="{left}" y="{line_y - 41 - end_bottom:.0f}" '
            f'font-family="{esc(font)}" font-size="{end_pt}" font-weight="700" '
            f'fill="#0085D0">感谢聆听</text>\n'
        )
        fade = asset_href(project, theme, "fade_line")
        if fade:
            parts.append(
                f'    <image href="{esc(fade)}" x="{left}" y="{line_y:.0f}" width="688" height="2" '
                f'preserveAspectRatio="none"/>\n'
            )
        ds = _slide_px(24)
        date_top, _date_bottom = _yahei_baseline_box(ds, "日", bold=False)
        parts.append(
            f'    <text x="{left}" y="{line_y + 34 - date_top:.0f}" '
            f'font-family="{esc(font)}" font-size="{ds}" font-weight="400" '
            f'fill="#0085D0">{esc(date)}</text>\n'
        )
        parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
        out.write_text("".join(parts), encoding="utf-8")
        print(f"OK: {out} (cmext)")
        return out

    if template == "cmint":
        # Same cover.png asset; centered thank-you like cover + 最新日期
        href = asset_href(project, theme, "cover")
        parts = [svg_open("ending", font), bg_group(theme, href), '  <g id="end-content">\n']
        parts.append(
            f'    <text x="640" y="{_gold_x(245):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(54)}" font-weight="400" fill="#0070C0">感谢聆听</text>\n'
        )
        parts.append(
            f'    <text x="640" y="{_gold_x(310):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(20)}" font-weight="700" fill="#0070C0">{esc(date)}</text>\n'
        )
        parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
        out.write_text("".join(parts), encoding="utf-8")
        print(f"OK: {out} (cmint)")
        return out

    href = asset_href(project, theme, "end") or asset_href(project, theme, "cover")
    parts = [svg_open("ending", font), bg_group(theme, href), '  <g id="end-content">\n']
    if template == "simple":
        parts.append(
            f'    <text x="640" y="{_gold_x(252):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(40)}" font-weight="700" fill="#1A91D5">谢 谢</text>\n'
        )
        parts.append(
            f'    <text x="640" y="{_gold_x(320):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(18)}" font-weight="700" fill="#2E75B6">{esc(date)}</text>\n'
        )
    elif template == "tech":
        parts.append(
            f'    <text x="{_gold_x(300):.0f}" y="{_gold_x(270):.0f}" font-family="{esc(font)}" '
            f'font-size="{_gold_font(54)}" font-weight="700" fill="#114EFB">感谢聆听！</text>\n'
            f'    <text x="{_gold_x(300):.0f}" y="{_gold_x(330):.0f}" font-family="{esc(font)}" '
            f'font-size="{_gold_font(20)}" font-weight="700" fill="#114EFB">{esc(date)}</text>\n'
            f'    <text x="640" y="{_gold_x(530):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(9)}" font-weight="400" fill="#000000">以上内容均为AI生成，仅供参考</text>\n'
        )
    else:
        # cmit：36pt 加粗 #0070BF + 最新日期
        parts.append(
            f'    <text x="640" y="{_gold_x(210):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(36)}" font-weight="700" fill="#0070BF">感谢聆听！</text>\n'
        )
        parts.append(
            f'    <text x="640" y="{_gold_x(280):.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="{_gold_font(18)}" font-weight="400" fill="#3A3D3A">{esc(date)}</text>\n'
        )
    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


def _wrap_chars(title: str, width: int) -> list[str]:
    """Wrap by character budget via shared text_fit (all templates · F-53)."""
    text = str(title or "").strip()
    if not text:
        return [""]
    return wrap(text, max(4, int(width))) or [""]


def _wrap_toc_label(title: str, max_chars: int) -> list[str]:
    """Wrap TOC labels via shared text_fit (all templates · F-53)."""
    text = str(title or "").strip()
    if not text:
        return [""]
    max_chars = max(4, int(max_chars))
    lines = wrap(text, max_chars)
    if not lines:
        return [""]
    if len(lines) > 3:
        keep = lines[:3]
        keep[-1] = clip_label(keep[-1], max_chars)
        return keep
    return lines


CMEXT_TOC_PER_PAGE = 4
CMINT_TOC_PER_PAGE = 7
SIMPLE_TOC_PER_PAGE = 10  # yingxiao timeline cards; fits content_y→footer
# cmit / tech / beta — 10 titles/page (branded cards; not CSS gray pills)
CSS_PILL_TOC_PER_PAGE = 10
GENERIC_TOC_PER_PAGE = 10  # fallback vertical list
# 点亮页一页行数。行距固定 150，和总目录的 toc_per_page 分开。
# 放不下的章进下一页点亮页。
LIT_TOC_PER_PAGE = {
    "simple": 3,
    "report": 3,
    "beta": 4,
    "cmint": 4,
    "biz": 4,
    "cmit": 3,
    "tech": 4,
}


def _toc_out_name(page_idx: int) -> str:
    """00b_toc.svg, 00c_toc.svg, … (sorts after cover, before 01*)."""
    if page_idx < 25:
        return f"00{chr(ord('b') + page_idx)}_toc.svg"
    return f"00toc_{page_idx + 1:02d}.svg"


def _clear_toc_svgs(svg_dir: Path) -> None:
    for p in list(svg_dir.glob("00*_toc.svg")) + list(svg_dir.glob("00toc_*.svg")):
        p.unlink(missing_ok=True)


def _toc_entries(outline: dict | list | None) -> list[tuple[int, dict]]:
    """TOC rows: chapters when grouped (F-82), else content pages (legacy 1:1).

    Painters only read ``p.get("title")``; the fallback yields the same shapes
    (and titles) as the old ``enumerate(content_pages(outline), 1)`` so legacy
    decks render byte-identically.
    """
    return [
        (k, {"title": meta.get("title") or ""})
        for k, (meta, _idxs) in enumerate(chapter_map(outline), 1)
    ]


def _prune_stale_page_artifacts(project: Path, n_content: int) -> None:
    """Drop content/lit/chapter SVGs and layout briefs beyond the current content count.

    After cover/toc were wrongly scaffolded as content, re-running with fewer pages
    left stale ``09b_content.svg`` etc. that convert still packs into the PPTX.
    Also removes legacy ``NN_content.svg`` duplicates (``NNb_content.svg`` is canonical).
    """
    svg_dir = project / "svg_output"
    if svg_dir.is_dir():
        for f in list(svg_dir.glob("*.svg")):
            m = re.match(r"^(\d{2})(a_lit_toc|a_chapter|b_content)\.svg$", f.name)
            if m and int(m.group(1)) > n_content:
                f.unlink(missing_ok=True)
                print(f"WARN: removed stale {f.name}", file=sys.stderr)
                continue
            # Legacy dual-pack bug: 01_content.svg sorts before 01a_lit_toc / 01b_content
            m_legacy = re.match(r"^(\d{2})_content\.svg$", f.name)
            if m_legacy:
                f.unlink(missing_ok=True)
                print(f"WARN: removed legacy duplicate {f.name}", file=sys.stderr)
    layout_dir = project / "layout"
    if layout_dir.is_dir():
        for f in list(layout_dir.glob("page_*.json")) + list(layout_dir.glob("page_*.md")):
            m = re.match(r"^page_(\d+)\.(json|md)$", f.name)
            if m and int(m.group(1)) > n_content:
                f.unlink(missing_ok=True)
                print(f"WARN: removed stale {f.name}", file=sys.stderr)


def _prune_non_chapter_start_interstitials(project: Path, chapter_starts: set[int]) -> None:
    """Drop chapter/lit_toc SVGs whose NN is no longer a chapter-first page (F-82).

    Regrouping (e.g. 4 chapters → 2) leaves a stale ``04a_chapter.svg`` behind that
    convert would still pack into the PPTX. Legacy 1:1 passes starts={1..n} so
    nothing extra is removed (byte-stable).
    """
    svg_dir = project / "svg_output"
    if not svg_dir.is_dir():
        return
    for f in list(svg_dir.glob("*a_chapter.svg")) + list(svg_dir.glob("*a_lit_toc.svg")):
        m = re.match(r"^(\d{2})(a_chapter|a_lit_toc)\.svg$", f.name)
        if m and int(m.group(1)) not in chapter_starts:
            f.unlink(missing_ok=True)
            print(
                f"WARN: removed stale interstitial {f.name} (not a chapter start)",
                file=sys.stderr,
            )


def _dedupe_legacy_content_svgs(project: Path) -> None:
    """Remove ``NN_content.svg`` so convert never packs duplicate content pages."""
    svg_dir = project / "svg_output"
    if not svg_dir.is_dir():
        return
    for f in list(svg_dir.glob("*_content.svg")):
        if re.match(r"^\d{2}_content\.svg$", f.name):
            f.unlink(missing_ok=True)
            print(f"WARN: removed legacy duplicate {f.name}", file=sys.stderr)


def _render_cmext_toc_page(
    *,
    href: str | None,
    font: str,
    primary: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
) -> Path:
    """One horizontal TOC page. chunk items are (1-based global index, page dict).

    对外模板 4 栏：目录 32pt 白；序号 96pt 加粗 #0086D0；标题 20pt #000000。
    本页条目整组在页面水平居中，栏距仍用模板的 4 栏间距。
    """
    del primary
    parts = [svg_open("toc", font), bg_group(theme, href), '  <g id="content">\n']
    num_boxes = (
        (46.9, 270.1),
        (349.5, 270.1),
        (650.5, 270.1),
        (954.7, 270.1),
    )
    title_boxes = (
        (48.1, 270.1),
        (351.0, 270.1),
        (653.8, 270.1),
        (956.6, 270.1),
    )
    divider_x = (334.7, 637.5, 940.4)
    n = min(len(chunk), len(num_boxes))
    first_cx = num_boxes[0][0] + num_boxes[0][1] / 2
    last_cx = num_boxes[n - 1][0] + num_boxes[n - 1][1] / 2
    shift = 640.0 - (first_cx + last_cx) / 2
    num_pt = _slide_px(96)
    title_pt = _slide_px(20)
    label_pt = _slide_px(32)
    num_y = _box_top_baseline(461.7, num_pt)
    title_y = _box_top_baseline(615.0, title_pt)
    parts.append(
        f'    <text x="39" y="{_box_top_baseline(52.6, label_pt):.0f}" '
        f'font-family="{esc(font)}" font-size="{label_pt}" font-weight="400" '
        f'fill="#FFFFFF">目录</text>\n'
    )
    for x_div in divider_x[: max(0, n - 1)]:
        parts.append(
            f'    <line x1="{x_div + shift:.0f}" y1="492" x2="{x_div + shift:.0f}" y2="644" '
            f'stroke="#000000" stroke-width="1"/>\n'
        )
    title_leading = float(title_pt) * 1.25
    for j, (gidx, p) in enumerate(chunk[:n]):
        nx, nw = num_boxes[j]
        tx, tw = title_boxes[j]
        title = _toc_display_title(str(p.get("title") or ""))
        # 栏宽内折行，避免长章名单行溢出（目录点亮同几何）
        title_lines = _wrap_title_to_px(
            title, title_pt, max(48.0, tw - 12.0), bold=False, max_lines=3
        )
        parts.append(
            f'    <text x="{nx + nw / 2 + shift:.0f}" y="{num_y:.0f}" text-anchor="middle" '
            f'font-family="{esc(font)}" font-size="{num_pt}" font-weight="700" '
            f'fill="#0086D0">{gidx:02d}</text>\n'
        )
        block = (len(title_lines) - 1) * title_leading
        start_y = title_y - block / 2.0
        for li, line in enumerate(title_lines):
            parts.append(
                f'    <text x="{tx + tw / 2 + shift:.0f}" y="{start_y + li * title_leading:.0f}" '
                f'text-anchor="middle" font-family="{esc(font)}" font-size="{title_pt}" '
                f'font-weight="400" fill="#000000">{esc(line)}</text>\n'
            )
    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


# 序号圆精灵：1 像素 = 1 幻灯片像素。内圆 68，外圈 91.5，点阵贴在外圈上。
_TOC_DISC_CANVAS = 160
_TOC_DISC_CENTER = 80.0
# 胶囊阴影精灵：中间是胶囊，四周留白给模糊。放置时再向下错一截。
_TOC_SHADOW_W = 1000
_TOC_SHADOW_H = 280
_TOC_SHADOW_PILL = (80, 80, 840, 120)  # x, y, w, h


def _write_toc_shadow_sprite(path: Path) -> None:
    """下半边胶囊形状的阴影。上半圈清掉，只留底边往下的虚影，不描边。"""
    from PIL import Image, ImageDraw, ImageFilter

    im = Image.new("RGBA", (_TOC_SHADOW_W, _TOC_SHADOW_H), (0, 0, 0, 0))
    x, y, w, h = _TOC_SHADOW_PILL
    ImageDraw.Draw(im).rounded_rectangle(
        (x, y, x + w, y + h),
        radius=h / 2,
        fill=(0, 112, 192, 56),
    )
    im = im.filter(ImageFilter.GaussianBlur(radius=22))
    px = im.load()
    mid = y + h * 0.78
    bottom = y + h
    fade = h * 1.15
    for yy in range(im.height):
        if yy <= mid:
            row_k = 0.0
        elif yy >= bottom:
            row_k = max(0.0, 1.0 - (yy - bottom) / fade)
        else:
            row_k = (yy - mid) / (bottom - mid)
        for xx in range(im.width):
            r, g, b, a = px[xx, yy]
            if not a:
                continue
            px[xx, yy] = (r, g, b, int(a * row_k))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, format="PNG")


def _yahei_ink_center_dy(size: int, sample: str, anchor: str) -> float:
    """墨迹中心相对基线的偏移。微软雅黑 Bold；缺字体时退回近似值。"""
    try:
        from PIL import Image, ImageDraw, ImageFont

        font = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", size)
    except OSError:
        return -float(size) * 0.35
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    bb = probe.textbbox((0, 0), sample, font=font, anchor=anchor)
    return (bb[1] + bb[3]) / 2.0


def _yahei_visible_center(size: int, sample: str) -> tuple[float, float]:
    """可见墨迹中心相对 middle+baseline 锚点。加粗微软雅黑。"""
    try:
        from PIL import Image, ImageDraw, ImageFont

        font = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", size)
    except OSError:
        return (0.0, -float(size) * 0.35)
    canvas = max(8, int(size) * 4)
    im = Image.new("L", (canvas, canvas), 0)
    origin = canvas // 2
    ImageDraw.Draw(im).text((origin, origin), sample, font=font, anchor="ms", fill=255)
    px = im.load()
    xs: list[int] = []
    ys: list[int] = []
    for yy in range(canvas):
        for xx in range(canvas):
            if px[xx, yy] > 40:
                xs.append(xx)
                ys.append(yy)
    if not xs:
        return (0.0, -float(size) * 0.35)
    return (
        (min(xs) + max(xs)) / 2.0 - origin,
        (min(ys) + max(ys)) / 2.0 - origin,
    )


def _grad_disc(
    size: int,
    center: float,
    diameter: float,
    horizontal: bool,
    *,
    alpha0: float = 1.0,
    alpha1: float = 1.0,
) -> Image.Image:
    """Disc, #0445FE → #0FA4FE.

    horizontal=left-to-right (t=0 on the left), else 45° down-right.
    alpha0/alpha1 are the stop opacities (0–1) at t=0 and t=1.
    The outer halo uses left 0 → right 0.10 so it stays a pale wash.
    """
    from PIL import Image

    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = im.load()
    radius = diameter / 2
    c0 = (4, 69, 254)
    c1 = (15, 164, 254)
    rad2 = radius * radius
    for y in range(size):
        dy = y - center
        for x in range(size):
            dx = x - center
            if dx * dx + dy * dy > rad2:
                continue
            if horizontal:
                t = (dx / radius + 1) / 2
            else:
                t = ((dx + dy) / (2 * radius) + 1) / 2
            t = 0.0 if t < 0 else 1.0 if t > 1 else t
            a = alpha0 + (alpha1 - alpha0) * t
            px[x, y] = (
                int(c0[0] + (c1[0] - c0[0]) * t),
                int(c0[1] + (c1[1] - c0[1]) * t),
                int(c0[2] + (c1[2] - c0[2]) * t),
                int(round(255 * a)),
            )
    return im


def _write_toc_disc_sprite(path: Path) -> None:
    """Number disc: 68px gradient core, 91.5px gradient ring, dotted ring on top.

    Drawn at 4× so the halftone dots stay separate when the page is rasterized.
    The SVG still places the sprite at 160×160 slide pixels.
    """
    from PIL import Image, ImageDraw, ImageFilter

    ss = 4
    size = _TOC_DISC_CANVAS * ss
    center = _TOC_DISC_CENTER * ss
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        (center - 46 * ss, center - 46 * ss, center + 46 * ss, center + 46 * ss),
        fill=(0, 112, 192, 18),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=8 * ss))
    canvas.alpha_composite(shadow, (3 * ss, 4 * ss))
    # 外圈：左透明、右 10% #0FA4FE，很浅，左浅右深。
    canvas.alpha_composite(
        _grad_disc(size, center, 91.5 * ss, True, alpha0=0.0, alpha1=0.10)
    )
    stipple = SKILL_ROOT / "assets" / "_chrome" / "toc_stipple.png"
    if stipple.is_file():
        dots = Image.open(stipple).convert("RGBA")
        # 点阵内缘在 32.4px，实心圆半径 34。放大到内缘刚好落在实心圆外，避免切成齿轮。
        side = int(round(80.4 * (35.2 / 32.4) * ss))
        dots = dots.resize((side, side), Image.Resampling.BOX)
        # 渐变圈里的虚线点阵。源图是深蓝点，压成浅蓝色，缩到页面上仍能看出一圈。
        faded = dots.copy()
        src = dots.load()
        dst = faded.load()
        for yy in range(faded.height):
            for xx in range(faded.width):
                _r, _g, _b, a = src[xx, yy]
                if not a:
                    continue
                dst[xx, yy] = (55, 140, 215, int(a * 0.58))
        canvas.alpha_composite(faded, (int(center - side / 2), int(center - side / 2)))
    canvas.alpha_composite(_grad_disc(size, center, 68 * ss, False))
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(path, format="PNG")


def _toc_arrow_svg(cx: float, cy: float, color: str) -> str:
    """圆圈 + 短箭，对齐对内模板第二页。箭头缩在圆内，尖端不贴圆边。"""
    sw = 1.33
    # 圆直径 48.3。箭杆相对圆心 (-13.95, 0.45)、长 27.9。箭头头盒 (+4.07, -9.25)、10.04×18.3。
    r = 24.15
    shaft_x = cx - 13.95
    shaft_y = cy + 0.45
    hx, hy = cx + 4.07, cy - 9.25
    hw, hh = 10.04, 18.3

    def xp(px: float) -> float:
        return hx + px / 62248 * hw

    def yp(py: float) -> float:
        return hy + py / 113763 * hh

    chevron = (
        f"M{xp(2147):.2f} {yp(0):.2f} "
        f"L{xp(62248):.2f} {yp(60101):.2f} "
        f"C{xp(44361):.2f} {yp(77988):.2f} {xp(17887):.2f} {yp(95876):.2f} "
        f"{xp(0):.2f} {yp(113763):.2f}"
    )
    return (
        f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.2f}" fill="none" '
        f'stroke="{color}" stroke-width="{sw}"/>\n'
        f'    <line x1="{shaft_x:.2f}" y1="{shaft_y:.2f}" x2="{shaft_x + 27.9:.2f}" y2="{shaft_y:.2f}" '
        f'stroke="{color}" stroke-width="{sw}" stroke-linecap="round"/>\n'
        f'    <path d="{chevron}" fill="none" stroke="{color}" stroke-width="{sw}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>\n'
    )


def _render_cmint_toc_page(
    *,
    href: str | None,
    font: str,
    primary: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
    active: int | None = None,
    chaptered: bool = False,
) -> Path:
    """One vertical lit-style TOC page. chunk = [(global_idx, page), ...].

    Row pitch is fixed so 3-item and 7-item pages share the same circle spacing;
    the list is vertically centered instead of stretching to fill the slide.
    F-89: chaptered decks list only 2–6 chapters — the pitch stretches (up to
    120px)     so a short chapter list fills the page instead of huddling mid-slide.
    """
    tid = str(theme.get("id") or "")
    colors = theme.get("colors") or {}
    # 公众版三模板 + beta：点亮页底与胶囊同用 panel（封面浅色），不再叠 toc/content 图或硬编码白/ECF2FE
    panel = str(
        colors.get("panel")
        or ("#F4F8FF" if tid == "tech" else "#F1F4F7" if tid == "beta" else "#EEF4FF")
    )
    if tid in ("biz", "report", "tech", "beta"):
        bg_parts = (
            '  <g id="bg">\n'
            f'    <rect width="1280" height="720" fill="{panel}"/>\n'
            "  </g>\n"
        )
        parts = [svg_open("toc", font), bg_parts, '  <g id="content">\n']
        pill_fill = panel
    else:
        parts = [svg_open("toc", font), bg_group(theme, href), '  <g id="content">\n']
        pill_fill = "#FFFFFF"
    n = max(1, len(chunk))
    # 对内汇报模板第二页：页本身是 1280×720，40pt/24pt 按磅换算，不再按 10 英寸稿放大。
    # 点亮/胶囊目录字色跟模板主色（biz/report/tech 色阶）；缺省回落旧硬编码
    ink = str(colors.get("primary") or ("#0972FF" if tid == "tech" else "#0070C0"))
    arrow_ink = str(colors.get("accent") or ink)
    label_pt = round(24 * 96 / 72)
    head_pt = round(40 * 96 / 72)
    pill_x = 345.0
    pill_w, pill_h = 706.0, 109.0
    pitch = 150.0
    extra = 43.0 if tid == "simple" else 0.0
    block = n * pill_h + max(0, n - 1) * (pitch - pill_h)
    # 两行时顶格对齐模板 y=205。更多行保持行距 150，整列居中。
    # simple / cmit 一页 3 行，beta / cmint / tech 一页 4 行，按这个行距都落在画布内，不收行距。
    y0 = (205.0 if n == 2 else (720 - block) / 2) + extra
    if y0 < 16:
        y0 = 16.0
    if y0 + block > 712 and n > 1:
        avail = 700 - (40.0 + extra)
        gap = (avail - n * pill_h) / (n - 1)
        if gap < 12:
            gap = 12.0
            pill_h = (avail - (n - 1) * gap) / n
        pitch = pill_h + gap
        block = n * pill_h + max(0, n - 1) * (pitch - pill_h)
        y0 = 40.0 + extra
    stack_cy = y0 + block / 2
    head_visual = stack_cy - 30
    head_y = head_visual + head_pt * 0.35
    arrow_cy = head_visual + 78
    chrome = out.parent.parent / "assets" / "_chrome"
    _write_toc_disc_sprite(chrome / "toc_disc.png")
    _write_toc_shadow_sprite(chrome / "toc_shadow.png")
    disc_href = "../assets/_chrome/toc_disc.png"
    shadow_href = "../assets/_chrome/toc_shadow.png"
    # 精灵按幻灯片像素绘制，放置时不再缩放
    disc_img = float(_TOC_DISC_CANVAS)
    title_dy = _yahei_ink_center_dy(label_pt, "标题", "ls")
    # PowerPoint 顶对齐文本框把 24pt 白字画低 6.5px。按字号比例抬回，墨迹才落在圆心。
    num_ppt_drop = label_pt * (6.5 / 32.0)
    parts.append(
        f'    <text x="216" y="{head_y:.0f}" text-anchor="middle" '
        f'font-family="{esc(font)}" font-size="{head_pt}" font-weight="700" fill="{ink}">目录</text>\n'
    )
    parts.append(_toc_arrow_svg(216, arrow_cy, arrow_ink))
    for j, (gidx, p) in enumerate(chunk):
        is_on = active is None or gidx == active
        # 未指定 active 时第一行视作当前章（总目录预览）
        if active is None:
            is_on = j == 0
        num = f"{gidx:02d}"
        title = _toc_display_title(str(p.get("title") or ""))
        py = y0 + j * pitch
        # 序号圆在胶囊中线。数字按可见墨迹再对齐圆心，水平垂直都落在实心圆正中。
        cx = pill_x + 73.7
        cy = py + pill_h / 2
        ink_dx, ink_dy = _yahei_visible_center(label_pt, num)
        num_x = cx - ink_dx
        num_y = cy - ink_dy - num_ppt_drop
        title_y = py + pill_h / 2 - 1.8 - title_dy
        # 下半边胶囊形状只由阴影画出，胶囊本身不描边。
        sh_scale = pill_w / _TOC_SHADOW_PILL[2]
        sh_w = _TOC_SHADOW_W * sh_scale
        sh_h = _TOC_SHADOW_H * sh_scale
        parts.append(
            f'    <image href="{shadow_href}" '
            f'x="{pill_x + pill_w / 2 - sh_w / 2:.0f}" '
            f'y="{py + pill_h / 2 - sh_h / 2 + _gold_x(4):.0f}" '
            f'width="{sh_w:.0f}" height="{sh_h:.0f}" preserveAspectRatio="none"/>\n'
        )
        # 序号圆用原版 toc_disc 精灵（渐变实心圆，圆外不加描边/外环）
        parts.append(
            f'    <rect x="{pill_x:.0f}" y="{py:.0f}" width="{pill_w:.0f}" height="{pill_h:.0f}" '
            f'rx="{pill_h / 2:.0f}" fill="{pill_fill}"/>\n'
            f'    <image href="{disc_href}" x="{cx - disc_img / 2:.0f}" y="{cy - disc_img / 2:.0f}" '
            f'width="{disc_img:.0f}" height="{disc_img:.0f}" preserveAspectRatio="none"/>\n'
            f'    <text x="{num_x:.1f}" y="{num_y:.1f}" text-anchor="middle" '
            f'font-family="{esc(font)}" font-size="{label_pt}" font-weight="700" '
            f'fill="#FFFFFF">{num}</text>\n'
            f'    <text x="476" y="{title_y:.0f}" '
            f'font-family="{esc(font)}" font-size="{label_pt}" font-weight="700" '
            f'fill="{ink if is_on else "#828282"}">{esc(title)}</text>\n'
        )
    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


def _toc_title_parts(title: str) -> tuple[str, str]:
    """目录只画正文。【版面样式】前缀留在标签里，不画到卡片上。"""
    s = str(title or "").strip()
    m = re.match(r"【([^】]+)】(.*)$", s)
    if m:
        tag = m.group(1).strip()
        rest = m.group(2).strip()
        return tag, rest or tag
    return "", s


def _toc_display_title(title: str) -> str:
    """Page title for TOC rows: strip 【版面样式】 prefix, keep the readable heading."""
    _tag, body = _toc_title_parts(title)
    return body or str(title or "").strip()


def _render_beta_toc_page(
    *,
    href: str | None,
    font: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
    page_i: int = 0,
    n_pages: int = 1,
    chaptered: bool = False,
    active: int | None = None,
) -> Path:
    """Beta TOC — chevron + 2×5 branded cards (not CSS gray pills).

    Chaptered decks list chapters (2–6) as a single column shifted right off
    the page edge, filling the page via wider gaps (cards stay 96 high, F-90);
    legacy per-page decks keep the 2-col grid. ``active`` (F-89) lights one
    card — beta 点亮页 uses this same painter so 总目录/点亮页 one style.

    Matches content-page language: G2/teal/purple/amber bars, white cards, deep ink.
    All entries equal weight — no first-card 点亮 wash (``active`` excepted).
    """
    from text_fit import text_baseline_vcenter

    c = theme.get("colors") or {}
    primary = c.get("primary", "#2F6FB0")
    deep = c.get("deep", "#1A3A5F")
    accent = c.get("accent", "#F5A623")
    panel = c.get("panel", "#F1F4F7")
    mid = c.get("panel_medium", "#E1E6EB")
    white = c.get("white", "#FFFFFF")
    muted = c.get("text_muted", "#666666")
    accents = [
        primary,
        c.get("teal", "#9BC4CB"),
        c.get("purple", "#9A7BB5"),
        accent,
        c.get("secondary_accent", "#8AABC8"),
    ]
    n = max(1, len(chunk))
    safe_top, safe_bottom = 118, 648
    cols = 1 if chaptered else 2
    gap_x, gap_y = 18.0, 12.0
    rows = max(1, (n + cols - 1) // cols)
    # F-90: single-column list shifts right off the page edge (header stays put)
    grid_x = 150.0 if chaptered else 40.0
    grid_w = 1200.0
    card_w = (grid_w - gap_x) / 2  # left-column width; single col keeps the left half
    avail_h = safe_bottom - safe_top
    card_h = min(96.0, (avail_h - gap_y * (rows - 1)) / rows)
    if chaptered and rows > 1:
        # F-90: fill the page by opening up the GAPS, not by inflating cards
        # (card size/width unchanged — 少章靠间距铺满更透气)
        gap_y = min(44.0, (avail_h - rows * card_h) / (rows - 1))
    block_h = rows * card_h + gap_y * (rows - 1)
    y0 = safe_top + max(0.0, (avail_h - block_h) / 2)

    parts: list[str] = [svg_open("toc", font)]
    parts.append(f'  <g id="bg">\n    <rect width="1280" height="720" fill="{panel}"/>\n')
    if href:
        parts.append(
            f'    <image href="{esc(href)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="0.10"/>\n'
        )
    parts.append("  </g>\n")
    parts.append('  <g id="header">\n')
    parts.append(f'    <path d="M40 56 L40 100 L92 78 Z" fill="{primary}"/>\n')
    parts.append(
        f'    <text x="108" y="87" font-family="{esc(font)}" font-size="28" '
        f'font-weight="700" fill="{deep}">目录</text>\n'
    )
    parts.append(f'    <rect x="200" y="78" width="36" height="4" rx="2" fill="{accent}"/>\n')
    if n_pages > 1:
        parts.append(
            f'    <text x="1240" y="87" text-anchor="end" font-family="{esc(font)}" '
            f'font-size="13" font-weight="700" fill="{muted}">'
            f"{page_i + 1:02d} / {n_pages:02d}</text>\n"
        )
    parts.append('  </g>\n  <g id="content">\n')
    parts.append("    <!-- layout_kind:beta_toc -->\n")

    for j, (gidx, p) in enumerate(chunk):
        col = 0 if j < rows else 1
        row = j if j < rows else j - rows
        x = grid_x + col * (card_w + gap_x)
        y = y0 + row * (card_h + gap_y)
        color = accents[j % len(accents)]
        body = _toc_display_title(str(p.get("title") or ""))
        num = f"{gidx:02d}"
        is_on = active is not None and gidx == active
        # F-89 点亮: active card = tinted wash + colored stroke + thicker rail.
        # Legacy (active=None) bytes stay identical — highlight is additive.
        if is_on:
            parts.append(
                f'    <rect x="{x:.1f}" y="{y:.1f}" width="{card_w:.1f}" height="{card_h:.1f}" '
                f'fill="{mid}" stroke="{color}" stroke-width="2"/>\n'
            )
        else:
            parts.append(
                f'    <rect x="{x:.1f}" y="{y:.1f}" width="{card_w:.1f}" height="{card_h:.1f}" '
                f'fill="{white}"/>\n'
            )
        parts.append(
            f'    <rect x="{x:.1f}" y="{y:.1f}" width="{10 if is_on else 6}" '
            f'height="{card_h:.1f}" fill="{color}"/>\n'
        )
        cx = x + 32
        cy = y + card_h / 2
        parts.append(
            f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="15" fill="{color}"/>\n'
            f'    <text x="{cx:.1f}" y="{text_baseline_vcenter(y, card_h, 13):.1f}" '
            f'text-anchor="middle" font-family="{esc(font)}" font-size="13" '
            f'font-weight="700" fill="{white}">{num}</text>\n'
        )
        text_x = x + 56
        text_w = card_w - 72
        budget = max(8, chars_fit(text_w, 15))
        lines = wrap(body, budget)[:2] if body else [""]
        if len(wrap(body, budget)) > 2 and lines:
            lines[-1] = clip_label(lines[-1], budget)
        n_lines = max(1, len(lines))
        ty0 = y + (card_h - 18 * n_lines) / 2 + 16
        for li, line in enumerate(lines):
            parts.append(
                f'    <text x="{text_x:.1f}" y="{ty0 + li * 18:.1f}" font-family="{esc(font)}" '
                f'font-size="15" font-weight="700" fill="{color if is_on else deep}">'
                f"{esc(line)}</text>\n"
            )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out} (beta card toc ×{n})")
    return out


def _render_cmit_toc_page(
    *,
    href: str | None,
    font: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
    page_i: int = 0,
    n_pages: int = 1,
    chaptered: bool = False,
) -> Path:
    """CMIT TOC — classic CM index (blue/green rails), not CSS gray pills.

    2×5 panel cards, left-aligned with content titles. Clears logo (top-right)
    and 5G++ mint waves (bottom). Chaptered decks list chapters (2–6) as a
    single left column (F-83); legacy per-page decks keep the 2-col grid.
    """
    from text_fit import text_baseline_vcenter

    c = theme.get("colors") or {}
    primary = c.get("primary", "#0070BF")
    accent = c.get("accent", "#8CC121")
    panel = c.get("panel", "#F5F9FC")
    border = c.get("border", "#C6C7C6")
    text = c.get("text", "#3A3D3A")
    muted = c.get("text_muted", "#808080")
    white = c.get("white", "#FFFFFF")
    n = max(1, len(chunk))
    safe_top, safe_bottom = 118, 610
    cols = 1 if chaptered else 2
    gap_x, gap_y = 20.0, 14.0
    rows = max(1, (n + cols - 1) // cols)
    grid_x, grid_w = 64.0, 1152.0
    card_w = (grid_w - gap_x) / 2  # left-column width; single col keeps the left half
    avail_h = safe_bottom - safe_top
    card_h = min(90.0, (avail_h - gap_y * (rows - 1)) / rows)
    block_h = rows * card_h + gap_y * (rows - 1)
    y0 = safe_top + max(0.0, (avail_h - block_h) / 2)

    parts: list[str] = [svg_open("toc", font)]
    parts.append(f'  <g id="bg">\n    <rect width="1280" height="720" fill="{white}"/>\n')
    if href:
        parts.append(
            f'    <image href="{esc(href)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="1"/>\n'
        )
    parts.append("  </g>\n  <g id=\"header\">\n")
    parts.append(
        f'    <text x="64" y="66" font-family="{esc(font)}" font-size="30" '
        f'font-weight="700" fill="{primary}">目录</text>\n'
        f'    <rect x="64" y="78" width="48" height="4" fill="{accent}"/>\n'
        f'    <rect x="120" y="79.5" width="220" height="1" fill="{primary}" opacity="0.28"/>\n'
    )
    if n_pages > 1:
        parts.append(
            f'    <text x="360" y="66" font-family="{esc(font)}" font-size="13" '
            f'font-weight="700" fill="{muted}">{page_i + 1:02d} / {n_pages:02d}</text>\n'
        )
    parts.append('  </g>\n  <g id="content">\n    <!-- layout_kind:cmit_toc -->\n')

    for j, (gidx, p) in enumerate(chunk):
        col = 0 if j < rows else 1
        row = j if j < rows else j - rows
        x = grid_x + col * (card_w + gap_x)
        y = y0 + row * (card_h + gap_y)
        rail = primary if j % 2 == 0 else accent
        body = _toc_display_title(str(p.get("title") or ""))
        num = f"{gidx:02d}"
        parts.append(
            f'    <rect x="{x:.1f}" y="{y:.1f}" width="{card_w:.1f}" height="{card_h:.1f}" '
            f'fill="{panel}" stroke="{border}" stroke-width="1"/>\n'
            f'    <rect x="{x:.1f}" y="{y:.1f}" width="6" height="{card_h:.1f}" fill="{rail}"/>\n'
        )
        idx_x, idx_w, idx_h = x + 22, 40.0, 24.0
        idx_y = y + (card_h - idx_h) / 2
        parts.append(
            f'    <rect x="{idx_x:.1f}" y="{idx_y:.1f}" width="{idx_w:.1f}" height="{idx_h:.1f}" '
            f'rx="2" fill="{primary}"/>\n'
            f'    <text x="{idx_x + idx_w / 2:.1f}" y="{text_baseline_vcenter(idx_y, idx_h, 13):.1f}" '
            f'text-anchor="middle" font-family="{esc(font)}" font-size="13" '
            f'font-weight="700" fill="{white}">{num}</text>\n'
        )
        text_x = x + 74
        text_w = card_w - 90
        budget = max(8, chars_fit(text_w, 15))
        lines = wrap(body, budget)[:2] if body else [""]
        if len(wrap(body, budget)) > 2 and lines:
            lines[-1] = clip_label(lines[-1], budget)
        n_lines = max(1, len(lines))
        ty0 = y + (card_h - 18 * n_lines) / 2 + 16
        for li, line in enumerate(lines):
            parts.append(
                f'    <text x="{text_x:.1f}" y="{ty0 + li * 18:.1f}" font-family="{esc(font)}" '
                f'font-size="15" font-weight="700" fill="{text}">{esc(line)}</text>\n'
            )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out} (cmit card toc ×{n})")
    return out


def _render_tech_toc_page(
    *,
    href: str | None,
    font: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
    page_i: int = 0,
    n_pages: int = 1,
    chaptered: bool = False,
) -> Path:
    """Tech TOC — electric color-head cards, parked left of the right-side waves.

    Chaptered decks list chapters (2–6) as a single left column (F-83);
    legacy per-page decks keep the 2-col grid.
    """
    from text_fit import text_baseline_vcenter

    c = theme.get("colors") or {}
    primary = c.get("primary", "#0972FF")
    deep = c.get("secondary_accent", "#114EFB")
    violet = c.get("gradient_start", "#756AF7")
    cyan = c.get("gradient_end", "#4FAFFD")
    panel = c.get("panel", "#F9FFFF")
    mid = c.get("panel_medium", "#E8F1FF")
    text = c.get("text", "#1A1A1A")
    muted = c.get("text_muted", "#888888")
    white = c.get("white", "#FFFFFF")
    accents = [primary, violet, cyan, deep, c.get("accent", "#4F96FD")]
    n = max(1, len(chunk))
    # Title chrome starts at x=140; keep cards off the right wave field (~x1080+)
    safe_top, safe_bottom = 118, 640
    cols = 1 if chaptered else 2
    gap_x, gap_y = 16.0, 12.0
    rows = max(1, (n + cols - 1) // cols)
    grid_x, grid_w = 140.0, 920.0
    card_w = (grid_w - gap_x) / 2  # left-column width; single col keeps the left half
    avail_h = safe_bottom - safe_top
    card_h = min(92.0, (avail_h - gap_y * (rows - 1)) / rows)
    block_h = rows * card_h + gap_y * (rows - 1)
    y0 = safe_top + max(0.0, (avail_h - block_h) / 2)
    head_h = min(32.0, max(26.0, card_h * 0.36))

    parts: list[str] = [svg_open("toc", font)]
    parts.append(f'  <g id="bg">\n    <rect width="1280" height="720" fill="{white}"/>\n')
    if href:
        parts.append(
            f'    <image href="{esc(href)}" x="0" y="0" width="1280" height="720" '
            f'preserveAspectRatio="xMidYMid slice" opacity="1"/>\n'
        )
    parts.append("  </g>\n  <g id=\"header\">\n")
    parts.append(
        f'    <text x="140" y="66" font-family="{esc(font)}" font-size="30" '
        f'font-weight="700" fill="{deep}">目录</text>\n'
        f'    <rect x="140" y="78" width="36" height="4" fill="{primary}"/>\n'
        f'    <rect x="180" y="78" width="16" height="4" fill="{violet}"/>\n'
        f'    <rect x="200" y="78" width="12" height="4" fill="{cyan}"/>\n'
    )
    if n_pages > 1:
        # Keep pager beside the title — far-right x=1060 collides with CM logo (F-67).
        parts.append(
            f'    <text x="280" y="66" font-family="{esc(font)}" font-size="13" '
            f'font-weight="700" fill="{muted}">{page_i + 1:02d} / {n_pages:02d}</text>\n'
        )
    parts.append('  </g>\n  <g id="content">\n    <!-- layout_kind:tech_toc -->\n')

    for j, (gidx, p) in enumerate(chunk):
        col = 0 if j < rows else 1
        row = j if j < rows else j - rows
        x = grid_x + col * (card_w + gap_x)
        y = y0 + row * (card_h + gap_y)
        color = accents[j % len(accents)]
        body = _toc_display_title(str(p.get("title") or ""))
        num = f"{gidx:02d}"
        parts.append(
            f'    <rect x="{x:.1f}" y="{y:.1f}" width="{card_w:.1f}" height="{card_h:.1f}" '
            f'fill="{panel}" stroke="{mid}" stroke-width="1"/>\n'
            f'    <rect x="{x:.1f}" y="{y:.1f}" width="{card_w:.1f}" height="{head_h:.1f}" '
            f'fill="{color}"/>\n'
            f'    <text x="{x + 16:.1f}" y="{text_baseline_vcenter(y, head_h, 13):.1f}" '
            f'font-family="{esc(font)}" font-size="13" font-weight="700" fill="{white}">'
            f"{num}</text>\n"
        )
        text_x = x + 16
        text_w = card_w - 28
        budget = max(8, chars_fit(text_w, 14))
        lines = wrap(body, budget)[:2] if body else [""]
        if len(wrap(body, budget)) > 2 and lines:
            lines[-1] = clip_label(lines[-1], budget)
        body_top = y + head_h
        body_h = card_h - head_h
        n_lines = max(1, len(lines))
        ty0 = body_top + (body_h - 16 * n_lines) / 2 + 14
        for li, line in enumerate(lines):
            parts.append(
                f'    <text x="{text_x:.1f}" y="{ty0 + li * 16:.1f}" font-family="{esc(font)}" '
                f'font-size="14" font-weight="700" fill="{text}">{esc(line)}</text>\n'
            )
        parts.append(
            f'    <rect x="{x:.1f}" y="{y + card_h - 3:.1f}" width="{card_w:.1f}" height="3" '
            f'fill="{color}"/>\n'
        )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out} (tech card toc ×{n})")
    return out


def _render_simple_toc_page(
    *,
    href: str | None,
    font: str,
    theme: dict,
    chunk: list[tuple[int, dict]],
    out: Path,
    chaptered: bool = False,
    active: int | None = None,
) -> Path:
    """Yingxiao/simple TOC — timeline + soft cards (still CM-blue, not chrome-heavy).

    Chaptered decks keep the rows on the left half only (F-83), shifted right
    off the page edge with the pitch stretched and row cards kept compact
    (width unchanged, F-90); legacy per-page decks span the full width as
    before. ``active`` (F-89) lights one row — simple 点亮页 uses this same
    painter so 总目录/点亮页 one style.
    """
    c = theme.get("colors") or {}
    primary = c.get("primary", "#0070C0")
    accent = c.get("accent", "#5B9BD5")
    orange = c.get("orange", "#ED7D31")
    panel = c.get("panel", "#F5F6F8")
    panel_mid = c.get("panel_medium", "#E8EEF5")
    text = c.get("text", "#000000")
    muted = c.get("text_muted", "#7F7F7F")
    secondary = c.get("secondary_accent", "#2E75B6")

    parts = [svg_open("toc", font), bg_group(theme, href), '  <g id="content">\n']
    n = max(1, len(chunk))
    chrome = theme.get("chrome") or {}
    # Match content-page chrome: title above yingxiao green/blue bar (~y112–133, x0–186);
    # list starts at content_y so title/dashes/CONTENTS are never painted onto the bar.
    title_y = int(chrome.get("title_y") or 78)
    safe_top = int(chrome.get("content_y") or 148)
    safe_bottom = int(chrome.get("footer_y") or 680) - 12
    # 10 titles/page is the product default (toc_per_page=10); pack denser as n grows
    if n >= 10:
        row_h = 48
    elif n >= 8:
        row_h = 50
    elif n >= 6:
        row_h = 54
    else:
        row_h = 60
    block_h = n * row_h
    # Top-pack under chrome — centering drops the block and crowds the footer
    y0 = float(safe_top)
    if y0 + block_h > safe_bottom:
        row_h = max(42, int((safe_bottom - safe_top) / n))
        block_h = n * row_h
    title_size = 18 if n >= 10 else 20
    if chaptered:
        # F-89: few chapters (2–6) — stretch the pitch and center vertically
        # so the list fills the page instead of huddling at the top
        avail = safe_bottom - safe_top
        row_h = min(96, max(60, avail // n))
        block_h = n * row_h
        y0 = float(safe_top + max(0.0, (avail - block_h) / 2))

    # Title block — same band as simple_title (y78 / underline y92); never overlap chrome bar
    underline_y = title_y + 14
    parts.append(
        f'    <text x="40" y="{title_y}" font-family="{esc(font)}" font-size="36" font-weight="700" '
        f'fill="{primary}">目录</text>\n'
        f'    <rect x="40" y="{underline_y}" width="64" height="4" fill="{primary}"/>\n'
        f'    <rect x="110" y="{underline_y}" width="28" height="4" fill="{orange}"/>\n'
        f'    <text x="148" y="{underline_y + 4}" font-family="{esc(font)}" font-size="13" fill="{muted}">'
        f"CONTENTS</text>\n"
    )
    # Soft left wash + timeline rail (clamp below chrome bar ~y133).
    # F-90: the chaptered list shifts right off the page edge (title/underline
    # stay at the left margin like every content page); legacy stays put.
    shift = 100 if chaptered else 0
    track_x, rail_x, node_cx = 64 + shift, 72 + shift, 75 + shift
    track_top = max(y0 - 8, 138)
    track_h = max(24, (y0 + block_h + 8) - track_top)
    parts.append(
        f'    <rect x="{track_x}" y="{track_top:.0f}" width="22" height="{track_h:.0f}" rx="11" '
        f'fill="{panel_mid}" opacity="0.85"/>\n'
        f'    <rect x="{rail_x}" y="{y0 + 8:.0f}" width="6" height="{max(24, block_h - 16):.0f}" rx="3" '
        f'fill="{accent}"/>\n'
    )

    # Left half only when chaptered (F-83); legacy full-width rows stay untouched
    card_x = 108.0 + shift
    card_w = 560.0 if chaptered else 1092.0
    idx_x = 140 + shift
    title_x = 196 + shift
    title_clip = 22 if chaptered else 26
    for j, (gidx, p) in enumerate(chunk):
        cy = y0 + row_h * j + row_h / 2
        if chaptered:
            # F-90: stretch the PITCH, keep the row card compact (width unchanged)
            card_h = min(56, row_h - 10)
        else:
            card_h = row_h - 10
        card_y = cy - card_h / 2
        num = f"{gidx:02d}"
        title = str(p.get("title") or "").strip()
        shown = clip_label(title, title_clip)
        is_on = active is not None and gidx == active
        # Alternating soft card tint for rhythm (still flat / brand-safe);
        # F-89 点亮 row swaps to the mid tint + primary ink (additive, legacy-safe)
        card_fill = panel_mid if is_on else (panel if j % 2 == 0 else "#FFFFFF")
        chx = card_x + card_w - 30
        parts.append(
            f'    <rect x="{card_x:.0f}" y="{card_y:.0f}" width="{card_w:.0f}" height="{card_h:.0f}" rx="10" '
            f'fill="{card_fill}" stroke="{panel_mid}" stroke-width="1"/>\n'
            f'    <rect x="{card_x:.0f}" y="{card_y:.0f}" width="6" height="{card_h:.0f}" rx="3" '
            f'fill="{primary if j % 2 == 0 else accent}"/>\n'
            # Timeline node
            f'    <circle cx="{node_cx}" cy="{cy:.0f}" r="14" fill="{primary}"/>\n'
            f'    <circle cx="{node_cx}" cy="{cy:.0f}" r="18" fill="none" stroke="{accent}" '
            f'stroke-width="{2.5 if is_on else 1.5}" opacity="{1.0 if is_on else 0.55}"/>\n'
            f'    <text x="{node_cx}" y="{cy + 5:.0f}" text-anchor="middle" font-family="{esc(font)}" '
            f'font-size="12" font-weight="700" fill="#FFFFFF">{num}</text>\n'
            # Index + title on card
            f'    <text x="{idx_x}" y="{cy + 6:.0f}" font-family="{esc(font)}" font-size="{title_size}" '
            f'font-weight="700" fill="{secondary}">{num}</text>\n'
            f'    <text x="{title_x}" y="{cy + 6:.0f}" font-family="{esc(font)}" font-size="{title_size}" '
            f'fill="{primary if is_on else text}">{esc(shown)}</text>\n'
            # Subtle chevron cue on the right of the card (vector, not exotic glyph)
            f'    <path d="M{chx:.0f} {cy - 7:.0f} L{chx + 12:.0f} {cy:.0f} L{chx:.0f} {cy + 7:.0f}" '
            f'fill="none" stroke="{primary if is_on else accent}" stroke-width="2.2" '
            f'stroke-linecap="round" stroke-linejoin="round"/>\n'
        )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


def _toc_bg_href(project: Path, theme: dict, template: str) -> str | None:
    """Single source for the TOC-family page background (F-89).

    ``render_toc`` and ``render_lit_toc`` resolve through the same chain per
    template so the 总目录 and 点亮页 always sit on the identical asset —
    no more mixed backgrounds within a deck.
    """
    if template == "cmint":
        chain = ("content_bg",)
    elif template in ("cmext", "simple"):
        chain = ("toc", "content_bg")
    else:  # cmit / tech / beta (+ unknown future ids)
        chain = ("toc", "content_bg", "slide_bg", "background")
    for key in chain:
        href = asset_href(project, theme, key)
        if href:
            return href
    return None


def render_toc(project: Path, template: str, *, force: bool = False) -> list[Path]:
    """Write one or more TOC pages. Overflow titles continue on the next TOC page.

    Respects ``themes/<template>.json`` ``features.toc``. Product default: only
    **cmext** keeps 总目录（``toc=true``）；cmit / simple / tech / beta / cmint use
    点亮页 only（``toc=false``, ``lit_toc=true``）. Pass ``force=True`` for smoke /
    manual geometry checks when the feature is off.
    """
    theme = load_theme(template)
    feats = theme.get("features") or {}
    svg_dir = project / "svg_output"
    svg_dir.mkdir(parents=True, exist_ok=True)
    if not feats.get("toc") and not force:
        _clear_toc_svgs(svg_dir)
        print(
            f"WARN: template {template!r} has features.toc=false — skipped render_toc "
            f"(only cmext ships 总目录; others keep lit_toc)",
            file=sys.stderr,
        )
        return []

    outline = read_json(project / "outline.json")
    # F-82: TOC rows = chapters when grouped, else content pages (legacy 1:1)
    indexed = _toc_entries(outline)
    # F-83: chaptered TOC = single left column (cmit/tech/beta/simple);
    # legacy 1:1 decks keep their original grid (byte-stable fallback)
    chaptered = _chapters_grouped(outline)
    if not indexed:
        indexed = [(1, {"title": ""})]
    c = theme["colors"]
    font = _chrome_font(template, theme)
    primary = c.get("primary", "#0070C0")
    _clear_toc_svgs(svg_dir)

    if template == "cmext":
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or CMEXT_TOC_PER_PAGE)
        outs: list[Path] = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_cmext_toc_page(
                    href=href, font=font, primary=primary, theme=theme, chunk=chunk, out=out
                )
            )
        return outs

    if template == "cmint":
        # Standalone directory pages (same visual language as lit TOC)
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or CMINT_TOC_PER_PAGE)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_cmint_toc_page(
                    href=href,
                    font=font,
                    primary=primary,
                    theme=theme,
                    chunk=chunk,
                    out=out,
                    chaptered=chaptered,
                )
            )
        return outs

    if template == "simple" and chaptered:
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or CMINT_TOC_PER_PAGE)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_cmint_toc_page(
                    href=href,
                    font=font,
                    primary=primary,
                    theme=theme,
                    chunk=chunk,
                    out=out,
                    chaptered=True,
                )
            )
        return outs

    if template == "simple":
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or SIMPLE_TOC_PER_PAGE)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_simple_toc_page(
                    href=href, font=font, theme=theme, chunk=chunk, out=out, chaptered=chaptered
                )
            )
        return outs

    # beta 章节化：点亮页同款胶囊母版；非章节化总目录仍用品牌卡
    if template == "beta" and chaptered:
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or CMINT_TOC_PER_PAGE)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_cmint_toc_page(
                    href=href,
                    font=font,
                    primary=primary,
                    theme=theme,
                    chunk=chunk,
                    out=out,
                    chaptered=True,
                )
            )
        return outs

    if template == "beta":
        href = _toc_bg_href(project, theme, template)
        per = int(feats.get("toc_per_page") or CSS_PILL_TOC_PER_PAGE)
        n_pages = max(1, (len(indexed) + per - 1) // per)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            outs.append(
                _render_beta_toc_page(
                    href=href,
                    font=font,
                    theme=theme,
                    chunk=chunk,
                    out=out,
                    page_i=page_i,
                    n_pages=n_pages,
                    chaptered=chaptered,
                )
            )
        return outs

    # cmit / tech / biz / report — 章节化走胶囊点亮页；旧大纲仍走品牌卡
    if template in ("cmit", "tech", "biz", "report"):
        href = _toc_bg_href(project, theme, template)
        if chaptered or template in ("biz", "report", "tech"):
            # 公开三模板（biz/report/tech）与章节化 cmit/tech：统一胶囊目录母版
            per = min(
                int(feats.get("toc_per_page") or CSS_PILL_TOC_PER_PAGE),
                LIT_TOC_PER_PAGE.get(template, 4),
            )
            outs = []
            for page_i, start in enumerate(range(0, len(indexed), per)):
                chunk = indexed[start : start + per]
                out = svg_dir / _toc_out_name(page_i)
                outs.append(
                    _render_cmint_toc_page(
                        href=href,
                        font=font,
                        primary=primary,
                        theme=theme,
                        chunk=chunk,
                        out=out,
                        chaptered=True,
                    )
                )
            return outs
        per = int(feats.get("toc_per_page") or CSS_PILL_TOC_PER_PAGE)
        n_pages = max(1, (len(indexed) + per - 1) // per)
        outs = []
        for page_i, start in enumerate(range(0, len(indexed), per)):
            chunk = indexed[start : start + per]
            out = svg_dir / _toc_out_name(page_i)
            fn = _render_cmit_toc_page if template == "cmit" else _render_tech_toc_page
            outs.append(
                fn(
                    href=href,
                    font=font,
                    theme=theme,
                    chunk=chunk,
                    out=out,
                    page_i=page_i,
                    n_pages=n_pages,
                    chaptered=chaptered,
                )
            )
        return outs

    # Generic vertical TOC (fallback) — paginate like cmext/cmint
    href = asset_href(project, theme, "toc") or asset_href(project, theme, "content_bg")
    per = int(feats.get("toc_per_page") or GENERIC_TOC_PER_PAGE)
    outs: list[Path] = []
    text_fill = c.get("text", "#333333")
    for page_i, start in enumerate(range(0, len(indexed), per)):
        chunk = indexed[start : start + per]
        parts = [svg_open("toc", font), bg_group(theme, href)]
        parts.append('  <g id="header">\n')
        heading = "目录" if page_i == 0 else f"目录（续 {page_i + 1}）"
        parts.append(
            f'    <text x="80" y="100" font-family="{esc(font)}" font-size="36" font-weight="700" '
            f'fill="{primary}">{esc(heading)}</text>\n  </g>\n  <g id="content">\n'
        )
        y = 180
        for i, p in chunk:
            title = str(p.get("title") or "")
            # Soft-trim long titles so they stay on one line
            shown = clip_label(title, 28)
            parts.append(
                f'    <text x="100" y="{y}" font-family="{esc(font)}" font-size="22" '
                f'fill="{primary}">{i:02d}</text>\n'
                f'    <text x="160" y="{y}" font-family="{esc(font)}" font-size="22" '
                f'fill="{text_fill}">{esc(shown)}</text>\n'
            )
            y += 52
        parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
        out = svg_dir / _toc_out_name(page_i)
        out.write_text("".join(parts), encoding="utf-8")
        print(f"OK: {out}")
        outs.append(out)
    return outs


def render_chapter(project: Path, template: str, page_index: int) -> Path:
    """Chapter divider before the chapter's FIRST content page (F-82).

    Renders the chapter containing ``page_index``; the file is named after the
    chapter's first content page (``NNa_chapter.svg``, NN = chapter start). Big
    number = chapter no; title/lead from ``outline.chapters[k-1]``. Without
    ``chapters`` → legacy per-page 1:1 (num = page index, title/lead from the
    page itself).
    """
    theme = load_theme(template)
    feats = theme.get("features") or {}
    outline = read_json(project / "outline.json")
    pages = content_pages(outline)
    chaps = chapter_map(outline)
    hit = next(((meta, idxs) for meta, idxs in chaps if page_index in idxs), None)
    if hit is None:
        raise SystemExit(
            f"render_chapter: page {page_index} out of range (1..{len(pages)} content pages)"
        )
    meta, idxs = hit
    out = project / "svg_output" / f"{idxs[0]:02d}a_chapter.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    if not feats.get("chapter"):
        if out.exists():
            out.unlink()
        print(
            f"WARN: template {template!r} has no chapter pages in original design "
            f"(features.chapter=false) — skipped render_chapter P{page_index}",
            file=sys.stderr,
        )
        return out
    c = theme["colors"]
    font = _chrome_font(template, theme)
    primary = c.get("primary", "#0070C0")
    href = asset_href(project, theme, "chapter") or asset_href(project, theme, "content_bg")
    parts = [svg_open("section", font), bg_group(theme, href), '  <g id="chapter">\n']
    title = meta.get("title") or ""
    lead = meta.get("lead") or ""
    num = f"{meta['no']:02d}"

    if template == "cmext":
        # 序号 96pt 加粗 #0086D0，墨迹顶钉在基准 291。
        # 右侧整组：标题墨迹顶 308、副题墨迹顶 394；超宽折行，副题随下移。
        num_pt = _slide_px(96)
        title_pt = _slide_px(48)
        lead_pt = _slide_px(20)
        text_x = 770
        max_text_px = 1280.0 - 48.0 - float(text_x)
        drop_ratio = 6.5 / 32.0
        num_top, _num_bottom = _yahei_baseline_box(num_pt, "01", bold=True)
        num_baseline = 291 - num_top
        title_top, title_bottom = _yahei_baseline_box(title_pt, "题", bold=False)
        title_drop = title_pt * drop_ratio
        title_baseline = 308.0 - title_top - title_drop
        title_lines = _wrap_title_to_px(
            title, title_pt, max_text_px, bold=False, max_lines=3
        )
        title_leading = float(title_pt) * 1.15
        title_extra = (len(title_lines) - 1) * title_leading
        title_vis_bottom = (
            title_baseline + title_extra + title_bottom + title_drop
        )
        line_y = title_vis_bottom + 12.0
        lead_lines: list[str] = []
        lead_baseline = None
        lead_leading = float(lead_pt) * 1.25
        if lead:
            lead_top, _lead_bottom = _yahei_baseline_box(lead_pt, "副", bold=False)
            lead_drop = lead_pt * drop_ratio
            lead_lines = _wrap_title_to_px(
                str(lead), lead_pt, max_text_px, bold=False, max_lines=3
            )
            lead_baseline = max(
                394.0 - lead_top - lead_drop + title_extra,
                title_vis_bottom + 18.0 + lead_top + lead_drop,
            )
            lead_vis_top = lead_baseline + lead_top + lead_drop
            line_y = (title_vis_bottom + lead_vis_top) / 2 - 1.0
        parts.append(
            f'    <text x="598" y="{num_baseline:.1f}" '
            f'font-family="{esc(font)}" font-size="{num_pt}" '
            f'font-weight="700" fill="#0086D0">{num}</text>\n'
        )
        for li, line in enumerate(title_lines):
            parts.append(
                f'    <text x="{text_x}" y="{title_baseline + li * title_leading:.1f}" '
                f'font-family="{esc(font)}" font-size="{title_pt}" font-weight="400" '
                f'fill="#0086D0">{esc(line)}</text>\n'
            )
        if lead and lead_baseline is not None:
            for li, line in enumerate(lead_lines):
                parts.append(
                    f'    <text x="{text_x}" y="{lead_baseline + li * lead_leading:.1f}" '
                    f'font-family="{esc(font)}" font-size="{lead_pt}" font-weight="400" '
                    f'fill="#000000">{esc(line)}</text>\n'
                )
        fade = asset_href(project, theme, "fade_line")
        if fade:
            parts.append(
                f'    <image href="{esc(fade)}" x="{text_x}" y="{line_y:.1f}" '
                f'width="223" height="2" preserveAspectRatio="none"/>\n'
            )
    else:
        parts.append(
            f'    <text x="80" y="300" font-family="{esc(font)}" font-size="72" font-weight="700" '
            f'fill="{primary}">{num}</text>\n'
            f'    <text x="80" y="380" font-family="{esc(font)}" font-size="36" font-weight="700" '
            f'fill="{c.get("text", "#333333")}">{esc(title)}</text>\n'
        )

    parts.append('  </g>\n  <g id="footer"></g>\n</svg>\n')
    out.write_text("".join(parts), encoding="utf-8")
    print(f"OK: {out}")
    return out


def render_lit_toc(project: Path, template: str, active: int) -> Path:
    """Lit TOC before a content page — show only the TOC slice that contains active.

    F-82: renders the chapter containing ``active``; the file is named after the
    chapter's first content page, entries are chapters and the active chapter is
    lit. Without ``chapters`` → legacy per-page (entries = pages, active = page).
    F-83: no longer cmint-only — every template with ``features.lit_toc`` gets
    chapter-start lit pages in its own theme colors.
    F-89: style unification — the lit page reuses the SAME painter + SAME
    background chain as the template's 总目录 (``_toc_bg_href``), so the two page
    families never diverge. beta/simple 点亮页 = their TOC painters with the
    active card lit; cmit/tech/cmint = the disc painter their chaptered TOC uses.
    """
    theme = load_theme(template)
    feats = theme.get("features") or {}
    outline = read_json(project / "outline.json")
    chaps = chapter_map(outline)
    hit = next(((meta, idxs) for meta, idxs in chaps if active in idxs), None)
    if hit is None:  # empty outline — keep the legacy single-blank-row behavior
        hit = ({"no": 1, "title": "", "lead": ""}, [1])
    meta, idxs = hit
    out = project / "svg_output" / f"{idxs[0]:02d}a_lit_toc.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    if not feats.get("lit_toc"):
        if out.exists():
            out.unlink()
        print(
            f"WARN: template {template!r} has no lit-toc pages in original design "
            f"(features.lit_toc=false) — skipped render_lit_toc P{active}",
            file=sys.stderr,
        )
        return out
    c = theme["colors"]
    font = "Microsoft YaHei, sans-serif"
    primary = c.get("primary", "#0070C0")
    # F-89: same background chain as render_toc — TOC and lit pages share one asset
    href = _toc_bg_href(project, theme, template)
    # 点亮页行数与总目录 toc_per_page 分开：simple / cmit 3，beta / cmint / tech 4。
    per = LIT_TOC_PER_PAGE.get(template, 4)
    grouped = _chapters_grouped(outline)

    entries = _toc_entries(outline)
    active_no = meta["no"]
    if not entries:
        entries = [(1, {"title": ""})]
        active_no = 1
    # Slice that contains the active chapter (do not compress all titles onto one page)
    slice_i = max(0, (active_no - 1) // per)
    start = slice_i * per
    chunk = entries[start : start + per]

    # beta / simple / cmint / cmit / tech：点亮页同一套胶囊目录（基准母版）
    return _render_cmint_toc_page(
        href=href,
        font=font,
        primary=primary,
        theme=theme,
        chunk=chunk,
        out=out,
        active=active_no,
        chaptered=grouped,
    )


def render_interstitial_chrome(project: Path, template: str, page_index: int | None = None) -> list[Path]:
    """Emit lit-TOC / cmext chapter pages before chapter-FIRST content slides (F-82).

    Driven by ``themes/<template>.json`` features (``lit_toc`` / ``chapter``) and
    ``outline.chapters`` grouping: one interstitial per chapter, placed at the
    chapter's first content page. Without ``chapters`` → legacy 1:1 per page
    (cmint lit_toc keeps its original per-page design; other lit_toc templates
    are chapter-level only, F-83 — no chrome on legacy 1:1 decks).
    Called automatically from scaffold_* and convert so agents cannot skip them.
    """
    theme = load_theme(template)
    feats = theme.get("features") or {}
    outline = read_json(project / "outline.json")
    chaps = chapter_map(outline)
    if not chaps:
        return []
    n = chaps[-1][1][-1]
    if page_index is None:
        targets = chaps
    else:
        if page_index < 1 or page_index > n:
            raise SystemExit(
                f"interstitial chrome: page {page_index} out of range (1..{n} content pages)"
            )
        targets = [c for c in chaps if page_index in c[1]]
    _prune_non_chapter_start_interstitials(project, {idxs[0] for _m, idxs in chaps})
    outs: list[Path] = []
    # F-83: lit_toc beyond cmint is a chapter-level feature — grouped decks only,
    # so legacy 1:1 decks of the reskinned templates stay chrome-free (byte-stable).
    lit_on = bool(feats.get("lit_toc")) and (
        template == "cmint" or _chapters_grouped(outline)
    )
    if lit_on:
        for _meta, idxs in targets:
            outs.append(render_lit_toc(project, template, idxs[0]))
    if feats.get("chapter"):
        for _meta, idxs in targets:
            outs.append(render_chapter(project, template, idxs[0]))
    return outs


def ensure_deck_chrome(project: Path, template: str) -> None:
    """Ensure theme-native chrome: cover / end / TOC / lit_toc / chapter.

    权威来源：``themes/<id>.json`` 的 features，外观跟当前模板壳。

    - **封面 / 尾页** ``00_cover.svg`` / ``99_ending.svg``：始终生成（六模板都要）
    - **总目录** ``00*_toc.svg``：仅 ``features.toc=true``（**只有 cmext** 默认开启；
      其余五模板 ``toc=false``，只保留点亮页 / 章节页）
    - **目录点亮** ``NNa_lit_toc``：``features.lit_toc``（cmit/simple/tech/beta/cmint；
      cmint 原版含 1:1 逐页；其余为章节级——仅 ``chapters`` 分组时每章首内容页前一张）
    - **章节页** ``NNa_chapter``：仅 ``features.chapter``（原版：cmext；每章首内容页前一张，大号数字=章号）
    """
    theme = load_theme(template)
    feats = theme.get("features") or {}
    svg_dir = project / "svg_output"
    svg_dir.mkdir(parents=True, exist_ok=True)
    # Cover + ending are mandatory deck bookends (not optional like TOC)
    render_cover(project, template)
    render_end(project, template)
    # Default OFF — only generate when features.toc is enabled
    if feats.get("toc"):
        render_toc(project, template)
    else:
        _clear_toc_svgs(svg_dir)
    outline = read_json(project / "outline.json")
    n = len(content_pages(outline))
    _prune_stale_page_artifacts(project, n)
    # F-83: lit_toc beyond cmint is chapter-level — same predicate as
    # render_interstitial_chrome, else stale lit pages linger after chapters
    # are dropped from a previously grouped deck
    lit_on = bool(feats.get("lit_toc")) and (template == "cmint" or _chapters_grouped(outline))
    # Drop interstitial chrome the theme does not use (stale from wrong template runs)
    if not lit_on:
        for f in list(svg_dir.glob("*a_lit_toc.svg")):
            f.unlink(missing_ok=True)
    if not feats.get("chapter"):
        for f in list(svg_dir.glob("*a_chapter.svg")):
            f.unlink(missing_ok=True)
    # 仅显式 no_interstitial / AIPPT_NO_INTERSTITIAL 才跳过章节/点亮。页数档不跳。
    from user_constraints import wants_no_interstitial

    if wants_no_interstitial(project):
        for f in list(svg_dir.glob("*a_chapter.svg")) + list(svg_dir.glob("*a_lit_toc.svg")):
            f.unlink(missing_ok=True)
        print(
            "NOTE: skipped interstitial chapter/lit_toc "
            "(AIPPT_NO_INTERSTITIAL or user_constraints.no_interstitial)"
        )
        return
    if lit_on or feats.get("chapter"):
        render_interstitial_chrome(project, template)


def ensure_layout_valid(project: Path, template: str) -> None:
    """Hard gate: scaffold must not run after a failed / skipped validate_layout."""
    code = validate_layout(project, template)
    if code != 0:
        raise SystemExit(
            "scaffold refused: validate_layout failed — fix outline.json / layout_raw.txt, "
            "then: validate_layout → build_page_briefs → scaffold. Do NOT skip validate_layout."
        )


def scaffold_content_svg(project: Path, template: str, page_index: int) -> Path:
    """Emit dense motif SVG for ANY template (same engines as beta, recolored)."""
    brief_path = project / "layout" / f"page_{page_index}.json"
    if not brief_path.is_file():
        raise SystemExit(
            f"scaffold refused: missing {brief_path.name} — run build_page_briefs first "
            f"(scaffold_all_pages / scaffold_page now do this automatically)."
        )
    brief = read_json(brief_path)
    variant = str(brief.get("variant") or "")
    slot_errs = page_slot_errors(variant, brief, page_label=f"P{page_index}")
    table_errs = _table_page_errors(variant, brief, f"P{page_index}")
    title_errs = page_chrome_title_errors(brief, page_label=f"P{page_index}")
    # 槽位门与 validate 同口径：autofix 两级（换 variant/机械并节）未能对齐 → WARN
    # 放行（空卡渲染跳过、溢出节弃用，损失在 WARN 里可见），不再卡死尾段。
    # 表格/标题门仍硬失败——那两个 autofix 修不了也不该软放。
    for e in slot_errs:
        print(f"WARN: [scaffold 放行·槽位残留] {e}", file=sys.stderr)
    if table_errs or title_errs:
        for e in table_errs + title_errs:
            print(f"ERROR: {e}", file=sys.stderr)
        raise SystemExit(
            "scaffold refused: fix outline.json or layout_raw.txt, then "
            "validate_layout → build_page_briefs → scaffold again. Do NOT hand-edit svg_output."
        )
    out = project / "svg_output" / f"{page_index:02d}b_content.svg"
    out.parent.mkdir(parents=True, exist_ok=True)

    theme = load_theme(template)
    href = (
        asset_href(project, theme, "content_bg")
        or asset_href(project, theme, "slide_bg")
        or asset_href(project, theme, "background")
    )
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from beta_layouts import apply_theme, clear_image_wh_cache, render_page

    apply_theme(template, theme, bg_href=href)
    prev_cwd = Path.cwd()
    try:
        os.chdir(project)
        clear_image_wh_cache()
        svg = render_page(brief, page_index)
    finally:
        os.chdir(prev_cwd)
    out.write_text(svg, encoding="utf-8")
    # Never keep legacy NN_content.svg — convert packs all *.svg and '_' sorts before 'a'/'b'
    legacy = out.parent / f"{page_index:02d}_content.svg"
    if legacy.is_file() and legacy.resolve() != out.resolve():
        legacy.unlink(missing_ok=True)
        print(f"WARN: removed legacy duplicate {legacy.name}", file=sys.stderr)
    print(f"OK: {out} ({template}/{brief.get('variant')})")
    return out


def init_project(project: Path, template: str) -> None:
    if template not in ALLOWED_TEMPLATES:
        raise SystemExit(f"ERROR: template must be one of {ALLOWED_TEMPLATES}")
    project.mkdir(parents=True, exist_ok=True)
    (project / "svg_output").mkdir(exist_ok=True)
    (project / "images").mkdir(exist_ok=True)
    (project / "exports").mkdir(exist_ok=True)
    (project / "layout").mkdir(exist_ok=True)
    # copy theme assets into project
    theme = load_theme(template)
    assets_src = SKILL_ROOT / "assets" / template
    assets_dst = project / "assets" / template
    if assets_src.is_dir():
        import shutil
        if assets_dst.exists():
            shutil.rmtree(assets_dst)
        shutil.copytree(assets_src, assets_dst)
    # cmit shared bg
    if template == "cmit":
        bg = SKILL_ROOT / "assets" / "cmit" / "slide_background.png"
        if bg.is_file():
            (project / "assets" / "cmit").mkdir(parents=True, exist_ok=True)
            import shutil
            shutil.copy2(bg, project / "assets" / "cmit" / "slide_background.png")
    write_spec_lock(project, template)
    (project / "template.txt").write_text(template, encoding="utf-8")
    print(f"OK: initialized {project} template={template}")


def _outline_referenced_image_names(project: Path) -> set[str] | None:
    """Basenames referenced by outline — None if outline missing / no mounts yet."""
    try:
        from describe_images import outline_referenced_image_names

        return outline_referenced_image_names(project)
    except Exception:
        return None


def ensure_img_desc(project: Path) -> None:
    """Ensure img_desc.json exists（公众版只写尺寸 stub，不调聚智 VL）。

    图注走 ``describe_images.py``；``can_vl()`` 恒假。
    需要语义图意时：宿主 **Read** 看图后写入 ``desc``（对标 teleagent）。
    禁止 ``mobilework_auth`` / 问用户描述图。
    """
    images = project / "images"
    out = project / "img_desc.json"
    try:
        from describe_images import append_descs_to_source, can_vl, describe_dir

        only = _outline_referenced_image_names(project)
        if only is not None and len(only) == 0:
            print(
                "NOTE: outline has no mounted images — size stubs only. "
                "Hang images[] / section.img; use host Read if captions needed.",
                file=sys.stderr,
            )
        if not can_vl():
            print(
                "ACT=SKIP_IMG_DESC_CONTINUE PUBLIC_HOST_VISION: "
                "stub-only img_desc; use host Read for captions; "
                "禁 mobilework_auth / 禁聚智 VL / 禁 scripts/image_gen.py",
                file=sys.stderr,
            )
        img_desc = describe_dir(images, out, force=False, only_names=only)
        append_descs_to_source(project, img_desc)
        n_desc = sum(1 for v in img_desc.values() if (v or {}).get("desc"))
        print(f"OK: img_desc ({len(img_desc)} images, {n_desc} with desc)")
        if img_desc and n_desc == 0 and not can_vl():
            print(
                "NOTE: PUBLIC_HOST_VISION — img_desc has size only (no juzhi VL). "
                "Use host Read on images/ to fill desc if needed; "
                "Do NOT call mobilework_auth / scripts/image_gen.py; "
                "Do NOT ask the user to describe images.",
                file=sys.stderr,
            )
        elif img_desc:
            print(
                "NOTE: captions present — hang by desc/filename; do not ask the user.",
                file=sys.stderr,
            )
        return
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: img_desc stub skipped ({exc})", file=sys.stderr)
        print(
            "NOTE: continue with filename mounting — do NOT ask the user to describe images.",
            file=sys.stderr,
        )

    items: dict[str, dict] = {}
    if out.is_file() and out.stat().st_size > 2:
        try:
            data = json.loads(out.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data:
                print("OK: img_desc.json exists (map)")
                return
        except Exception:
            pass
    if images.is_dir():
        for f in sorted(images.iterdir()):
            if f.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
                items[f.name] = {"desc": "", "width": 0, "height": 0, "orientation": ""}
    out.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK: wrote {out} ({len(items)} images, desc empty)")


def ensure_project_template_assets(project: Path, template: str) -> None:
    """Copy any missing ``assets/<template>/`` files from the skill pack (F-49).

    Agents often copy svg_output without cover.png; convert then fails on chrome.
    Never deletes existing files — only fills gaps.
    """
    import shutil

    assets_src = SKILL_ROOT / "assets" / template
    if not assets_src.is_dir():
        return
    assets_dst = project / "assets" / template
    assets_dst.mkdir(parents=True, exist_ok=True)
    n = 0
    for f in assets_src.rglob("*"):
        if not f.is_file():
            continue
        rel = f.relative_to(assets_src)
        dst = assets_dst / rel
        if dst.is_file() and dst.stat().st_size > 0:
            continue
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, dst)
            n += 1
        except OSError as exc:
            print(f"WARN: could not stage asset {rel}: {exc}", file=sys.stderr)
    if template == "cmit":
        bg = SKILL_ROOT / "assets" / "cmit" / "slide_background.png"
        if bg.is_file():
            dst = project / "assets" / "cmit" / "slide_background.png"
            if not dst.is_file():
                try:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(bg, dst)
                    n += 1
                except OSError as exc:
                    print(f"WARN: could not stage cmit bg: {exc}", file=sys.stderr)
    if n:
        print(f"OK: staged {n} missing template asset(s) → {assets_dst}")


def warn_strip_missing_svg_images(project: Path) -> int:
    """Drop ``<image href>`` that resolve to missing files so convert can finish (F-49).

    Delivery copies often omit ``images/`` while SVG still references mounts.
    Prefer WARN + strip over Fatal abort of the whole deck.

    Self-healing: when convert previously stripped a slide, a pre-strip copy lives
    under ``project/_svg_unstripped_backup/``. On the next convert we restore
    **only if** the live SVG still carries our strip markers (so re-adding
    ``images/`` remounts). If scaffold/Agent rewrote the SVG (no strip markers),
    the stale backup is discarded — never clobber a newer render.
    """
    import re

    svg_dir = project / "svg_output"
    if not svg_dir.is_dir():
        return 0
    backup_dir = project / "_svg_unstripped_backup"
    strip_mark = "<!-- missing image stripped:"
    # Restore originals only when live SVG is still the stripped convert output.
    if backup_dir.is_dir():
        for bk in list(backup_dir.glob("*.svg")):
            dst = svg_dir / bk.name
            if not dst.is_file():
                continue
            try:
                cur = dst.read_text(encoding="utf-8")
            except OSError:
                continue
            if strip_mark in cur:
                try:
                    dst.write_text(bk.read_text(encoding="utf-8"), encoding="utf-8")
                except OSError as exc:
                    print(f"WARN: could not restore {bk.name}: {exc}", file=sys.stderr)
            else:
                # Re-scaffolded / replaced — drop stale backup so it cannot win later
                try:
                    bk.unlink()
                except OSError:
                    pass
    pat = re.compile(
        r"""<image\b[^>]*?(?:href|xlink:href)=["']([^"']+)["'][^>]*?(?:/>|>\s*</image>)""",
        re.I | re.S,
    )
    n = 0
    for svg in sorted(svg_dir.glob("*.svg")):
        text = svg.read_text(encoding="utf-8")
        changed = False

        def _repl(m: re.Match[str]) -> str:
            nonlocal changed, n
            href = m.group(1)
            if href.startswith(("data:", "http://", "https://")):
                return m.group(0)
            target = (svg.parent / href).resolve()
            if target.is_file():
                return m.group(0)
            # F-94: same-stem different-extension heal — images/ dirs mix
            # .png/.jpg and agents guess extensions; rewrite the href to the
            # file that exists instead of stripping the mount.
            healed = _heal_href_extension(svg.parent, href)
            if healed is not None:
                changed = True
                print(
                    f"WARN: {svg.name}: image ext healed {href} → {healed}",
                    file=sys.stderr,
                )
                return m.group(0).replace(href, healed)
            changed = True
            n += 1
            print(
                f"WARN: {svg.name}: missing image {href} — stripped for convert",
                file=sys.stderr,
            )
            return f"<!-- missing image stripped: {href} -->"

        new = pat.sub(_repl, text)
        if changed:
            if not backup_dir.is_dir():
                backup_dir.mkdir()
            bk = backup_dir / svg.name
            # Refresh backup from pre-strip text whenever source is not already stripped
            if strip_mark not in text or not bk.is_file():
                try:
                    bk.write_text(text, encoding="utf-8")
                except OSError as exc:
                    print(f"WARN: could not backup {svg.name}: {exc}", file=sys.stderr)
            svg.write_text(new, encoding="utf-8")
    return n


def convert(
    project: Path,
    output: Path | None = None,
    *,
    skip_quality: bool | None = None,
    template: str | None = None,
) -> int:
    """SVG→PPTX 出片已退役。成稿只用 ``assemble_html_deck.py``。

    保留函数名与签名，避免旧脚本/文档直调崩溃；一律返回 2。
    ``project`` / ``output`` / ``skip_quality`` / ``template`` 故意未使用。
    """
    del project, output, skip_quality, template
    print(
        "ERROR: convert / svg_to_pptx 已退役。"
        "成稿请用 scripts/assemble_html_deck.py "
        "--project <dir> --template <id> --mode quality|fast",
        file=sys.stderr,
    )
    return 2


def verify_pptx_slide_content(
    pptx_path: Path,
    *,
    min_slide_bytes: int = 1200,
    min_text_runs: int = 3,
    extra_chrome: int = 0,
) -> int:
    """Return 0 if PPTX slides look contentful; else non-zero (F-50).

    Catches the 0810-1 failure mode: convert exits 0 but slides 2..N are ~456B blanks.
    Cover/ending may be thin (title-only) — allow up to 2 thin chrome slides.
    0923 G批：章隔页（*a_chapter.svg）同为合法 title-only chrome——convert 传
    ``extra_chrome``=章页数扩容（ses 09-55-47：cover+4 章+ending=6 thin 被误拦，
    出片 done 回执却 rc=1，锚点停在步骤4）；内容页 thin 依旧全拦。
    """
    import re
    import zipfile

    # Escape hatch for legitimately sparse decks (e.g. several title-only
    # section-divider image pages): mirror AIPPT_SKIP_CONVERT_QUALITY. Default
    # ON; only set when the deck is intentionally visual and the >2-thin rule
    # would mis-fire (0811 §9 O1).
    if os.getenv("AIPPT_SKIP_PPTX_GATE", "").strip() in {"1", "true", "yes"}:
        print("NOTE: skipped PPTX content gate (AIPPT_SKIP_PPTX_GATE)")
        return 0

    if not pptx_path.is_file():
        print(f"ERROR: convert output missing: {pptx_path}", file=sys.stderr)
        return 1
    try:
        with zipfile.ZipFile(pptx_path, "r") as zf:
            slides = sorted(
                n for n in zf.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)
            )
            if not slides:
                print(f"ERROR: PPTX has no slides: {pptx_path}", file=sys.stderr)
                return 1
            thin: list[str] = []
            for name in slides:
                raw = zf.read(name)
                # Count actual text-run elements only. The old ``count(b"<a:t")``
                # also matched ``<a:tbl>``/``<a:tc>``/``<a:tr>``/``<a:tblPr>``,
                # inflating the count on table-bearing slides → a table-only
                # shell could look text-rich and slip the gate (0811 §9 O2).
                texts = raw.count(b"<a:t>") + raw.count(b"<a:t/>") + raw.count(b"<a:t ")
                # OR, not AND: a shell with a few trivial ``<a:t>`` fragments
                # (e.g. title + 2× ``[缺]``) has ``texts >= 3`` but is still
                # byte-thin; requiring both conditions let such shells ship (0811
                # M1). Either signal alone is enough to flag a slide as thin.
                if len(raw) < min_slide_bytes or texts < min_text_runs:
                    thin.append(f"{name} ({len(raw)}b, a:t={texts})")
            # Allow cover + ending (+ chapter dividers via extra_chrome) to be
            # thin; content slides must not be.
            if len(thin) > 2 + max(0, extra_chrome) or (
                len(slides) >= 3 and len(thin) >= len(slides) - 1
            ):
                print(
                    "ERROR: convert produced empty-shell PPTX — "
                    f"{len(thin)}/{len(slides)} slides look blank:\n  - "
                    + "\n  - ".join(thin[:12]),
                    file=sys.stderr,
                )
                print(
                    "Do NOT call vendor svg_to_pptx CLI as a bypass. "
                    "Re-scaffold / fix assets / re-run convert. See F-50 / F-06.",
                    file=sys.stderr,
                )
                return 1
            if thin:
                print(
                    f"WARN: {len(thin)} thin chrome slide(s) (cover/ending OK): "
                    + "; ".join(thin[:4]),
                    file=sys.stderr,
                )
    except zipfile.BadZipFile as exc:
        print(f"ERROR: convert output is not a valid PPTX: {exc}", file=sys.stderr)
        return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ai-ppt-skill postprocess")
    parser.add_argument("--action", required=True)
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--project", type=Path)
    parser.add_argument("--template", default=None)
    parser.add_argument("--page", type=int, default=1)
    parser.add_argument("--images-dir", type=Path)
    parser.add_argument("--img-desc", type=Path)
    parser.add_argument(
        "--skip-quality",
        action="store_true",
        help="Skip convert-time svg_quality_lite (same as AIPPT_SKIP_CONVERT_QUALITY=1)",
    )
    args = parser.parse_args()
    action = args.action
    project = args.project or args.input or Path(".")
    # Explicit --template wins. Otherwise keep template.txt (boot already wrote it).
    # Only a brand-new project with no file falls back to cmit — never overwrite cmint/beta.
    if args.template:
        args.template = normalize_template_id(args.template)
    else:
        tfile = Path(project) / "template.txt"
        file_t = ""
        if tfile.is_file():
            lines = [ln.strip() for ln in tfile.read_text(encoding="utf-8-sig").splitlines() if ln.strip()]
            file_t = lines[0] if lines else ""
        args.template = normalize_template_id(file_t or "biz")

    # Hard skip-ahead gate (artifact predicates). See scripts/pipeline_state.py.
    try:
        from pipeline_state import assert_action as _pipeline_assert_action

        _pipeline_assert_action(Path(project), action)
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 — never block init on import glitch
        if action != "init_project":
            print(f"WARN: pipeline_state gate skipped: {exc}", file=sys.stderr)

    if action == "init_project":
        init_project(project, args.template)
    elif action == "write_spec_lock":
        write_spec_lock(project, args.template)
        print("OK: spec_lock.md")
    elif action == "normalize_outline":
        normalize_outline(args.input or project / "outline.json")
    elif action == "repair_outline":
        # Force read+repair+sanitize rewrite (alias useful after hand-written JSON)
        path = args.input or project / "outline.json"
        data = read_json(path, repair=True)
        data = _sanitize_json_strings(data)
        from pipeline_state import stamp_outline
        stamp_outline(data, "postprocess")  # provenance + content digest
        write_json(path, data)
        print(f"OK: repaired {path}")
    elif action == "validate_outline":
        return validate_outline(args.input or project / "outline.json")
    elif action == "validate_layout":
        return validate_layout(project, args.template)
    elif action == "validate_grounding":
        return validate_grounding(project)
    elif action == "build_page_briefs":
        build_page_briefs(project, args.template)
    elif action == "render_cover":
        render_cover(project, args.template)
    elif action == "render_end":
        render_end(project, args.template)
    elif action == "render_toc":
        render_toc(project, args.template)
    elif action == "render_chapter":
        render_chapter(project, args.template, args.page)
    elif action == "render_lit_toc":
        render_lit_toc(project, args.template, args.page)
    elif action == "scaffold_page":
        ensure_layout_valid(project, args.template)
        build_page_briefs(project, args.template)
        scaffold_content_svg(project, args.template, args.page)
        render_interstitial_chrome(project, args.template, args.page)
    elif action == "scaffold_all_pages":
        ensure_layout_valid(project, args.template)
        build_page_briefs(project, args.template)
        outline = read_json(project / "outline.json")
        n = len(content_pages(outline))
        _prune_stale_page_artifacts(project, n)
        for i in range(1, n + 1):
            scaffold_content_svg(project, args.template, i)
        # TOC (all) + cmint lit_toc / cmext chapter — do not rely on agent memory
        ensure_deck_chrome(project, args.template)
    elif action == "ensure_img_desc":
        ensure_img_desc(project)
    elif action == "describe_images":
        # Same smart path as ensure_img_desc (outline-referenced + VL cap)
        ensure_img_desc(project)
    elif action == "convert":
        return convert(
            project,
            args.output,
            skip_quality=True if args.skip_quality else None,
            template=args.template,
        )
    elif action == "check_handoff":
        # Delivery completeness — pptx alone is not enough for review/regression
        need_files = ["outline.json", "layout_raw.txt"]
        need_dirs = ["layout", "svg_output"]
        missing = [n for n in need_files if not (project / n).is_file()]
        missing += [n for n in need_dirs if not (project / n).is_dir()]
        if missing:
            print(f"ERROR: missing {missing}", file=sys.stderr)
            return 1
        layouts = [
            ln.strip()
            for ln in (project / "layout_raw.txt").read_text(encoding="utf-8-sig").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
        svg_dir = project / "svg_output"
        content_svgs = sorted(svg_dir.glob("*b_content.svg")) or sorted(svg_dir.glob("*content*.svg"))
        if len(layouts) and len(content_svgs) < len(layouts):
            print(
                f"ERROR: layout_raw has {len(layouts)} pages but svg_output has "
                f"{len(content_svgs)} content SVGs — re-run scaffold_all_pages",
                file=sys.stderr,
            )
            return 1
        # Soft: cover/ending when present in template flows
        print(f"OK: handoff ({len(layouts)} layouts, {len(content_svgs)} content SVGs)")
    else:
        print(f"ERROR: unknown action {action}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
