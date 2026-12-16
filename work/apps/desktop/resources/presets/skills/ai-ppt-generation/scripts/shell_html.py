"""把壳层 SVG 标记誊成 1280×720 的 HTML，供 html2pptx 按元素导出。

封面 / 目录 / 点亮页 / 章节页 / 尾页在函数内部仍用 SVG 标记排坐标，
写出文件时调用本模块。文字变成绝对定位文本，矩形变成色块，
圆、线、多边形、路径各用一个内联 SVG（与内容槽图标同一条绘制路径）。
绘制函数还在，删函数要等整包对照收口。

文字的 top 用「基线 − 0.8×字号」。内容页标题栏已经按这个系数从 SVG
基线换算（cmint 标题基线 58、字号 34.667、top 30.27）。水平居中 / 右
对齐用墨迹宽度回推 left，不用 transform（transform 会被 html2pptx 收成截图）。
"""

from __future__ import annotations

import html
import xml.etree.ElementTree as ET
from pathlib import Path

# 与内容页标题栏同一换算，见 html/shells/cmint.html。
TEXT_ASCENT = 0.8

_GEOM = {"circle", "ellipse", "line", "polyline", "polygon", "path"}


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _attr(el: ET.Element, name: str, default: str = "") -> str:
    if name in el.attrib:
        return el.attrib[name]
    for key, value in el.attrib.items():
        if key.rsplit("}", 1)[-1] == name:
            return value
    return default


def _num(el: ET.Element, name: str, default: float = 0.0) -> float:
    raw = _attr(el, name)
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _esc(value: str) -> str:
    return html.escape(value, quote=True)


def _ink_width(text: str, size: float, weight: str) -> float:
    """微软雅黑墨迹宽。加粗走 msyhbd。字体缺失时按字号估算。"""
    try:
        from PIL import ImageFont

        bold = weight in {"bold", "700", "800", "900"} or (weight.isdigit() and int(weight) >= 600)
        path = r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc"
        font = ImageFont.truetype(path, max(1, int(round(size))))
        return float(font.getlength(text))
    except (OSError, ValueError):
        width = 0.0
        for ch in text:
            width += size if ord(ch) > 0x2E7F else size * 0.56
        return width


def _text_html(el: ET.Element) -> str:
    text = "".join(el.itertext()).strip()
    if not text:
        return ""
    size = _num(el, "font-size", 16.0)
    anchor = _attr(el, "text-anchor", "start") or "start"
    weight = _attr(el, "font-weight", "400") or "400"
    fill = _attr(el, "fill", "#000000") or "#000000"
    family = _attr(el, "font-family", "Microsoft YaHei, sans-serif")
    x = _num(el, "x")
    top = _num(el, "y") - TEXT_ASCENT * size
    width = _ink_width(text, size, weight)
    if anchor == "middle":
        left = x - width / 2
    elif anchor == "end":
        left = x - width
    else:
        left = x
    return (
        f'<p style="position:absolute;left:{left:.2f}px;top:{top:.2f}px;margin:0;padding:0;'
        f"font-size:{size:.2f}px;line-height:1;font-weight:{_esc(weight)};color:{_esc(fill)};"
        f'font-family:{_esc(family)};white-space:nowrap">{_esc(text)}</p>'
    )


def _is_full_bleed(x: float, y: float, w: float, h: float) -> bool:
    """1280×720 整页底图（允许轻微偏移）。"""
    return x <= 8 and y <= 8 and w >= 1260 and h >= 700


def _image_html(el: ET.Element) -> str:
    href = _attr(el, "href")
    if not href:
        return ""
    x, y = _num(el, "x"), _num(el, "y")
    w, h = _num(el, "width"), _num(el, "height")
    if w <= 0 or h <= 0:
        return ""
    opacity = _attr(el, "opacity")
    try:
        op = float(opacity) if opacity else 1.0
    except ValueError:
        op = 1.0
    # 不透明整页底图 → 交给 body background，不贴 <img>
    if _is_full_bleed(x, y, w, h) and op >= 0.98:
        return f'<!--canvas-bg:{_esc(href)}-->'
    extra = f"opacity:{opacity};" if opacity else ""
    return (
        f'<img src="{_esc(href)}" alt="" style="position:absolute;left:{x:.2f}px;top:{y:.2f}px;'
        f'width:{w:.2f}px;height:{h:.2f}px;object-fit:fill;{extra}">'
    )


