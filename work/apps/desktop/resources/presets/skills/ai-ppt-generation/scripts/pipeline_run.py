#!/usr/bin/env python3
"""Pipeline glue status machine — prints the next mechanical command only.

Does **not** invent outline content, change hang/dense/chapter strategy, or run VL.

  python scripts/pipeline_run.py --project <abs pptx_biz>
  python scripts/pipeline_run.py --project <abs> --src <docx> --template biz

Stdout:
  STAGE=boot|outline|tail|done
  NEXT=...   # copy-paste command
  TODO_HINT=...
  TODO_STATUS=...
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

from pipeline_state import (  # noqa: E402
    collect_part_files,
    content_page_index,
    ensure_timebox,
    html_content_name,
    is_quality_delivery,
    layout_brief_name,
    legacy_anchor_is_stale,
    load_assemble_flags,
    mark_quality_pages_confirmed,
    pages_per_part,
    pin_quality_full_assemble_next,
    purge_stale_legacy_progress,
    quality_assemble_next_line,
    quality_html_coverage,
    empty_outline_chapters,
    coverage_decision,
    refresh_zero_part_anchor,
    should_force_quality_assemble,
    timebox_phase,
    write_next_step,
)

_SCRIPTS = Path(__file__).resolve().parent


def _expected_parts(project: Path) -> int:
    """按 source_map 页数推预期 part 数（与 PARTS_PLAN / pages_per_part 对齐）。"""
    smap = project / "source_map.txt"
    if not smap.is_file():
        return 1
    try:
        n_pages = sum(
            1
            for ln in smap.read_text(encoding="utf-8", errors="replace").splitlines()
            if re.match(r"P\d{2}\s+L\d", ln)
        )
    except OSError:
        return 1
    if not n_pages:
        return 1
    return max(1, math.ceil(n_pages / pages_per_part()))


def _nonempty(path: Path) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


# 兼容旧测试名：权威实现在 pipeline_state
_quality_html_coverage = quality_html_coverage
_should_force_quality_assemble = should_force_quality_assemble
_load_assemble_flags = load_assemble_flags
_empty_outline_chapters = empty_outline_chapters
_coverage_decision = coverage_decision


def _quality_assemble_next(project: Path, skill: Path, py: str, *, template: str = "biz") -> str:
    _ = skill  # 路径以 pipeline_state._SCRIPTS 为准（与盘上 skill 一致）
    return quality_assemble_next_line(project, template=template, py=py)


def _quality_check_only_cmd(project: Path, skill: Path, py: str, *, template: str = "biz") -> str:
    _ = skill
    _mode, tmpl, _delivery = load_assemble_flags(project, template)
    return (
        f'{py} "{_SCRIPTS / "assemble_html_deck.py"}" --project "{project}" '
        f"--mode quality --delivery {_delivery} --template {tmpl} --check-only"
    )


_PPTX_MIN_BYTES = 20 * 1024


def _valid_pptx_files(exports: Path) -> list[Path]:
    """Pptx files large enough to count as a real deliverable (align with gate)."""
    if not exports.is_dir():
        return []
    out: list[Path] = []
    for p in exports.glob("*.pptx"):
        try:
            if p.is_file() and p.stat().st_size >= _PPTX_MIN_BYTES:
                out.append(p)
        except OSError:
            continue
    return out


def _find_deliverables(project: Path) -> list[Path]:
    """2.0 成稿：assemble 的 ``*_output/*.pptx``、工程 ``index.html``、兼旧 ``exports/*.pptx``。"""
    found: list[Path] = []
    seen: set[Path] = set()

    def _add(p: Path) -> None:
        try:
            rp = p.resolve()
        except OSError:
            return
        if rp in seen or not p.is_file():
            return
        seen.add(rp)
        found.append(p)

    for p in _valid_pptx_files(project / "exports"):
        _add(p)
    try:
        for sub in project.iterdir():
            if sub.is_dir() and sub.name.endswith("_output"):
                for p in _valid_pptx_files(sub):
                    _add(p)
    except OSError:
        pass
    for name in ("index.html", "deck.html"):
        html = project / name
        if html.is_file() and html.stat().st_size > 0:
            _add(html)
    deliverables = project / ".temp" / "deliverables.json"
    if deliverables.is_file():
        try:
            import json as _json

            data = _json.loads(deliverables.read_text(encoding="utf-8-sig"))
            paths = data if isinstance(data, list) else (data.get("files") or data.get("paths") or [])
            if isinstance(data, dict) and isinstance(data.get("pptx"), str):
                paths = list(paths) + [data["pptx"]]
            if isinstance(data, dict) and isinstance(data.get("html"), str):
                paths = list(paths) + [data["html"]]
            for item in paths:
                if isinstance(item, str) and item.strip():
                    _add(Path(item) if Path(item).is_absolute() else project / item)
                elif isinstance(item, dict):
                    for key in ("path", "file", "pptx", "html"):
                        v = item.get(key)
                        if isinstance(v, str) and v.strip():
                            _add(Path(v) if Path(v).is_absolute() else project / v)
        except (OSError, ValueError, TypeError):
            pass
    return found


_STRAY_RE = re.compile(r"^(pages?_.+\.json|outline_meta\.json)$", re.I)


def _contract_strays(project: Path) -> list[str]:
    """工程根契约外中间产物（0920：压缩后失忆的自创残留——merge_outline.py /
    pages_*.json / outline_meta.json 等）。仅点名取证，不阻断。"""
    out: list[str] = []
    try:
        for p in project.iterdir():
            if not p.is_file():
                continue
            if p.name.endswith(".py") or _STRAY_RE.match(p.name):
                out.append(p.name)
    except OSError:
        pass
    return sorted(out)


def _part_sort_key(path: Path) -> tuple[int, str]:
    # SSOT delegate（契约外命名的坑见 pipeline_state.collect_part_files）
    from pipeline_state import part_sort_key

    return part_sort_key(path)


def _outline_ready(path: Path) -> bool:
    """True only when outline.json is valid JSON with pages (not merely non-empty)."""
    if not _nonempty(path):
        return False
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return False
    if not isinstance(data, dict):
        return False
    from outline_schema import get_outline_pages

    pages = get_outline_pages(data)
    return isinstance(pages, list) and len(pages) > 0


def _hung_count(outline: Path) -> int:
    try:
        data = json.loads(outline.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return 0
    from outline_schema import get_outline_pages
    from postprocess import page_hung_image_names

    names: set[str] = set()
    pages = get_outline_pages(data)
    if not isinstance(pages, list):
        return 0
    for page in pages:
        if isinstance(page, dict):
            names |= page_hung_image_names(page)
    return len(names)


def _todo_status(*, stage: str, parts: bool = False) -> str:
    """Machine-readable Todo alignment (print-only; gate does not enforce).

    对齐 2.0 六条：解析 → 大纲 → 配图 → 内容页/组版 → 组装导出 → 回报路径。
    """
    if stage == "boot":
        return "TODO_STATUS=1 in_progress | 2–6 pending"
    if stage == "outline":
        return "TODO_STATUS=1 completed | 2 in_progress | 3–6 pending"
    if stage == "tail":
        return (
            "TODO_STATUS=1–2 completed | 3 配图 | 4 内容页/快速组版 | "
            "5 assemble_html_deck | 6 after deliverable"
        )
    if stage == "done":
        return "TODO_STATUS=1–5 completed | 6 in_progress→completed after report"
    return "TODO_STATUS=?"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--src", type=Path, help="Source doc for boot suggestion")
    ap.add_argument("--template", default="biz")
    ap.add_argument("--skill", type=Path, default=_SCRIPTS, help="scripts dir")
    args = ap.parse_args()

    project = args.project.resolve()
    skill = args.skill.resolve()
    py = sys.executable
    source = project / "source.txt"
    outline = project / "outline.json"
    layout = project / "layout_raw.txt"
    exports = project / "exports"
    pptx = _valid_pptx_files(exports)
    deliverables = _find_deliverables(project)
    parts = collect_part_files(project)  # 契约内白名单；契约外命名 WARN 点名
    img_desc = project / "img_desc.json"
    validate_last = project / "validate_last.txt"

    print(f"PROJ={project}")

    strays = _contract_strays(project)
    if strays:
        print(
            "WARN: 工程内契约外中间产物（压缩后自创残留，确认无用即删）："
            + ", ".join(strays),
            file=sys.stderr,
        )

    if not _nonempty(source):
        if args.src is None:
            print("STAGE=boot")
            print(
                "NEXT=# resolve $src then: "
                f'{py} "{skill / "pipeline_boot.py"}" --src <SRC> --project "{project}" '
                f"--template {args.template}"
            )
            print(_todo_status(stage="boot"))
            print("TODO_HINT=1 in_progress | 2–6 pending")
            return 0
        src = args.src.resolve()
        print("STAGE=boot")
        print(
            "NEXT="
            f'{py} "{skill / "pipeline_boot.py"}" --src "{src}" --project "{project}" '
            f"--template {args.template}"
        )
        print(_todo_status(stage="boot"))
        print("TODO_HINT=1 in_progress | 2–6 pending")
        return 0

    if not _outline_ready(outline):
        print("STAGE=outline")
        if parts:
            print(
                f"WARN: 发现遗留 {','.join(p.name for p in parts)} — part 机制已废止，请忽略/删除，"
                "改 Write outline.json（outline.md 由 save 自动派生）"
            )
        if _nonempty(outline) and not _outline_ready(outline):
            print("REASON=outline_json_invalid")
            print(
                "NEXT=修复或重写 outline.json → "
                f'{py} "{skill / "save_outline.py"}" --project "{project}" '
                f'--from "{outline}" --replace-ok'
            )
        else:
            next_line, stalled = refresh_zero_part_anchor(project)
            if stalled:
                print(
                    "STALL=no_outline ACT=下一工具必须是 Write outline.json（md 由 save 派生）；"
                    "禁止纯推理空转；禁止 Read examples/references/planning；禁止 Write outline.part*",
                    file=sys.stderr,
                )
            cheat_img = project / "_img_cheat.txt"
            if cheat_img.is_file():
                print(f"IMG_CHEAT={cheat_img}")
            print(next_line)
        print(_todo_status(stage="outline", parts=False))
        print("TODO_HINT=1 completed | 2 in_progress | 3–6 pending")
        vfile = project / "variants_allow.txt"
        if vfile.is_file():
            print(f"VARIANT_FILE={vfile}")
        cheat = project / "_outline_cheat.txt"
        if cheat.is_file():
            print(f"OUTLINE_CHEAT={cheat}")
        return 0

    _is_quality = is_quality_delivery(project)

    if deliverables and outline.is_file():
        newest = max(deliverables, key=lambda p: p.stat().st_mtime)
        try:
            outline_newer = outline.stat().st_mtime > newest.stat().st_mtime
        except OSError:
            outline_newer = False
        if not outline_newer:
            print("STAGE=done")
            print(f"NEXT=# report deliverable abs path: {newest}")
            print(_todo_status(stage="done"))
            print("TODO_HINT=1–5 completed | 6 in_progress→completed after report")
            return 0
        # 质量：大纲新于成稿 → 仍走写页/一次 assemble，禁止掉进 pipeline_tail
        if not _is_quality:
            print("REASON=outline_newer_than_deliverable")
        else:
            print("REASON=quality_outline_newer_reassemble")
    elif pptx and not _is_quality:
        # 旧 exports 兜底（无 outline mtime 可比时仍提示）
        newest_pptx = max(pptx, key=lambda p: p.stat().st_mtime)
        print("STAGE=done")
        print(f"NEXT=# report deliverable abs path: {newest_pptx}")
        print(_todo_status(stage="done"))
        print("TODO_HINT=1–5 completed | 6 in_progress→completed after report")
        return 0

    # 质量写页防空转：大纲已就绪时脚本落盘开写锚 + NEXT=（写页 / 一次 assemble / 卡住自检）
    # 不放软铺满 Hard：仍走 --check-only 的 ERROR:；仅切断旧 validate/patch 空转。
    if _is_quality:
        import time as _time

        confirmed = project / "_quality_pages_confirmed.txt"
        html_dir = project / "html_output"
        layout_dir = project / "layout"
        anchor = project / "_next_step.txt"
        has_html = html_dir.is_dir() and any(html_dir.glob("c*.html"))
        print("QUALITY_WRITE_NUDGE=1")
        print(
            "HINT=>2分钟无新文件：原样执行本命令打印的 NEXT=/STALL=；"
            "禁纯推理；Soft 不改页；禁整读 map/source/outline.json；"
            "禁跟旧 validate/patch/pipeline_tail 锚"
        )
        try:
            stale = anchor.is_file() and legacy_anchor_is_stale(
                anchor.read_text(encoding="utf-8", errors="replace")
            )
        except OSError:
            stale = False
        if stale:
            purged = purge_stale_legacy_progress(project)
            print(
                "STALE_ANCHOR=legacy_validate_patch ACT=已挪_trash并覆盖写页链；"
                f"purged={','.join(purged) or 'none'}；不伤铺满 ERROR 门",
                file=sys.stderr,
            )
        elif is_quality_delivery(project):
            # 质量路径即使锚文未命中标记，也清 validate_last 防误跟
            purged = purge_stale_legacy_progress(project)
            if purged:
                print(
                    f"STALE_PURGE={','.join(purged)} ACT=过期 validate/patch 进度已清",
                    file=sys.stderr,
                )
        mtimes: list[float] = []
        for _p in (
            confirmed,
            anchor,
            project / ".temp" / "image-plan.md",
        ):
            if _p.is_file():
                try:
                    mtimes.append(_p.stat().st_mtime)
                except OSError:
                    pass
        for _dir in (html_dir, layout_dir):
            if _dir.is_dir():
                for _f in _dir.glob("*"):
                    if _f.is_file():
                        try:
                            mtimes.append(_f.stat().st_mtime)
                        except OSError:
                            pass
        stalled_2m = bool(mtimes) and (_time.time() - max(mtimes) > 120)
        have_html, expected_pages, existing_stems = _quality_html_coverage(project)
        empty_chapters = _empty_outline_chapters(project)
        ensure_timebox(project)
        phase = timebox_phase(project)
        rescue = phase in {"past_review", "past_rescue"}
        print(f"TIMEBOX_PHASE={phase}")
        # 收尾只有两个理由：计划页全部写完；或已过 T_review 的救援窗口（带缺页打包）。
        force_assemble, empty_chapters, have_html, expected_pages = _coverage_decision(
            project, rescue=rescue
        )
        if phase == "past_rescue" and have_html > 0 and not deliverables:
            print(
                "STALL=timebox_rescue_exhausted ACT=下方 NEXT= 仍优先全量 assemble 一次；"
                "若仍无 DELIVERABLE：停扩展，按阶段性草稿/内部稿汇报；"
                "禁 Soft 精修、禁另开同主题工程从头重来",
                file=sys.stderr,
            )
        if stalled_2m and not force_assemble:
            print(
                "STALL=quality_write_idle ACT=原样执行下方 NEXT=；"
                "只许 design_note/本页 image-plan/本页 HTML/--check-only；"
                "禁 Soft/CHECK=PASS_SOFT 改页；禁再规划整本；禁整读厚料；"
                "禁 save_outline 倒退；禁反复全量 assemble",
                file=sys.stderr,
            )
        if force_assemble:
            reason = "RESCUE" if have_html < expected_pages else "PAGES_COMPLETE"
            print(
                f"ACT=FULL_ASSEMBLE_NOW REASON={reason} 下方 NEXT= 全量 assemble"
                "（RESCUE＝还差页但已到救援窗口，缺页必须写进交付说明）；"
                "禁继续为 Soft 改页；禁 save_outline 倒退；"
                "DECK_SCOPE/计页超档只记 QA 不挡导出",
                file=sys.stderr,
            )
            if empty_chapters:
                for item in empty_chapters:
                    print(item, file=sys.stderr)
                print(
                    "WARN=还有整章只有章节页、没有内容页：交付说明必须写清是哪一章",
                    file=sys.stderr,
                )
            if phase in {"past_review", "past_rescue"}:
                print(
                    f"STALL=timebox_{phase} ACT=STOP_WRITING_PAGES 已过收敛点"
                    f"（{phase}）：禁止再写任何新页/补页，立即按下方 NEXT= 全量 assemble "
                    "并以「阶段性草稿」交付，未完成页与原因写入交付说明",
                    file=sys.stderr,
                )
        # 已开写后若 QA 含 DECK_SCOPE：禁中途整本 merge，继续写页或页够 assemble
        qa_path = project / ".temp" / "qa-issues.json"
        if confirmed.is_file() and qa_path.is_file():
            try:
                qa_blob = qa_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                qa_blob = ""
            if "DECK_SCOPE" in qa_blob or "计页页" in qa_blob:
                if force_assemble:
                    print(
                        "NOTE=DECK_SCOPE 已记 QA_OPEN，不挡 FULL_ASSEMBLE_NOW",
                        file=sys.stderr,
                    )
                else:
                    print(
                        "ACT=DECK_SCOPE 已开写：禁止中途 merge/save_outline 凑档；"
                        "继续本页 HTML/--check-only 或页够 assemble（超档只记 QA）",
                        file=sys.stderr,
                    )
        if not confirmed.is_file():
            # 质量：缺确认标记时脚本直接落盘默认开写锚（弱模型不靠自觉）
            next_line = mark_quality_pages_confirmed(project, page="1")
            if not next_line.startswith("NEXT="):
                next_line = f"NEXT={next_line}"
            print("REASON=quality_auto_start_write")
            print(next_line)
            print(_todo_status(stage="tail"))
            print("TODO_HINT=1–2 completed | 默认开写已落盘 → 执行 NEXT=")
            return 0
        tmpl_default = str(getattr(args, "template", None) or "biz")
        check_cmd = _quality_check_only_cmd(
            project, skill, py, template=tmpl_default
        )
        if not has_html or have_html <= 0:
            layout_1 = layout_brief_name(1)
            html_1 = html_content_name(1)
            next_line = (
                f"NEXT=只许 Write layout/{layout_1}（design_note；禁止 page_c01.json）"
                f"或本页 image-plan 并填图 → "
                f"html_output/{html_1} → {check_cmd}；"
                "旧 validate/patch 锚作废；CHECK=PASS_SOFT/MISSING_LATER_PAGE 禁改页；"
                "禁 save_outline 倒退"
            )
            print("REASON=quality_html_missing")
            print(next_line)
            write_next_step(
                project,
                "quality-html · 已确认 · 缺首屏 HTML",
                next_line,
                todos="Todo4 in_progress",
            )
            print(_todo_status(stage="tail"))
            print("TODO_HINT=写 design_note/image-plan → HTML → check-only")
            return 0
        # 计划页写完 / timebox 救援窗口 → 强制一次 assemble
        if force_assemble:
            next_line = pin_quality_full_assemble_next(
                project,
                template=tmpl_default,
                have=have_html,
                expected=expected_pages,
                py=py,
            )
            reason = (
                "quality_html_complete_assemble_once"
                if expected_pages > 0 and have_html >= expected_pages
                else "quality_html_coverage_assemble_once"
            )
            if phase in {"past_build", "past_review", "past_rescue"}:
                reason = f"{reason}_timebox_{phase}"
            print("ACT=FULL_ASSEMBLE_NOW")
            print(f"REASON={reason}")
            print(f"HTML_HAVE={have_html} HTML_EXPECTED={expected_pages}")
            print(next_line)
            print(_todo_status(stage="tail"))
            print("TODO_HINT=一次 assemble → 回报路径（Soft 不挡交付）")
            return 0
        # 未够页：下一缺号；禁止倒退大纲
        next_c = "c01"
        try:
            for i in range(1, max(expected_pages, 99) + 1):
                cand = f"c{i:02d}"
                if cand not in existing_stems:
                    next_c = cand
                    break
            else:
                next_c = "done"
        except Exception:
            next_c = "c01"
        if next_c == "done":
            next_line = pin_quality_full_assemble_next(
                project,
                template=tmpl_default,
                have=have_html,
                expected=expected_pages,
                py=py,
            )
            print("ACT=FULL_ASSEMBLE_NOW")
            print("REASON=quality_html_complete_assemble_once")
            print(next_line)
            print(_todo_status(stage="tail"))
            print("TODO_HINT=一次 assemble → 回报路径")
            return 0
        next_idx = content_page_index(next_c)
        layout_n = layout_brief_name(next_idx)
        html_n = html_content_name(next_idx)
        if empty_chapters:
            # 整章 0 页：先补这一章（顺序仍是缺号最靠前那页，但要说清为什么不能收尾）
            for item in empty_chapters:
                print(item, file=sys.stderr)
            print(
                "ACT=WRITE_MISSING_CHAPTER：还有整章一页未写（章节页后面直接跟尾页），"
                "不许收尾；继续按 NEXT= 写缺号页，补满该章再 assemble",
                file=sys.stderr,
            )
        next_line = (
            f"NEXT=只许 Write layout/{layout_n}（design_note；禁止 page_c{next_idx:02d}.json）"
            f"或本页 image-plan → "
            f"html_output/{html_n} → {check_cmd}；"
            "仅 THIS_PAGE_HARD 改本页；MISSING_LATER_PAGE/DECK_SCOPE/PASS_SOFT/WARN "
            "禁改页禁第4轮；禁反复 assemble；"
            "禁 save_outline --replace-ok 倒退；旧 validate 锚作废"
        )
        print(f"REASON=quality_next_page_{next_c}")
        print(f"HTML_HAVE={have_html} HTML_EXPECTED={expected_pages}")
        print(next_line)
        write_next_step(
            project,
            f"quality-html · 页={next_idx}",
            next_line,
            todos="Todo4 in_progress",
        )
        print(_todo_status(stage="tail"))
        print("TODO_HINT=本页 design_note → HTML → check-only → 下一页（页够则 assemble）")
        return 0

    hung = _hung_count(outline)
    print("STAGE=tail")
    print(f"HUNG={hung} LAYOUT_RAW={int(_nonempty(layout))} IMG_DESC={int(_nonempty(img_desc))}")

    # 0920 断点感知：_patch_all.json 已写好但还没应用（mtime 比 outline 新 =
    # 压缩/断流打断了「Write patch → 跑 patch_outline」之间）——直接给应用
    # 命令，省恢复时重写一轮。patch 应用后 outline mtime 反转，本分支自动失效
    # （与 save_outline --append-pages 的 fresh/stale 过滤同一 mtime 语义）。
    patch_all = project / "_patch_all.json"
    try:
        patch_pending = (
            patch_all.is_file()
            and patch_all.stat().st_mtime > outline.stat().st_mtime
        )
    except OSError:
        patch_pending = False
    if patch_pending:
        print("REASON=patch_pending")
        next_line = (
            f'NEXT=# _patch_all.json 已写好未应用——直接: '
            f'{py} "{skill / "patch_outline.py"}" --project "{project}" --patch-file'
        )
        print(next_line)
        write_next_step(
            project,
            "步骤2 批修文件已就绪（_patch_all.json 待应用，勿重写）",
            next_line,
            todos="Todo2 in_progress",
        )
        print(_todo_status(stage="outline"))
        print("TODO_HINT=1 completed | 2 in_progress | 3–6 pending")
        return 0

    # 覆盖率/保真：写作指引而非脚本门；离线诊断走 CLI coverage_gate.py。

    # Hollow schema after patch rollback — script heal via pipeline_tail (F)
    try:
        from postprocess import hollow_points_pages, read_json

        data = read_json(outline)
        hollow = hollow_points_pages(data)
        if hollow:
            print(f"HOLLOW_PAGES={','.join(str(n) for n in hollow)}")
            print(
                "NEXT="
                f'{sys.executable} "{skill / "pipeline_tail.py"}" --project "{project}" '
                f"--fix-hangs  # 仅 remount；勿跑全量 validate/scaffold"
            )
            print("REASON=hoist_points")
            print(_todo_status(stage="tail"))
            print("TODO_HINT=1–2 completed | --fix-hangs only → assemble")
            return 0
    except Exception:
        pass

    # Finer NEXT — glue only; does not change hang floor / VL / dense.
    # 用户已选配图张数时不再按抽出图张数提示补挂。
    floor = 0
    eligible_n = 0
    skip_floor = False
    try:
        from user_constraints import user_chose_image_count

        skip_floor = user_chose_image_count(project)
    except Exception:
        skip_floor = False
    if skip_floor:
        print("ELIGIBLE_FLOOR=skipped image_option set")
    else:
        try:
            from image_eligibility import list_eligible_names, must_hang_floor

            eligible = list_eligible_names(project)
            eligible_n = len(eligible)
            floor = must_hang_floor(eligible_n)
            try:
                from postprocess import (
                    _hang_capacity_page_count,
                    content_pages,
                    read_json,
                )

                outline = read_json(project / "outline.json")
                pages = content_pages(outline)
                layout_lines = None
                raw = project / "layout_raw.txt"
                if raw.is_file():
                    layout_lines = [
                        ln.strip()
                        for ln in raw.read_text(encoding="utf-8").splitlines()
                        if ln.strip() and not ln.strip().startswith("#")
                    ]
                tpl = ""
                tpath = project / "template.txt"
                if tpath.is_file():
                    tpl = tpath.read_text(encoding="utf-8").strip()
                capacity = _hang_capacity_page_count(pages, layout_lines, tpl or None)
                floor = must_hang_floor(eligible_n, n_content=capacity)
            except Exception:
                pass
            print(f"ELIGIBLE={eligible_n} FLOOR={floor}")
        except Exception:
            pass

    if floor > 0 and hung < floor:
        print(
            "NEXT="
            f'{py} "{skill / "pipeline_tail.py"}" --project "{project}" --fix-hangs'
        )
        print("REASON=hang_floor")
        print(_todo_status(stage="tail"))
        print("TODO_HINT=1–2 completed | --fix-hangs only → 配图 → assemble")
        return 0

    if _nonempty(validate_last):
        raw = validate_last.read_text(encoding="utf-8", errors="replace")
        has_page_patch = any(
            ln.strip().startswith("PATCH=P") for ln in raw.splitlines()
        )
        if has_page_patch:
            print("VALIDATE_LAST<<")
            for line in raw.splitlines()[:12]:
                print(line)
            print("VALIDATE_LAST>>")
            next_line = None
            for line in raw.splitlines():
                s = line.strip()
                if s.startswith("NEXT="):
                    next_line = s
                    break
            if next_line and "pipeline_tail" not in next_line:
                print(next_line)
            else:
                print(
                    "NEXT="
                    f'{py} "{skill / "patch_outline.py"}" --project "{project}" '
                    f'--patch-file "_patch_all.json" → 过检后 assemble；禁全量 pipeline_tail'
                )
            print("REASON=validate_errors")
            print(_todo_status(stage="tail"))
            print("TODO_HINT=1–2 completed | patch ERROR 页 → assemble")
            return 0
        # Clean validate still writes PATCH=(no…) + THEN= — treat as ready for assemble.

    # 2.0 默认：配图后 assemble_html_deck（禁再指引 scaffold+convert 为主路径）
    mode = "fast"
    template = args.template
    delivery = "pptx"
    uc = project / "user_constraints.json"
    if not uc.is_file():
        uc = project.parent / "user_constraints.json"
    if uc.is_file():
        try:
            import json as _json

            u = _json.loads(uc.read_text(encoding="utf-8-sig"))
            if isinstance(u, dict):
                if u.get("mode") in ("fast", "quality"):
                    mode = str(u["mode"])
                if isinstance(u.get("template"), str) and u["template"].strip():
                    template = u["template"].strip()
                if u.get("delivery") == "html":
                    delivery = "html"
        except (OSError, ValueError, TypeError):
            pass

    assemble = (
        f'{py} "{skill / "assemble_html_deck.py"}" --project "{project}" '
        f"--mode {mode} --delivery {delivery} --template {template}"
    )
    if not _nonempty(img_desc):
        print(f"NEXT=# 步骤3 配图/图意（可 stub）后: {assemble}")
        print("REASON=need_image_plan_or_desc_then_assemble")
        print(_todo_status(stage="tail"))
        print("TODO_HINT=1–2 completed | 3 配图填槽 | 4–5 assemble | 6 回报")
        return 0

    print(f"NEXT={assemble}")
    print("REASON=assemble_2_0")
    print(_todo_status(stage="tail"))
    print("TODO_HINT=1–3 completed | 4–5 assemble_html_deck | 6 回报交付路径")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
