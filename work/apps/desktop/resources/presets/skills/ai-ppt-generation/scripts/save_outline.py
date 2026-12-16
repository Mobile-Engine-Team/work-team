#!/usr/bin/env python3
"""Save thick outline.json from chunked host Write parts (no invent-your-own .py).

Preferred step2 path: Write outline.json only (outline.md is auto-derived by the
publish chain into .temp/), then:
  python scripts/save_outline.py --project $proj --from $proj/outline.json --replace-ok
outline.part* / --auto-parts 已废止（无 part 机制）。

After a valid outline.json already exists: **do not** use this — use patch_outline.py --page N.
Invalid outline.json: fix or rewrite the file, then --from --replace-ok.
"""

from __future__ import annotations

import argparse
import base64
import datetime as _dt
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from outline_schema import canonicalize_pages_key, get_outline_pages  # noqa: E402
from pipeline_state import (  # noqa: E402
    collect_part_files,
    is_quality_delivery,
    mark_quality_pages_confirmed,
    purge_stale_legacy_progress,
    write_next_step,
)
from postprocess import heal_outline_schema  # noqa: E402
from variant_util import (  # noqa: E402
    default_content_variant,
    is_chrome_page,
    load_allowed_variants,
    normalize_variant,
    rebalance_chapter_spans,
    skeleton_swap_candidates,
    variant_skeleton,
)

_SCRIPTS = Path(__file__).resolve().parent


def _append_stage(project: Path, stage: str, status: str, **fields) -> None:
    """S5/S6 阶段回执：_final_result.json（与 pipeline_tail 同构；同阶段重跑只留最新）。"""
    path = project / "_final_result.json"
    data: dict = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}
    stages = [s for s in data.get("stages", []) if isinstance(s, dict) and s.get("stage") != stage]
    rec = {"stage": stage, "status": status,
           "updated": _dt.datetime.now().isoformat(timespec="seconds")}
    rec.update(fields)
    stages.append(rec)
    data["stages"] = stages
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")

_PAGE_HINT_KEYS = frozenset(
    {"title", "variant", "layout", "page_motif", "motif", "page_type", "sections", "points"}
)
_PAGE_STRONG_KEYS = frozenset(
    {
        "variant",
        "layout",
        "page_motif",
        "motif",
        "page_type",
        "sections",
        "points",
        "images",
        "fallback_images",
        "img",
    }
)


def _auto_part_files(project: Path) -> list[Path]:
    # 契约内 part 白名单 + 契约外点名（SSOT：pipeline_state.collect_part_files）
    return collect_part_files(project)


_PN_RE = re.compile(r"\bP(\d+)(?:\.[A-Za-z]\d+)?\b")


def _page_nums_from_messages(messages: list[str]) -> list[int]:
    """Extract 1-based page nums from gate lines like ``P10: …`` / ``P1.S2: …``."""
    found: list[int] = []
    seen: set[int] = set()
    for msg in messages:
        for m in _PN_RE.finditer(str(msg)):
            n = int(m.group(1))
            if n not in seen:
                seen.add(n)
                found.append(n)
    return found


def _part_page_ranges(parts: list[Path]) -> list[tuple[Path, int, int]]:
    """Map each complete-object part to inclusive 1-based page range (merge order)."""
    ranges: list[tuple[Path, int, int]] = []
    cursor = 1
    for p in parts:
        n = 0
        try:
            obj = json.loads(p.read_text(encoding="utf-8-sig").strip())
            pages = get_outline_pages(obj) if isinstance(obj, dict) else None
            n = len(pages) if isinstance(pages, list) else 0
        except Exception:  # noqa: BLE001 — bad part: skip from range map
            n = 0
        if n <= 0:
            continue
        ranges.append((p, cursor, cursor + n - 1))
        cursor += n
    return ranges


def _parts_covering_pages(parts: list[Path], page_nums: list[int]) -> list[Path]:
    ranges = _part_page_ranges(parts)
    hit: list[Path] = []
    seen: set[Path] = set()
    for pn in page_nums:
        for p, a, b in ranges:
            if a <= pn <= b and p not in seen:
                seen.add(p)
                hit.append(p)
    return hit


def emit_unpublished_fix_act(project: Path, messages: list[str]) -> None:
    """save 未发布时的唯一合法恢复：按 ERROR 改 ``outline.json`` 再 ``--from --replace-ok``。

    **禁止**再指向 ``outline.part*`` / ``--auto-parts``（已废止；指向会让 Agent 死循环）。
    outline.md 由发布链自动派生，模型只写 outline.json。
    """
    page_nums = _page_nums_from_messages(messages)
    print(
        "ACT=草稿未发布：禁止 patch_outline；禁止 Write outline.part*；禁止 --auto-parts；"
        "按上方 ERROR 改 outline.json 点名页字段 → "
        "save_outline --from outline.json --replace-ok。",
        file=sys.stderr,
    )
    if page_nums:
        print(
            "PAGE=" + ",".join(f"P{n}" for n in page_nums),
            file=sys.stderr,
        )
    next_line = (
        "NEXT=按 ERROR 只改 outline.json 点名页（禁 part/--auto-parts）→ "
        f'{sys.executable} {_SCRIPTS / "save_outline.py"} '
        f'--project "{project}" --from "{project / "outline.json"}" --replace-ok'
    )
    print(next_line, file=sys.stderr)
    write_next_step(
        project,
        "步骤2 save 未发布（预检/草稿校验失败）→ 改 outline.json 后 --from --replace-ok",
        next_line,
        todos="Todo2 in_progress",
    )


