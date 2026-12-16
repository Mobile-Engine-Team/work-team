#!/usr/bin/env python3
"""Lightweight SVG contract checker for ai-ppt-skill."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

FORBIDDEN_TAGS = frozenset({
    "style", "foreignObject", "mask", "script", "iframe", "animate",
    "animateTransform", "animateMotion", "set", "textPath",
})
ALLOWED_TAGS = frozenset({
    "svg", "g", "rect", "circle", "ellipse", "line", "path", "polygon",
    "polyline", "text", "tspan", "image", "defs", "linearGradient",
    "radialGradient", "stop", "clipPath", "title", "desc", "use", "marker",
})
VIEWBOX_RE = re.compile(r"^0\s+0\s+1280\s+720$")
# 0922 E批：空壳页实证——sections 无燃料时脚手架把「补全 points[] 或 tags[]」
# 当正文渲染出去（task 17-18-27 九页 110-164 字）。字面占位即拦，零误报。
STUB_PLACEHOLDER_RE = re.compile(r"补全\s*(?:points|desc|tags|sections)", re.I)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def check_content_placeholders(path: Path) -> tuple[list[str], list[str]]:
    """Return (errors, warnings) for weak-engine content holes in SVG text."""
    errors: list[str] = []
    warnings: list[str] = []
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        return [f"{path.name}: read error: {exc}"], []
    # Only content pages — cover/ending may be sparse by design
    name = path.name
    if not re.search(r"\d+b?_content\.svg$", name) and "content" not in name:
        return [], []
    missing = text.count("[缺]")
    if missing:
        errors.append(f"{path.name}: contains [缺] placeholder ×{missing} — fill table_data/sections and re-scaffold")
    if STUB_PLACEHOLDER_RE.search(text):
        errors.append(
            f"{path.name}: literal scaffold stub (补全 points/desc/tags…) rendered as body — "
            f"sections had no fuel; fill outline sections[].points and re-scaffold"
        )
    # 密度哨兵（WARN 不拦）：空壳页 89–164 字 / 健康页 363+（0922 实测），
    # 但表格/图表金标变体可低至 110 —— 拿不准的不硬拦，出片后人工可辨。
    n_chars = 0
    try:
        n_chars = sum(
            len((el.text or "").strip())
            for el in ET.fromstring(text).iter()
            if _local(el.tag) in {"text", "tspan"}
        )
    except ET.ParseError:
        pass  # check_svg reports the parse error itself
    if 0 < n_chars < 150:
        warnings.append(
            f"{path.name}: content page very sparse ({n_chars} text chars) — "
            f"check sections[].points/desc fuel"
        )
    # 0922 D 批：空 <text> 元素（框/图标在、文字空）— 空 icon 药丸实证（ses
    # 14-05-56 slide3/9）。clip_label 清空 + icon_chip 无守卫的产物，禁止带病出片。
    empty_texts = re.findall(r"<text\b[^>]*>(?:\s|<(?!/?text\b)[^>]*>)*</text>", text)
    if empty_texts:
        errors.append(
            f"{path.name}: empty <text> element ×{len(empty_texts)} — "
            f"icon pill / label rendered without text; shorten the tag or drop the chip"
        )
    if re.search(r">方案[A-F]<", text) or "方案A" in text:
        warnings.append(
            f"{path.name}: generic 方案A/B/C column label — set explicit table_headers in outline"
        )
    if "缺少 chart.series" in text:
        errors.append(f"{path.name}: chart page missing series — fill outline chart.series and re-scaffold")
    if "beta_static/quotes" in text or "beta/beta_static" in text:
        # Non-beta decks must not reference beta-only assets (convert fails)
        warnings.append(f"{path.name}: references beta_static asset — use vector mark or template asset")
    if re.search(r">✓\s", text) and "icon" in text.lower():
        warnings.append(f"{path.name}: possible duplicate checkmark (unicode + icon)")
    if _content_header_lacks_page_title(text):
        errors.append(
            f"{path.name}: page chrome title missing in <g id=\"header\"> — "
            f"set pages[].title (not only section_title) and re-scaffold"
        )
    return errors, warnings


def _content_header_lacks_page_title(svg_text: str) -> bool:
    """True when content SVG header has no h1-sized text (empty title / lead-only)."""
    try:
        root = ET.fromstring(svg_text)
    except ET.ParseError:
        return False
    header = None
    for child in list(root):
        if _local(child.tag) == "g" and (child.get("id") or "") == "header":
            header = child
            break
    if header is None:
        return True
    for el in header.iter():
        if _local(el.tag) != "text":
            continue
        try:
            size = float(str(el.get("font-size") or "").strip())
        except ValueError:
            continue
        if not (26 <= size <= 36):
            continue
        chunks = [el.text or ""]
        chunks.extend(child.text or "" for child in el)
        if any(str(s).strip() for s in chunks):
            return False
    return True


def check_svg(path: Path) -> list[str]:
    errors: list[str] = []
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as exc:
        return [f"{path.name}: parse error: {exc}"]

    if _local(root.tag) != "svg":
        errors.append(f"{path.name}: root must be <svg>")
        return errors

    vb = (root.get("viewBox") or "").strip()
    if not VIEWBOX_RE.match(vb):
        errors.append(f"{path.name}: viewBox must be '0 0 1280 720' (got {vb!r})")

    if root.get("class"):
        errors.append(f"{path.name}: root class= is forbidden")

    role = root.get("data-pptx-page-role") or "content"
    if role not in {"cover", "toc", "section", "content", "ending"}:
        errors.append(f"{path.name}: invalid data-pptx-page-role={role!r}")

    top_groups = [
        c for c in list(root)
        if _local(c.tag) == "g" and (c.get("id") or "").strip()
    ]
    min_groups = 2 if role in {"cover", "ending", "toc", "section"} else 3
    if not (min_groups <= len(top_groups) <= 12):
        errors.append(
            f"{path.name}: expect {min_groups}–12 top-level <g id=...> groups "
            f"(found {len(top_groups)})"
        )

    for elem in root.iter():
        name = _local(elem.tag)
        if name in FORBIDDEN_TAGS:
            errors.append(f"{path.name}: forbidden <{name}>")
        elif name not in ALLOWED_TAGS and not name.startswith("{"):
            # Unknown tags: warn as error for fail-closed authoring.
            if name not in {"metadata"}:
                errors.append(f"{path.name}: unsupported <{name}>")
        if elem.get("class"):
            errors.append(f"{path.name}: class= forbidden on <{name}>")
        # Event-handler attributes (SVG injection channel · F-40)
        for attr in list(elem.attrib):
            al = attr.lower()
            if al.startswith("on") or al in {"onload", "onclick", "onerror", "onmouseover"}:
                errors.append(f"{path.name}: forbidden event attr {attr!r} on <{name}>")
        style = elem.get("style")
        if style:
            if re.search(r"\bon\w+\s*=", style, re.I):
                errors.append(f"{path.name}: forbidden event-like style on <{name}>")
            # Ban animation / @font-face / absolute position even when "font" appears
            if re.search(r"animation|@font-face|position\s*:", style, re.I):
                errors.append(f"{path.name}: forbidden style content on <{name}>")
            elif "@" in style and "url(#" not in style:
                errors.append(f"{path.name}: forbidden style content on <{name}>")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("project_path", type=Path)
    args = parser.parse_args()
    svg_dir = args.project_path / "svg_output"
    if not svg_dir.is_dir():
        # Common miss: passing the svg_output dir itself (→ svg_output\svg_output)
        if args.project_path.name == "svg_output":
            print(
                "ERROR: pass the PROJECT ROOT (the dir containing svg_output/), "
                "not svg_output itself",
                file=sys.stderr,
            )
        else:
            print(f"ERROR: missing {svg_dir}", file=sys.stderr)
        return 1
    files = sorted(svg_dir.glob("*.svg"))
    if not files:
        print("ERROR: no SVG files", file=sys.stderr)
        return 1
    all_errors: list[str] = []
    all_warnings: list[str] = []
    for f in files:
        all_errors.extend(check_svg(f))
        errs, warns = check_content_placeholders(f)
        all_errors.extend(errs)
        all_warnings.extend(warns)
    for w in all_warnings:
        print(f"WARN: {w}", file=sys.stderr)
    if all_errors:
        for e in all_errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    print(f"OK: {len(files)} SVG file(s) passed svg_quality_lite")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
