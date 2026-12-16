#!/usr/bin/env python3
"""质量档槽内 HTML 片段（从 outputs/_mw_sec/build_cmint_quality.py 抽出）。

模板无关：用 CSS 变量 ``var(--main)`` / ``var(--mist)`` 等，由壳层 theme 注入。
禁止写死 ``#1E5BB5``。
"""

from __future__ import annotations

import html as html_lib

ICONS: dict[str, str] = {
    "shield": '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    "lock": '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
    "key": '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M14 9l2 2"/>',
    "doc": '<rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h4"/>',
    "gear": '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
    "cloud": '<path d="M7 18h10a4 4 0 00.8-7.9A6 6 0 006.2 12 3.5 3.5 0 007 18z"/>',
    "network": '<circle cx="12" cy="12" r="3"/><circle cx="4.5" cy="5.5" r="2"/><circle cx="19.5" cy="5.5" r="2"/><circle cx="12" cy="19.5" r="2"/><path d="M6 7l4 3.5M18 7l-4 3.5M12 15v2.5"/>',
    "eye": '<path d="M2 12c3-5 7-7 10-7s7 2 10 7c-3 5-7 7-10 7s-7-2-10-7z"/><circle cx="12" cy="12" r="3"/>',
    "flag": '<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>',
    "clock": '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 3"/>',
    "scale": '<path d="M12 4v16M7 20h10M12 6l-6 2M12 6l6 2"/><path d="M6 8l-2.5 5a2.9 2.9 0 005 0zM18 8l-2.5 5a2.9 2.9 0 005 0z"/>',
    "people": '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.6c2.9.4 5 2.8 5 5.4"/>',
    "db": '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
    "alert": '<path d="M12 3L22 20H2z"/><path d="M12 10v5M12 17.6v.4"/>',
    "check": '<circle cx="12" cy="12" r="8"/><path d="M8.5 12.5l2.5 2.5 4.5-5.5"/>',
    "link": '<path d="M10 13.5a4.5 4.5 0 006.4.4l3-3a4.5 4.5 0 00-6.4-6.4l-1.7 1.7"/><path d="M14 10.5a4.5 4.5 0 00-6.4-.4l-3 3a4.5 4.5 0 006.4 6.4l1.7-1.7"/>',
    "chart": '<path d="M4 20V10M10 20V4M16 20v-8"/><path d="M2 20h20"/>',
    "box": '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M4 10h16M9 6v4"/>',
    "window": '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9h16M7 7h.01M9.5 7h.01"/>',
    "send": '<path d="M3 12l18-8-7 18-3-7z"/><path d="M11 15l7-8"/>',
    "coin": '<circle cx="12" cy="12" r="8"/><path d="M8.5 9.5L12 13l3.5-3.5M12 13v5M9 15.5h6"/>',
    "target": '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.5"/>',
    "monitor": '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M9 21h6M12 17v4"/>',
    "arrow": '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>',
}


def esc(text: str) -> str:
    return html_lib.escape(text, quote=False)


def box(x: int, y: int, w: int, h: int, style: str, inner: str = "", z: int = 1) -> str:
    return (
        f'<div style="position:absolute;left:{x}px;top:{y}px;width:{w}px;height:{h}px;'
        f'box-sizing:border-box;z-index:{z};{style}">{inner}</div>'
    )


def badge(x: int, y: int, num: str, bg: str = "var(--main)", invert: bool = False) -> str:
    if invert:
        return box(
            x, y, 40, 40,
            "border-radius:20px;background:#fff;color:var(--main);text-align:center;"
            "line-height:40px;font-size:18px;font-weight:700;z-index:2",
            esc(num), z=2,
        )
    return box(
        x, y, 40, 40,
        f"border-radius:20px;background:{bg};color:#fff;text-align:center;"
        "line-height:40px;font-size:18px;font-weight:700;z-index:2",
        esc(num), z=2,
    )