def _lint_parts(parts: list[Path], *, emit_next: bool = True) -> int:
    """Per-part verdict table in one shot (0920 cmit 单实证：mixed 契约错后模型
    手搓 3 轮 python -c 逐个验 part 花 ~8 分钟；一条命令出全表)。

    emit_next=False → 只打表（供失败分支内联复用，路由仍由分支自己给，
    保持单路由）；emit_next=True → 表 + NEXT= 修复链 + 退出码（--lint-parts）。
    """
    kinds: list[str] = []
    notes: list[str] = []
    for p in parts:
        try:
            raw = p.read_text(encoding="utf-8-sig")
        except OSError as exc:
            kinds.append("read_fail")
            notes.append(str(exc))
            continue
        kind = _classify_part(raw)
        note = f"{len(raw.encode('utf-8'))}B"
        if kind == "object":
            try:
                obj = json.loads(raw.strip())
                note += f" pages={len(get_outline_pages(obj) or [])}"
            except json.JSONDecodeError as exc:
                kind = "invalid"
                note += f" line {exc.lineno} col {exc.colno}: {exc.msg}"
        elif kind in ("fragment", "array"):
            # `_classify_part` 把一切「以 , { [ 开头且整体解析失败」的都叫 fragment；
            # 这里再分一刀：{ / [ 开头说明本意是完整对象，解析失败=语法错（给出行列
            # 号）；逗号开头的才是 legacy 流式切片。
            s = raw.strip()
            if s[:1] in ("{", "["):
                try:
                    json.loads(s)
                except json.JSONDecodeError as exc:
                    kind = "invalid"
                    note += f" line {exc.lineno} col {exc.colno}: {exc.msg}"
            if kind in ("fragment", "array"):
                note += " starts: " + s[:24].replace("\n", " ")
        elif kind == "empty":
            note += " 0 bytes"
        else:  # invalid
            try:
                json.loads(raw.strip())
            except json.JSONDecodeError as exc:
                note += f" line {exc.lineno} col {exc.colno}: {exc.msg}"
        kinds.append(kind)
        notes.append(note)
    n_obj = sum(1 for k in kinds if k == "object")
    n_frag = sum(1 for k in kinds if k in ("fragment", "array"))
    n_bad = sum(1 for k in kinds if k in ("invalid", "empty", "read_fail"))
    mixed = n_obj > 0 and n_frag > 0
    print(f"PART_LINT={len(parts)} objects={n_obj} fragments={n_frag} bad={n_bad}")
    for i, (p, kind, note) in enumerate(zip(parts, kinds, notes)):
        if kind in ("invalid", "empty", "read_fail"):
            mark = "  <-- 须整体重写为完整 JSON 对象"
        elif mixed and kind in ("fragment", "array"):
            mark = "  <-- 须整体重写为完整 JSON 对象（混形态）"
        elif kind in ("fragment", "array"):
            mark = "  （legacy 流式形态：全 set 同形态可用，勿与 object 混写）"
        else:
            mark = ""
        print(f"  {i + 1:02d} {p.name}: {kind} {note}{mark}")
    if not emit_next:
        return n_bad + (1 if mixed else 0)
    if n_bad or mixed:
        why: list[str] = []
        if mixed:
            why.append("object 与流式片段混写——禁止混形态，每个 part 都必须是完整 JSON 对象")
        if n_bad:
            why.append(f"{n_bad} 个 part empty/invalid/read_fail（按表内 line/col 定点）")
        print("ERROR: " + "；".join(why), file=sys.stderr)
        proj = parts[0].parent
        print(
            "ACT=part 机制已废止：忽略/删除 outline.part*；按 ERROR 改 outline.json（md 由 save 派生）。",
            file=sys.stderr,
        )
        print(
            f'NEXT=Write outline.json（禁 --auto-parts）→ {sys.executable} '
            f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
            f'--from "{proj / "outline.json"}" --replace-ok',
            file=sys.stderr,
        )
        return 1
    print(f"OK: {len(parts)} parts 判定通过 — 但 part 机制已废止，请改用 outline.json")
    proj = parts[0].parent
    print(
        f'NEXT=忽略 part；Write outline.json → {sys.executable} '
        f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
        f'--from "{proj / "outline.json"}" --replace-ok'
    )
    return 0


def _concat_text(paths: list[Path]) -> str:
    chunks: list[str] = []
    for i, p in enumerate(paths, 1):
        raw = p.read_text(encoding="utf-8-sig")
        if not raw.strip():
            print(f"ERROR: part {i} empty: {p}", file=sys.stderr)
            raise SystemExit(2)
        for j, ch in enumerate(raw):
            o = ord(ch)
            if o < 32 and ch not in "\t\n\r":
                print(
                    f"ERROR: part {i} ({p.name}) invalid control char at offset {j}",
                    file=sys.stderr,
                )
                raise SystemExit(2)
        chunks.append(raw)
    return "".join(chunks)


def _concat_b64(paths: list[Path]) -> str:
    raw = "".join(p.read_text(encoding="ascii").strip() for p in paths)
    return base64.b64decode(raw).decode("utf-8")


def _outline_json_ok(path: Path) -> bool:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return False
    return isinstance(data, dict) and bool(get_outline_pages(data))


def _classify_part(raw: str) -> str:
    s = raw.strip()
    if not s:
        return "empty"
    try:
        obj = json.loads(s)
    except json.JSONDecodeError:
        if s[0] in ",{[":
            return "fragment"
        return "invalid"
    if isinstance(obj, dict):
        return "object"
    if isinstance(obj, list):
        return "array"
    return "invalid"


def _looks_like_page(obj: dict) -> bool:
    return bool(_PAGE_HINT_KEYS & obj.keys())


def _is_single_page_part(obj: dict) -> bool:
    """Complete JSON part that is one page object (not an outline shell with pages[])."""
    if any(k in obj for k in ("pages", "slides", "chapters")):
        return False
    return bool(_PAGE_STRONG_KEYS & obj.keys())


def _raw_decode_pages(raw: str) -> list[dict] | None:
    """Mechanically extract page dicts from a stream fragment (no field invention).

    On decode failure mid-stream, refuse the whole fragment (no half-success).
    """
    s = raw.strip()
    if not s:
        return None
    pages: list[dict] = []
    dec = json.JSONDecoder()
    i = 0
    n = len(s)
    extracted = False
    while i < n:
        while i < n and s[i] in " \t\n\r,[]{}":
            if s[i] == "{":
                break
            if s[i] == "[":
                i += 1
                continue
            i += 1
        if i >= n:
            break
        try:
            val, end = dec.raw_decode(s, i)
        except json.JSONDecodeError:
            return None
        extracted = True
        i = end
        if isinstance(val, dict):
            if "pages" in val or "slides" in val:
                for key in ("pages", "slides"):
                    lst = val.get(key)
                    if isinstance(lst, list):
                        pages.extend(p for p in lst if isinstance(p, dict))
            elif _looks_like_page(val) or _is_single_page_part(val):
                pages.append(val)
        elif isinstance(val, list):
            pages.extend(p for p in val if isinstance(p, dict))
    if not extracted or not pages:
        return None
    return pages


def _dedupe_chapters(chapters: list) -> list:
    seen: set[str] = set()
    clean: list = []
    for ch in chapters:
        if isinstance(ch, str):
            title = ch
            item: dict = {"title": ch}
        elif isinstance(ch, dict):
            title = str(ch.get("title") or "")
            item = ch
        else:
            continue
        key = title.strip()
        if key and key in seen:
            continue
        if key:
            seen.add(key)
        clean.append(item)
    return clean


def _merge_outline_dicts(
    objs: list[dict],
    *,
    require_pages: bool = True,
) -> dict | None:
    """Merge complete outline objects' pages/chapters (no invention).

    A part that is a single page object ``{variant, sections, …}`` (no ``pages[]``)
    is appended to ``pages[]`` — not merged into deck-level metadata.
    """
    if not objs:
        return None
    merged: dict = {}
    pages: list = []
    chapters: list = []
    for obj in objs:
        if _is_single_page_part(obj):
            pages.append(obj)
            continue
        for k, v in obj.items():
            if k in ("pages", "slides"):
                if isinstance(v, list):
                    pages.extend(x for x in v if isinstance(x, dict))
                continue
            if k == "chapters":
                if isinstance(v, list):
                    chapters.extend(v)
                continue
            if k not in merged or merged[k] in (None, "", [], {}):
                merged[k] = v
    if pages:
        merged["pages"] = pages
    if chapters:
        merged["chapters"] = _dedupe_chapters(chapters)
    if require_pages and not get_outline_pages(merged):
        return None
    return merged


