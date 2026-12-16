#!/usr/bin/env python3
"""文字「自定义」风格：在常规快/质链上按描述发挥。

本版 Step 0 **不上架**「自定义」选项（见 SKILL / 交付规格 §8）；本模块与
``themes/custom.json`` **保留**，供下版优化后重新开放。

不另造套版路径。只影响 ``template=custom``：从 ``style_description`` /
``brand_colors`` 推导主色与配方提示；六套预设模板不读本模块结果。
"""

from __future__ import annotations

import re
from typing import Any

_HEX_RE = re.compile(r"#([0-9A-Fa-f]{6})\b")
_HEX_SHORT_RE = re.compile(r"#([0-9A-Fa-f]{3})\b")

# 描述里的风格词 → 快速档 style_recipe（与 Sharp/Soft/Rounded/Pill 同族）
_RECIPE_HINTS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("极简", "锐利", "直角", "硬朗", "sharp"), "Sharp"),
    (("圆润", "亲和", "温润", "柔和", "rounded"), "Rounded"),
    (("胶囊", "pill", "更松"), "Pill"),
    (("简约", "商务", "正式", "克制", "soft"), "Soft"),
)

_DEFAULT_PRIMARY = "#333333"


def _expand_short_hex(h3: str) -> str:
    return "".join(ch * 2 for ch in h3)


def extract_hex_colors(*texts: str) -> list[str]:
    """按出现顺序收集 #RRGGBB（含 #RGB 展开），去重保序。"""
    found: list[str] = []
    seen: set[str] = set()
    for text in texts:
        if not text:
            continue
        for match in _HEX_RE.finditer(text):
            color = f"#{match.group(1).upper()}"
            if color not in seen:
                seen.add(color)
                found.append(color)
        for match in _HEX_SHORT_RE.finditer(text):
            color = f"#{_expand_short_hex(match.group(1)).upper()}"
            if color not in seen:
                seen.add(color)
                found.append(color)
    return found


def _mix_light(hex6: str, pct: float = 0.35) -> str:
    raw = hex6.lstrip("#")
    r, g, b = int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)

    def mix(channel: int) -> int:
        return int(round(channel + (255 - channel) * pct))

    return f"#{mix(r):02X}{mix(g):02X}{mix(b):02X}"


def _mix_dark(hex6: str, pct: float = 0.3) -> str:
    raw = hex6.lstrip("#")
    r, g, b = int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)

    def mix(channel: int) -> int:
        return int(round(channel * (1 - pct)))

    return f"#{mix(r):02X}{mix(g):02X}{mix(b):02X}"


def recipe_hint_from_description(description: str) -> str:
    text = (description or "").lower()
    for keys, recipe in _RECIPE_HINTS:
        if any(k.lower() in text for k in keys):
            return recipe
    return "Soft"


def resolve_custom_palette(constraints: dict[str, Any] | None) -> dict[str, str]:
    """返回 CSS / 主题用色板。仅供 template=custom。

    优先级：brand_colors[0] → style_description 内 hex → 默认深灰。
    """
    data = constraints if isinstance(constraints, dict) else {}
    desc = str(data.get("style_description") or "").strip()
    brands = data.get("brand_colors")
    brand_text = ""
    if isinstance(brands, list):
        brand_text = " ".join(str(b) for b in brands if isinstance(b, str))

    colors = extract_hex_colors(brand_text, desc)
    primary = colors[0] if colors else _DEFAULT_PRIMARY
    accent = colors[1] if len(colors) > 1 else _mix_light(primary, 0.35)
    light = colors[2] if len(colors) > 2 else _mix_light(primary, 0.55)
    deep = _mix_dark(primary, 0.35)
    panel = _mix_light(primary, 0.88)

    return {
        "primary": primary,
        "accent": accent,
        "light": light,
        "deep": deep,
        "panel": panel,
        "bg": "#FFFFFF",
        "text": "#24303E",
        "text_secondary": "#5D6B7A",
        "text_muted": "#969696",
        "white": "#FFFFFF",
        "style_recipe_hint": recipe_hint_from_description(desc),
        "style_description": desc,
    }


def is_custom_template(template: str | None) -> bool:
    return str(template or "").strip().lower() == "custom"


def apply_custom_css_vars(slide_html: str, palette: dict[str, str]) -> str:
    """给 ``.slide`` 写入 --main/--accent/--light（仅 custom 换肤调用）。"""
    main = palette.get("primary") or _DEFAULT_PRIMARY
    accent = palette.get("accent") or _mix_light(main)
    light = palette.get("light") or _mix_light(main, 0.55)
    vars_css = f"--main:{main};--accent:{accent};--light:{light}"

    def _inject(match: re.Match[str]) -> str:
        tag = match.group(0)
        if re.search(r"style=", tag, flags=re.I):
            inner = re.search(r'style="([^"]*)"', tag, flags=re.I)
            if not inner:
                return tag
            style = inner.group(1)
            style = re.sub(r"--main\s*:\s*[^;]+;?", "", style)
            style = re.sub(r"--accent\s*:\s*[^;]+;?", "", style)
            style = re.sub(r"--light\s*:\s*[^;]+;?", "", style)
            style = style.strip().rstrip(";")
            merged = f"{vars_css};{style}" if style else vars_css
            return re.sub(r'style="[^"]*"', f'style="{merged}"', tag, count=1, flags=re.I)
        return tag[:-1] + f' style="{vars_css}">'

    return re.sub(
        r'<div\b[^>]*\bclass="[^"]*\bslide\b[^"]*"[^>]*>',
        _inject,
        slide_html,
        count=1,
        flags=re.I,
    )