def icon_seat(name: str, x: int, y: int, size: int = 44, dark_seat: bool = False) -> str:
    path = ICONS.get(name, ICONS["doc"])
    isz = round(size * 0.55)
    off = (size - isz) // 2
    seat_bg = "rgba(255,255,255,0.18)" if dark_seat else "var(--mist)"
    stroke = "#fff" if dark_seat else "var(--main)"
    return (
        box(x, y, size, size, f"border-radius:12px;background:{seat_bg}", z=2)
        + f'<svg style="position:absolute;left:{x + off}px;top:{y + off}px;width:{isz}px;height:{isz}px;z-index:2" '
        f'viewBox="0 0 24 24" fill="none" stroke="{stroke}" stroke-width="2" stroke-linecap="round" '
        f'stroke-linejoin="round">{path}</svg>'
    )


def main_bar(x: int, y: int, w: int = 48, color: str = "var(--main)") -> str:
    return box(x, y, w, 6, f"border-radius:3px;background:{color}", z=2)


def chip(text_s: str) -> str:
    return (
        '<div style="background:var(--mist);border-radius:9999px;height:30px;'
        "color:var(--deep);font-size:18px;line-height:30px;padding:0 14px;z-index:2;"
        f'white-space:nowrap;display:inline-block">{esc(text_s)}</div>'
    )


def bottom_band(
    icon_name: str,
    label: str,
    pills: list[str],
    *,
    top: int = 448,
    height: int = 56,
) -> str:
    """Mist 渐变底带 + 引导图标 + 源词胶囊。"""
    body = (
        '<div style="display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;'
        'border-radius:12px;background:var(--mist);flex:none;z-index:2">'
        f'<svg style="width:24px;height:24px" viewBox="0 0 24 24" fill="none" stroke="var(--main)" '
        f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
        f'{ICONS.get(icon_name, ICONS["arrow"])}</svg></div>'
        f'<div style="font-size:20px;font-weight:700;color:var(--deep);white-space:nowrap">{esc(label)}</div>'
    )
    body += "".join(chip(item) for item in pills)
    return (
        f'<div data-band="bottom" style="position:absolute;left:0;top:{top}px;width:1200px;height:{height}px;'
        "box-sizing:border-box;z-index:1;border-radius:12px;display:flex;align-items:center;gap:12px;"
        "padding:0 16px;background:linear-gradient(90deg,#F0F5FF,#D4E4FC);"
        f'border:1px solid var(--edge,#E2E8F0)">{body}</div>'
    )


def top_band(metrics: list[tuple[str, str]], *, height: int = 56) -> str:
    """顶部指标带：每项 (数字, 标签)，数字必须来自源材料。"""
    body = "".join(
        f'<div style="display:flex;flex-direction:column;gap:2px;z-index:2">'
        f'<div style="font-size:28px;font-weight:700;color:var(--main);line-height:1.1">{esc(value)}</div>'
        f'<div style="font-size:18px;color:var(--sub,#4A5568);line-height:1.1;white-space:nowrap">{esc(label)}</div></div>'
        for value, label in metrics
    )
    return (
        f'<div data-band="top" style="position:absolute;left:0;top:0;width:1200px;height:{height}px;'
        "box-sizing:border-box;z-index:1;border-radius:12px;display:flex;align-items:center;gap:48px;"
        "padding:0 28px;background:linear-gradient(90deg,#F0F5FF,#D4E4FC);"
        f'border:1px solid var(--edge,#E2E8F0)">{body}</div>'
    )


def gradient_card(x: int, y: int, w: int, h: int, solid: bool = False) -> str:
    if solid:
        style = (
            "background:linear-gradient(160deg,var(--main),var(--bright,#2B7DE9));"
            "border:1px solid var(--edge,#B9CCF2);border-radius:16px;overflow:hidden;"
            "box-shadow:0 8px 24px color-mix(in srgb,var(--main) 15%,transparent)"
        )
    else:
        style = (
            "background:linear-gradient(180deg,#F0F5FF,#E8F0FE);"
            "border:1px solid var(--edge,#B9CCF2);border-radius:16px;overflow:hidden;"
            "box-shadow:0 4px 12px color-mix(in srgb,var(--main) 12%,transparent)"
        )
    return box(x, y, w, h, style, z=1)
