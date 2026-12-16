#!/usr/bin/env python3
"""One-shot step0+1: constraints + init_project + parse_all (no VL burn beyond parse stubs).

  # 一步完成 step0（约束落盘）+ step1（boot）——推荐
  python scripts/pipeline_boot.py --src <docx|pdf|...> --project <abs pptx_biz> \
      --delivery pptx --template biz --mode fast

  # 仅 step1（工程已有 user_constraints.json 时）
  python scripts/pipeline_boot.py --src <docx|pdf|...> --project <abs pptx_biz> --template biz

Stdout (machine-readable):
  PROJ=...
  SRC=...
  IMAGE_NAMES=...
  VARIANT_ALLOWLIST=二栏页-1,三栏页-2,...   # short; full list in variants_allow.txt
  OK: boot complete
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from image_eligibility import _list_rasters  # noqa: E402
from pipeline_state import (  # noqa: E402
    annotate_image_marker,
    append_source_map_write_act,
    load_img_desc_map,
    mark_outline_write_ready,
    write_img_cheat,
    write_next_step,
    write_outline_cheat,
    zero_part_next_line,
)
from variant_util import emit_variants_allowlist  # noqa: E402

_SCRIPTS = Path(__file__).resolve().parent


def _run(cmd: list[str]) -> None:
    print("+", " ".join(cmd), flush=True)
    proc = subprocess.run(cmd, cwd=str(_SCRIPTS))
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def _page_budget_line(project: Path) -> str | None:
    """步骤2 大纲工单：整本档位 → 「内容页 + 章数」上限（写手先看到数，不靠撞门）。

    算式唯一来源是 ``user_constraints.count_budget_pages``：用空大纲（无内容页、
    无章节）算出固定壳开销，剩余额度由「内容页 + 每章点亮」平分——因为
    ``lit_toc`` 模板每章实打实占一页，章数与内容页是同一笔预算。

    历史事故：模型只看到「质量默认 13–15」就写 12 页正文 + 5 章（= 19 计页），
    撞门后才回头合并，白烧一小时。上限必须在写 outline 之前给出。
    """
    try:
        from user_constraints import (
            count_budget_pages,
            is_html_delivery,
            load_user_constraints,
            resolve_page_budget,
        )

        c = load_user_constraints(project)
        if not c or c.get("_load_error"):
            return None
        lo, hi = resolve_page_budget(c)
        if lo is None or hi is None:
            return None
        template = str(c.get("template") or "").strip()
        fast = is_html_delivery(c) is False and (
            str(c.get("mode") or "").strip().lower() in {"fast", "快速", "快速模式"}
        )
        fixed = count_budget_pages(
            {"pages": [], "chapters": []},
            c,
            project=project,
            template=template,
            pptxgen_fast=fast,
        )
        quota = hi - fixed
        if quota <= 0:
            return (
                f"PAGE_BUDGET: 整本 {lo}–{hi} 页，但固定壳已占 {fixed} 页 — "
                "档位与模板不兼容，先调 page_preset 再写大纲"
            )
        if fast:
            return (
                f"PAGE_BUDGET: 整本计页 {lo}–{hi}；封面/尾页/目录等固定壳 {fixed} 页 "
                f"→ **内容页 ≤{quota}**（快速档不出点亮页；超了 save_outline 直接拒收）"
            )
        return (
            f"PAGE_BUDGET: 整本计页 {lo}–{hi}；固定壳（封面/尾页/目录）{fixed} 页 "
            f"→ **内容页 + 章数 ≤{quota}**（每章点亮占一页；"
            f"例：{max(1, quota // 3)} 章 → 内容页 ≤{quota - max(1, quota // 3)}；"
            f"超了 save_outline 直接拒收）"
        )
    except Exception as exc:  # noqa: BLE001 — 预算行缺失不挡流程，门仍会拦
        print(f"WARN: page-budget line unavailable: {exc}", file=sys.stderr)
        return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", type=Path, required=True)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--template", default="biz")
    ap.add_argument(
        "--delivery",
        default=None,
        help="html|pptx — 传入时本脚本同时完成 step0（写 user_constraints.json）",
    )
    ap.add_argument(
        "--mode",
        default=None,
        help="仅排版必填 fast|quality；网页勿传或仅 quality（与 step0_commit 同口径）",
    )
    args = ap.parse_args()

    src = args.src.resolve()
    project = args.project.resolve()
    # Always emit skill root from __file__ so agents never re-join USERPROFILE
    # with electron-dev\\openwork-dev-data\\home (dev remaps USERPROFILE into that home).
    print(f"SKILL_ROOT={_SCRIPTS.parent}")
    if not src.is_file():
        hint = ""
        if not args.src.is_absolute():
            hint = (
                "（检测到相对路径：引擎 bash 的 CWD 不是会话目录，相对 --src 解析"
                "会落错地方——改用附件绝对路径一步重跑，勿猜子目录/勿连续试探）"
            )
        print(f"ERROR: src not found: {src}{hint}", file=sys.stderr)
        return 2

    # P2-省一跳：--delivery 传入时一步完成 step0（约束落盘），不再单独跑
    # step0_commit.py 子进程（同一进程内直接调 build/write，省一次启动+往返）。
    if args.delivery:
        try:
            from step0_commit import build_constraints, write_constraints

            payload = build_constraints(
                delivery=args.delivery,
                template=args.template,
                mode=args.mode,
            )
            path = write_constraints(project, payload)
            print(f"OK: wrote {path}")
            print(
                f"OK: delivery={payload.get('delivery', 'pptx')} mode={payload['mode']} "
                f"template={payload['template']}"
            )
        except ValueError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2

    project.mkdir(parents=True, exist_ok=True)
    try:
        from pipeline_state import ensure_timebox

        ensure_timebox(project)
    except Exception:
        pass
    py = sys.executable

    _run(
        [
            py,
            str(_SCRIPTS / "postprocess.py"),
            "--action",
            "init_project",
            "--project",
            str(project),
            "--template",
            args.template,
        ]
    )
    _run(
        [
            py,
            str(_SCRIPTS / "parse_all.py"),
            "--input",
            str(src),
            "--output",
            str(project),
        ]
    )

    images = sorted(_list_rasters(project / "images"), key=lambda p: p.name.lower())
    name_list = [p.name for p in images]
    names = ",".join(name_list)
    # Persist for step2 — agent Read this file instead of Get-ChildItem images/ or skill refs
    (project / "image_names.txt").write_text(
        ("\n".join(name_list) + ("\n" if name_list else "")),
        encoding="utf-8",
    )
    vpath, short = emit_variants_allowlist(project)
    # 步骤2 体量脚手架：分桶告诉模型每页承接哪些 L 行段（原句照抄的机械答案）
    try:
        from coverage_gate import source_map

        smap = source_map(project)
    except Exception as exc:  # noqa: BLE001
        smap = None
        print(f"WARN: source_map unavailable: {exc}", file=sys.stderr)
    if smap:
        # source_map = 料随页走：每页 L 行段 + verbatim 桶文本 + 图标记（含短题注）。
        # 只放事实（原文在哪），不放选句指令——内容取舍由模型自判。
        desc_map = load_img_desc_map(project)
        lines: list[str] = []
        for i, b in enumerate(smap["pages"], 1):
            lines.append(f"P{i:02d} L{b['start']}-L{b['end']} ({b['weight']}字)")
            # 料随页走: the verbatim per-page source lives HERE — copy points
            # straight from these lines, never re-Read source.txt full text.
            lines.append(f"  {b.get('text') or b['head']}")
            for m in b.get("markers") or []:
                lines.append(f"  {annotate_image_marker(str(m), desc_map)}")
        (project / "source_map.txt").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )
        append_source_map_write_act(project)
        print(
            f"SOURCE_BUDGET sentences={smap['sentences']} weight={smap['weight']} "
            f"carry_min={smap['carry_min']} est_pages={smap['est_pages']}"
        )
        print(f"SOURCE_MAP_FILE={project / 'source_map.txt'}")
        # 无 part 机制：不再打印 PARTS_PLAN
    print(f"PROJ={project}")
    print(f"SRC={src}")
    print(f"IMAGE_NAMES={names}")
    print(f"IMAGE_COUNT={len(images)}")
    print(f"IMAGE_NAMES_FILE={project / 'image_names.txt'}")
    print(f"VARIANT_ALLOWLIST={short}")
    print(f"VARIANT_FILE={vpath}")
    # stdout 只留动作链+关键数字：细则在 source_map.txt 与 _next_step.txt 里，
    # 模型每回合全量重发上下文，stdout 少一行死重就少一截耗时。
    cheat = write_outline_cheat(project)
    img_cheat = write_img_cheat(project)
    mark_outline_write_ready(project)
    budget_line = _page_budget_line(project)
    if budget_line:
        print(budget_line)
        try:
            with (project / "_outline_cheat.txt").open("a", encoding="utf-8") as fh:
                fh.write("\n" + budget_line + "\n")
        except OSError:
            pass
    print(f"OUTLINE_CHEAT={cheat}")
    print(f"IMG_CHEAT={img_cheat}")
    print(
        "OK: boot complete — Todo1 completed → "
        "① 可选 Read `_outline_cheat.txt`+`_img_cheat.txt`+`image_names.txt`"
        "（有 source_map 也可读一次；禁 examples/references/planning）→ "
        "② **下一工具必须是 Write outline.json**（薄清单：每页标题 + 3–5 条≤25 字要点，"
        "快速须含 page_motif；字数/条数不设 Soft；outline.md 由 save 自动派生不手写）→ "
        f'{sys.executable} {_SCRIPTS / "save_outline.py"} --project "{project}" '
        f'--from "{project / "outline.json"}" --replace-ok。'
        "无 outline.part*；下一工具跟 NEXT= 写大纲；"
        "出片后禁追 soffice/PDF。"
    )
    write_next_step(
        project,
        "步骤1 完成 → 步骤2：立刻 Write outline.json（md 由 save 派生）",
        "NEXT=下一工具必须 Write outline.json（outline.md 由 save 自动派生）→ "
        f'{sys.executable} {_SCRIPTS / "save_outline.py"} --project "{project}" '
        f'--from "{project / "outline.json"}" --replace-ok'
        "（质量大纲落盘后脚本自动开写锚）",
        todos="Todo1 completed；Todo2 in_progress",
    )
    # 同步一份「若已读完 source_map」的零 part 短链到 stdout，供模型抄
    print(zero_part_next_line(project))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