def _try_merge_part_objects(paths: list[Path]) -> dict | None:
    """If every part is a complete JSON object, merge pages/chapters (no invention)."""
    objs: list[dict] = []
    for p in paths:
        raw = p.read_text(encoding="utf-8-sig").strip()
        if not raw:
            return None
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            return None
        if not isinstance(obj, dict):
            return None
        objs.append(obj)
    merged = _merge_outline_dicts(objs, require_pages=True)
    if merged is None:
        return None
    pages = get_outline_pages(merged) or []
    print(f"WARN: merged {len(objs)} complete JSON part objects -> pages={len(pages)}")
    return merged


def _try_heal_mixed_parts(paths: list[Path]) -> dict | None:
    """Heal complete-object + stream-fragment mix (no body invention)."""
    kinds: list[str] = []
    raws: list[str] = []
    for p in paths:
        raw = p.read_text(encoding="utf-8-sig")
        kinds.append(_classify_part(raw))
        raws.append(raw)
    if "empty" in kinds or "invalid" in kinds:
        return None
    has_obj = "object" in kinds
    has_stream = any(k in {"fragment", "array"} for k in kinds)
    if not (has_obj and has_stream):
        return None

    objs: list[dict] = []
    frag_pages: list[dict] = []
    for kind, raw in zip(kinds, raws):
        if kind == "object":
            objs.append(json.loads(raw.strip()))
            continue
        decoded = _raw_decode_pages(raw)
        if decoded is None:
            return None
        frag_pages.extend(decoded)

    # Keep title/chapters from shell objects even when they have no pages yet.
    merged = _merge_outline_dicts(objs, require_pages=False) if objs else {}
    if merged is None:
        merged = {}
    pages = list(get_outline_pages(merged) or [])
    pages.extend(frag_pages)
    if not pages:
        return None
    merged["pages"] = pages
    print(
        f"WARN: healed mixed parts (complete object + stream fragment) "
        f"-> pages={len(pages)}（未改写正文，只拼接 pages[]）"
    )
    return merged


def _print_mixed_contract_error(paths: list[Path], kinds: list[str]) -> None:
    # 全 part 判定表内联（0920 cmit 单实证：模型看到首个混写对后仍手搓 3 轮
    # python -c 逐个确认其余 part——表直接给全，省掉那 ~8 分钟）。
    _lint_parts(paths, emit_next=False)
    for i, (p, kind) in enumerate(zip(paths, kinds)):
        if kind != "object":
            continue
        if i + 1 >= len(paths):
            break
        nxt = kinds[i + 1]
        if nxt not in {"fragment", "array"}:
            continue
        p2 = paths[i + 1]
        print(
            f"ERROR: mixed part format: {p.name} 是完整 JSON 对象，"
            f"{p2.name} 是流式片段（以 `, {{` 等开头）。",
            file=sys.stderr,
        )
        print(
            "CONTRACT: 每个 outline.partNN.json.txt 必须是完整 JSON 对象 "
            '{"title":..., "chapters":[...], "pages":[...]}。',
            file=sys.stderr,
        )
        print(
            "禁止 part01 用 ] } 闭合后再在 part02 用逗号续写。",
            file=sys.stderr,
        )
        proj = p.parent
        print(
            "ACT=part 机制已废止：忽略 outline.part*；改写一份 outline.json。",
            file=sys.stderr,
        )
        print(
            f'NEXT=Write outline.json（禁 --auto-parts）→ {sys.executable} '
            f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
            f'--from "{proj / "outline.json"}" --replace-ok',
            file=sys.stderr,
        )
        return
    proj = paths[0].parent
    print(
        "ERROR: outline parts could not be merged — part 机制已废止。",
        file=sys.stderr,
    )
    print(
        f'NEXT=Write 一份 outline.json → {sys.executable} '
        f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
        f'--from "{proj / "outline.json"}" --replace-ok',
        file=sys.stderr,
    )


def _locate_json_error(paths: list[Path], exc: json.JSONDecodeError) -> None:
    """Map JSONDecodeError to owning part; never suggest write_utf8 --stdin."""
    kinds = [_classify_part(p.read_text(encoding="utf-8-sig")) for p in paths]
    if "object" in kinds and any(k in {"fragment", "array"} for k in kinds):
        _print_mixed_contract_error(paths, kinds)
        return

    pos = getattr(exc, "pos", None)
    if pos is None:
        print(f"ERROR: outline JSON invalid: {exc}", file=sys.stderr)
        return
    cursor = 0
    for i, p in enumerate(paths, 1):
        raw = p.read_text(encoding="utf-8-sig")
        end = cursor + len(raw)
        if pos < end or i == len(paths):
            local = max(0, pos - cursor)
            line = raw.count("\n", 0, local) + 1
            col = local - (raw.rfind("\n", 0, local) + 1)
            print(
                f"ERROR: outline JSON invalid in {p.name} "
                f"(part {i}, local offset {local}, line {line} col {col}): {exc.msg}",
                file=sys.stderr,
            )
            proj = p.parent
            print(
                f"ACT=忽略 {p.name}（part 已废止）；按 ERROR 改 outline.json。",
                file=sys.stderr,
            )
            print(
                f'NEXT=Write outline.json（禁 --auto-parts）→ {sys.executable} '
                f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
                f'--from "{proj / "outline.json"}" --replace-ok',
                file=sys.stderr,
            )
            return
        cursor = end
    print(f"ERROR: outline JSON invalid: {exc}", file=sys.stderr)


def _parse_parts(paths: list[Path]) -> dict:
    kinds = [_classify_part(p.read_text(encoding="utf-8-sig")) for p in paths]
    if any(k == "empty" for k in kinds):
        for i, (p, k) in enumerate(zip(paths, kinds), 1):
            if k == "empty":
                print(f"ERROR: part {i} empty: {p}", file=sys.stderr)
                raise SystemExit(2)
    if any(k == "invalid" for k in kinds):
        for i, (p, k) in enumerate(zip(paths, kinds), 1):
            if k == "invalid":
                print(
                    f"ERROR: part {i} ({p.name}) is not valid JSON "
                    f"(neither complete object nor stream fragment).",
                    file=sys.stderr,
                )
        # 全 part 判定表内联（省掉模型手搓 python -c 逐个验 part 的 8 分钟）。
        _lint_parts(paths, emit_next=False)
        proj = paths[0].parent
        print(
            "ACT=part 机制已废止：忽略坏 part；改写一份 outline.json。",
            file=sys.stderr,
        )
        print(
            f'NEXT=Write outline.json（禁 --auto-parts）→ {sys.executable} '
            f'{_SCRIPTS / "save_outline.py"} --project "{proj}" '
            f'--from "{proj / "outline.json"}" --replace-ok',
            file=sys.stderr,
        )
        raise SystemExit(2)

    # 1) All complete objects → merge-first
    if kinds and all(k == "object" for k in kinds):
        merged = _try_merge_part_objects(paths)
        if merged is not None:
            return merged

    # 2) Mixed object + stream fragment/array → heal
    if "object" in kinds and any(k in {"fragment", "array"} for k in kinds):
        healed = _try_heal_mixed_parts(paths)
        if healed is not None:
            return healed
        _print_mixed_contract_error(paths, kinds)
        raise SystemExit(2)

    # 3) Legacy full-document stream fragments → concat
    text = _concat_text(paths)
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        merged = _try_merge_part_objects(paths)
        if merged is not None:
            return merged
        healed = _try_heal_mixed_parts(paths)
        if healed is not None:
            return healed
        _locate_json_error(paths, exc)
        raise SystemExit(2) from exc
    if not isinstance(data, dict):
        print("ERROR: outline root must be object", file=sys.stderr)
        raise SystemExit(2)
    return data


