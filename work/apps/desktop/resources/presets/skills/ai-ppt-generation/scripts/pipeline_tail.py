#!/usr/bin/env python3
"""Fast remount only (--fix-hangs). Full validate/scaffold/convert removed (2.0).

  python scripts/pipeline_tail.py --project <abs> --fix-hangs

Quality/html: always REFUSE → pipeline_run.
Without --fix-hangs: REFUSE → assemble_html_deck.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from image_eligibility import (  # noqa: E402
    is_dirty_raster,
    list_eligible_names,
    load_img_desc_map,
    must_hang_floor,
    _list_rasters,
)
from variant_util import (  # noqa: E402
    is_chrome_page,
    load_allowed_variants,
    normalize_variant,
)
from pipeline_state import write_next_step  # noqa: E402
from postprocess import (  # noqa: E402
    emit_validate_patch_hints,
    heal_outline_schema,
    sync_layout_raw,
)

_SCRIPTS = Path(__file__).resolve().parent


def _run(cmd: list[str], *, allow_nonzero: bool = False) -> int:
    print("+", " ".join(cmd), flush=True)
    proc = subprocess.run(cmd, cwd=str(_SCRIPTS))
    if proc.returncode != 0 and not allow_nonzero:
        raise SystemExit(proc.returncode)
    return proc.returncode


# 0922 B2：内容缺失类 ERROR 判定（降级出片的白名单）——其余（unknown
# variant / 表格数据 / 行数失配 / page_type / 章节结构）仍走硬错模型路由。
_CONTENT_DEFECT_PROBES = (
    "结构格子缺条",
    "薄点",
    "未满一行",
    "超版面容量",
    "desc 空薄",
    "slots-must-match",
    "短标题是通名",
    "hung image",
    "empty photo slot",
    "twin raster",
    "rasters will not paint",
)


def _split_content_defects(text: str) -> tuple[list[str], list[str]]:
    """Split ERROR lines into (hard, content-defect/soft)."""
    hard: list[str] = []
    soft: list[str] = []
    for ln in str(text or "").splitlines():
        s = ln.strip()
        if not s.startswith("ERROR"):
            continue
        if any(p in s for p in _CONTENT_DEFECT_PROBES):
            soft.append(s)
        else:
            hard.append(s)
    return hard, soft


def _run_capture(cmd: list[str]) -> tuple[int, str]:
    """Run and tee stdout/stderr; return (rc, combined text)."""
    print("+", " ".join(cmd), flush=True)
    proc = subprocess.run(
        cmd,
        cwd=str(_SCRIPTS),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.stdout:
        sys.stdout.write(proc.stdout)
        sys.stdout.flush()
    if proc.stderr:
        sys.stderr.write(proc.stderr)
        sys.stderr.flush()
    return proc.returncode, out



def _load_outline(project: Path) -> dict:
    path = project / "outline.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        print(
            f"ERROR: outline.json invalid JSON — 改 outline.json 后: "
            f'{sys.executable} {_SCRIPTS / "save_outline.py"} '
            f'--project "{project}" --from "{project / "outline.json"}" --replace-ok '
            f"（禁 --auto-parts；{exc.msg}）",
            file=sys.stderr,
        )
        raise SystemExit(2) from exc
    if not isinstance(data, dict):
        print("ERROR: outline.json root must be object", file=sys.stderr)
        raise SystemExit(2)
    return data


def _template_args(project: Path) -> list[str]:
    """Pass the user's template.txt. Do not let postprocess default to cmit."""
    tfile = project / "template.txt"
    if not tfile.is_file():
        return []
    lines = [ln.strip() for ln in tfile.read_text(encoding="utf-8-sig").splitlines() if ln.strip()]
    if not lines:
        return []
    return ["--template", lines[0]]


def _save_outline(project: Path, data: dict) -> None:
    path = project / "outline.json"
    for p in data.get("pages") or []:
        if isinstance(p, dict):
            p.pop("_no_default_variant", None)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _pages(data: dict) -> list:
    pages = data.get("pages") or data.get("slides") or []
    return pages if isinstance(pages, list) else []


