#!/usr/bin/env python3
"""Patch outline.json without editor search-replace (oldString) failures.

Editor StrReplace fails on outline.json when whitespace / CRLF / indent
does not match exactly. Prefer this script or a full-file Write.

Usage (command line stays ASCII-friendly):

  # Merge fields into page N (1-based content page)
  python scripts/patch_outline.py --project <project> --page 3 --merge-file page3.json

  # Multi-page / top-level patch file:
  #   {"title":"...", "pages": {"1": {"insight":"..."}, "3": {"sections":[...]}}}
  python scripts/patch_outline.py --project <project> --patch-file patch.json

  # Slim keyed sections (0920 patch 瘦身): sections as OBJECT keyed by
  # section_title — only the named sections' named fields are replaced;
  # desc/img and untouched sections survive with no field re-copying.
  #   {"pages": {"4": {"sections": {"现状": {"points": ["短标题：正文…"]}}}}}
  # sections as LIST keeps the legacy whole-array replacement (add/remove/
  # reorder/rename sections — full-field objects required there).

  # Whole outline replace from a UTF-8 JSON file
  python scripts/patch_outline.py --project <project> --replace-file new_outline.json
"""
from __future__ import annotations

import argparse
import copy
import datetime as _dt
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from outline_schema import canonicalize_pages_key, get_outline_pages
from pipeline_state import (
    is_quality_delivery,
    mark_quality_pages_confirmed,
    purge_stale_legacy_progress,
    write_next_step,
)
from postprocess import heal_outline_schema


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


def _read_json(path: Path) -> Any:
    raw = path.read_text(encoding="utf-8-sig")
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        # stdout on purpose: PowerShell wraps stderr as RemoteException and
        # swallows the tail — the model never sees line/col and starts
        # hand-debugging quotes. One clean line ends that loop.
        print(
            f"PATCH_JSON_BAD: {path.name} 第 {e.lineno} 行第 {e.colno} 列 {e.msg}。"
            "→ 编辑器整文件重写该 patch（Write 覆盖），禁止逐行调引号；"
            "中文弯引号“”合法，真凶多为未转义 ASCII 双引号或尾逗号。",
            flush=True,
        )
        raise SystemExit(1)


def _resolve_patch_arg(path: Path, project: Path) -> Path:
    """Bare --patch-file/--merge-file names resolve against the project dir.

    The dev engine's bash CWD is the XDG config dir — a bare "_patch_all.json"
    404s there and costs the model a blind retry (0919 live run). Absolute
    paths and CWD-relative hits pass through unchanged.
    """
    if path.is_absolute() or path.exists():
        return path
    cand = project / path.name
    return cand if cand.exists() else path


def _reject_mojibake(obj: object, path: str = "$") -> None:
    """Fail fast on GBK/pipe-corrupted patch payloads (was hanging step4 thrash)."""
    if isinstance(obj, dict):
        for key, val in obj.items():
            _reject_mojibake(val, f"{path}.{key}")
        return
    if isinstance(obj, list):
        for i, val in enumerate(obj):
            _reject_mojibake(val, f"{path}[{i}]")
        return
    if not isinstance(obj, str):
        return
    if "\ufffd" in obj:
        print(
            f"ERROR: replacement char U+FFFD in {path} — 宿主 Write UTF-8 JSON，"
            "禁止 PowerShell 管道 / Get-Content 改写中文。",
            file=sys.stderr,
        )
        raise SystemExit(2)
    leaf = path.rsplit(".", 1)[-1]
    # Only flag ASCII '?' / U+FFFD standing in for lost CJK — never test
    # ``"" in obj`` (always true) or bare CJK variant names.
    if leaf in {"variant", "layout", "page_motif", "motif"} and "?" in obj:
        print(
            f"ERROR: corrupted {leaf}={obj!r} in {path} — 重新宿主 Write UTF-8，"
            "禁止 shell 重定向中文变体名。",
            file=sys.stderr,
        )
        raise SystemExit(2)


