#!/usr/bin/env python3
"""图片尺寸 stub / 图注落盘（公众版不调聚智 VL）。

Usage:
  python scripts/describe_images.py --project <project>
  python scripts/describe_images.py --project <project> --append-source

公众版：``can_vl()`` 恒假，只写文件名+宽高。图意请用宿主 **Read** 看图后写入
``img_desc.json`` 的 desc（对标 teleagent 多模态读图）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path


IMG_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}


def can_vl() -> bool:
    """公众版禁止聚智 VL 网关；图意由宿主多模态 Read 完成（对标 teleagent）。

    恒返回 False → describe_dir 只写文件名+尺寸 stub；Agent 用宿主 Read 看图后
    自行补 ``img_desc.json`` 的 desc（或按文件名/题注挂图）。
    """
    return False


def is_usable_raster(path: Path, *, min_bytes: int = 800, min_side: int = 48) -> bool:
    """Skip tiny spacers / fake EMF→PNG."""
    if path.suffix.lower() not in IMG_EXTS:
        return False
    try:
        if path.stat().st_size < min_bytes:
            return False
    except OSError:
        return False
    w, h = image_wh(path)
    if w > 0 and h > 0 and max(w, h) < min_side:
        return False
    return True


def image_wh(path: Path) -> tuple[int, int]:
    try:
        from PIL import Image

        with Image.open(path) as im:
            w, h = im.size
            if w > 0 and h > 0:
                return w, h
    except Exception:
        pass
    try:
        import struct

        data = path.read_bytes()[:64]
        if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
            return struct.unpack(">II", data[16:24])
        if data[:2] == b"\xff\xd8":
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    break
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2):
                    h, w = struct.unpack(">HH", data[i + 5 : i + 9])
                    return w, h
                if i + 4 > len(data):
                    break
                length = struct.unpack(">H", data[i + 2 : i + 4])[0]
                i += 2 + length
    except Exception:
        pass
    return 0, 0


def orientation(w: int, h: int) -> str:
    if not w or not h:
        return ""
    ar = w / max(h, 1)
    if ar >= 1.25:
        return "landscape"
    if ar <= 0.8:
        return "portrait"
    return "square"


def entry(path: Path, desc: str = "", *, desc_source: str | None = None) -> dict:
    w, h = image_wh(path)
    out = {
        "desc": desc or "",
        "width": w,
        "height": h,
        "orientation": orientation(w, h),
    }
    if desc_source:
        out["desc_source"] = desc_source
    return out


# OPT-VL-01: strong filename → skip VL (script-only heuristic; never model-decided)
_PARSE_IMAGE_STEM_RE = re.compile(
    r"(?i)(?:^image_\d+$)|(?:^s\d+_.+_image_\d+$)|(?:(?:^|_)image_\d+$)"
)
_WEAK_STEM_RE = re.compile(r"(?i)^(img|pic|photo|figure|screenshot|slide|page)?[_-]?\d+$")


def stem_is_strong_desc(name: str) -> bool:
    """True when basename stem is a strong human description (skip VL).

    Excludes Office/PDF extract templates ``image_N`` / ``sN_…_image_M``,
    short or pure-numeric names. Requires substantial CJK or English tokens.
    """
    stem = Path(name).stem.strip()
    if not stem or len(stem) < 6:
        return False
    if _PARSE_IMAGE_STEM_RE.search(stem) or _WEAK_STEM_RE.fullmatch(stem):
        return False
    # strip leading sN_ doc-prefix but keep remainder for length checks
    rest = re.sub(r"(?i)^s\d+_", "", stem)
    if _PARSE_IMAGE_STEM_RE.search(rest) or len(rest) < 6:
        return False
    cjk = len(re.findall(r"[\u4e00-\u9fff]", rest))
    en_words = re.findall(r"[A-Za-z]{3,}", rest)
    if cjk >= 4:
        return True
    if len(en_words) >= 2 and sum(len(w) for w in en_words) >= 8:
        return True
    if cjk >= 2 and en_words and len(rest) >= 10:
        return True
    return False


def filename_desc_from_stem(name: str) -> str:
    """Humanize stem into a short Chinese/English caption for img_desc.desc."""
    stem = Path(name).stem.strip()
    stem = re.sub(r"(?i)^s\d+_", "", stem)
    text = re.sub(r"[_\-]+", " ", stem).strip()
    text = re.sub(r"\s+", " ", text)
    return text[:80]


def describe_dir(
    images_dir: Path,
    output: Path,
    *,
    force: bool = False,
    only_names: set[str] | None = None,
) -> dict:
    """Write/merge img_desc.json. Returns the final map.

    公众版只写文件名+宽高（不调 VL）：
    - 已有 ``desc`` 保留（``force`` 时按 stub 重算尺寸）。
    - 强描述文件名 → 直接写 ``desc``（``desc_source=filename``）。
    - ``only_names``: 其余未挂图只保留尺寸 stub（跳过无关 docx 嵌图）。
    语义图意由宿主 **Read** 看图后写入 desc。
    """
    images = list_images(images_dir)
    existing: dict = {}
    if output.is_file() and not force:
        try:
            existing = json.loads(output.read_text(encoding="utf-8"))
            if not isinstance(existing, dict):
                existing = {}
        except Exception:
            existing = {}

    if not images:
        output.write_text("{}", encoding="utf-8")
        print("无图片", file=sys.stderr)
        return {}

    img_desc: dict = dict(existing)
    # Ensure every file has an entry
    for img in images:
        if img.name not in img_desc or not isinstance(img_desc.get(img.name), dict):
            img_desc[img.name] = entry(img, "")

    need = []
    filename_skip: list[str] = []
    for img in images:
        if only_names is not None and img.name not in only_names:
            # Keep size metadata; unreferenced embeds stay stubs.
            if not isinstance(img_desc.get(img.name), dict) or not img_desc[img.name].get("width"):
                img_desc[img.name] = entry(
                    img, str((img_desc.get(img.name) or {}).get("desc") or "")
                )
            continue
        cur = img_desc.get(img.name) or {}
        desc = cur.get("desc") if isinstance(cur, dict) else (cur if isinstance(cur, str) else "")
        if force:
            need.append(img)
            continue
        if str(desc or "").strip():
            continue
        # Strong filename → caption without any model call.
        if stem_is_strong_desc(img.name):
            text = filename_desc_from_stem(img.name)
            img_desc[img.name] = entry(img, text, desc_source="filename")
            filename_skip.append(img.name)
            continue
        need.append(img)

    if filename_skip:
        print(
            f"NOTE: {len(filename_skip)} strong-filename image(s) got "
            f"desc_source=filename: "
            f"{', '.join(filename_skip[:5])}{'…' if len(filename_skip) > 5 else ''}",
            file=sys.stderr,
        )

    if only_names is not None:
        ignored = [p.name for p in images if p.name not in only_names]
        if ignored:
            print(
                f"NOTE: {len(ignored)} unreferenced image(s) keep size stubs "
                f"(not in outline images[] / section.img)",
                file=sys.stderr,
            )

    for img in need:
        img_desc[img.name] = entry(img, "")

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(img_desc, ensure_ascii=False, indent=2), encoding="utf-8")
    described = sum(
        1 for v in img_desc.values() if isinstance(v, dict) and str(v.get("desc") or "").strip()
    )
    print(
        f"OK: img_desc {len(img_desc)} 张（{described} 有描述；"
        f"公众版仅 stub，图意用宿主 Read）→ {output}",
        file=sys.stderr,
    )
    return img_desc


def list_images(images_dir: Path) -> list[Path]:
    if not images_dir.is_dir():
        return []
    return sorted(p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTS)


def outline_referenced_image_names(project: Path) -> set[str] | None:
    """Basenames mounted in outline.json.

    Returns:
      - ``None`` if outline.json is missing
      - ``set()`` if outline exists but mounts nothing (e.g. cmext dumped 12
        unrelated embeds and intentionally hung none)
      - non-empty set of basenames mounted in the outline

    Must unwrap ``{file|src|name|…}`` hang objects — ``str(dict)`` is not a basename.
    """
    op = project / "outline.json"
    if not op.is_file():
        return None
    try:
        data = json.loads(op.read_text(encoding="utf-8"))
    except Exception:
        return None
    from outline_schema import get_outline_pages
    from postprocess import page_hung_image_names

    names: set[str] = set()
    for page in get_outline_pages(data):
        if isinstance(page, dict):
            names |= page_hung_image_names(page)
    return names  # may be empty — do NOT coerce to None


def append_descs_to_source(project: Path, img_desc: dict) -> None:
    """Write IMAGE_DESC block into source.txt (replace prior block if present)."""
    lines = []
    for name, meta in sorted(img_desc.items()):
        desc = meta.get("desc") if isinstance(meta, dict) else str(meta or "")
        desc = str(desc or "").strip()
        if not desc:
            continue
        lines.append(f"===== IMAGE_DESC {name} =====\n{desc}\n")
    if not lines:
        return
    src = project / "source.txt"
    prev = src.read_text(encoding="utf-8") if src.is_file() else ""
    marker = "\n===== IMAGE_DESC_BLOCK_START =====\n"
    end = "\n===== IMAGE_DESC_BLOCK_END =====\n"
    body = marker + "".join(lines) + end
    if "===== IMAGE_DESC_BLOCK_START =====" in prev:
        pre, _, rest = prev.partition("===== IMAGE_DESC_BLOCK_START =====")
        _, _, post = rest.partition("===== IMAGE_DESC_BLOCK_END =====")
        prev = pre.rstrip("\n") + "\n" + (post.lstrip("\n") if post else "")
    src.write_text(prev.rstrip() + "\n" + body, encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, help="Project root (uses images/ + img_desc.json)")
    ap.add_argument("--images-dir", type=Path)
    ap.add_argument("--output", type=Path)
    ap.add_argument("--force", action="store_true", help="Re-describe even if desc exists")
    ap.add_argument("--append-source", action="store_true", help="Append captions into source.txt")
    ap.add_argument(
        "--only-referenced",
        action="store_true",
        help="With --project: only stub basenames mounted in outline.json",
    )
    args = ap.parse_args()

    if args.project:
        images_dir = args.images_dir or (args.project / "images")
        output = args.output or (args.project / "img_desc.json")
    else:
        if not args.images_dir or not args.output:
            print("ERROR: need --project or both --images-dir and --output", file=sys.stderr)
            return 1
        images_dir, output = args.images_dir, args.output

    only_names = None
    if args.only_referenced:
        if not args.project:
            print("ERROR: --only-referenced requires --project", file=sys.stderr)
            return 1
        only_names = outline_referenced_image_names(args.project)

    img_desc = describe_dir(
        images_dir,
        output,
        force=args.force,
        only_names=only_names,
    )
    if args.append_source and args.project:
        append_descs_to_source(args.project, img_desc)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
