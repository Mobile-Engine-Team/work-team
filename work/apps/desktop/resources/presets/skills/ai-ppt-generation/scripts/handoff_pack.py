#!/usr/bin/env python3
"""Copy a finished project to a handoff folder without changing slide quality (F-51).

Does NOT re-scaffold, re-convert, strip dense fields, or edit SVG.
Only copies artifacts needed for review / user delivery.

Usage:
  python scripts/handoff_pack.py --project <work_dir> --dest <Desktop/.../0810-1>
  python scripts/handoff_pack.py --project <work_dir> --dest <dir> --pptx <path/to.pptx>
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

# Files / dirs that constitute a reviewable handoff (effect-preserving copy).
COPY_FILES = (
    "outline.json",
    "layout_raw.txt",
    "template.txt",
    "spec_lock.md",
    "source.txt",
    "input.txt",
    "img_desc.json",
    "tables.json",
    "search_results.txt",
    "_final_result.json",
)

# Process-only files that must never be declared as deliverables (S7).
EXCLUDED_PROCESS = (
    "_patch_p*.json",
    "_patch_all.json",
    "_patch_manual.json",
    "_next_step.txt",
    "_content_defects.txt",
    "_slot_model_tasks.txt",
    "_tmp_*",  # 0928 A 批：诊断临时文件（cleanup_tmp_files 已挪 _trash/）
    "_trash",
    "outline.part*.json.txt",
    "validate_last.txt",
)
COPY_DIRS = (
    "layout",
    "svg_output",
    "images",
    "assets",
    "exports",
)


def _copy_file(src: Path, dst: Path) -> bool:
    if not src.is_file():
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    return True


def _copy_tree(src: Path, dst: Path) -> bool:
    if not src.is_dir():
        return False
    src_r, dst_r = src.resolve(), dst.resolve()
    if src_r == dst_r:
        raise ValueError(f"refusing to rmtree+copytree same path: {src_r}")
    try:
        dst_r.relative_to(src_r)
    except ValueError:
        pass
    else:
        raise ValueError(f"refusing to copy tree into itself: {src_r} → {dst_r}")
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    return True


def dest_conflicts_project(project: Path, dest: Path) -> str | None:
    """Return reason if ``dest`` would destroy project trees via rmtree copy.

    Blocks: dest == project; dest inside any COPY_DIRS (e.g. project/exports).
    Safe: a new sibling folder like ``project/handoff`` or any path outside project.
    """
    project = project.resolve()
    dest = dest.resolve()
    if dest == project:
        return "dest equals --project (would rmtree layout/svg_output/images into themselves)"
    for name in COPY_DIRS:
        root = (project / name).resolve()
        try:
            dest.relative_to(root)
        except ValueError:
            continue
        return f"dest is inside project/{name}/ (rmtree would wipe live artifacts)"
    return None


def handoff_pack(project: Path, dest: Path, pptx: Path | None = None) -> int:
    project = project.resolve()
    dest = dest.resolve()
    if not project.is_dir():
        print(f"ERROR: project not found: {project}", file=sys.stderr)
        return 1
    conflict = dest_conflicts_project(project, dest)
    if conflict:
        print(f"ERROR: unsafe handoff dest — {conflict}", file=sys.stderr)
        print(
            "  Use a separate folder (e.g. Desktop/0812 or <project>/handoff), "
            "not --project itself or layout/svg_output/images/assets/exports.",
            file=sys.stderr,
        )
        return 1
    dest.mkdir(parents=True, exist_ok=True)

    copied: list[str] = []
    missing: list[str] = []

    for name in COPY_FILES:
        if _copy_file(project / name, dest / name):
            copied.append(name)
        else:
            missing.append(name)

    for name in COPY_DIRS:
        try:
            if _copy_tree(project / name, dest / name):
                copied.append(name + "/")
            else:
                missing.append(name + "/")
        except ValueError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1

    # Prefer explicit pptx; else newest among project root + exports/
    pptx_src = pptx
    if pptx_src is None:
        cands = list(project.glob("*.pptx"))
        if (project / "exports").is_dir():
            cands += list((project / "exports").glob("*.pptx"))
        cands = sorted(
            (p for p in cands if p.is_file()),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        pptx_src = cands[0] if cands else None
    if pptx_src and pptx_src.is_file():
        _copy_file(pptx_src, dest / pptx_src.name)
        copied.append(pptx_src.name)
    else:
        missing.append("*.pptx")

    # S7 交付清单：最终交付（用户要的）与 supporting（评审材料）显式分离，
    # 过程文件列入 excluded——过程产物不能证明本轮完成。
    final_files = []
    if pptx_src and pptx_src.is_file():
        final_files.append(
            {"path": pptx_src.name, "bytes": pptx_src.stat().st_size, "role": "pptx"}
        )
    fr = project / "_final_result.json"
    final_status = None
    if fr.is_file():
        try:
            final_status = json.loads(fr.read_text(encoding="utf-8")).get("final", {}).get("status")
        except Exception:
            final_status = None
    deliverables = {
        "final": final_files,
        "final_result_status": final_status,
        "supporting": [c for c in copied if not c.endswith(".pptx")],
        "excluded_process": list(EXCLUDED_PROCESS),
        "note": "final=用户要求的最终交付；supporting=评审用支撑材料，不算交付完成",
    }
    (dest / "DELIVERABLES.json").write_text(
        json.dumps(deliverables, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n"
    )
    print(f"OK: DELIVERABLES.json final={len(final_files)} ({final_status or 'no _final_result.json'})")

    # Optional process docs if already present in project
    for name in ("执行过程日志.md", "执行过程报告.md", "对话过程记录.md"):
        if _copy_file(project / name, dest / name):
            copied.append(name)

    print(f"OK: handoff_pack → {dest}")
    print(f"  copied ({len(copied)}): {', '.join(copied)}")
    soft = [m for m in missing if m not in {"input.txt", "search_results.txt", "tables.json", "执行过程日志.md"}]
    if soft:
        print(f"  missing (non-fatal): {', '.join(missing)}")

    # Soft completeness hint — does not rewrite slides
    # normalize check
    have = set(copied)
    if "outline.json" not in have or "layout_raw.txt" not in have:
        print("WARN: outline/layout_raw missing — delivery may fail check_handoff", file=sys.stderr)
    if "svg_output/" not in have:
        print("WARN: svg_output missing — cannot regress delivery SVG", file=sys.stderr)
    if not any(x.endswith(".pptx") for x in copied):
        print(
            "WARN: no pptx copied — user has no slides file; "
            "DELIVERABLES.json final is EMPTY (rc=2, process files never count as delivery)",
            file=sys.stderr,
        )
        return 2
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--dest", type=Path, required=True, help="Handoff directory (created if needed)")
    ap.add_argument("--pptx", type=Path, default=None, help="Explicit pptx to copy")
    args = ap.parse_args()
    return handoff_pack(args.project, args.dest, args.pptx)


if __name__ == "__main__":
    raise SystemExit(main())
