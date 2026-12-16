"""从 themes/*.json + html/shells/*.html 抽出六壳几何 SSOT。

权威来源是 theme 的 chrome/assets/colors/type，以及壳 HTML 里
.title / #slot / .page-no、body 底图（或 beta 的 .bg）的实测像素。
禁止在 PptxGenJS 侧手抄第二套。

用法：
  python scripts/build_shell_geometry.py            # 写 themes/shell_geometry.json
  python scripts/build_shell_geometry.py --check     # 与已落盘文件比对，不一致退出 2
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
THEMES = SKILL / "themes"
SHELLS = SKILL / "html" / "shells"
OUT = THEMES / "shell_geometry.json"

# content.css 里 .page-no / #slot 的公共默认（壳 HTML 可覆盖 top/height）
# 画布 1280×720：顶栏 132（页题 top48）+ 槽 548 → 槽底 680；无 mist 底栏，页码 .page-no@688
PAGE_NO_DEFAULT = {"right": 48, "top": 688, "font_size": 18}
SLOT_DEFAULT = {"left": 48, "width": 1184}
CANVAS_W = 1280
CANVAS_H = 720

TEMPLATES = ("biz", "report", "tech")


def _style_map(style: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for part in style.split(";"):
        if ":" not in part:
            continue
        key, value = part.split(":", 1)
        out[key.strip().lower()] = value.strip()
    return out


def _px(value: str | None, default: float | None = None) -> float | None:
    if value is None:
        return default
    match = re.search(r"(-?\d+(?:\.\d+)?)", value)
    if not match:
        return default
    return float(match.group(1))


def _url_from_bg(style: str) -> str | None:
    match = re.search(r"url\(['\"]?([^'\"]+)['\"]?\)", style)
    if not match:
        return None
    href = match.group(1)
    # ../../assets/... → assets/...
    while href.startswith("../"):
        href = href[3:]
    return href


def parse_shell(template: str) -> dict:
    path = SHELLS / f"{template}.html"
    if not path.is_file():
        raise SystemExit(f"缺少壳 HTML: {path}")
    text = path.read_text(encoding="utf-8")
    title = re.search(r'<p class="title"[^>]*style="([^"]*)"', text)
    slot = re.search(r'<div id="slot"[^>]*style="([^"]*)"', text)
    page_no = re.search(r'<div class="page-no"[^>]*style="([^"]*)"', text)
    # 不透明底图挂 body；beta 半透明仍用 .bg
    body = re.search(r'<body[^>]*style="([^"]*)"', text)
    bg = re.search(r'<div class="bg"[^>]*style="([^"]*)"', text)
    baseline = re.search(r'data-baseline="([^"]+)"', text)
    if not title or not slot:
        raise SystemExit(f"{path.name}: 缺 .title 或 #slot")
    t = _style_map(title.group(1))
    s = _style_map(slot.group(1))
    p = _style_map(page_no.group(1)) if page_no else {}
    body_s = _style_map(body.group(1)) if body else {}
    b = _style_map(bg.group(1)) if bg else {}
    slot_top = _px(s.get("top"))
    slot_h = _px(s.get("height"))
    if slot_top is None or slot_h is None:
        raise SystemExit(f"{path.name}: #slot 缺 top/height")
    href = (
        _url_from_bg(body_s.get("background-image", "") or "")
        or _url_from_bg(body_s.get("background", "") or "")
        or _url_from_bg(b.get("background-image", "") or "")
        or _url_from_bg(";".join(f"{k}:{v}" for k, v in b.items()))
    )
    # .bg 有显式 opacity 时用它（beta=0.1）；否则 body 底图视为不透明
    bg_op = _px(b.get("opacity"), 1.0)
    return {
        "title": {
            "left": _px(t.get("left"), 40.0),
            "top": _px(t.get("top"), 36.0),
            "font_size": _px(t.get("font-size"), 36.0),
            "color": t.get("color", "#0070C0"),
            "baseline": float(baseline.group(1)) if baseline else None,
        },
        "slot": {
            "left": SLOT_DEFAULT["left"],
            "width": SLOT_DEFAULT["width"],
            "top": slot_top,
            "height": slot_h,
        },
        "page_no": {
            "right": PAGE_NO_DEFAULT["right"],
            "top": PAGE_NO_DEFAULT["top"],
            "font_size": PAGE_NO_DEFAULT["font_size"],
            "color": p.get("color", "#888888"),
        },
        "content_bg_href": href,
        "bg_opacity": bg_op,
    }


def build_one(template: str) -> dict:
    theme_path = THEMES / f"{template}.json"
    if not theme_path.is_file():
        raise SystemExit(f"缺少 theme: {theme_path}")
    theme = json.loads(theme_path.read_text(encoding="utf-8"))
    shell = parse_shell(template)
    chrome = theme.get("chrome") if isinstance(theme.get("chrome"), dict) else {}
    colors = theme.get("colors") if isinstance(theme.get("colors"), dict) else {}
    typ = theme.get("type") if isinstance(theme.get("type"), dict) else {}
    assets = theme.get("assets") if isinstance(theme.get("assets"), dict) else {}
    features = theme.get("features") if isinstance(theme.get("features"), dict) else {}
    # 壳 HTML 的 slot.top 优先于 theme.chrome.content_y（simple/beta 会分歧）
    content_y = shell["slot"]["top"]
    content_h = shell["slot"]["height"]
    page_no_top = float(shell.get("page_no", {}).get("top") or PAGE_NO_DEFAULT["top"])
    return {
        "id": template,
        "name": theme.get("name") or template,
        "canvas": {"width": CANVAS_W, "height": CANVAS_H},
        "colors": {
            "primary": colors.get("primary", "#0070C0"),
            "accent": colors.get("accent", colors.get("primary", "#0070C0")),
            "secondary_accent": colors.get("secondary_accent", colors.get("accent", "#5B9BD5")),
            "text": colors.get("text", "#1A1A2E"),
            "text_secondary": colors.get("text_secondary", "#4A5568"),
            "text_muted": colors.get("text_muted", "#888888"),
            "panel": colors.get("panel", "#F1F5FD"),
            "bg": colors.get("bg", "#FFFFFF"),
            "white": colors.get("white", "#FFFFFF"),
            "deep": colors.get("deep", colors.get("primary", "#0070C0")),
        },
        "type": {
            "title": typ.get("title", 36),
            "body": typ.get("body", 14),
            "page_number": typ.get("page_number", 12),
            "cover_title": typ.get("cover_title", 48),
        },
        "chrome": {
            "margin_x": chrome.get("margin_x", 40),
            "margin_y": chrome.get("margin_y", 48),
            # 页题 / 槽 / 底栏一律跟壳 HTML（禁止 theme 旧 content_y 盖过）
            "title_y": float(shell["title"]["top"]),
            "content_y": content_y,
            "content_h": content_h,
            # footer_y = 槽底（安全下沿）；无底栏横框。页码落在 688（720 画布）
            "footer_y": int(content_y + content_h),
            "page_no_y": int(page_no_top),
        },
        "shell": shell,
        "assets": {
            "cover": assets.get("cover"),
            "content_bg": assets.get("content_bg")
            or assets.get("slide_bg")
            or shell.get("content_bg_href"),
            "end": assets.get("end") or assets.get("cover"),
            "toc": assets.get("toc"),
            "chapter": assets.get("chapter"),
            "logo": assets.get("logo"),
            "cover_line": assets.get("cover_line"),
        },
        "features": {
            "toc": bool(features.get("toc")),
            "lit_toc": bool(features.get("lit_toc")),
            "chapter": bool(features.get("chapter")),
            "toc_per_page": int(features.get("toc_per_page") or 10),
        },
    }


def build_all() -> dict:
    templates = {tid: build_one(tid) for tid in TEMPLATES}
    # custom 文字风格：手写 themes/custom.json，不进六模板烟测循环；重跑时保留已有条目
    custom_theme = SKILL / "themes" / "custom.json"
    if custom_theme.is_file():
        templates["custom"] = build_one("custom")
    return {
        "_meta": {
            "source": "themes/*.json + html/shells/*.html",
            "generator": "scripts/build_shell_geometry.py",
            "note": "PptxGenJS 快速档壳层只读本文件；改壳请改 theme/壳 HTML 后重跑本脚本；custom 为文字风格、无六套底图",
        },
        "templates": templates,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="与已落盘 SSOT 比对")
    args = parser.parse_args()
    data = build_all()
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if not OUT.is_file():
            print(f"ERROR: 缺少 {OUT}", file=sys.stderr)
            return 2
        existing = OUT.read_text(encoding="utf-8")
        if existing != text:
            print("ERROR: themes/shell_geometry.json 与 themes+shells 不一致，请重跑 build_shell_geometry.py", file=sys.stderr)
            return 2
        print("OK: shell_geometry SSOT")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"OK: wrote {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
