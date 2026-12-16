#!/usr/bin/env python3
"""0922 B1 挂图槽机械修复器：槽≠图残留的最后一道机械解（宽松档）。

分工（互补，不重写既有算法）：
- validate_layout 内 _autofix_f32_slot_variants 先跑变体改名（B3 后候选全部
  渲染器可认）；pipeline_tail --fix-hangs 先跑重挂到 floor；
- 本脚本只收尾剩下的硬失配，两类：
  1) 图>槽且无更高槽变体 → 闲图搬到缺图页（接收方=槽>图的错误页，搬完
     双方对齐）；语义置信=图名与目标页标题的 CJK bigram 重叠，拿不准=写
     _slot_model_tasks.txt 交模型微任务，绝不瞎搬（视觉效果红线）；
  2) 其余失配（接收方缺席等）→ 同样落 _slot_model_tasks.txt。

出口：0=失配全部机械对齐（已落 _patch_slots.json 并链 patch_outline）；
2=无事可做（本就全对齐）；3=存在机械解不开的页（模型微任务清单已写）。
环境开关：AIPPT_NO_AUTOFIX=1 时直接 rc=2（与 save 侧机械修复器同门）。
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import re
import subprocess
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))


def _bigrams(s: str) -> set[str]:
    cjk = re.findall(r"[\u4e00-\u9fff]", str(s or ""))
    return {cjk[i] + cjk[i + 1] for i in range(len(cjk) - 1)}


def _name_tokens(basename: str) -> str:
    """图名去扩展名/数字/下划线连线，留 CJK 与字母段做语义比对。"""
    stem = re.sub(r"\.[A-Za-z0-9]+$", "", str(basename or ""))
    return re.sub(r"[0-9_\-]+", " ", stem)


def main() -> int:
    ap = argparse.ArgumentParser(description="mechanically align photo slots with hung images")
    ap.add_argument("--project", required=True)
    args = ap.parse_args()
    project = Path(args.project)

    if __import__("os").environ.get("AIPPT_NO_AUTOFIX") == "1":
        return 2

    try:
        op = project / "outline.json"
        outline = json.loads(op.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError, UnicodeError) as exc:
        print(f"WARN: outline unreadable: {exc}", file=sys.stderr)
        return 2

    try:
        from outline_schema import get_outline_pages
        from postprocess import (
            _photo_slot_count,
            expand_variant,
            is_non_content_page,
            page_hung_image_names,
            photo_slot_coverage_errors,
        )
    except Exception as exc:  # noqa: BLE001 — 缺件=机械路不可用
        print(f"WARN: mech deps unavailable: {exc}", file=sys.stderr)
        return 2

    try:
        template = (project / "template.txt").read_text(encoding="utf-8-sig").strip() or None
    except OSError:
        template = None

    pages = get_outline_pages(outline) or []

    donors: list[tuple[int, dict, str, int, int]] = []  # (idx, page, variant, hung, slots)
    receivers: list[tuple[int, dict, str, int, int]] = []
    for i, page in enumerate(pages, 1):
        if not isinstance(page, dict) or is_non_content_page(page):
            continue
        variant = expand_variant(
            str(page.get("variant") or page.get("layout") or "").strip(), template
        )
        errs = photo_slot_coverage_errors(page, variant, f"P{i}")
        if not errs:
            continue
        hung = len(page_hung_image_names(page))
        slots = _photo_slot_count(variant, page=page)
        if slots <= 0 and hung > 0:
            receivers.append((i, page, variant, hung, 0))  # 0 槽带图：要么换变体要么挪走
        elif hung > slots:
            donors.append((i, page, variant, hung, slots))
        elif hung < slots:
            receivers.append((i, page, variant, hung, slots))

    if not donors and not receivers:
        print("OK: photo slots already aligned (nothing to do)", file=sys.stderr)
        return 2

    model_tasks: list[str] = []
    pages_patch: dict[str, dict] = {}
    receiver_pool = list(receivers)

    def _page_text(page: dict) -> str:
        blob = str(page.get("title") or page.get("page_title") or "")
        for sec in page.get("sections") or []:
            if isinstance(sec, dict):
                blob += str(sec.get("section_title") or sec.get("title") or "")
        return blob

    for idx, page, variant, hung, slots in donors:
        n_idle = hung - slots
        refs = [r for r in (page.get("images") or []) if isinstance(r, str) and r.strip()]
        keep, idle = refs[:slots], refs[slots:]
        if len(idle) < n_idle:
            idle = idle or refs[slots:]
        if not idle:
            model_tasks.append(
                f"P{idx}（{variant}，{hung} 图/{slots} 槽）：闲图在 section.img 而非 page.images，"
                "请人工/模型把多余 section.img 挪到缺图页"
            )
            continue
        idle_names = [Path(r).name for r in idle]
        taken: list[str] = []  # 本次真正搬去接收页的 refs
        rest_idle = list(idle)
        while receiver_pool and rest_idle:
            ridx, rpage, rvariant, rhung, rslots = receiver_pool[0]
            spare = (rslots - rhung) if rslots > 0 else 0
            if spare <= 0:
                receiver_pool.pop(0)
                continue
            take, rest_idle = rest_idle[:spare], rest_idle[spare:]
            for ref in take:
                name = Path(ref).name
                # 语义置信：图名与接收页文本无 CJK bigram 重叠 → 不瞎搬
                if not (_bigrams(_name_tokens(name)) & _bigrams(_page_text(rpage))):
                    model_tasks.append(
                        f"P{idx} 闲图 {name} 与缺图页 P{ridx}（{_page_text(rpage)[:24]}）语义不匹配——"
                        "请确认是否搬运或换页"
                    )
                    continue
                new_ref = f"../images/{name}"
                taken.append(ref)
                rp = pages_patch.setdefault(str(ridx), {})
                imgs = [r for r in (rpage.get("images") or []) if isinstance(r, str)]
                if new_ref not in imgs:
                    imgs.append(new_ref)
                rp["images"] = imgs
                for sec in rpage.get("sections") or []:
                    if not isinstance(sec, dict) or str(sec.get("img") or "").strip():
                        continue
                    t = str(sec.get("section_title") or sec.get("title") or "").strip()
                    if t:
                        rp.setdefault("sections", {})[t] = {"img": new_ref}
                    break
                rhung += 1
            receiver_pool[0] = (ridx, rpage, rvariant, rhung, rslots)
            if rhung >= rslots:
                receiver_pool.pop(0)
        # donor 侧：只把真正搬走的图移出 page.images（F-55 用户挂载是地板，
        # 绝不丢）；指向已搬图的 section.img 置空
        dp = pages_patch.setdefault(str(idx), {})
        dp["images"] = [r for r in (keep + rest_idle) if r not in taken]
        taken_names = {Path(r).name for r in taken}
        for sec in page.get("sections") or []:
            if not isinstance(sec, dict):
                continue
            img = sec.get("img")
            if isinstance(img, str) and img and Path(img).name in taken_names:
                t = str(sec.get("section_title") or sec.get("title") or "").strip()
                if t:
                    dp.setdefault("sections", {})[t] = {"img": ""}
        if rest_idle:
            model_tasks.append(
                f"P{idx}（{variant}）：{len(rest_idle)} 张闲图无缺图页可收——"
                "模型微任务：为这些图选语义匹配的页挂载或确认弃用"
            )

    leftovers = [f"P{ri}（{rv}，{rh} 图/{rs} 槽）缺图且无闲图可收" for ri, _, rv, rh, rs in receiver_pool]
    model_tasks.extend(leftovers)

    if model_tasks:
        mt = project / "_slot_model_tasks.txt"
        stamp = _dt.datetime.now().strftime("%Y-%m-%d %H:%M")
        mt.write_text(
            "\n".join([f"# 挂图槽机械修复器残留（{stamp}）——单点微任务，禁重读全文", *model_tasks])
            + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"WARN: {len(model_tasks)} 项槽失配机械解不开 → {mt}", file=sys.stderr)

    if pages_patch:
        patch = project / "_patch_slots.json"
        patch.write_text(
            json.dumps({"pages": pages_patch}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"OK: slot patch → {patch}", file=sys.stderr)
        proc = subprocess.run(
            [
                sys.executable,
                str(_SCRIPTS / "patch_outline.py"),
                "--project",
                str(project),
                "--patch-file",
                str(patch),
            ],
            cwd=str(_SCRIPTS),
        )
        if proc.returncode == 0:
            print("OK: fix_slots 机械对齐完成（patch_outline 复检通过）", file=sys.stderr)
            return 0
        return 3
    if model_tasks:
        return 3
    return 2


if __name__ == "__main__":
    sys.exit(main())