def _hung_names(data: dict) -> set[str]:
    """Basenames hung on content pages — SSOT via postprocess.page_hung_image_names."""
    from postprocess import page_hung_image_names

    names: set[str] = set()
    for page in _pages(data):
        if not isinstance(page, dict):
            continue
        names |= page_hung_image_names(page)
    return names


def _page_has_image(page: dict) -> bool:
    from postprocess import page_hung_image_names

    return bool(page_hung_image_names(page) if isinstance(page, dict) else set())


def _move_dirty_only(project: Path) -> int:
    images = project / "images"
    unused = images / "_unused"
    unused.mkdir(parents=True, exist_ok=True)
    desc = load_img_desc_map(project)
    moved = 0
    for path in _list_rasters(images):
        meta = desc.get(path.name) if isinstance(desc.get(path.name), dict) else None
        if not is_dirty_raster(path.name, meta):
            continue
        dest = unused / path.name
        if dest.exists():
            continue
        shutil.move(str(path), str(dest))
        moved += 1
        print(f"DIRTY→_unused: {path.name}")
    return moved


def _normalize_variants(data: dict) -> list[str]:
    """Normalize page variants in-place; return layout_raw lines + collect errors."""
    allowed = load_allowed_variants()
    lines: list[str] = []
    errors: list[str] = []
    for i, page in enumerate(_pages(data)):
        if not isinstance(page, dict):
            continue
        if is_chrome_page(page):
            # clear bogus English chrome markers from variant field for validators
            for key in ("variant", "layout", "page_motif", "motif"):
                raw = page.get(key)
                if isinstance(raw, str) and raw.strip().lower() in {
                    "cover",
                    "toc",
                    "closing",
                    "end",
                    "ending",
                }:
                    page.pop(key, None)
            continue
        raw = (
            page.get("variant")
            or page.get("layout")
            or page.get("page_motif")
            or page.get("motif")
        )
        canon, err = normalize_variant(str(raw) if raw is not None else None, allowed)
        if err in {"missing variant", "empty variant"}:
            # Align with save_outline: do not invent 二栏页-1; soft-skip so remount can persist.
            print(
                f"WARN: P{i+1} {err} — validate will ERROR; not auto-picking a layout",
                file=sys.stderr,
            )
            continue
        if err:
            errors.append(f"P{i+1}: {err}")
            continue
        if canon:
            page["variant"] = canon
            lines.append(canon)
    if errors:
        print("ERROR: variant normalize failed:", file=sys.stderr)
        for e in errors:
            print(" ", e, file=sys.stderr)
        raise SystemExit(2)
    return lines


def _write_layout_raw(project: Path, lines: list[str]) -> None:
    if not lines:
        print(
            "ERROR: no content variants for layout_raw.txt — set page.variant to 二栏页-1 等",
            file=sys.stderr,
        )
        raise SystemExit(2)
    path = project / "layout_raw.txt"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"OK: layout_raw.txt lines={len(lines)}")


def _write_layout_raw_fallback(project: Path, data: dict) -> bool:
    """Last resort when sync_layout_raw got nothing (should be rare)."""
    lines = _normalize_variants(data)
    if not lines:
        return False
    _write_layout_raw(project, lines)
    return True


def _short_img(name: str) -> str:
    """v1.3.3 上下文瘦身：诊断行文件名截短（s1_<40字长前缀>_image_10.jpg → img10.jpg）。

    HANG_DIAG/SLOT_MATCH_MOUNT 是纯信息行（挂载已由脚本完成，模型无需按全名
    行动）；活单实测这两段长名重复 12+ 次白烧 3-4k 上下文。全名仍可从
    image_names.txt 查到。"""
    import re as _re
    m = _re.search(r"_(image_\d+)\.(\w+)$", name)
    return f"{m.group(1).replace('image_', 'img')}.{m.group(2)}" if m else name