def _content_pages_numbered(pages: list) -> list[tuple[int, dict]]:
    return [
        (i, page)
        for i, page in enumerate(pages, 1)
        if isinstance(page, dict) and not is_chrome_page(page)
    ]


def _page_section_count(page: dict) -> int:
    secs = page.get("sections")
    if not isinstance(secs, list):
        return 0
    return sum(1 for s in secs if isinstance(s, dict))


def _page_has_table(page: dict) -> bool:
    rows = page.get("table_data") or page.get("table_rows")
    return isinstance(rows, list) and len(rows) > 0


def _page_has_image(page: dict) -> bool:
    imgs = page.get("images")
    if isinstance(imgs, list) and any(str(x or "").strip() for x in imgs):
        return True
    return any(
        isinstance(sec, dict) and str(sec.get("img") or "").strip()
        for sec in (page.get("sections") or [])
    )


def _variant_slots() -> dict[str, int]:
    """变体 → 可选栏位。唯一权威在 `postprocess._VARIANT_SLOTS`，这里只读。"""
    try:
        from postprocess import _VARIANT_SLOTS

        return dict(_VARIANT_SLOTS)
    except Exception:  # noqa: BLE001 — 缺件时不按槽数过滤（比硬猜强）
        return {}


# 换版可行性：没真表推过去会被判空表、没挂图推过去会留空图槽——都不算可行替代。
_DATA_VARIANT_PREFIXES = ("表格页", "图表页")
_IMAGE_NEEDED_VARIANTS = frozenset(
    {
        "二栏页-左文右图",
        "三栏页-主图配图",
        "三栏页-配图",
        "二栏页-配图",
        "四栏页-左图右文",
    }
)


def _swap_need_more(page: dict, variant: str, allowed: set[str], slots: dict[str, int]) -> bool | None:
    """这一页能不能换成 ``variant``：None=不行，False=直接能换，True=要补栏位。

    只排除会让成片坏掉的：栏位少于现有栏目（会静默裁内容）、真表/图表缺表数据、
    图文类缺挂图。栏位多于现有栏目只标记「补栏」——多出来的槽位留空比继续同版
    更可接受，补不补由写页时定。
    """
    if variant not in allowed:
        return None
    need = slots.get(variant)
    have = _page_section_count(page)
    if need and have and need < have:
        return None
    if variant.startswith(_DATA_VARIANT_PREFIXES) and not _page_has_table(page):
        return None
    if variant in _IMAGE_NEEDED_VARIANTS and not _page_has_image(page):
        return None
    return bool(need and have and need > have)


def _layout_variety_warn(content: list[tuple[int, dict]]) -> list[str]:
    """C：整本版式数下限，仅提示（参考 7–8 页 ≥6 种、10 页以上 ≥8 种）。"""
    skeletons = [
        variant_skeleton(str(page.get("variant") or page.get("layout") or ""))
        for _, page in content
    ]
    skeletons = [sk for sk in skeletons if sk]
    n = len(skeletons)
    if n < 6:
        return []
    need = 6 if n <= 9 else 8
    distinct = len(set(skeletons))
    if distinct >= need:
        return []
    return [
        f"整本 {n} 个内容页只用了 {distinct} 种版式 — 参考 {need} 种以上；"
        f"建议合并相近页或换 1–2 页版式（不拦）"
    ]


def _adjacent_layout_findings(
    pages: list, allowed: set[str], *, fast: bool
) -> tuple[list[str], list[str]]:
    """相邻内容页同骨架 → Hard（只在确有可行替代时拦）；整本版式数下限 → WARN。

    意图：把「版式单调」的发现点从组装（要重写整页 HTML、最多 3 轮）提前到大纲
    （改一个字段、重跑秒级）。同骨架按渲染器函数算，换变体名不算换版式。
    快速档的版式由 `page_motif` 决定，相邻同版在 `fast_outline_gate` 里按 motif 拦；
    这里只保留整本计数提示。
    """
    errs: list[str] = []
    warns: list[str] = []
    content = _content_pages_numbered(pages)
    warns.extend(_layout_variety_warn(content))
    if fast:
        return errs, warns
    slots = _variant_slots()
    prev_sk = ""
    for pos, (idx, page) in enumerate(content):
        variant = str(page.get("variant") or page.get("layout") or "").strip()
        sk = variant_skeleton(variant)
        if not sk:
            prev_sk = ""
            continue
        if sk == prev_sk:
            nxt_sk = ""
            if pos + 1 < len(content):
                nxt_variant = str(
                    content[pos + 1][1].get("variant") or content[pos + 1][1].get("layout") or ""
                ).strip()
                nxt_sk = variant_skeleton(nxt_variant)
            scored: list[tuple[str, bool]] = []
            for cand in skeleton_swap_candidates(variant):
                if variant_skeleton(cand) == nxt_sk:
                    continue
                need_more = _swap_need_more(page, cand, allowed, slots)
                if need_more is None:
                    continue
                scored.append((cand, need_more))
            scored.sort(key=lambda item: item[1])
            if scored:
                names = [
                    f"{cand}（补栏）" if need_more else cand for cand, need_more in scored[:4]
                ]
                tail = (
                    "（「补栏」= 该版式槽位更多，先补栏目再换；只改这一页）"
                    if any(need_more for _, need_more in scored[:4])
                    else "（只改这一页，不用整本重写）"
                )
                errs.append(
                    f"P{idx} 与上一张内容页同骨架（{sk} / {variant}）— 相邻同版是同款卡墙；"
                    f"把本页 variant 改成 {'、'.join(names)} 后重跑 save_outline{tail}"
                )
            else:
                warns.append(
                    f"P{idx} 与上一张内容页同骨架（{sk} / {variant}）— 同族没有槽数/素材兼容的"
                    f"替代版式，建议合并这两页或重分栏（不拦）"
                )
        prev_sk = sk
    return errs, warns