def _reject_todo_placeholders(obj: object, path: str = "$") -> None:
    """Refuse half-filled patch skeletons (防呆).

    旧 _patch_hint 骨架在 TODO 行处要求填真内容。模型原样应用骨架会把字面
    TODO 字符串烤进成片——在门上拦住（rc=2，写盘前）。
    """
    if isinstance(obj, dict):
        for key, val in obj.items():
            _reject_todo_placeholders(val, f"{path}.{key}")
        return
    if isinstance(obj, list):
        for i, val in enumerate(obj):
            _reject_todo_placeholders(val, f"{path}[{i}]")
        return
    if isinstance(obj, str) and obj.strip().startswith("TODO"):
        print(
            f"ERROR: {path} = {obj[:60]!r}… — 骨架未填空就来了。"
            "把 TODO 行换成真内容（旁边候选行原句照抄）后重跑；"
            "禁止删 TODO 行了事、禁止直接应用 _patch_hint.json。",
            file=sys.stderr,
        )
        raise SystemExit(2)


def _read_json_stdin() -> Any:
    raw = sys.stdin.read()
    if not raw.strip():
        raise ValueError("stdin empty")
    return json.loads(raw)


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, dict):
        for p in data.get("pages") or []:
            if isinstance(p, dict):
                p.pop("_no_default_variant", None)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")


def _deep_merge(dst: dict[str, Any], src: dict[str, Any]) -> dict[str, Any]:
    """Merge src into dst. lists/scalars in src replace; nested dicts merge."""
    out = copy.deepcopy(dst)
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def _merge_page(cur: dict, page_patch: dict, label: str) -> dict:
    """Page merge with the keyed-sections slim form (0920 patch 瘦身).

    ``sections`` as a dict = slim mode keyed by ``section_title``: only the
    named sections' given fields are replaced (typically ``points``);
    ``desc``/``img`` and untouched sections survive without re-copying them
    into the patch — patches shrink >50% and the model stops hand-copying
    fields it never meant to change. ``sections`` as a list keeps the legacy
    whole-array replacement (增删节/改标题/重排; full-field objects).
    """
    sections_patch = page_patch.get("sections")
    if not isinstance(sections_patch, dict):
        return _deep_merge(cur, page_patch)
    rest = {k: v for k, v in page_patch.items() if k != "sections"}
    sections = copy.deepcopy(cur.get("sections"))
    if not isinstance(sections, list):
        print(
            f"ERROR: {label} 瘦身合并要求 outline 已有 sections 列表（当前无）——"
            "改用 sections 列表整组形式",
            file=sys.stderr,
        )
        raise SystemExit(2)
    for key, sec_patch in sections_patch.items():
        if not isinstance(sec_patch, dict):
            print(
                f"ERROR: {label} sections[{key!r}] 必须是对象（只写要改的字段，如 points）",
                file=sys.stderr,
            )
            raise SystemExit(2)

        def _eff_title(s: dict) -> str:
            # 渲染层 secs() 同口径：模型常只写 title，两键等效（读侧容错，不写回）
            return str(s.get("section_title") or s.get("title") or "").strip()

        want = str(key).strip()
        hit = next(
            (
                i
                for i, s in enumerate(sections)
                if isinstance(s, dict) and _eff_title(s) == want
            ),
            -1,
        )
        if hit < 0:
            titles = [
                _eff_title(s)
                for s in sections
                if isinstance(s, dict)
            ]
            print(
                f"ERROR: {label} sections[{key!r}] 在 outline 里找不到——瘦身按节标题"
                f"精确匹配。可用节标题: {titles}；改标题/增删节用 sections 列表整组形式。",
                file=sys.stderr,
            )
            raise SystemExit(2)
        sections[hit] = _deep_merge(sections[hit], sec_patch)
    out = _deep_merge(cur, rest)
    out["sections"] = sections
    return out


def _finalize(project: Path | None, outline_path: Path, data: dict) -> int:
    """Heal hollow/chrome then publish via outline_revision (atomic + draft validate)."""
    # 0921 表格字段别名归一：patch 复检前统一搬运 table.{headers,rows}/heading
    # 字段错位（原样照抄），防字段名差异被当「缺数据」打回
    try:
        from postprocess import normalize_page_table

        _pages = get_outline_pages(data)
        _n = sum(normalize_page_table(p) for p in _pages or [] if isinstance(p, dict))
        if _n:
            print(f"OK: table-field alias normalized={_n}")
    except Exception:  # noqa: BLE001 — 缺件时归一缺席，复检照常
        pass
    for note in heal_outline_schema(data):
        print(f"WARN: {note}")
    canonicalize_pages_key(data)
    pages = get_outline_pages(data)
    if isinstance(pages, list):
        data["pages"] = pages
    proj = project if project is not None else outline_path.parent
    from outline_revision import OutlineError, publish_legacy_outline

    try:
        # stamp_outline / sync_layout_raw 由 publish → validate_draft 统一完成
        publish_legacy_outline(proj, outline_path, data)
    except OutlineError as exc:
        print(f"ERROR: {exc.code}: {exc}", file=sys.stderr)
        print(
            "HINT: 大纲未写入；可在 .outline-revisions/drafts 查看校验草稿",
            file=sys.stderr,
        )
        return 2 if exc.code == "runtime_not_ready" else 1
    return 0


