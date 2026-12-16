#!/usr/bin/env python3
"""Eligible vs dirty document rasters for hang / VL / materials gates.

Dirty (logo / QR / tiny / decorative) does **not** count toward:
- zero-hung ≥3 threshold
- must-hang floor (audit F-64)
- materials-enough image stock

Hang floor (split from VL_MAX) — **never lower** than min(eligible, 6):
    must_hang = min(eligible, max(6, n_content)) when content-page count is known
    else must_hang = min(eligible, 6)
Policy: hang **as many user-provided eligible rasters as possible** while
keeping slots==hung (correct hang). VL still caps API calls at AIPPT_VL_MAX
(default 6); extra hung images may keep filename/size stubs without raising VL_MAX.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

RASTER_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
VL_DEFAULT_CAP = 6
# Tiny decorative embeds from Office often land under this.
MIN_SIDE_PX = 64
MIN_PIXELS = 80 * 80

DIRTY_NAME_RE = re.compile(
    r"(logo|favicon|qrcode?|qr[_-]?|二维码|watermark|水印|stamp|印章|"
    r"icon[_-]?|badge|wechat|微信|dingtalk|钉钉|avatar|头像|"
    r"decorative|装饰|banner_ad|广告)",
    re.IGNORECASE,
)


def _list_rasters(dir_path: Path) -> list[Path]:
    if not dir_path.is_dir():
        return []
    out: list[Path] = []
    try:
        for path in dir_path.iterdir():
            if (
                path.is_file()
                and path.suffix.lower() in RASTER_EXT
                and not path.name.startswith(".")
                and not path.name.startswith("~$")
            ):
                out.append(path)
    except OSError:
        return []
    return out


def load_img_desc_map(project: Path) -> dict[str, dict]:
    path = project / "img_desc.json"
    if not path.is_file() or path.stat().st_size < 3:
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def is_dirty_name(name: str) -> bool:
    return bool(DIRTY_NAME_RE.search(Path(name).stem) or DIRTY_NAME_RE.search(name))


def is_dirty_meta(meta: dict | None) -> bool:
    if not isinstance(meta, dict):
        return False
    try:
        w = int(meta.get("width") or 0)
        h = int(meta.get("height") or 0)
    except (TypeError, ValueError):
        return False
    if w <= 0 or h <= 0:
        return False
    if min(w, h) < MIN_SIDE_PX:
        return True
    if w * h < MIN_PIXELS:
        return True
    return False


def is_dirty_raster(name: str, meta: dict | None = None) -> bool:
    if is_dirty_name(name):
        return True
    return is_dirty_meta(meta)


def list_eligible_names(project: Path, *, include_unused: bool = False) -> list[str]:
    """Basenames that count toward hang/materials gates (excludes dirty)."""
    desc = load_img_desc_map(project)
    names: list[str] = []
    roots = [project / "images"]
    if include_unused:
        roots.append(project / "images" / "_unused")
    seen: set[str] = set()
    for root in roots:
        for path in _list_rasters(root):
            if path.name in seen:
                continue
            meta = desc.get(path.name)
            if isinstance(meta, dict):
                pass
            else:
                meta = None
            if is_dirty_raster(path.name, meta):
                continue
            seen.add(path.name)
            names.append(path.name)
    return names


def must_hang_floor(eligible_count: int, *, n_content: int | None = None) -> int:
    """Minimum distinct eligible hangs — never below min(eligible, 6).

    When ``n_content`` (content pages) is known, raise toward one hang per
    content page so user-provided stock is not left idle after the VL_CAP floor:
    ``min(eligible, max(6, n_content))``.
    """
    if eligible_count <= 0:
        return 0
    base = min(eligible_count, VL_DEFAULT_CAP)
    if n_content is not None and n_content > 0:
        return min(eligible_count, max(base, min(int(n_content), eligible_count)))
    return base


def hung_with_desc_count(project: Path, hung_names: set[str]) -> int:
    """How many hung basenames already have non-empty VL desc."""
    if not hung_names:
        return 0
    desc = load_img_desc_map(project)
    n = 0
    for name in hung_names:
        meta = desc.get(name)
        if isinstance(meta, dict) and str(meta.get("desc") or "").strip():
            n += 1
    return n