def _precheck_outline(data: dict, *, fast: bool | None = None) -> list[str]:
    """Normalize chrome/chapters/variants; hoist hollow points; return hard errors.

    ``fast`` 决定相邻同版式的拦法：快速档看 `page_motif`（在 fast_outline_gate 拦），
    质量档看渲染骨架（本函数拦）。不传时按 `style_recipe` 推断。
    """
    _is_fast = bool(str(data.get("style_recipe") or "").strip()) if fast is None else fast
    errs: list[str] = []
    # 快速档 style_recipe 发布期硬门（与 assemble 同口径）：在「大纲发布」这一步
    # 就拦，不让非法值拖到 assemble 才炸。只拦 fast：质量档大纲允许带 style_recipe
    # 文本作配色备注，碰 quality 是回归。
    if _is_fast:
        _recipe = str(data.get("style_recipe") or "").strip()
        if not _recipe:
            errs.append(
                "快速档 outline.style_recipe 缺失 — 须写 Sharp|Soft|Rounded|Pill 之一"
            )
        elif _recipe not in {"Sharp", "Soft", "Rounded", "Pill"}:
            try:
                from user_constraints import TEMPLATE_IDS
            except ImportError:  # noqa: BLE001 — 单测直接加载本模块时兜底
                TEMPLATE_IDS = frozenset({"biz", "report", "tech"})
            _hint = (
                "——这是模板 id，不是风格配方"
                if _recipe.lower() in TEMPLATE_IDS
                else "——非法值"
            )
            errs.append(
                f"快速档 outline.style_recipe 必须是 Sharp|Soft|Rounded|Pill 之一"
                f"（当前值：{_recipe!r}{_hint}；改字段后重跑 save_outline）"
            )
    for note in heal_outline_schema(data):
        print(f"WARN: {note}")
    pages = get_outline_pages(data)
    if not isinstance(pages, list) or not pages:
        errs.append("pages[] missing/empty")
        return errs
    data["pages"] = pages

    # 0921 表格字段别名归一（postprocess.normalize_page_table）：弱模型写
    # table.{headers,rows} 的字段错位在门之前机械搬运，省整页批修波
    try:
        from postprocess import normalize_page_table

        n_norm = sum(normalize_page_table(p) for p in pages if isinstance(p, dict))
        if n_norm:
            print(f"OK: table-field alias normalized={n_norm}（table/heading/lead 原样照抄）")
    except Exception as exc:  # noqa: BLE001 — 缺件时归一缺席，门照常拦
        print(f"WARN: table-field normalize unavailable: {exc}", file=sys.stderr)

    for note in rebalance_chapter_spans(data, max_per=4):
        print(f"WARN: {note}")

    allowed = load_allowed_variants()
    chapters = data.get("chapters") or []
    n_ch = len(chapters) if isinstance(chapters, list) else 0
    content_n = sum(1 for p in pages if isinstance(p, dict) and not is_chrome_page(p))
    if content_n >= 4 and n_ch < 2:
        errs.append("content pages>=4 need chapters[{title}] (>=2)")

    if isinstance(chapters, list) and chapters and content_n >= 4:
        counts: dict[int, int] = {}
        for p in pages:
            if not isinstance(p, dict) or is_chrome_page(p):
                continue
            ch = p.get("chapter")
            if isinstance(ch, int):
                counts[ch] = counts.get(ch, 0) + 1
        for ch, n in counts.items():
            if n > 4:
                errs.append(f"chapter {ch} covers {n} pages — must be 2-4 per chapter")

    for i, page in enumerate(pages):
        if isinstance(page, dict):
            no_default = bool(page.pop("_no_default_variant", None))
        else:
            no_default = False
        if not isinstance(page, dict) or is_chrome_page(page):
            continue
        raw = (
            page.get("variant")
            or page.get("layout")
            or page.get("page_motif")
            or page.get("motif")
        )
        canon, err = normalize_variant(str(raw) if raw is not None else None, allowed)
        if err in {"missing variant", "empty variant"}:
            if no_default:
                print(
                    f"WARN: P{i+1} kept summary body without content variant — "
                    "validate will ERROR; not auto-picking a layout"
                )
                continue
            fallback = default_content_variant(allowed)
            page["variant"] = fallback
            print(f"WARN: autofix P{i+1} missing variant -> {fallback!r}")
            continue
        if err:
            errs.append(f"P{i+1}: {err}")
        elif canon:
            page["variant"] = canon

    # 版式单调门（B/C）：相邻内容页同骨架 → Hard（有可行替代时，改一个字段即过）；
    # 整本版式数低于参考下限 → WARN。判定点在大纲，不等到组装重写整页 HTML。
    _layout_errs, _layout_warns = _adjacent_layout_findings(pages, allowed, fast=_is_fast)
    errs.extend(_layout_errs)
    for _w in _layout_warns:
        print(f"WARN: {_w}")
    return errs


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--text-files", nargs="+", type=Path)
    src.add_argument(
        "--auto-parts",
        action="store_true",
        help="Merge/heal all outline.part*.json.txt under --project (natural part order)",
    )
    src.add_argument("--b64-files", nargs="+", type=Path)
    src.add_argument("--b64-file", type=Path)
    src.add_argument("--from", dest="src_file", type=Path)
    src.add_argument(
        "--lint-parts",
        action="store_true",
        help="One-shot per-part verdict table (object/fragment/invalid + JSON line/col); no save",
    )
    ap.add_argument(
        "--replace-ok",
        action="store_true",
        help="Allow overwrite when outline.json already exists (default: refuse valid outline)",
    )
    ap.add_argument(
        "--unlock-outline-rewrite",
        action="store_true",
        help="质量写页已开写后仍允许整本 --replace-ok（默认拒绝倒退回大纲）",
    )
    ap.add_argument(
        "--append-pages",
        action="store_true",
        help="Append parts' pages[] onto the EXISTING outline.json (old pages untouched, no delete)",
    )
    ap.add_argument(
        "--no-fix-hangs",
        action="store_true",
        help="Skip auto pipeline_tail --fix-hangs after save (default: run)",
    )
    ap.add_argument(
        "--no-render",
        action="store_true",
        help="Validate and save only; never call rendering or image repair",
    )
    args = ap.parse_args()

    # 无 part 机制：拒绝 --auto-parts / --lint-parts / --append-pages
    if args.auto_parts or args.lint_parts or args.append_pages:
        print(
            "ERROR: outline.part* / --auto-parts / --append-pages 已废止。\n"
            "ACT=忽略/删除 outline.part*；按 ERROR 改 outline.json（outline.md 由 save 自动派生）。\n"
            f'NEXT={sys.executable} {_SCRIPTS / "save_outline.py"} '
            f'--project "{args.project.resolve()}" '
            f'--from "{args.project.resolve() / "outline.json"}" --replace-ok\n'
            "改页用 patch_outline.py；禁止再写 outline.partNN.json.txt。",
            file=sys.stderr,
        )
        write_next_step(
            args.project.resolve(),
            "步骤2：--auto-parts 已废止 → 改 outline.json 后 --from --replace-ok",
            (
                f'NEXT={sys.executable} {_SCRIPTS / "save_outline.py"} '
                f'--project "{args.project.resolve()}" '
                f'--from "{args.project.resolve() / "outline.json"}" --replace-ok'
            ),
            todos="Todo2 in_progress",
        )
        return 2

    project = args.project.resolve()
    project.mkdir(parents=True, exist_ok=True)
    dest = project / "outline.json"
    # 质量写页期：已确认开写且已有 HTML 时，禁止无解锁的 --replace-ok 倒退改大纲
    if (
        args.replace_ok
        and not args.unlock_outline_rewrite
        and is_quality_delivery(project)
    ):
        confirmed = project / "_quality_pages_confirmed.txt"
        html_dir = project / "html_output"
        has_html = False
        try:
            has_html = html_dir.is_dir() and any(html_dir.glob("c*.html"))
        except OSError:
            has_html = False
        if confirmed.is_file() and has_html:
            print(
                "ERROR: 质量写页已开写，禁止 save_outline --replace-ok 倒退改大纲。",
                file=sys.stderr,
            )
            print(
                "ACT=缺页继续写 HTML/--check-only；计划页写齐 → "
                f'{sys.executable} {_SCRIPTS / "pipeline_run.py"} --project "{project}" '
                "会给出 assemble；确需整本改大纲才加 --unlock-outline-rewrite。",
                file=sys.stderr,
            )
            next_line = (
                f'NEXT={sys.executable} {_SCRIPTS / "pipeline_run.py"} '
                f'--project "{project}"'
            )
            print(next_line, file=sys.stderr)
            write_next_step(
                project,
                "质量写页期 · 拒 save_outline 倒退 → pipeline_run",
                next_line,
                todos="Todo4/5 in_progress（禁倒退大纲）",
            )
            return 2
    if dest.is_file() and dest.stat().st_size > 0 and not args.replace_ok:
        if _outline_json_ok(dest):
            print(
                "ERROR: outline.json already exists — refuse whole-outline save_outline. "
                "Use patch_outline.py --page N; remount via pipeline_tail.py --fix-hangs. "
                "Pass --replace-ok only for intentional full replace.",
                file=sys.stderr,
            )
            return 2
        print(
            "WARN: outline.json exists but is not valid JSON — rewrite outline.json then "
            "--from --replace-ok (part 机制已废止).",
            file=sys.stderr,
        )

    if args.auto_parts:
        parts = _auto_part_files(project)
        if not parts:
            print(
                "ERROR: no outline.part*.json.txt under project — "
                "Write parts first, then --auto-parts.",
                file=sys.stderr,
            )
            return 2
        if args.append_pages:
            # 0919: parts older than outline.json were already ingested by an
            # earlier save — re-appending them duplicates every old page. Only
            # parts Written AFTER the last save carry NEW pages.
            if not dest.is_file() or dest.stat().st_size == 0:
                print(
                    "ERROR: --append-pages 需要已有合法 outline.json；首次落盘用普通 --auto-parts。",
                    file=sys.stderr,
                )
                return 2
            outline_mtime = dest.stat().st_mtime
            fresh = [p for p in parts if p.stat().st_mtime > outline_mtime]
            stale = [p for p in parts if p not in fresh]
            if stale:
                print(
                    f"WARN: append 模式忽略 {len(stale)} 个已被吸收的旧 part: "
                    + ",".join(p.name for p in stale)
                )
            if not fresh:
                print(
                    "ERROR: --append-pages 没有新 part（全部 part 不晚于 outline.json）。"
                    "这些页若已在 outline.json 里则无需重跑；仍要新增页 → "
                    "Write 新的 outline.partNN.json.txt 后再跑本命令。",
                    file=sys.stderr,
                )
                return 2
            parts = fresh
        print("PARTS=" + ",".join(p.name for p in parts))
        data = _parse_parts(parts)
    elif args.text_files is not None:
        data = _parse_parts([p.resolve() for p in args.text_files])
    elif args.b64_files is not None:
        text = _concat_b64([p.resolve() for p in args.b64_files])
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            print(f"ERROR: outline JSON invalid: {exc}", file=sys.stderr)
            return 2
    elif args.b64_file is not None:
        text = _concat_b64([args.b64_file.resolve()])
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            print(f"ERROR: outline JSON invalid: {exc}", file=sys.stderr)
            return 2
    else:
        text = args.src_file.resolve().read_text(encoding="utf-8-sig")
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            print(f"ERROR: outline JSON invalid: {exc}", file=sys.stderr)
            return 2

    if not isinstance(data, dict):
        print("ERROR: outline root must be object", file=sys.stderr)
        return 2

    # 0919 append mode: big fidelity gaps need NEW pages, but the old route
    # (rewrite ALL pages into parts + --replace-ok) made models delete
    # outline.json mid-rewrite — the resume gate then flips the todo back to
    # step 2 and 8 minutes go to re-emitting already-good pages. Append-only:
    # parts carry just the new pages; existing pages are never touched.
    if args.append_pages:
        if not dest.is_file() or dest.stat().st_size == 0:
            print(
                "ERROR: --append-pages 需要已有合法 outline.json；首次落盘用普通 --auto-parts。",
                file=sys.stderr,
            )
            return 2
        try:
            existing = json.loads(dest.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError) as exc:
            print(
                f"ERROR: 现有 outline.json 不可读（{exc}）——坏了先 repair_outline，"
                "修不好才 patch_outline --replace-file，禁止 append 到坏文件上。",
                file=sys.stderr,
            )
            return 2
        if not isinstance(existing, dict):
            print("ERROR: 现有 outline.json 根不是对象 — 见上一条。", file=sys.stderr)
            return 2
        canonicalize_pages_key(existing)
        ex_pages = get_outline_pages(existing)
        new_pages = get_outline_pages(data)
        if not isinstance(new_pages, list) or not new_pages:
            print("ERROR: append 的 part 里没有 pages[] —— 只写新增页即可。", file=sys.stderr)
            return 2
        if not isinstance(ex_pages, list) or not ex_pages:
            print("ERROR: 现有 outline.json pages[] 为空 — 不能 append。", file=sys.stderr)
            return 2
        ex_chapters = existing.get("chapters")
        if not isinstance(ex_chapters, list):
            ex_chapters = []
        seen_titles = {c.get("title") for c in ex_chapters if isinstance(c, dict)}
        for c in data.get("chapters") or []:
            if isinstance(c, dict) and c.get("title") and c.get("title") not in seen_titles:
                ex_chapters.append(c)
                seen_titles.add(c.get("title"))
        existing["pages"] = ex_pages + new_pages
        existing["chapters"] = ex_chapters
        data = existing
        print(
            f"OK: append +{len(new_pages)} 页 onto 既有 {len(ex_pages)} 页"
            "（旧页未动；新增页 chapter 号请接续既有章号，precheck 会再校验）"
        )

    # 快速档判定须在 precheck 前：英文 page_motif 先桥成中文 variant，否则被当非法变体。
    try:
        from fast_outline_gate import (
            bridge_fast_motifs_for_precheck,
            normalize_outline_motifs,
        )
        from user_constraints import load_user_constraints, resolve_mode

        _uc = load_user_constraints(project)
        fast_mode = resolve_mode(_uc, data) == "fast"
    except Exception:  # noqa: BLE001
        try:
            from user_constraints import is_outline_fast as _is_fast_outline

            fast_mode = _is_fast_outline(project, data)
        except Exception:  # noqa: BLE001
            # 判定不了档位时按质量档（门更严）走，绝不当快速档放行
            fast_mode = False
        bridge_fast_motifs_for_precheck = None  # type: ignore[assignment]
        normalize_outline_motifs = None  # type: ignore[assignment]

    if fast_mode and normalize_outline_motifs is not None:
        for note in normalize_outline_motifs(data):
            print(f"WARN: fast-motif-normalize {note}", file=sys.stderr)
        if bridge_fast_motifs_for_precheck is not None:
            for note in bridge_fast_motifs_for_precheck(data):
                print(f"OK: {note}", file=sys.stderr)

    errs = _precheck_outline(data, fast=fast_mode)
    if errs:
        print("ERROR: outline precheck failed:", file=sys.stderr)
        for e in errs:
            print(" ", e, file=sys.stderr)
        emit_unpublished_fix_act(project, errs)
        return 2

    canonicalize_pages_key(data)
    pages = get_outline_pages(data)
    data["pages"] = pages
    chapters = data.get("chapters") or []

    # 源句照抄/密度一律写作指引：脚本不机械补点、不改写模型要点。
    # tip outline_revision：草稿校验通过后才原子写入 outline.json（失败不落脏稿）。
    # stamp_outline / sync_layout_raw 由 publish_legacy_outline → validate_draft 统一完成。
    from outline_revision import OutlineError, publish_legacy_outline

    try:
        data = publish_legacy_outline(project, dest, data)
    except OutlineError as exc:
        print(f"ERROR: {exc.code}: {exc}", file=sys.stderr)
        print(
            "HINT: 大纲未写入；可在 .outline-revisions/drafts 查看校验草稿",
            file=sys.stderr,
        )
        if exc.code != "runtime_not_ready":
            # 草稿校验失败同样未发布 outline.json——与 precheck 同路由，禁 patch/整本重写
            emit_unpublished_fix_act(project, str(exc).splitlines() or [str(exc)])
        return 2 if exc.code == "runtime_not_ready" else 1
    pages = get_outline_pages(data)
    chapters = data.get("chapters") if isinstance(data.get("chapters"), list) else []
    print(
        f"OK: wrote {dest} pages={len(pages) if isinstance(pages, list) else '?'} "
        f"chapters={len(chapters) if isinstance(chapters, list) else 0} "
        f"bytes={dest.stat().st_size}"
    )

    # tip --no-render：publish 已完成草稿校验+落盘，跳过后续预检路由与 pipeline_tail。
    # 仍须写 _next_step，否则上次「未发布」锚点会让 Agent 空转重 save。
    if args.no_render:
        _n = len(pages) if isinstance(pages, list) else 0
        _append_stage(project, "outline", "ok", pages=_n)
        quality_nr = is_quality_delivery(project) or not fast_mode
        if quality_nr:
            next_line = mark_quality_pages_confirmed(project, page="1")
            if not next_line.startswith("NEXT="):
                next_line = f"NEXT={next_line}"
            stage_nr = "步骤2 完成（--no-render）→ 质量：默认配置已写入，开写"
        else:
            next_line = (
                "NEXT=TodoWrite：Todo2 completed、Todo3 in_progress、Todo4 pending → "
                "可空/弱匹配 .temp/image-plan（不强制对题）→ 立刻 "
                f'{sys.executable} {_SCRIPTS / "assemble_html_deck.py"} '
                f'--project "{project}" --mode fast '
                "（assemble 会 fail-open 挂剩余材料图并登记 deliverables）→ "
                "Todo4/5/6 completed 并回报 OK 绝对路径；"
                "禁 read-image/宿主读像素；禁 ensure_img_desc 失败后 Read img_desc/纠结；"
                "禁为挂图反复 patch/save；禁 pipeline_tail/validate；禁再规划整本"
            )
            stage_nr = "步骤2 完成（--no-render）→ 快速：弱匹配/跳过读图 → 立刻 assemble"
        print("OK: --no-render — skipped post-save gates / pipeline_tail / image repair")
        print(next_line)
        write_next_step(
            project,
            stage_nr,
            next_line,
            todos="Todo2→completed；Todo3→in_progress",
        )
        return 0

    # 表格结构（缺真表数据）与挂图槽失配仍在此检：前者是事实完整性 Hard，
    # 后者防成片空图槽。覆盖率/选句/密度已全部转为写作指引（不设脚本门）。
    slot_errs: list[str] = []
    table_errs: list[str] = []

    if fast_mode:
        # 快速档：导出契约已在 validate_draft 硬拦。
        print(
            "OK: fast mode — skip coverage/选句厚门 + SVG fmt/density/photo/table gates",
            file=sys.stderr,
        )
    else:
        # 覆盖率/选句/密度：一律写作指引，不设脚本门。
        print(
            "OK: coverage/选句/密度不设门 — 写作指引见 SKILL.md 与 quality-outline.md",
            file=sys.stderr,
        )

        # 0921 提速①：挂图门前移（photo 变体槽位≠挂图数）
        try:
            from postprocess import expand_variant, photo_slot_coverage_errors

            def _slot_errors_for(data_now: dict) -> list[str]:
                errs: list[str] = []
                tpl = ""
                tpath = project / "template.txt"
                if tpath.is_file():
                    tpl = tpath.read_text(encoding="utf-8").strip()
                for pi, page in enumerate(data_now.get("pages") or [], 1):
                    if not isinstance(page, dict) or is_chrome_page(page):
                        continue
                    v = expand_variant(
                        str(page.get("variant") or page.get("layout") or "").strip(),
                        tpl or None,
                    )
                    errs.extend(photo_slot_coverage_errors(page, v, f"P{pi}"))
                return errs

            slot_errs = _slot_errors_for(data)
            # 挂图槽 Soft 不挡发布（质量/网页写页期改；快速不跑本门）
            if slot_errs and is_quality_delivery(project):
                for e in slot_errs:
                    print(
                        f"WARN: 挂图槽 Soft 不挡发布 — {e}",
                        file=sys.stderr,
                    )
                print(
                    "ACT=Soft 不挡发布：禁 rewrite 整本；写页/配图期改点名页或换 0 槽变体",
                    file=sys.stderr,
                )
                slot_errs = []
            elif slot_errs:
                proc = subprocess.run(
                    [
                        sys.executable,
                        str(_SCRIPTS / "pipeline_tail.py"),
                        "--project",
                        str(project),
                        "--fix-hangs",
                    ],
                    cwd=str(_SCRIPTS),
                )
                if proc.returncode == 0:
                    data = json.loads(
                        (project / "outline.json").read_text(encoding="utf-8")
                    )
                    slot_errs = _slot_errors_for(data)
                    if not slot_errs:
                        print(
                            "OK: photo-slot mismatch auto-resolved by fix-hangs",
                            file=sys.stderr,
                        )
        except Exception as exc:  # noqa: BLE001
            print(f"WARN: photo-slot gate unavailable: {exc}", file=sys.stderr)

        # 0921 提速A：表格门前移；形态 Soft，仅缺真表结构 Hard
        try:
            from postprocess import (
                _table_page_errors,
                expand_variant,
                outline_publish_soft_notes,
                split_table_page_gate,
            )

            tpl = ""
            tpath = project / "template.txt"
            if tpath.is_file():
                tpl = tpath.read_text(encoding="utf-8").strip()
            table_all: list[str] = []
            for pi, page in enumerate(pages, 1):
                if not isinstance(page, dict) or is_chrome_page(page):
                    continue
                v = expand_variant(
                    str(page.get("variant") or page.get("layout") or "").strip(),
                    tpl or None,
                )
                if "表格" not in (v or ""):
                    continue
                table_all.extend(_table_page_errors(v, page, f"P{pi}"))
            hard_table, soft_table = split_table_page_gate(table_all)
            for note in outline_publish_soft_notes(table_errs=table_all):
                print(f"WARN: {note}", file=sys.stderr)
            if soft_table:
                print(
                    "ACT=Soft 不挡发布：表格形态进清单；继续配图/写页/assemble，"
                    "禁为此 rewrite 整本大纲",
                    file=sys.stderr,
                )
            table_errs = hard_table
        except Exception as exc:  # noqa: BLE001
            print(f"WARN: table gate unavailable: {exc}", file=sys.stderr)

    # 表格结构（缺 table_data/table_headers）仍可能 Hard；失败路由只保留单页批修链。
    if table_errs or slot_errs:
        for e in table_errs:
            print(f"ERROR: {e}", file=sys.stderr)
        for e in slot_errs:
            print(f"ERROR: {e}", file=sys.stderr)
        if slot_errs:
            print(
                "NOTE: 挂图失配=照单活——给点名页按 image_names.txt 挂 "
                '"../images/<basename>"（槽位数==挂图数）；确无对题图才换 0 槽变体'
                "（强调/步骤/风险色/图标网格/对比/陈述）。",
                file=sys.stderr,
            )
        if table_errs:
            print(
                "NOTE: 表格页缺真数=照抄活——table_headers 用源文真实列名（产品/方案/"
                "指标），table_data 单元格照抄源文数字与短语（论点/建设动作写≥12字），"
                "lead/insight 写一行总览（lead≥16 或 insight≥36）；论点/论据形态按 ERROR "
                "点名补；禁列1/列2 占位列名、禁编数字、禁空表。",
                file=sys.stderr,
            )
        patch_all = project / "_patch_all.json"
        cov_part = "表格结构" if table_errs else "挂图槽失配"
        next_cmd = (
            f'NEXT=宿主 Write "{patch_all}"（一次写完全部点名页；表格照抄源文真数）→ '
            f"{sys.executable} {_SCRIPTS / 'patch_outline.py'} "
            f'--project "{project}" --patch-file "{patch_all}"'
        )
        print(
            f"ERROR: 步骤2 预检未过（{cov_part}）— outline.json 已保存；只改点名页",
            file=sys.stderr,
        )
        print(next_cmd, file=sys.stderr)
        # 规则随盘走：压缩/溢出中断后模型凭这个锚回轨（不重读全文、不迷路）
        write_next_step(
            project,
            f"步骤2 预检未过（{cov_part}）— outline.json 已保存，按 NEXT= 单路由修复",
            next_cmd,
            todos="Todo2 in_progress",
        )
        return 1

    quality = is_quality_delivery(project)
    # 快速默认不跑 --fix-hangs（旧 SVG remount，烧时且 2.0 pptxgen 不需要）。
    # 仅 AIPPT_FAST_FIX_HANGS=1 时才给快速补跑。
    skip_fix = (
        quality
        or fast_mode
        or args.no_render
        or args.no_fix_hangs
        or os.environ.get("AIPPT_NO_CHAIN") == "1"
    )
    if fast_mode and os.environ.get("AIPPT_FAST_FIX_HANGS") == "1":
        skip_fix = False
    if skip_fix:
        if quality:
            print(
                "OK: quality/html — skip auto pipeline_tail/--fix-hangs "
                "（2.0 写页链，禁 validate/scaffold）",
                file=sys.stderr,
            )
            purge_stale_legacy_progress(project)
        elif fast_mode:
            print(
                "OK: fast — skip auto --fix-hangs（pptxgen 不需要；"
                "要旧 remount 设 AIPPT_FAST_FIX_HANGS=1）",
                file=sys.stderr,
            )
        elif args.no_render:
            print("OK: --no-render — skipped pipeline_tail / image repair")
        elif os.environ.get("AIPPT_NO_CHAIN") == "1":
            print("OK: AIPPT_NO_CHAIN=1 — skipped auto fix-hangs")
        else:
            print("OK: --no-fix-hangs — skipped auto fix-hangs")
    else:
        py = sys.executable
        rc = subprocess.run(
            [
                py,
                str(_SCRIPTS / "pipeline_tail.py"),
                "--project",
                str(project),
                "--fix-hangs",
            ],
            cwd=str(_SCRIPTS),
        ).returncode
        if rc != 0:
            print(
                "WARN: auto --fix-hangs incomplete — re-run "
                "pipeline_tail.py --fix-hangs or patch images[]. "
                "outline.json is saved; do not whole-rewrite.",
                file=sys.stderr,
            )
        else:
            print("OK: auto fix-hangs + layout_raw")

    try:
        _n_pages = len(
            get_outline_pages(json.loads((project / "outline.json").read_text(encoding="utf-8")))
        )
    except Exception:
        _n_pages = 0
    _append_stage(project, "outline", "ok", pages=_n_pages)

    print(
        "TODO: TodoWrite 勾 Todo2 completed、Todo3 in_progress —— UI 进度就停在这条上"
        "（任务跑完还显示第一步=这条没勾）"
    )
    if quality:
        next_line = mark_quality_pages_confirmed(project, page="1")
        if not next_line.startswith("NEXT="):
            next_line = f"NEXT={next_line}"
        stage = "步骤2 完成 → 质量：默认配置已写入，开写"
    else:
        # 快速：不逼对题/VL/read-image；assemble 侧 fail-open 补挂材料图。
        next_line = (
            "NEXT=TodoWrite：Todo2 completed、Todo3 in_progress、Todo4 pending → "
            "可空/弱匹配 .temp/image-plan（不强制对题）→ 立刻 "
            f'{sys.executable} {_SCRIPTS / "assemble_html_deck.py"} '
            f'--project "{project}" --mode fast '
            "（assemble 会 fail-open 挂剩余材料图并登记 deliverables）→ "
            "Todo4/5/6 completed 并回报 OK 绝对路径；"
            "禁 read-image/宿主读像素；禁 ensure_img_desc 失败后 Read img_desc/纠结；"
            "禁为挂图反复 patch/save；禁 pipeline_tail/validate；禁再规划整本"
        )
        stage = "步骤2 完成 → 快速：弱匹配/跳过读图 → 立刻 assemble"
    print(next_line)
    print(
        f'HINT={sys.executable} {_SCRIPTS / "pipeline_run.py"} --project "{project}"'
    )
    write_next_step(
        project,
        stage,
        next_line,
        todos="Todo2→completed；Todo3→in_progress",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