def _coverage_recheck(project: Path, data: dict) -> int:
    """Post-patch fidelity recheck — same gate as validate, named blocks again.

    The outline is already saved; exit 1 only says "keep patching these
    blocks (source sentences verbatim)" instead of finding out at validate.

    快速档：与 save_outline / validate_outline 对齐——只硬拦导出契约；
    SVG 覆盖率/密度/表格洞察降 WARN，避免 patch 死循环烧时且不改成片。
    """
    try:
        from fast_outline_gate import collect_fast_outline_validate
        from user_constraints import load_user_constraints, resolve_mode

        if resolve_mode(load_user_constraints(project), data) == "fast":
            errs, warns = collect_fast_outline_validate(project, data)
            for w in warns:
                print(f"WARN: {w}", file=sys.stderr)
            if not errs:
                print(
                    "OK: fast mode — patch 复检仅导出契约硬拦（SVG 厚门已降 WARN）",
                    file=sys.stderr,
                )
                return 0
            for e in errs:
                print(f"ERROR: {e}", file=sys.stderr)
            print(
                "ERROR: 快速档导出契约未过 — 本次 patch 已保存；"
                "只改 page_motif/栏数/表格字段/精确页数；禁覆盖率/选句厚门回合。",
                file=sys.stderr,
            )
            return 1
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: fast patch recheck unavailable: {exc}", file=sys.stderr)

    # 覆盖率/选句/密度：写作指引，不设脚本门。
    # 表格复检保留：模型常在 patch 里才把页换成表格/图表变体（save 期表格门看
    # 不到改后形态），缺真表结构的 patch 须当场点名——这是事实完整性，非密度门。
    errs: list[str] = []
    try:
        from postprocess import _table_page_errors, expand_variant
        from variant_util import is_chrome_page

        tpl = ""
        tpath = project / "template.txt"
        if tpath.is_file():
            tpl = tpath.read_text(encoding="utf-8").strip()
        for pi, p in enumerate(get_outline_pages(data) or [], 1):
            if not isinstance(p, dict) or is_chrome_page(p):
                continue
            v = expand_variant(
                str(p.get("variant") or p.get("layout") or "").strip(), tpl or None
            )
            if "表格" not in (v or ""):
                continue
            errs.extend(_table_page_errors(v, p, f"P{pi}"))
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: table recheck unavailable: {exc}", file=sys.stderr)
    if not errs:
        return 0
    for e in errs:
        print(f"ERROR: {e}", file=sys.stderr)
    print(
        "ERROR: 表格结构复检未过 — 本次 patch 已保存；"
        "只改点名页 table_headers/table_data（照抄源文真数）；"
        "禁止重读 source.txt 全文、禁止整本重写。",
        file=sys.stderr,
    )
    scripts = Path(__file__).resolve().parent
    patch_all = project / "_patch_all.json"
    next_cmd = (
        f'NEXT=宿主 Write "{patch_all}"（一次写完全部点名页；表格照抄源文真数）→ '
        f'{sys.executable} {scripts / "patch_outline.py"} '
        f'--project "{project}" --patch-file "{patch_all}"'
    )
    print(next_cmd, file=sys.stderr)
    write_next_step(
        project,
        "步骤2 表格结构缺口（patch 后复检未过，outline.json 已保存）",
        next_cmd,
        todos="Todo2 in_progress",
    )
    return 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, help="Project dir containing outline.json")
    ap.add_argument("--input", type=Path, help="Outline path (default: <project>/outline.json)")
    ap.add_argument("--page", type=int, help="1-based content page index for --merge-file/--stdin")
    ap.add_argument("--merge-file", type=Path, help="JSON object merged into --page")
    ap.add_argument(
        "--stdin",
        action="store_true",
        help="Read merge/patch JSON from stdin (with --page = page merge; else top-level patch)",
    )
    ap.add_argument("--patch-file", type=Path, help="Multi-page / top-level patch JSON")
    ap.add_argument("--replace-file", type=Path, help="Replace entire outline with this JSON")
    ap.add_argument(
        "--no-render",
        action="store_true",
        help="Validate and save only; never render",
    )
    args = ap.parse_args()

    outline_path = args.input
    if outline_path is None:
        if not args.project:
            print("ERROR: need --project or --input", file=sys.stderr)
            return 2
        outline_path = args.project / "outline.json"

    if not outline_path.is_file():
        print(f"ERROR: missing {outline_path}", file=sys.stderr)
        return 2

    project = args.project.resolve() if args.project else outline_path.parent.resolve()

    if args.replace_file:
        data = _read_json(args.replace_file)
        if not isinstance(data, dict):
            print("ERROR: --replace-file must be a JSON object", file=sys.stderr)
            return 2
        fin_rc = _finalize(project, outline_path, data)
        if fin_rc != 0:
            return fin_rc
        print(f"OK: replaced {outline_path}")
        if args.no_render:
            print("OK: --no-render — skipped coverage recheck / pipeline_tail")
            return 0
        return _coverage_recheck(project, data)

    outline = _read_json(outline_path)
    if not isinstance(outline, dict):
        print("ERROR: outline root must be object", file=sys.stderr)
        return 2

    if canonicalize_pages_key(outline):
        pages0 = get_outline_pages(outline)
        outline["pages"] = pages0
        _write_json(outline_path, outline)

    changed = False
    stdin_obj: dict | None = None
    if args.stdin:
        try:
            loaded = _read_json_stdin()
        except (ValueError, json.JSONDecodeError) as exc:
            print(f"ERROR: stdin JSON invalid: {exc}", file=sys.stderr)
            return 2
        if not isinstance(loaded, dict):
            print("ERROR: stdin must be a JSON object", file=sys.stderr)
            return 2
        stdin_obj = loaded

    if args.patch_file or (stdin_obj is not None and args.page is None and args.merge_file is None):
        patch = (
            _read_json(_resolve_patch_arg(args.patch_file, project))
            if args.patch_file
            else dict(stdin_obj or {})
        )
        if not isinstance(patch, dict):
            print("ERROR: --patch-file must be a JSON object", file=sys.stderr)
            return 2
        # 0920 骨架合同：_patch_hint.json 顶层的 _hint/_coverage_todo 是说明键，
        # 模型被明确告知要删掉再另存——真忘了也在这里剥掉（剥完须仍有实质内容）。
        patch = {k: v for k, v in patch.items() if not k.startswith("_")}
        _reject_mojibake(patch, "patch")
        _reject_todo_placeholders(patch, "patch")
        pages_patch = patch.pop("pages", None)
        if patch:
            outline = _deep_merge(outline, patch)
            changed = True
        if pages_patch is not None:
            if not isinstance(pages_patch, dict):
                print("ERROR: patch.pages must be object keyed by page number", file=sys.stderr)
                return 2
            pages = get_outline_pages(outline)
            if not isinstance(pages, list):
                print("ERROR: outline.pages must be a list", file=sys.stderr)
                return 2
            outline["pages"] = pages
            for key, page_patch in pages_patch.items():
                try:
                    idx = int(key)
                except (TypeError, ValueError):
                    print(f"ERROR: bad page key {key!r}", file=sys.stderr)
                    return 2
                if idx < 1 or idx > len(pages):
                    print(f"ERROR: page {idx} out of range (1..{len(pages)})", file=sys.stderr)
                    return 2
                if not isinstance(page_patch, dict):
                    print(f"ERROR: pages[{idx}] patch must be object", file=sys.stderr)
                    return 2
                _reject_todo_placeholders(page_patch, f"merge_p{idx}")
                cur = pages[idx - 1]
                if not isinstance(cur, dict):
                    print(f"ERROR: outline.pages[{idx - 1}] is not object", file=sys.stderr)
                    return 2
                pages[idx - 1] = _merge_page(cur, page_patch, f"P{idx}")
                changed = True

    if args.merge_file is not None or (stdin_obj is not None and args.page is not None):
        if args.page is None or args.page < 1:
            print("ERROR: --merge-file/--stdin page merge requires --page >= 1", file=sys.stderr)
            return 2
        page_patch = (
            _read_json(_resolve_patch_arg(args.merge_file, project))
            if args.merge_file
            else stdin_obj
        )
        if not isinstance(page_patch, dict):
            print("ERROR: merge payload must be a JSON object", file=sys.stderr)
            return 2
        _reject_mojibake(page_patch, f"merge_p{args.page}")
        _reject_todo_placeholders(page_patch, f"merge_p{args.page}")
        pages = get_outline_pages(outline)
        if not isinstance(pages, list) or args.page > len(pages):
            n = len(pages) if isinstance(pages, list) else 0
            print(f"ERROR: page {args.page} out of range (1..{n})", file=sys.stderr)
            return 2
        outline["pages"] = pages
        cur = pages[args.page - 1]
        if not isinstance(cur, dict):
            print(f"ERROR: outline.pages[{args.page - 1}] is not object", file=sys.stderr)
            return 2
        pages[args.page - 1] = _merge_page(cur, page_patch, f"P{args.page}")
        changed = True

    if not changed:
        print(
            "ERROR: nothing to apply (use --patch-file / --merge-file / --replace-file / --stdin)",
            file=sys.stderr,
        )
        return 2

    fin_rc = _finalize(project, outline_path, outline)
    if fin_rc != 0:
        return fin_rc
    print(f"OK: patched {outline_path}")
    if args.no_render:
        print("OK: --no-render — skipped coverage recheck / pipeline_tail")
        return 0
    rc = _coverage_recheck(project, outline)
    if rc == 0:
        # Same Todo NEXT chain as save_outline's success tail — the patch path
        # previously had no nudge, so the UI stayed on Todo2 even after green.
        try:
            _n_pages = len(get_outline_pages(_read_json(project / "outline.json")))
        except Exception:
            _n_pages = 0
        _append_stage(project, "patch", "ok", pages=_n_pages)
        print(
            "TODO: TodoWrite 勾 Todo2 completed、Todo3 in_progress —— UI 进度就停在这条上"
            "（任务跑完还显示第一步=这条没勾）"
        )
        # 2.0：禁 CHAIN 全量 pipeline_tail（validate/scaffold/convert 已非主路径）。
        # 质量 → quality-confirmed / 写页；快速 → assemble。AIPPT_NO_CHAIN=1 同跳过。
        scripts_dir = Path(__file__).resolve().parent
        quality = is_quality_delivery(project)
        if args.no_render or os.environ.get("AIPPT_NO_CHAIN") == "1" or quality:
            if quality:
                next_line = mark_quality_pages_confirmed(project, page="1")
                if not next_line.startswith("NEXT="):
                    next_line = f"NEXT={next_line}"
                print(
                    "OK: quality — skip chained pipeline_tail；默认开写锚已落盘",
                    file=sys.stderr,
                )
                print(next_line)
            else:
                print(
                    "OK: chained pipeline_tail skipped (--no-render or AIPPT_NO_CHAIN=1)"
                )
            return 0
        # 已有交付物：禁 Soft 计页再驱动二次 assemble（磐舟实证）
        try:
            from assemble_html_deck import deliverables_exist
        except Exception:
            deliverables_exist = None  # type: ignore[assignment]
        if deliverables_exist is not None and deliverables_exist(project):
            deliv = project / ".temp" / "deliverables.json"
            next_line = (
                f"NEXT=TodoWrite 六条全部 completed → 回报 .temp/deliverables.json 内路径；"
                f"成稿已存在（{deliv}）；禁 Soft/计页再 patch 或 assemble；任务结束"
            )
            print("OK: patch 过检 — 成稿已在，禁止二次 assemble")
            print(next_line)
            write_next_step(
                project,
                "交付完成 · patch 后不再 assemble",
                next_line,
                todos="Todo1–6 completed",
            )
            return 0
        next_line = (
            "NEXT="
            f'{sys.executable} {scripts_dir / "assemble_html_deck.py"} '
            f'--project "{project}" --mode fast；'
            "禁全量 pipeline_tail/scaffold/convert；"
            "出片后禁 Soft 计页再 patch"
        )
        print("OK: patch 过检 — 不链 pipeline_tail；指向 assemble")
        print(next_line)
        write_next_step(
            project,
            "patch 过检 → 快速 assemble",
            next_line,
            todos="Todo2→completed；Todo3→in_progress",
        )
        return 0
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