def _rect_html(el: ET.Element) -> str:
    fill = _attr(el, "fill")
    if not fill or fill == "none":
        return _geom_svg(el)
    x, y = _num(el, "x"), _num(el, "y")
    w, h = _num(el, "width", 0.0), _num(el, "height", 0.0)
    if w <= 0 or h <= 0:
        return ""
    # 整页近白垫底：底图已挂 body 时再画一层会变成白底夹层，跳过
    if _is_full_bleed(x, y, w, h) and fill.upper() in {"#FFFFFF", "#FFF", "WHITE", "RGB(255,255,255)"}:
        return ""
    radius = _num(el, "rx")
    if radius <= 0:
        radius = _num(el, "ry")
    rounded = f"border-radius:{radius:.2f}px;" if radius > 0 else ""
    return (
        f'<div style="position:absolute;left:{x:.2f}px;top:{y:.2f}px;width:{w:.2f}px;height:{h:.2f}px;'
        f'background:{_esc(fill)};{rounded}"></div>'
    )


def _geom_svg(el: ET.Element) -> str:
    """圆、线、路径、无填充矩形：原样放进整页内联 SVG，坐标不用重算。"""
    attrs = []
    for key, value in el.attrib.items():
        name = key.rsplit("}", 1)[-1]
        attrs.append(f'{name}="{_esc(value)}"')
    body = f"<{_local(el.tag)} {' '.join(attrs)}/>"
    return (
        '<svg style="position:absolute;left:0;top:0;width:1280px;height:720px" '
        f'viewBox="0 0 1280 720" fill="none">{body}</svg>'
    )


class _KeepComments(ET.TreeBuilder):
    def comment(self, data: str) -> None:
        self.start(ET.Comment, {})
        self.data(data)
        self.end(ET.Comment)


def _parse_svg(svg_text: str) -> ET.Element:
    parser = ET.XMLParser(target=_KeepComments())
    parser.feed(svg_text)
    return parser.close()


def _walk(el: ET.Element, parts: list[str]) -> None:
    for child in list(el):
        if child.tag is ET.Comment:
            parts.append(f"<!--{child.text or ''}-->")
            continue
        name = _local(child.tag)
        if name == "g":
            _walk(child, parts)
        elif name == "text":
            piece = _text_html(child)
            if piece:
                parts.append(piece)
        elif name == "image":
            piece = _image_html(child)
            if piece:
                parts.append(piece)
        elif name == "rect":
            piece = _rect_html(child)
            if piece:
                parts.append(piece)
        elif name in _GEOM:
            parts.append(_geom_svg(child))


def svg_to_shell_html(svg_text: str) -> str:
    root = _parse_svg(svg_text)
    parts: list[str] = []
    _walk(root, parts)
    canvas_bg = ""
    kept: list[str] = []
    for piece in parts:
        m = re_canvas_bg(piece)
        if m and not canvas_bg:
            canvas_bg = m
            continue
        if piece.startswith("<!--canvas-bg:"):
            continue
        kept.append(piece)
    body = "\n".join(kept)
    role = root.attrib.get("data-pptx-page-role", "")
    role_attr = f' data-pptx-page-role="{_esc(role)}"' if role else ""
    if canvas_bg:
        body_style = (
            f'style="margin:0;width:1280px;height:720px;overflow:hidden;'
            f"background:#fff url('{_esc(canvas_bg)}') center / cover no-repeat\""
        )
    else:
        body_style = 'style="margin:0;width:1280px;height:720px;overflow:hidden;background:#fff"'
    return (
        '<!DOCTYPE html><html><head><meta charset="utf-8">'
        "<style>html,body{margin:0;width:1280px;height:720px;overflow:hidden}</style>"
        f"</head><body {body_style}{role_attr}>{body}</body></html>"
    )


def re_canvas_bg(piece: str) -> str:
    if not piece.startswith("<!--canvas-bg:") or not piece.endswith("-->"):
        return ""
    return piece[len("<!--canvas-bg:") : -3].strip()


def write_shell_html(svg_path: Path, dest: Path) -> None:
    dest.write_text(svg_to_shell_html(svg_path.read_text(encoding="utf-8")), encoding="utf-8")
