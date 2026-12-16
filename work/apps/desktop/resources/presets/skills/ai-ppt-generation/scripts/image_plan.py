"""从材料 images/ 写 .temp/image-plan.md 的自备节（数量=档位+槽位）。

生图节不由本脚本补。自备对不上不改走生图。见 SPEC §1.1。
不改材料原名、不放大；能读出宽高的图都可作匹配候选，不按 16:9/4:3 淘汰。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

OPTIONS = (
    "不需要",
    "精简配图（1–2）",
    "精简配图 + 候选",
    "适合放图的页各 1 张",
    "多配图 + 候选",
)

_HEADER = (
    "| 页码 | 主题 | 图片内容描述 | 像素比 | 文件像素 | HTML 槽位 | 状态 | 选用文件名 | 落选文件名 |\n"
    "|------|------|-------------|--------|----------|-----------|------|------------|------------|\n"
)


def match_slot(width: int, height: int) -> tuple[str, str, float] | None:
    """返回 (建议版式, 宽/高, 宽高比)。非正尺寸返回 None。不按标准比例淘汰。"""
    if width <= 0 or height <= 0:
        return None
    ratio = width / height
    if ratio >= 1.7:
        slot = "主图"
    elif ratio >= 1.15:
        slot = "图文对开"
    else:
        slot = "双栏"
    return slot, f"{width}/{height}", ratio


def topic_score(topic: str, desc: str, name: str) -> int:
    blob = f"{desc} {Path(name).stem}"
    score = 0
    for index in range(len(topic) - 1):
        if topic[index : index + 2] in blob:
            score += 2
    for char in topic:
        if char.strip() and char in blob:
            score += 1
    return score


def plan_rows(
    pages: list[dict],
    images: list[dict],
    option: str,
) -> tuple[str, list[dict]]:
    """pages: {title}. images: {name, width, height, desc}. 返回说明和行。"""
    if option not in OPTIONS:
        raise ValueError(option)
    if option == "不需要":
        return "本选项不配图，内容槽不放图。", []
    qualified: list[dict] = []
    for image in images:
        hit = match_slot(int(image["width"]), int(image["height"]))
        if hit is None:
            continue
        slot, label, ratio = hit
        qualified.append({**image, "slot": slot, "label": label, "ratio": ratio})
    if not qualified:
        return "材料里没有图，内容槽都用形状。", []

    ranked_pages: list[tuple[int, int, list[dict], list[dict]]] = []
    for index, page in enumerate(pages, 1):
        topic = str(page.get("title") or "")

        def sort_key(item: dict, topic: str = topic) -> tuple[int, str]:
            return (
                -topic_score(topic, str(item.get("desc") or ""), str(item["name"])),
                str(item["name"]),
            )

        scored = sorted(qualified, key=sort_key)
        positive = [
            item
            for item in scored
            if topic_score(topic, str(item.get("desc") or ""), str(item["name"])) > 0
        ]
        if not positive:
            # 弱匹配放宽：无关键词命中时仍保留全序候选，分数记 0（fail-open）
            positive = list(scored)
            best = 0
        else:
            best = topic_score(
                topic, str(positive[0].get("desc") or ""), str(positive[0]["name"])
            )
        ranked_pages.append((best, index, positive, scored))
    # 有题匹配的页优先；同分按页序
    ranked_pages.sort(key=lambda item: (-item[0], item[1]))
    if option.startswith("精简"):
        ranked_pages = ranked_pages[:2]

    keep_rejected = "候选" in option
    rows: list[dict] = []
    used: set[str] = set()
    picked: list[tuple[int, dict, list[dict], str]] = []
    for score, index, positive, scored in ranked_pages:
        chosen = next((item for item in positive if item["name"] not in used), None)
        if chosen is None:
            continue
        used.add(str(chosen["name"]))
        status = "已选用" if score > 0 else "已挂（弱匹配）"
        picked.append((index, chosen, scored, status))
    for index, chosen, scored, status in picked:
        rejected = [
            str(item["name"])
            for item in scored
            if item["name"] not in used and item["slot"] == chosen["slot"]
        ]
        topic = str(pages[index - 1].get("title") or "")
        rows.append(
            {
                "page": index,
                "topic": topic,
                "desc": str(chosen.get("desc") or ""),
                "ratio": chosen["label"],
                "pixels": f"{chosen['width']}×{chosen['height']}",
                "slot": chosen["slot"],
                "status": status,
                "file": chosen["name"],
                "rejected": "、".join(rejected) if keep_rejected else "",
            }
        )
    rows.sort(key=lambda item: int(item["page"]))
    previous = ""
    for row in rows:
        if row["slot"] == "主图" and previous == "主图":
            row["slot"] = "图文对开"
        previous = str(row["slot"])
    if not rows:
        return "材料图无法分配到内容页，内容槽都用形状。", []
    weak = sum(1 for row in rows if "弱匹配" in str(row.get("status") or ""))
    note = "按文件宽高比放入图框。落选只在带「候选」时填写。"
    if weak:
        note += f" 其中 {weak} 页为弱匹配（无关键词也挂，避免零配图）。"
    return note, rows


def render_markdown(note: str, rows: list[dict]) -> str:
    lines = ["# 配图清单", "", note, "", _HEADER]
    for row in rows:
        cells = [
            str(row["page"]),
            str(row["topic"]).replace("|", " "),
            str(row["desc"]).replace("|", " "),
            str(row["ratio"]),
            str(row["pixels"]),
            str(row["slot"]),
            str(row["status"]),
            str(row["file"]),
            str(row["rejected"]).replace("|", " "),
        ]
        lines.append("| " + " | ".join(cells) + " |")
    if not rows:
        lines.append("|  |  |  |  |  |  |  |  |  |")
    lines.append("")
    return "\n".join(lines)


def _load_images(project: Path) -> list[dict]:
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from describe_images import image_wh

    folder = project / "images"
    desc_path = project / "img_desc.json"
    described: dict = {}
    if desc_path.is_file():
        raw = json.loads(desc_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            described = raw
    images: list[dict] = []
    if not folder.is_dir():
        return images
    for path in sorted(folder.iterdir()):
        if not path.is_file():
            continue
        if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
            continue
        width, height = image_wh(path)
        meta = described.get(path.name)
        desc = ""
        if isinstance(meta, dict):
            desc = str(meta.get("desc") or "")
        images.append({"name": path.name, "width": width, "height": height, "desc": desc})
    return images


def write_plan(project: Path, option: str) -> Path:
    outline_path = project / "outline.json"
    if not outline_path.is_file():
        raise SystemExit(f"缺少 {outline_path}")
    outline = json.loads(outline_path.read_text(encoding="utf-8"))
    pages = outline.get("pages")
    if not isinstance(pages, list):
        raise SystemExit("outline.pages 不是数组")
    content = [
        page
        for page in pages
        if isinstance(page, dict) and str(page.get("type") or "content") == "content"
    ]
    note, rows = plan_rows(content, _load_images(project), option)
    dest = project / ".temp" / "image-plan.md"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(render_markdown(note, rows), encoding="utf-8")
    print(f"OK: {dest}")
    return dest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--option", required=True)
    args = parser.parse_args()
    if args.option not in OPTIONS:
        print("ERROR: --option 必须是五个选项之一", file=sys.stderr)
        return 2
    write_plan(Path(args.project), args.option)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