def _fix_hangs(project: Path, data: dict) -> int:
    """Semantic remount to hang floor (no blind rotation).

    用户已选配图张数时不再按抽出图张数补挂。

    1) VL gap-fill: eligible-unhung images without any desc get VL first
       (within AIPPT_VL_MAX) — semantics BEFORE mounting, not after.
    2) keyword-gated mount onto spare photo slots (F-93 machinery,
       desc_source-aware min_hits). Zero-match images stay idle (WARN).
    3) still below floor -> postprocess._autofix_hang_more_user_images
       upgrades absorbable 0-slot pages (same keyword gate, rollback-safe).
    """
    from user_constraints import user_chose_image_count

    if user_chose_image_count(project):
        print("OK: image_option set; skip hang floor")
        return 0

    from postprocess import (
        _DESC_GATE_STOP,
        _autofix_hang_more_user_images,
        _hang_capacity_page_count,
        _page_can_absorb_photo,
        _photo_slot_count,
        _text_keywords,
        expand_variant,
        page_hung_image_names,
    )

    eligible = list_eligible_names(project)
    content = [p for p in _pages(data) if isinstance(p, dict) and not is_chrome_page(p)]
    # Prefer layout_raw if present for capacity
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
    capacity = _hang_capacity_page_count(content, layout_lines, tpl or None)
    floor = must_hang_floor(len(eligible), n_content=capacity)
    hung = _hung_names(data)
    desc_map = load_img_desc_map(project)

    def _meta(n: str) -> dict:
        m = desc_map.get(n)
        return m if isinstance(m, dict) else {}

    def _desc(n: str) -> str:
        return str(_meta(n).get("desc") or "").strip()

    def _min_hits(n: str) -> int:
        # F-93 parity: filename-source descs are weaker -> stricter gate
        return 3 if str(_meta(n).get("desc_source") or "").strip().lower() == "filename" else 2

    def _page_variant(idx: int, page: dict) -> str:
        if layout_lines is not None and idx < len(layout_lines):
            raw_v = str(layout_lines[idx] or "").strip()
            if raw_v:
                return expand_variant(raw_v, tpl or None)
        return expand_variant(
            str(page.get("variant") or page.get("layout") or "").strip(), tpl or None
        )

    def _page_keywords(page: dict) -> set[str]:
        blob = [str(page.get("title") or ""), str(page.get("insight") or "")]
        for s in page.get("sections") or []:
            if isinstance(s, dict):
                blob.append(str(s.get("section_title") or ""))
                blob.extend(str(x) for x in (s.get("points") or []))
        return _text_keywords(" ".join(blob)) - _DESC_GATE_STOP

    # ------------------------------------------------------------------
    # 0921 提速②：per-page slot-mismatch pass — BEFORE the global-floor
    # early-return. Live case (ses_f3d117cf): global floor met, yet 8 pages
    # used photo variants with 0 images; the miss surfaced only at validate
    # (post-VL, post-compaction) and cost a whole repair wave. Resolve it
    # mechanically here, while turns are still cheap: keyword-gated mount
    # from the unused pool onto photo-variant pages whose hung < slots.
    # Zero-match stays for the gate (no blind mount).
    mismatch_mounted = 0
    cand0 = [n for n in eligible if n not in hung and _desc(n)]
    for i, page in enumerate(content):
        v = _page_variant(i, page)
        n_slots = _photo_slot_count(v, page=page)
        if n_slots <= 0:
            continue
        pk = _page_keywords(page)
        while len(page_hung_image_names(page)) < n_slots and cand0:
            best, best_hits = None, 0
            for n in cand0:
                hits = len((_text_keywords(_desc(n)) - _DESC_GATE_STOP) & pk)
                if hits > best_hits:
                    best, best_hits = n, hits
            if best is None or best_hits < _min_hits(best):
                break
            imgs = page.get("images")
            if not isinstance(imgs, list):
                imgs = []
            imgs.append(f"../images/{best}")
            page["images"] = imgs
            cand0.remove(best)
            mismatch_mounted += 1
            print(
                f"SLOT_MATCH_MOUNT: {_short_img(best)} -> page {page.get('title')!r} "
                f"(hits={best_hits}, source={_meta(best).get('desc_source') or '?'})"
            )
    if mismatch_mounted:
        hung = _hung_names(data)
        print(
            f"OK: slot-mismatch pass mounted {mismatch_mounted} image(s); "
            f"hung now {len(hung)}",
            file=sys.stderr,
        )

    if floor <= 0:
        print("OK: no eligible images — hang floor 0")
        return 0
    if len(hung) >= floor:
        print(f"OK: hang floor met hung={len(hung)} floor={floor}")
        return 0

    pool = [n for n in eligible if n not in hung]
    need = floor - len(hung)

    # 1) Stub gap-fill: pool images lacking any desc get size stubs
    #    (S0 doc captions / S1 strong filenames already sit in img_desc.json).
    no_desc = {n for n in pool if not str((desc_map.get(n) or {}).get("desc") or "").strip()}
    if no_desc:
        try:
            from describe_images import describe_dir

            print(f"stub gap-fill: {len(no_desc)} pool image(s) without desc", file=sys.stderr)
            describe_dir(project / "images", project / "img_desc.json", only_names=no_desc)
        except Exception as exc:  # noqa: BLE001
            print(f"WARN: stub gap-fill failed ({exc}); mounting with existing descs", file=sys.stderr)
        desc_map = load_img_desc_map(project)

    def _spare_slots(page: dict, variant: str) -> int:
        cap = _photo_slot_count(variant, page=page)
        if cap <= 0 and _page_can_absorb_photo(page, variant):
            cap = 1
        return cap - len(page_hung_image_names(page))

    # Only absorbable / photo-slot pages — never mount onto 表格/图表 faces
    targets = []
    for i, p in enumerate(content):
        v = _page_variant(i, p)
        if _photo_slot_count(v, page=p) > 0 or _page_can_absorb_photo(p, v):
            targets.append((i, p))
    if not targets:
        print(
            f"ERROR: hung={len(hung)} < floor={floor} but no absorbable/photo pages "
            f"to mount (capacity={capacity}). patch_outline 换有槽变体后再挂，"
            f"禁止挂到 表格/图表 页。",
            file=sys.stderr,
        )
        raise SystemExit(2)

    # pages without images first (spread), then pages with spare capacity
    targets.sort(key=lambda ip: 0 if not _page_has_image(ip[1]) else 1)

    # 2) keyword-gated mount onto spare slots
    candidates = [n for n in pool if _desc(n)]
    used = set(hung)
    added = 0
    idle_no_desc = [n for n in pool if not _desc(n)]
    for i, page in targets:
        if added >= need:
            break
        variant = _page_variant(i, page)
        pk = _page_keywords(page)
        while _spare_slots(page, variant) > 0 and candidates:
            best, best_hits = None, 0
            for n in candidates:
                dk = _text_keywords(_desc(n)) - _DESC_GATE_STOP
                hits = len(dk & pk)
                if hits > best_hits:
                    best, best_hits = n, hits
            if best is None or best_hits < _min_hits(best):
                break  # no semantic match for this page — leave slots empty
            imgs = page.get("images")
            if not isinstance(imgs, list):
                imgs = []
            imgs.append(f"../images/{best}")
            page["images"] = imgs
            candidates.remove(best)
            used.add(best)
            added += 1
            print(
                f"SEMANTIC_MOUNT: {best} -> page {page.get('title')!r} "
                f"(hits={best_hits}, source={_meta(best).get('desc_source') or 'vl'})"
            )
        if not candidates:
            break

    # 3) still below floor -> postprocess variant-upgrade autofix (gated, rollback-safe)
    if len(used) < floor:
        notes: list[str] = []
        try:
            _autofix_hang_more_user_images(
                project,
                content,
                notes,
                layout_lines=layout_lines,
                template=tpl or None,
            )
            for ln in notes:
                print(f"AUTOFIX: {ln}")
        except Exception as exc:  # noqa: BLE001
            print(f"WARN: autofix_hang_more failed: {exc}", file=sys.stderr)
        hung = _hung_names(data)

    idle = [n for n in pool if n not in hung]
    idle_zero_match = [n for n in idle if _desc(n)]
    if idle:
        print(
            f"WARN: {len(idle)} eligible image(s) idle: "
            f"zero-keyword-match {len(idle_zero_match)} 张"
            + (f"、无语义（VL 失败/超配额）{len(idle_no_desc)} 张" if idle_no_desc else ""),
            file=sys.stderr,
        )
    if len(hung) < floor:
        if added:
            # keep the semantic mounts already made — model patches the rest
            _save_outline(project, data)
            print(f"NOTE: {added} semantic mount(s) saved to outline.json", file=sys.stderr)
        print(
            f"ERROR: hung={len(hung)} < floor={floor}. 语义挂载后仍不足。"
            f"patch_outline 给对应页换有槽变体/挂 images[]，禁止整本重写。",
            file=sys.stderr,
        )
        raise SystemExit(2)
    print(f"OK: semantic mount added={added} hung_now={len(hung)} floor={floor}")
    return added


