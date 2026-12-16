#!/usr/bin/env python3
"""AIPPT Hard pipeline gates — artifact predicates (DeepInsight-style, skill-local).

Used by postprocess.py before skip-ahead actions. Also CLI:

  python scripts/pipeline_state.py assert --project <dir> --action ensure_img_desc
  python scripts/pipeline_state.py todos
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent

# 2.0.0 用户可见待办（与 SKILL Todo 对齐；禁止 scaffold+convert 旧文案）
PIPELINE_TODOS: tuple[str, ...] = (
    "解析源材料",
    "编写大纲并预挂图",
    "配图计划与填槽",
    "内容页成稿（质量写 HTML / 快速组版）",
    "组装导出成稿",
    "验收并回报交付路径",
)

# action → required artifacts (any missing → hard fail).
# layout_raw 不在此强制：可由 validate_layout 自己报错；避免「先 validate_outline」被误拦。
_ACTION_REQUIRES: dict[str, tuple[str, ...]] = {
    "ensure_img_desc": ("source.txt",),
    "describe_images": ("source.txt",),
    "normalize_outline": ("outline.json",),
    "repair_outline": ("outline.json",),
    "validate_outline": ("outline.json",),
    "validate_layout": ("outline.json",),
    "validate_grounding": ("outline.json",),
    "build_page_briefs": ("outline.json",),
    "scaffold_page": ("outline.json",),
    "scaffold_all_pages": ("outline.json",),
    "convert": ("outline.json",),
    "check_handoff": ("outline.json",),
}

# actions that must not run before parse has left source.txt
_NEEDS_PARSE = frozenset(_ACTION_REQUIRES.keys())

_RASTER_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}


def _exists_nonempty(path: Path) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def pages_per_part() -> int:
    """PARTS_PLAN 每 part 页数（默认 4；AIPPT_PAGES_PER_PART 可调 2–5）。"""
    try:
        n = int(os.environ.get("AIPPT_PAGES_PER_PART") or "4")
    except ValueError:
        n = 4
    return max(2, min(n, 5))


def outline_stall_seconds() -> int:
    """零 part 停滞阈值（秒）。AIPPT_OUTLINE_STALL_SEC 默认 90。"""
    try:
        n = int(os.environ.get("AIPPT_OUTLINE_STALL_SEC") or "90")
    except ValueError:
        n = 90
    return max(60, min(n, 900))


_CHEAT_NAME = "_outline_cheat.txt"
_IMG_CHEAT_NAME = "_img_cheat.txt"
_READY_AT_NAME = "_outline_write_ready_at"
_SOURCE_MAP_ACT = (
    "ACT=读完本文件后下一工具调用必须是 Write outline.json"
    "（同轮已读完 cheat/img_cheat/variants 则立刻 Write；禁止再 Read；"
    "禁止纯推理/长规划空转、禁止先在对话排完全稿；"
    "outline.md 由 save 自动派生，不手写）；"
    "禁 Read img_desc.json/examples/references/planning/source.txt；"
    "挂图看桶内 [image_file] + 工程根 _img_cheat.txt"
)


def write_outline_cheat(project: Path) -> Path:
    """工程内迷你字段 cheat（替代执行期读 examples/outline.json）。"""
    path = Path(project) / _CHEAT_NAME
    body = """# 大纲轻约束 cheat（boot 写出 · 禁 Read examples/references/planning）