def _diagnose_hang(project: Path, data: dict) -> None:
    from user_constraints import user_chose_image_count

    if user_chose_image_count(project):
        print("HANG_DIAG: image_option set; hang floor not applied")
        return
    eligible = list_eligible_names(project)
    floor = must_hang_floor(len(eligible))
    hung = _hung_names(data)
    bare = [p.get("title") for p in _pages(data) if isinstance(p, dict) and not is_chrome_page(p) and not _page_has_image(p)]
    print(
        f"HANG_DIAG: eligible={len(eligible)} hung={len(hung)} floor={floor} "
        f"unhung={',' .join(_short_img(n) for n in eligible if n not in hung)}"
    )
    print(f"HANG_DIAG: pages_without_images={bare[:8]}")


# --- S5/S6 stage receipt + final acceptance (responsibility-split 2026-09-22) ---

_FINAL_RESULT = "_final_result.json"


def _append_stage(project: Path, stage: str, status: str, **fields) -> None:
    """Append a stage record to _final_result.json (same-stage rerun keeps only latest)."""
    path = project / _FINAL_RESULT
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


def _final_acceptance(project: Path, pptx: Path, validate_passed: bool) -> dict:
    """Terminal acceptance: done / degraded / incomplete + recoverable stage.

    Judgement only — never blocks a green export (0921 policy unchanged);
    the record is the consumable receipt for the client (C5 protocol).
    """
    try:
        pages = len(_pages(_load_outline(project)))
    except Exception:
        pages = 0
    defects = project / "_content_defects.txt"
    pptx_exists = pptx.is_file()
    pptx_nonempty = pptx_exists and pptx.stat().st_size > 50_000
    # S5 PPTX 内容检查：数 slide（真 convert 必有；0=空壳/损坏）
    slides = 0
    if pptx_exists:
        try:
            import zipfile

            with zipfile.ZipFile(pptx) as z:
                slides = sum(
                    1
                    for n in z.namelist()
                    if n.startswith("ppt/slides/slide") and n.endswith(".xml")
                )
        except Exception:  # noqa: BLE001
            slides = 0
    pptx_usable = pptx_nonempty and slides > 0
    # 0922 E批：回执保真字段——每页正文字数。空壳页（{t,d} 事故）当时回执
    # done/PASS，收片方无从发现；字数进回执后 89 字的"内容页"一眼可辨。
    page_text_chars: dict[str, int] = {}
    svg_dir = project / "svg_output"
    if svg_dir.is_dir():
        from xml.etree import ElementTree as _ET

        for f in sorted(svg_dir.glob("*.svg")):
            try:
                _root = _ET.parse(f).getroot()
            except Exception:  # noqa: BLE001 — 坏页由质量门报告，回执不崩
                continue
            page_text_chars[f.name] = sum(
                len((el.text or "").strip())
                for el in _root.iter()
                if str(el.tag).rsplit("}", 1)[-1] in {"text", "tspan"}
            )
    thin_pages = sorted(n for n, c in page_text_chars.items() if 0 < c < 150)
    checks = {
        "pptx_exists": pptx_exists,
        "pptx_nonempty": pptx_nonempty,
        "pptx_slides": slides,
        "pages": pages,
        "validate": "PASS" if validate_passed else "FAIL",
        "content_defects_downgraded": defects.is_file(),
        "page_text_chars": page_text_chars,
        "thin_pages_lt150": thin_pages,
    }
    missing: list[str] = []
    if not pptx_exists:
        missing.append("exports/*.pptx 未生成（convert 失败或未执行）")
    elif not pptx_nonempty:
        missing.append(f"pptx 过小（{pptx.stat().st_size}B），疑似空壳")
    elif not pptx_usable:
        missing.append("pptx 无 slide 页（zip 可读但 0 页），疑似损坏")
    if not validate_passed:
        missing.append("validate_outline/validate_layout 未过（权威清单=validate_last.txt）")
    if defects.is_file():
        missing.append("内容缺失类 ERROR 降级出片（留痕 _content_defects.txt）")
    if pptx_usable and validate_passed:
        status = "degraded" if defects.is_file() else "done"
    else:
        status = "incomplete"
    recoverable = None
    if status == "incomplete":
        recoverable = "validate" if not validate_passed else "convert"
    fin = {
        "stage": "export",
        "status": status,
        "final_file": str(pptx) if pptx_exists else None,
        "checks": checks,
        "missing": missing,
        "recoverable_stage": recoverable,
    }
    path = project / _FINAL_RESULT
    data: dict = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}
    data["final"] = fin
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    return fin


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--skip-vl", action="store_true")
    ap.add_argument(
        "--fix-hangs",
        action="store_true",
        help="Only remount+normalize variants+write layout_raw (no VL/scaffold)",
    )
    ap.add_argument("--output", type=Path)
    args = ap.parse_args()

    project = args.project.resolve()
    outline_path = project / "outline.json"
    if not outline_path.is_file() or outline_path.stat().st_size <= 0:
        print("ERROR: outline.json missing — finish step2 save_outline first", file=sys.stderr)
        return 2

    # 2.0 主路径 = assemble_html_deck；全量 validate/scaffold/convert 退役。
    # 质量：任何调用都拒。快速：仅允许 --fix-hangs remount；全量亦拒（除非 AIPPT_ALLOW_LEGACY_TAIL=1）。
    try:
        from pipeline_state import (
            is_quality_delivery,
            purge_stale_legacy_progress,
            write_next_step as _wns,
        )

        py_r = sys.executable
        skill_r = Path(__file__).resolve().parent
        quality = is_quality_delivery(project)
        if quality or not args.fix_hangs:
            purge_stale_legacy_progress(project)
            if quality:
                next_line = (
                    "NEXT="
                    f'{py_r} "{skill_r / "pipeline_run.py"}" --project "{project}"'
                    "  # 质量禁 pipeline_tail；原样执行 NEXT="
                )
                print(
                    "REFUSE: quality/html — pipeline_tail 不是 2.0 主路径",
                    file=sys.stderr,
                )
                stage = "质量：拒 pipeline_tail → pipeline_run"
            else:
                next_line = (
                    "NEXT="
                    f'{py_r} "{skill_r / "assemble_html_deck.py"}" --project "{project}" '
                    f"--mode fast  # 仅 --fix-hangs；全量 tail 已删"
                )
                print(
                    "REFUSE: full pipeline_tail deleted — use assemble or --fix-hangs",
                    file=sys.stderr,
                )
                stage = "快速：拒全量 tail → assemble"
            print(next_line)
            _wns(project, stage, next_line, todos="禁旧 SVG 链")
            return 2
    except Exception:
        pass

    py = sys.executable
    moved = _move_dirty_only(project)
    print(f"OK: dirty moved={moved}")

    data = _load_outline(project)
    for note in heal_outline_schema(data):
        print(f"WARN: {note}")
    _diagnose_hang(project, data)
    _fix_hangs(project, data)
    # Persist remount before variant normalize — missing variant must not discard hangs.
    _save_outline(project, data)
    _normalize_variants(data)
    _save_outline(project, data)
    lines = sync_layout_raw(project, data)
    if lines:
        print(f"OK: layout_raw.txt lines={len(lines)} (from page.variant)")
    elif not _write_layout_raw_fallback(project, data):
        print(
            "ERROR: no content variants for layout_raw.txt — set page.variant to 二栏页-1 等",
            file=sys.stderr,
        )
        return 2

    if args.fix_hangs:
        print(
            "OK: --fix-hangs done — next: assemble_html_deck（禁再跑全量 pipeline_tail）"
        )
        return 0

    print(
        "ERROR: full pipeline_tail (validate/scaffold/convert) 已删除；"
        "仅支持 --fix-hangs；主路径用 assemble_html_deck",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