# 主路径：Write 一份 outline.json → save_outline --from --replace-ok
# （outline.md 由 save 发布链自动派生到 .temp/，模型不手写）
# 无 outline.part* 机制（废止）
# 字数/条数：写作指引，不设 Soft WARN（脚本不校验）
# 快速另须：page_motif（statement/compare/table/kpi/…）+ 栏数对齐
# style_recipe 只能取 Sharp|Soft|Rounded|Pill 之一（写四值之一，不写别的）；
# biz/report/tech 等是模板 id，禁止写进 style_recipe
# 质量：完整分页大纲落盘后确认页清单再写 HTML；快速禁确认弹框
# boot→outline.json 前禁任何 question；挂图槽/真表仍硬
# 挂图：_img_cheat.txt / image_names.txt；路径 "../images/<basename>"
# 大纲落盘前禁 Read img_desc.json
{
  "title": "示例标题",
  "chapters": [{"title": "章一"}, {"title": "章二"}],
  "style_recipe": "Soft",
  "pages": [{
    "title": "页标题",
    "page_motif": "compare",
    "chapter": 1,
    "lead": "一句页脚结论",
    "sections": [
      {"section_title": "短题甲", "points": ["一句不超过二十五字的说明"]},
      {"section_title": "短题乙", "points": ["另一句不超过二十五字的说明"]}]
  }]
}
"""
    try:
        path.write_text(body, encoding="utf-8", newline="\n")
    except OSError:
        pass
    return path


_IMG_DESC_INLINE_MAX = 48


def load_img_desc_map(project: Path) -> dict[str, str]:
    """basename → 短题注（来自 img_desc.json）。"""
    import json

    src = Path(project) / "img_desc.json"
    out: dict[str, str] = {}
    if not src.is_file():
        return out
    try:
        data = json.loads(src.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return out
    if isinstance(data, dict):
        for name, meta in data.items():
            key = str(name).strip()
            if not key:
                continue
            desc = ""
            if isinstance(meta, dict):
                desc = str(meta.get("desc") or "").strip()
            elif isinstance(meta, str):
                desc = meta.strip()
            if desc:
                out[key] = desc.replace("\t", " ").replace("\n", " ")
            else:
                out.setdefault(key, "")
    elif isinstance(data, list):
        for item in data:
            if not isinstance(item, dict):
                continue
            key = str(item.get("file") or item.get("name") or "").strip()
            if not key:
                continue
            desc = str(item.get("desc") or "").strip().replace("\t", " ").replace("\n", " ")
            out[key] = desc
    return out


def truncate_img_desc(desc: str, *, max_len: int = _IMG_DESC_INLINE_MAX) -> str:
    d = (desc or "").strip()
    if len(d) <= max_len:
        return d
    return d[: max_len - 1] + "…"


def annotate_image_marker(marker: str, desc_map: dict[str, str]) -> str:
    """将 `[image_file] name.png` 扩成带短题注；已含 `|` 则不重复加。"""
    m = (marker or "").strip()
    if not m.startswith("[image_file]"):
        return m
    if " | " in m:
        return m
    rest = m[len("[image_file]") :].strip()
    # basename 取首段（避免已有杂讯）
    name = rest.split()[0] if rest else ""
    if not name:
        return m
    desc = truncate_img_desc(desc_map.get(name) or "")
    if not desc:
        # 尝试仅文件名匹配（路径尾）
        base = Path(name).name
        desc = truncate_img_desc(desc_map.get(base) or "")
    if not desc:
        return f"[image_file] {name}"
    return f"[image_file] {name} | {desc}"


def _page_buckets_from_source_map(project: Path) -> dict[str, list[str]]:
    """从 source_map 解析 basename → [P01, …]。"""
    import re

    smap = Path(project) / "source_map.txt"
    out: dict[str, list[str]] = {}
    if not smap.is_file():
        return out
    try:
        text = smap.read_text(encoding="utf-8")
    except OSError:
        return out
    cur = ""
    for line in text.splitlines():
        m = re.match(r"^(P\d{2})\b", line.strip())
        if m:
            cur = m.group(1)
            continue
        if "[image_file]" not in line or not cur:
            continue
        rest = line.split("[image_file]", 1)[1].strip()
        name = rest.split("|", 1)[0].strip().split()[0] if rest else ""
        if not name:
            continue
        out.setdefault(name, [])
        if cur not in out[name]:
            out[name].append(cur)
    return out


def write_img_cheat(project: Path) -> Path:
    """从 img_desc.json 抽一行一图迷你表（替代 0-part 期 Read 整份 img_desc）。"""
    root = Path(project)
    path = root / _IMG_CHEAT_NAME
    desc_map = load_img_desc_map(root)
    pages = _page_buckets_from_source_map(root)
    lines = [
        "# 图意 cheat（boot 写出 · 0 part 禁 Read img_desc.json；≥1 part 后可 Read 一次）",
        "# 格式: basename<TAB>P桶<TAB>desc；有图页优先配图变体；挂图路径 ../images/<basename>",
    ]
    names = list(desc_map.keys())
    if not names:
        nfile = root / "image_names.txt"
        if nfile.is_file():
            try:
                names = [n.strip() for n in nfile.read_text(encoding="utf-8").splitlines() if n.strip()]
            except OSError:
                names = []
    # 并入 map 里出现但 desc 缺失的图
    for n in pages:
        if n not in names:
            names.append(n)
    for name in names:
        desc = truncate_img_desc(desc_map.get(name) or "", max_len=80)
        buckets = ",".join(pages.get(name) or []) or "-"
        if desc:
            lines.append(f"{name}\t{buckets}\t{desc}")
        else:
            lines.append(f"{name}\t{buckets}")
    try:
        path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    except OSError:
        pass
    return path


def append_source_map_write_act(project: Path) -> None:
    """在 source_map.txt 文末钉 ACT=（压缩后仍在盘上）。"""
    smap = Path(project) / "source_map.txt"
    if not smap.is_file():
        return
    try:
        text = smap.read_text(encoding="utf-8")
    except OSError:
        return
    if "ACT=读完本文件后" in text and "Write outline.json" in text:
        return
    if not text.endswith("\n"):
        text += "\n"
    try:
        smap.write_text(text + _SOURCE_MAP_ACT + "\n", encoding="utf-8", newline="\n")
    except OSError:
        pass


def mark_outline_write_ready(project: Path) -> None:
    """boot 完成：记下可写 part 的时刻（供零 part 停滞检测）。"""
    from datetime import datetime, timezone

    path = Path(project) / _READY_AT_NAME
    try:
        path.write_text(
            datetime.now(timezone.utc).isoformat(), encoding="utf-8", newline="\n"
        )
    except OSError:
        pass


def zero_part_next_line(project: Path) -> str:
    """无 outline.json：下一工具必须 Write outline.json（md 由 save 派生）。"""
    root = Path(project)
    return (
        "NEXT=下一工具必须是 Write outline.json"
        "（薄清单：标题+短要点+page_motif；outline.md 由 save 自动派生不手写）→ "
        f'python scripts/save_outline.py --project "{root}" '
        f'--from "{root / "outline.json"}" --replace-ok'
        f"（挂图看 _img_cheat；质量 save 后脚本自动开写）"
    )



def refresh_zero_part_anchor(project: Path) -> tuple[str, bool]:
    """0 part 时刷新短 NEXT；若超过停滞阈值则 STALL=1。

    返回 (next_line, stalled)。
    """
    import time

    root = Path(project)
    next_line = zero_part_next_line(root)
    stalled = False
    ready = root / _READY_AT_NAME
    smap = root / "source_map.txt"
    t0: float | None = None
    if ready.is_file():
        try:
            from datetime import datetime

            t0 = datetime.fromisoformat(
                ready.read_text(encoding="utf-8").strip()
            ).timestamp()
        except Exception:  # noqa: BLE001
            t0 = None
    if t0 is None and smap.is_file():
        try:
            t0 = smap.stat().st_mtime
        except OSError:
            t0 = None
    if t0 is not None and (time.time() - t0) >= outline_stall_seconds():
        stalled = True
    write_next_step(
        root,
        (
            "步骤2 停滞（超时仍无大纲）→ 下一工具必须 Write outline.json"
            if stalled
            else "步骤2：下一工具必须 Write outline.json（md 由 save 派生）"
        ),
        next_line,
        todos="Todo1 completed；Todo2 in_progress",
    )
    return next_line, stalled


_LEGACY_ANCHOR_MARKERS = (
    "validate_last",
    "validate_outline",
    "validate_layout",
    "patch_outline",
    "_patch_all",
    "_patch_p",
    "pipeline_tail",
    "scaffold",
    "scaffold_all",
    "--action convert",
    "步骤4 validate",
)


def is_quality_delivery(project: Path) -> bool:
    """质量写页 / 网页演示路径（禁旧 validate/patch/scaffold 主路径）。"""
    try:
        from user_constraints import load_user_constraints

        uc = load_user_constraints(Path(project))
        mode = str(uc.get("mode") or "").strip().lower()
        delivery = str(uc.get("delivery") or "").strip().lower()
        return mode in {"quality", "质量", "质量模式"} or delivery == "html"
    except Exception:
        return False


def legacy_anchor_is_stale(text: str) -> bool:
    """``_next_step`` / NEXT= 是否仍指向旧 SVG validate/patch/scaffold 链。"""
    blob = (text or "").lower()
    return any(m.lower() in blob for m in _LEGACY_ANCHOR_MARKERS)


def purge_stale_legacy_progress(project: Path) -> list[str]:
    """质量/网页路径：过期 validate·patch 进度文件挪进 ``_trash/``，并清掉陈旧锚。

    ``_next_step.txt`` 由随后的 ``write_next_step`` 覆盖写入（不直接删后空窗）。
    不删用户未应用的 ``_patch_all.json`` 本体以外的契约——仅清会误导恢复的清单/提示。
    """
    root = Path(project)
    moved: list[str] = []
    trash = root / "_trash"
    try:
        trash.mkdir(parents=True, exist_ok=True)
    except OSError:
        return moved
    from datetime import datetime

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    victims = (
        root / "validate_last.txt",
        root / "_patch_hint.json",
        root / "_patch_manual.json",
        root / ".temp" / "validate_last.txt",
    )
    for src in victims:
        if not src.is_file():
            continue
        dest = trash / f"{stamp}__{src.name}"
        try:
            src.replace(dest)
            moved.append(src.name)
        except OSError:
            try:
                src.unlink()
                moved.append(src.name)
            except OSError:
                pass
    anchor = root / "_next_step.txt"
    try:
        if anchor.is_file() and legacy_anchor_is_stale(
            anchor.read_text(encoding="utf-8", errors="replace")
        ):
            dest = trash / f"{stamp}___next_step.stale.txt"
            try:
                anchor.replace(dest)
                moved.append("_next_step.txt")
            except OSError:
                try:
                    anchor.unlink()
                    moved.append("_next_step.txt")
                except OSError:
                    pass
    except OSError:
        pass
    return moved


def content_page_index(page: str | int | None) -> int:
    """内容页 1-based 序号。接受 ``1`` / ``page_1`` / ``c01`` / ``page_c01``。"""
    if isinstance(page, int):
        return max(1, page)
    raw = str(page or "1").strip().lower()
    m = re.match(r"^(?:page[_-]?)?c?(\d+)$", raw)
    if m:
        return max(1, int(m.group(1)))
    return 1


def layout_brief_name(page: str | int | None) -> str:
    """组装契约：``layout/page_<N>.json``（N=内容页序号，非 c01）。"""
    return f"page_{content_page_index(page)}.json"


def html_content_name(page: str | int | None) -> str:
    """内容页 HTML：``html_output/cNN.html``。"""
    return f"c{content_page_index(page):02d}.html"


def wrong_layout_brief_name(page: str | int | None) -> str:
    """历史误名（曾被 NEXT 推错）：``page_cNN.json``。"""
    return f"page_c{content_page_index(page):02d}.json"


def _load_outline(project: Path) -> dict:
    """读 outline.json（缺/坏时返回空 dict）；章节门与覆盖率共用一次解析。"""
    outline = Path(project) / "outline.json"
    if not outline.is_file():
        return {}
    try:
        data = json.loads(outline.read_text(encoding="utf-8-sig"))
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def outline_pages(project: Path) -> list[dict]:
    """读 outline.json 的 pages（缺/坏时返回空表）。章节门与覆盖率共用这一处。"""
    data = _load_outline(project)
    pages = None
    try:
        from outline_schema import get_outline_pages

        pages = get_outline_pages(data)
    except Exception:
        pages = None
    if not isinstance(pages, list):
        pages = data.get("pages") if isinstance(data, dict) else None
    if not isinstance(pages, list):
        return []
    return [page for page in pages if isinstance(page, dict)]


def outline_chapter_titles(project: Path) -> list[str]:
    """outline.chapters 的标题表（缺省空表）。"""
    chapters = _load_outline(project).get("chapters")
    if not isinstance(chapters, list):
        return []
    titles: list[str] = []
    for item in chapters:
        if isinstance(item, dict):
            titles.append(str(item.get("title") or "").strip())
        else:
            titles.append("")
    return titles


def content_page_written(html_dir: Path, name: str) -> bool:
    """这一页是否真的写了（文件存在且有内容）。

    空文件不算写完：组装会跳过 0 字节页，若收尾门把它算作「已写」，交付件
    就会少页而判据说「写齐了」。
    """
    path = Path(html_dir) / name
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def quality_html_coverage(project: Path) -> tuple[int, int, set[str]]:
    """返回 (已写 c*.html 数, outline 页数, stem 集合)；空文件不计入。"""
    html_dir = Path(project) / "html_output"
    existing: set[str] = set()
    if html_dir.is_dir():
        try:
            existing = {
                f.stem
                for f in html_dir.glob("c*.html")
                if f.is_file() and f.stat().st_size > 0
            }
        except OSError:
            existing = set()
    return len(existing), len(outline_pages(project)), existing


def empty_outline_chapters(project: Path) -> list[str]:
    """整章一页都没写 → 描述串（给 NEXT 排序用，不是收尾判据）。

    2026-10-29 实测：outline 10 页 4 章，写到 8 页时按覆盖率 0.8 收了尾，第 4 章
    两页一页未写，交付件于是变成「章节页后面直接跟尾页」。现在收尾只认「计划页
    全部写完」，本函数只负责说清「还差哪一章」，让写手先补空章。
    """
    pages = outline_pages(project)
    if not pages:
        return []
    titles = outline_chapter_titles(project)
    html_dir = Path(project) / "html_output"
    totals: dict[int, int] = {}
    written: dict[int, int] = {}
    for index, page in enumerate(pages, 1):
        try:
            chapter = int(page.get("chapter") or 1)
        except (TypeError, ValueError):
            chapter = 1
        chapter = max(1, chapter)
        totals[chapter] = totals.get(chapter, 0) + 1
        written.setdefault(chapter, 0)
        if content_page_written(html_dir, html_content_name(index)):
            written[chapter] += 1
    out: list[str] = []
    if not any(written.values()):
        return out  # 一页都没写：还没开始，不是"整章被跳过"
    for chapter in sorted(totals):
        if written.get(chapter, 0) > 0:
            continue
        title = titles[chapter - 1] if chapter - 1 < len(titles) else ""
        label = f"第{chapter}章" + (f"「{title}」" if title else "")
        out.append(f"EMPTY_CHAPTER: {label} 0/{totals[chapter]} 页未写")
    return out


def should_force_quality_assemble(
    have: int,
    expected: int,
    *,
    rescue: bool = False,
) -> bool:
    """计划页全部写完 → 收尾打包；救援窗口内 → 允许带缺页打包一次。

    没有「覆盖率过半就收尾」这一档：只要还差页就继续写，唯一的例外是已经
    过 ``T_review`` 的救援窗口（``rescue=True``）。带着缺页打包时，缺页与空
    章节必须写进交付说明，不得当成完整成书汇报。
    """
    if have <= 0:
        return False
    if expected <= 0:
        # outline 页数读不出来时无从判断"齐"，只有救援窗口才打包
        return rescue and have >= 3
    return have >= expected or rescue


def coverage_decision(
    project: Path, *, rescue: bool = False
) -> tuple[bool, list[str], int, int]:
    """(是否收尾, 空章节清单, 已写页数, outline 页数)。所有收尾判断都走这里。"""
    have, expected, _stems = quality_html_coverage(project)
    empty = empty_outline_chapters(project)
    force = should_force_quality_assemble(have, expected, rescue=rescue)
    return force, empty, have, expected


def load_assemble_flags(
    project: Path, default_template: str = "biz"
) -> tuple[str, str, str]:
    """从 user_constraints 读 mode/template/delivery。"""
    mode = "quality"
    template = (default_template or "biz").strip() or "biz"
    delivery = "pptx"
    uc = Path(project) / "user_constraints.json"
    if not uc.is_file():
        uc = Path(project).parent / "user_constraints.json"
    if uc.is_file():
        try:
            u = json.loads(uc.read_text(encoding="utf-8-sig"))
            if isinstance(u, dict):
                if u.get("mode") in ("fast", "quality"):
                    mode = str(u["mode"])
                if isinstance(u.get("template"), str) and u["template"].strip():
                    template = u["template"].strip()
                if str(u.get("delivery") or "").strip().lower() == "html":
                    delivery = "html"
        except (OSError, ValueError, TypeError):
            pass
    return mode, template, delivery


def quality_assemble_next_line(
    project: Path, *, template: str = "biz", py: str | None = None
) -> str:
    """全量 assemble 的 NEXT= 命令链（计划页写完 → 打包转稿）。"""
    root = Path(project)
    mode, tmpl, delivery = load_assemble_flags(root, template)
    exe = py or sys.executable
    return (
        "NEXT="
        f'{exe} "{_SCRIPTS / "assemble_html_deck.py"}" --project "{root}" '
        f"--mode {mode} --delivery {delivery} --template {tmpl}；"
        "ACT=FULL_ASSEMBLE_NOW：全量默认一次；计划页还没写完时脚本不会钉这一行，"
        "先把缺的页写齐（救援窗口除外，那时缺页必须写进交付说明）；"
        "仅抽样真裁切才允许再装 1 次；"
        "禁为 Soft/QA_OPEN/CHECK=PASS_SOFT/DECK_SCOPE 改页或反复组装；"
        "禁 save_outline 倒退；禁 pipeline_tail"
    )


def pin_quality_full_assemble_next(
    project: Path,
    *,
    template: str = "biz",
    have: int | None = None,
    expected: int | None = None,
    py: str | None = None,
) -> str:
    """计划页写完时覆盖 `_next_step` → 全量 assemble（末页 check-only 也必须钉）。"""
    root = Path(project)
    if have is None or expected is None:
        have_c, expected_c, _ = quality_html_coverage(root)
        have = have_c if have is None else have
        expected = expected_c if expected is None else expected
    next_line = quality_assemble_next_line(root, template=template, py=py)
    write_next_step(
        root,
        f"quality-html · 已有{have}/{expected or '?'}页 → 一次 assemble",
        next_line,
        todos="Todo5 in_progress（一次组装）",
    )
    return next_line


# --- timebox（T_build / T_review / T_rescue；压缩/续接不重置 T0）---
_TIMEBOX_REL = Path(".temp") / "timebox.md"
_TIMEBOX_BUILD_SEC = 30 * 60
_TIMEBOX_REVIEW_SEC = 40 * 60
_TIMEBOX_RESCUE_SEC = 50 * 60


def ensure_timebox(project: Path, *, now: float | None = None) -> dict[str, float]:
    """首次写入 `.temp/timebox.md`；已有 T0 则只读回，绝不重置。"""
    import time
    from datetime import datetime

    root = Path(project)
    path = root / _TIMEBOX_REL
    existing = read_timebox(root)
    if existing is not None:
        return existing
    t0 = float(now if now is not None else time.time())
    payload = {
        "T0": t0,
        "T_build": t0 + _TIMEBOX_BUILD_SEC,
        "T_review": t0 + _TIMEBOX_REVIEW_SEC,
        "T_rescue": t0 + _TIMEBOX_RESCUE_SEC,
    }
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        iso = datetime.fromtimestamp(t0).strftime("%Y-%m-%d %H:%M:%S")
        lines = [
            "# AIPPT timebox（压缩/续接不得重置 T0）",
            f"T0_EPOCH={payload['T0']:.3f}",
            f"T0_ISO={iso}",
            f"T_BUILD_EPOCH={payload['T_build']:.3f}",
            f"T_REVIEW_EPOCH={payload['T_review']:.3f}",
            f"T_RESCUE_EPOCH={payload['T_rescue']:.3f}",
            "# 里程碑：10m 规划 / 30m 首个可打开成稿 / 40m 收敛 / 50m 救援上限",
            "# 非 P0（Soft/DECK_SCOPE）不挡阶段性草稿交付",
        ]
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        pass
    return payload


def read_timebox(project: Path) -> dict[str, float] | None:
    path = Path(project) / _TIMEBOX_REL
    if not path.is_file():
        return None
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    vals: dict[str, float] = {}
    key_map = {
        "T0_EPOCH": "T0",
        "T_BUILD_EPOCH": "T_build",
        "T_REVIEW_EPOCH": "T_review",
        "T_RESCUE_EPOCH": "T_rescue",
    }
    for ln in text.splitlines():
        s = ln.strip()
        if "=" not in s or s.startswith("#"):
            continue
        k, _, v = s.partition("=")
        mapped = key_map.get(k.strip())
        if not mapped:
            continue
        try:
            vals[mapped] = float(v.strip())
        except ValueError:
            continue
    if "T0" not in vals:
        return None
    t0 = vals["T0"]
    vals.setdefault("T_build", t0 + _TIMEBOX_BUILD_SEC)
    vals.setdefault("T_review", t0 + _TIMEBOX_REVIEW_SEC)
    vals.setdefault("T_rescue", t0 + _TIMEBOX_RESCUE_SEC)
    return vals


def timebox_phase(project: Path, *, now: float | None = None) -> str:
    """返回 ``ok`` / ``past_build`` / ``past_review`` / ``past_rescue``。"""
    import time

    box = read_timebox(project) or ensure_timebox(project, now=now)
    t = float(now if now is not None else time.time())
    if t >= box["T_rescue"]:
        return "past_rescue"
    if t >= box["T_review"]:
        return "past_review"
    if t >= box["T_build"]:
        return "past_build"
    return "ok"


def timebox_rescue_active(project: Path, *, now: float | None = None) -> bool:
    """救援窗口：已过 T_review（含 T_rescue）。

    这是「还差页也可以打包一次」的唯一入口。``past_build`` 不算救援：那时应当
    收缩范围继续写，而不是提前交半本。
    """
    return timebox_phase(project, now=now) in {"past_review", "past_rescue"}


def timebox_write_allowed(project: Path, *, now: float | None = None) -> bool:
    """还会不会接受**新页**——过 ``T_review`` 后一律为 False。

    与 ``timebox_rescue_active`` 的区别：那个说「可以带缺页打包」，这个说「别
    再写新页了」。2026-10-30 trae_vs_openclaw 现场：13:44 过 T_RESCUE 后仍写了
    11 页正文（总耗时 105 分钟，时间盒 50 分钟），因为时间盒当时只打 stderr
    文案、没有任何判据能被别的脚本复用。现在 ``--check-only`` / ``patch_page``
    统一读这里。
    """
    return timebox_phase(project, now=now) in {"ok", "past_build"}




def mark_quality_pages_confirmed(project: Path, *, page: str = "1") -> str:
    """大纲已发布后由脚本落盘开写锚并给出可执行 NEXT=（弱模型：不靠自觉，直接推进）。

    落盘 ``_quality_pages_confirmed.txt`` + 覆盖旧 validate/patch 锚；下一动作写本页
    ``design_note``（有图槽先 image-plan/填图）→ HTML → ``--check-only``。

    Hard 命名：layout=``page_<N>.json``，HTML=``cNN.html``（禁止 ``page_cNN.json``）。
    """
    root = Path(project)
    idx = content_page_index(page)
    layout_name = layout_brief_name(idx)
    html_name = html_content_name(idx)
    purged = purge_stale_legacy_progress(root)
    tmpl = "biz"
    delivery = "pptx"
    image_option = "lite"
    try:
        from user_constraints import load_user_constraints

        uc = load_user_constraints(root)
        if isinstance(uc.get("template"), str) and uc["template"].strip():
            tmpl = uc["template"].strip()
        if str(uc.get("delivery") or "").strip().lower() == "html":
            delivery = "html"
        image_option = str(uc.get("image_option") or "lite").strip().lower() or "lite"
    except Exception:
        pass
    # 配图/VL：大纲后同回合鉴权→ensure（缺凭证看 NEED_AUTH）；image_option=none 跳过
    vl_prefix = ""
    if image_option not in {"none", "无", "skip"}:
        imgs = root / "images"
        has_rasters = False
        if imgs.is_dir():
            has_rasters = any(
                p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
                for p in imgs.iterdir()
                if p.is_file()
            )
        if has_rasters:
            vl_prefix = (
                "同回合：mobilework_auth_request(skill_id=\"ai-ppt-generation\") → "
                f'{sys.executable} "{_SCRIPTS / "postprocess.py"}" '
                f'--action ensure_img_desc --project "{root}"'
                "（缺凭证看 NEED_AUTH；一次失败即 SKIP_IMG_DESC_CONTINUE；"
                "失败后禁 Read img_desc.json/read-image/再跑 ensure）→ "
            )
    next_line = (
        f"NEXT={vl_prefix}立刻 Write layout/{layout_name}（带坐标 design_note；"
        f"禁止 page_c{idx:02d}.json）"
        f" 或本页 .temp/image-plan 行并填图（失败再试1次→色块降级后继续）→ "
        f"再写 html_output/{html_name} → "
        f'{sys.executable} "{_SCRIPTS / "assemble_html_deck.py"}" '
        f'--project "{root}" '
        f"--mode quality --delivery {delivery} --template {tmpl} --check-only；"
        "材料范围=本页大纲字段+一次 content-design-prompt+本行 image-plan；"
        "仅 THIS_PAGE_HARD/ERROR:/CHECK=FAIL_HARD 改本页（≤3 轮）；"
        "改页先 patch_page.py --project . --page cNN（机械自愈+复检，--path/--set 定点改，"
        "禁整页重写）；"
        "CHECK=PASS/PASS_SOFT → ACT=CONTINUE_NEXT_PAGE（禁改本页、禁第4轮）；"
        "见 ACT=FULL_ASSEMBLE_NOW → 下一工具必须全量 assemble（禁再 Edit 任意页）；"
        "MISSING_LATER_PAGE/DECK_SCOPE/Soft/WARN/QA_OPEN 只记不改、禁 save_outline；"
        "写页期 Hard 禁 Read/rg/Get-Content 任何 skills/**/ai-ppt-generation/scripts/*.py；"
        "LLM API 错：同回合重试写页/工具 1 次→继续下一页，禁借机调研源码；"
        "计划页全部写完 → check-only/pipeline_run 钉 FULL_ASSEMBLE_NOW；"
        "还差页就继续写（过 T_review 的救援窗口才允许带缺页装，缺页写进交付说明）；"
        "禁在同一工程上跑第二写手（只跟本工程 _next_step；并行别的工程用另一份工程目录）"
    )
    if purged:
        next_line += f"；已清过期={','.join(purged)}"
    ensure_timebox(root)
    write_next_step(
        root,
        f"quality-html · 页={idx} · 默认开写",
        next_line,
        todos="Todo2 completed；Todo3/4 in_progress（写页）",
    )
    marker = root / "_quality_pages_confirmed.txt"
    try:
        marker.write_text(
            f"confirmed=1\nauto=1\npage={idx}\nlayout={layout_name}\nhtml={html_name}\n",
            encoding="utf-8",
        )
    except OSError:
        pass
    return next_line


def write_next_step(project: Path, stage: str, next_line: str, *, todos: str = "") -> None:
    """进度锚 `_next_step.txt`（0920 · 规则随盘走）：压缩/溢出中断后的第一回轨点。

    prose 约束在上下文压缩后归零（0914/0919/0920 三轮实证：压缩后重读
    source.txt 全文、读 references 找路）；盘上小文件+命令链服从率极高。
    每个打印 NEXT= 的脚本出口同步把「三铁律速查 + 阶段 + NEXT= 命令链 +
    Todo 状态」写进 <project>/_next_step.txt——中断恢复读这一个文件即回轨。
    尽力而为：写失败只跳过，绝不影响主流程。
    """
    from datetime import datetime

    lines = [
        # 0928 硬指令化：压缩后 17min 迷走实证——「第一步 Read 本文件」不够，
        # 必须写明第二条动作=原样执行 NEXT=（锚在文件里，compaction 压不掉）。
        "# 进度锚（脚本自动维护 · 压缩/中断后唯一合法恢复动作链）",
        "# ① 本文件即读（你已在读）→ ② 立刻原样执行下面 NEXT= 命令 → ③ 按命令输出走。",
        "#   禁止先读 outline.json/validate_last.txt/任何诊断文件全文；禁止重新规划；"
        "禁止输出宣告式文字；NEXT= 失败按其 stderr 的 ACT= 行处理；禁重读 source_map.txt/source.txt/outline.json 全文。",
        "# ContextOverflow / 上下文近顶 / 连续 overflow：新开会话，只读本文件执行 NEXT=；"
        "禁止在已爆窗会话里硬续写页或重规划。",
        "# 命名 Hard：layout/page_<N>.json + html_output/cNN.html；禁止 layout/page_cNN.json。",
        "# 写页期 Hard：禁 Read/rg/Get-Content skills/**/ai-ppt-generation/scripts/*.py；"
        "只跟本文件 NEXT=/ACT=（PASS/PASS_SOFT → CONTINUE_NEXT_PAGE；"
        "页够 → ACT=FULL_ASSEMBLE_NOW，下一工具必须全量 assemble）。",
        "# 工程边界 Hard：一份工程只跟自己的 _next_step.txt；并行第二份 AIPPT 用"
        "独立工程目录（各跑各的 check-only/assemble），禁两个写手改同一份工程；"
        "禁为「换档重来」中途另开同主题工程。",
        "# LLM API 错：同回合重试 1 次后继续写页；禁借机 rg/Read scripts 调研源码。",
        "# 三铁律速查：料不二读（source_map 仅步骤2 开头一次；source.txt 全程禁 Read；"
        "**质量写页期禁再 Read map/source**；缺句只按补句行/本页大纲要点）/ 改不整本"
        "（质量写页：禁跟旧 validate/patch/pipeline_tail；快速改页仍可用 _patch_*）/ "
        "贵操作只一次；**Soft/WARN/QA_OPEN/MISSING_LATER_PAGE/DECK_SCOPE 禁改页回合**"
        "（仅 THIS_PAGE_HARD/ERROR: 才改本页，先 patch_page.py 自愈再 --path/--set）；"
        ">2分钟无新文件→pipeline_run.py 原样执行 NEXT=/STALL=",
        f"阶段={stage}",
        f"更新={datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
    ]
    if todos:
        lines.append(f"TODO={todos}")
    lines.append(next_line)
    try:
        (Path(project) / "_next_step.txt").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )
    except OSError:
        pass
    cleanup_tmp_files(project)


def cleanup_tmp_files(project: Path) -> None:
    """A 批（0928）：模型自建诊断临时文件「写完即用、用完即删」的脚本侧兜底。

    根因 0928 活单：模型 dump 出 `_diag_*` / `_p13_struct.txt` 等结构文件并
    Read 回上下文 → 上下文冲到 92-98k/125k → 2 次 compaction（每次 4-5min）
    + 4 次 preflight 拒绝。规约=模型侧诊断一律 `_tmp_` 前缀且同回合写→用→删；
    本函数在每次进度锚刷新（即每个脚本出口）把工程根残留 `_tmp_*` 挪进
    `_trash/`（不直删，留审计线索；`_patch_*` 等契约文件不在此 glob 内）。
    尽力而为：失败静默，绝不影响主流程。
    """
    try:
        import shutil

        root = Path(project)
        leftovers = sorted(p for p in root.glob("_tmp_*") if p.is_file())
        if not leftovers:
            return
        trash = root / "_trash"
        trash.mkdir(exist_ok=True)
        for p in leftovers:
            dest = trash / p.name
            n = 1
            while dest.exists():
                dest = trash / f"{p.stem}_{n}{p.suffix}"
                n += 1
            shutil.move(str(p), str(dest))
        print(
            "CLEANUP: 诊断临时文件已挪 _trash/（写完即用、用完即删；禁 Read 回上下文，"
            "查结构用 Grep -n 定向查 outline.json）: "
            + ", ".join(p.name for p in leftovers),
            file=sys.stderr,
        )
    except Exception:
        pass


# ---------------------------------------------------------------------------
# 契约内 part 文件收集（SSOT：save_outline._auto_part_files 与
# pipeline_run 的 parts 扫描共用）。0920 实证：压缩后自创
# outline.part01to03.json.txt 落进 part* 通配——merge 是 pages.extend 无
# 去重、part(\d+) 又把 "01to03" 解析成 1——auto-parts 会页面成双+序乱。
# 契约外命名一律不参与 merge 并点名（确认无用即删）。
# ---------------------------------------------------------------------------
_PART_FILE_RE = re.compile(r"^outline\.part\d+\.json\.txt$", re.I)
_PAYLOAD_FILE_RE = re.compile(r"^payload\.part\d+\.json\.txt$", re.I)


def part_sort_key(path: Path) -> tuple[int, str]:
    m = re.search(r"part(\d+)", path.name, re.I)
    return (int(m.group(1)) if m else 10**9, path.name.lower())


def collect_part_files(project: Path, *, warn: bool = True) -> list[Path]:
    """Return contract part files (outline.partNN.json.txt, 纯数字序号).

    payload.partNN.json.txt 是无 outline part 时的回退契约，同规则收紧。
    契约外 part 形态文件（如自创的 part01to03）被忽略并 WARN 点名——
    若确为新增页内容，改名 outline.partNN.json.txt 后才计入 merge。
    """
    project = Path(project)
    candidates = sorted(project.glob("outline.part*.json.txt"), key=part_sort_key)
    parts = [p for p in candidates if _PART_FILE_RE.match(p.name)]
    ignored = [p for p in candidates if not _PART_FILE_RE.match(p.name)]
    if not parts:
        payload = sorted(project.glob("payload.part*.json.txt"), key=part_sort_key)
        parts = [p for p in payload if _PAYLOAD_FILE_RE.match(p.name)]
        ignored += [p for p in payload if not _PAYLOAD_FILE_RE.match(p.name)]
    if warn and ignored:
        print(
            "WARN: 契约外 part 命名（不参与 merge；确认无用即删除，新增页内容改名 "
            "outline.partNN.json.txt 后才计入）: " + ", ".join(p.name for p in ignored),
            file=sys.stderr,
        )
    return parts


# ---------------------------------------------------------------------------
# C 溯源闸写盘统一入口：_saved_by（写出者）+ _saved_digest（内容指纹）。
# 指纹堵「宿主直接 edit 已盖章 outline」——旧检查只验 _saved_by 键存在，
# edit 不动该键即可绕过（0920 早单 15 次 edit 绕过 56 分钟；assert_action
# 对指纹不符的 outline 一切下游 action 拒绝，amnesty 重打标后恢复）。
# ---------------------------------------------------------------------------
_OUTLINE_META_KEYS = ("_saved_by", "_saved_digest")


def _outline_digest(data: dict) -> str:
    body = {k: v for k, v in data.items() if k not in _OUTLINE_META_KEYS}
    return hashlib.sha256(
        json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
    ).hexdigest()


def stamp_outline(data: dict, writer: str) -> None:
    """Sanctioned writers call this instead of touching _saved_by directly."""
    data["_saved_by"] = writer
    data["_saved_digest"] = _outline_digest(data)


def _outline_hung_names(project: Path) -> set[str] | None:
    """Return hung basenames, or None when outline is missing/empty (do not gate)."""
    outline = project / "outline.json"
    if not _exists_nonempty(outline):
        return None
    try:
        data = json.loads(outline.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return None
    names: set[str] = set()

    def add(val: object) -> None:
        if not val:
            return
        if isinstance(val, (list, tuple)):
            for item in val:
                add(item)
            return
        if isinstance(val, dict):
            # Agent hang shape: {file|src|name|path|href|url}
            for key in ("file", "src", "name", "path", "href", "url"):
                raw = val.get(key)
                if isinstance(raw, str) and raw.strip():
                    add(raw)
            add(val.get("images"))
            add(val.get("fallback_images"))
            add(val.get("img"))
            add(val.get("pages"))
            add(val.get("slides"))
            add(val.get("sections"))
            return
        text = str(val).replace("\\", "/").strip()
        if not text or text in {"null", "None"}:
            return
        base = Path(text).name
        if Path(base).suffix.lower() in _RASTER_EXT:
            names.add(base)

    add(data)
    return names


def _assert_vl_max_cap(project: Path) -> None:
    raw = (os.environ.get("AIPPT_VL_MAX") or "").strip()
    if not raw.isdigit():
        return
    n = int(raw)
    if n <= 6:
        return
    hung = _outline_hung_names(project)
    hung_n = 0 if hung is None else len(hung)
    if hung_n <= 6:
        print(
            "PIPELINE_GATE: 禁止 AIPPT_VL_MAX>6，除非 outline 已挂图数>6。"
            "默认最多 6 张 VL；挂图可以多于 6（多余张保留文件名/尺寸 stub，不必抬 VL_MAX）。"
            "仅当多余挂图也需要图意 caption 时才显式提高。禁止抬 VL_MAX 刷全库。",
            file=sys.stderr,
        )
        raise SystemExit(2)


def _assert_unused_moved_before_vl(project: Path) -> None:
    """Hang floor before VL — split from VL_MAX; dirty rasters ignored.

    用户已选配图张数时，张数以 image_option 为准，不再按抽出图张数设地板。

    - Zero hung with ≥3 eligible → GATE (effect accident).
    - Must hang ≥ min(eligible, max(6, absorbable_pages)) before VL when eligible ≥ 3.
    - Leftover eligible beyond the floor may stay un-VL'd; move only dirty /
      confirmed-unrelated into ``_unused`` (do not dump related stock).
    """
    from image_eligibility import list_eligible_names, must_hang_floor
    from user_constraints import user_chose_image_count
    from postprocess import (
        _hang_capacity_page_count,
        content_pages,
        read_json,
    )

    if user_chose_image_count(project):
        return
    hung = _outline_hung_names(project)
    if hung is None:
        return
    eligible_root = list_eligible_names(project, include_unused=False)
    eligible_all = list_eligible_names(project, include_unused=True)
    if not hung and len(eligible_all) >= 3:
        print(
            "PIPELINE_GATE: 有 ≥3 张可挂文档图（已排除 logo/二维码/过小装饰）却 outline 零挂载。"
            "禁止先把相关图全部挪 images/_unused/ 换速度。"
            "步骤2 按文件名预挂（可粗）；步骤3 VL 后只许 ERROR 页改挂/有限 remount。",
            file=sys.stderr,
        )
        raise SystemExit(2)
    if len(eligible_root) < 3:
        return
    capacity = 0
    try:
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
    except Exception:
        capacity = 0
    floor = must_hang_floor(len(eligible_root), n_content=capacity or None)
    hung_eligible = sum(1 for name in eligible_root if name in hung)
    if hung_eligible < floor:
        print(
            "PIPELINE_GATE: 挂图地板未达标（与 VL_MAX 分离）。"
            f"eligible={len(eligible_root)} hung={hung_eligible} 须≥{floor}"
            f"=min(eligible, max(6, absorbable_pages={capacity or 'n/a'}))。"
            "先预挂关键页；脏图（logo/QR/过小）可进 _unused 且不计入分母。"
            "VL 默认最多 6 张：只描述已挂槽；挂图>6 时多余张可用文件名 stub，不必抬 VL_MAX。"
            "强描述文件名跳过 VL（OPT-VL-01）。禁止对即将 unused 的图先 VL；禁止零挂交付。",
            file=sys.stderr,
        )
        raise SystemExit(2)


_DESC_BLOCK_RE = re.compile(r"===== IMAGE_DESC_BLOCK_(?:START|END) =====")
_PPTX_MIN_BYTES = 20 * 1024  # a real deck; a stub/failed convert lands far below


def _source_substantial(project: Path, min_chars: int = 800) -> bool:
    """True when source.txt carries real prose (pure-image/thin topics exempt)."""
    src = project / "source.txt"
    if not _exists_nonempty(src):
        return False
    try:
        text = src.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    text = _DESC_BLOCK_RE.sub("", text)
    body = "".join(
        ln.strip()
        for ln in text.splitlines()
        if ln.strip()
        and not ln.strip().startswith(("#", "（图意见", "[image_file]", "|"))
    )
    cjk = len(re.findall(r"[一-鿿]", body))
    asc = len(re.findall(r"[A-Za-z0-9]", body))
    return cjk + (asc + 1) // 2 >= min_chars


def _outline_has_pages(project: Path) -> bool:
    outline = project / "outline.json"
    if not _exists_nonempty(outline):
        return False
    try:
        data = json.loads(outline.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    pages = data.get("pages") or data.get("slides")
    return isinstance(pages, list) and bool(pages)


def assert_action(project: Path, action: str) -> None:
    """Raise SystemExit with a model-facing ERROR if prerequisites missing."""
    act = (action or "").strip()
    if act not in _NEEDS_PARSE:
        return

    root = Path(project)
    required = _ACTION_REQUIRES.get(act, ())
    missing = [name for name in required if not _exists_nonempty(root / name)]

    # ensure_img_desc: allow images/ present even if source thin, but still need parse trail
    if act in ("ensure_img_desc", "describe_images"):
        source_ok = _exists_nonempty(root / "source.txt") or _exists_nonempty(root / "input.txt")
        images = root / "images"
        has_images = images.is_dir() and any(images.iterdir())
        if not source_ok and not has_images:
            print(
                "PIPELINE_GATE: 禁止在 parse 之前跑 ensure_img_desc。"
                "先 python scripts/parse_all.py --input <源> --output <project> "
                "或 ingest_source，确认 source.txt 落地后再 VL。",
                file=sys.stderr,
            )
            raise SystemExit(2)
        # 0919 port of the removed plugin gate: outline-first before VL.
        # Burning VL before the outline exists wastes the API call — the model
        # picks hung images by filename anyway (S0/S1 captions pre-serve most).
        # Pure-image / one-liner flows (thin source) stay exempt.
        if not _outline_has_pages(root) and _source_substantial(root):
            print(
                "PIPELINE_GATE: 先大纲后 VL —— source.txt 已有实质正文（≥800字）"
                "但 outline.json 尚未落盘。步骤2 先按 image_names.txt + 图意标记"
                "预挂写 outline.json（save_outline --from --replace-ok；禁 --auto-parts；md 自动派生），"
                "再回步骤3 ensure_img_desc（只 VL 已挂槽缺口图）。纯图/一句话短料不受此门。",
                file=sys.stderr,
            )
            raise SystemExit(2)
        _assert_unused_moved_before_vl(root)
        _assert_vl_max_cap(root)
        return

    if missing:
        print(
            "PIPELINE_GATE: action={0} 缺少产物 {1}。"
            "按序：init_project → parse_all/ingest → 写 outline → ensure_img_desc → "
            "validate_* → scaffold → convert。禁止跳步。".format(act, ", ".join(missing)),
            file=sys.stderr,
        )
        raise SystemExit(2)

    # 0919 产物溯源: outline.json must come from a sanctioned writer
    # (save_outline / patch_outline / postprocess) — each stamps _saved_by.
    # A hand-merged or invented-script outline bypassed every gate, so every
    # downstream action refuses it. Amnesty keeps content: --from + --replace-ok
    # re-runs precheck and stamps. normalize/repair are the unstick paths.
    # 0920 指纹层：_saved_by 只是键存在性检查——宿主直接 edit 已盖章 outline
    # 不会动该键（早单 15 次 edit 绕过 56 分钟）。stamp_outline 现在同时写
    # _saved_digest（内容指纹）；指纹不符 = 落盘后被改过 → 同样拒绝。
    # 旧 outline 只带 _saved_by 无指纹 → 放行（部署零摩擦，verify-if-present）。
    if act not in {"normalize_outline", "repair_outline"} and "outline.json" in required:
        outline = root / "outline.json"
        stamped = False
        digest_bad = False
        if _exists_nonempty(outline):
            try:
                data = json.loads(outline.read_text(encoding="utf-8-sig"))
                stamped = isinstance(data, dict) and "_saved_by" in data
                digest = data.get("_saved_digest") if isinstance(data, dict) else None
                if stamped and isinstance(digest, str) and digest:
                    digest_bad = _outline_digest(data) != digest
            except (OSError, json.JSONDecodeError):
                stamped = False
        if not stamped:
            amnesty = (
                f'{sys.executable} {_SCRIPTS / "save_outline.py"} '
                f'--project "{root}" --from "{outline}" --replace-ok'
            )
            print(
                "PIPELINE_GATE: outline.json 缺少产物溯源标记（_saved_by）——它不是 "
                "save_outline/patch_outline/postprocess 落盘的（自创脚本拼接/手改）。"
                f"内容不变合法化（一次过 precheck+打标）：{amnesty}；"
                "JSON 已坏先 repair_outline。禁止自创 .py 拼大纲。",
                file=sys.stderr,
            )
            raise SystemExit(2)
        if digest_bad:
            amnesty = (
                f'{sys.executable} {_SCRIPTS / "save_outline.py"} '
                f'--project "{root}" --from "{outline}" --replace-ok'
            )
            print(
                "PIPELINE_GATE: outline.json 内容与落盘指纹（_saved_digest）不符——"
                "它被 sanctioned writer 落盘后又遭宿主直接 edit/手改。修内容只走三条路："
                "_patch_pN.json / _patch_all.json + patch_outline，或新增页 part + "
                f"--append-pages；内容确认无误整体重打标（过 precheck+重算指纹）：{amnesty}。"
                "禁止再直接 edit outline.json。",
                file=sys.stderr,
            )
            raise SystemExit(2)

    # 0919 port of the removed plugin gate: convert re-run guard. A successful
    # deck with an unchanged outline means a re-convert only burns minutes;
    # patching the outline bumps its mtime and passes naturally.
    if act == "convert":
        forced = (os.environ.get("AIPPT_FORCE_CONVERT") or "").strip().lower() in {
            "1",
            "true",
            "yes",
        }
        if not forced:
            exports = root / "exports"
            pptxs = (
                sorted(
                    (p for p in exports.glob("*.pptx") if p.stat().st_size >= _PPTX_MIN_BYTES),
                    key=lambda p: p.stat().st_mtime,
                )
                if exports.is_dir()
                else []
            )
            if pptxs and (root / "outline.json").stat().st_mtime <= pptxs[-1].stat().st_mtime:
                print(
                    "PIPELINE_GATE: exports 已有成功导出的 pptx 且 outline.json 之后未变更"
                    "—— 禁止重跑全量 convert。改单页：patch_outline → build_page_briefs →"
                    " scaffold_page --page N → 一次 convert（outline mtime 更新后自然放行）。"
                    "确需强制重转：AIPPT_FORCE_CONVERT=1。",
                    file=sys.stderr,
                )
                print(
                    "ACT=停止重复 convert；禁止为 PDF/截图/栅格验收再跑 soffice；"
                    "结构完成（pptx 可打开）即可交付。",
                    file=sys.stderr,
                )
                raise SystemExit(2)


def main() -> int:
    parser = argparse.ArgumentParser(description="ai-ppt pipeline_state gates")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_assert = sub.add_parser("assert", help="assert action prerequisites")
    p_assert.add_argument("--project", type=Path, required=True)
    p_assert.add_argument("--action", required=True)

    sub.add_parser("todos", help="print TodoWrite whitelist")

    p_qc = sub.add_parser(
        "quality-confirmed",
        help="大纲发布后落盘开写锚并打印可执行 NEXT=",
    )
    p_qc.add_argument("--project", type=Path, required=True)
    p_qc.add_argument(
        "--page",
        default="c01",
        help="首个内容页 id，默认 c01",
    )

    args = parser.parse_args()
    if args.cmd == "todos":
        for i, line in enumerate(PIPELINE_TODOS, 1):
            print(f"{i}. {line}")
        return 0
    if args.cmd == "assert":
        assert_action(args.project, args.action)
        print(f"OK: pipeline_state {args.action}")
        return 0
    if args.cmd == "quality-confirmed":
        next_line = mark_quality_pages_confirmed(args.project, page=args.page)
        print(f"OK: quality pages confirmed → {args.project / '_next_step.txt'}")
        print(next_line)
        print(
            "ACT=立刻执行 NEXT=：写 design_note（有图先填图）→ HTML → --check-only；"
            "禁 Read source_map/source；Soft 不改页"
        )
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
