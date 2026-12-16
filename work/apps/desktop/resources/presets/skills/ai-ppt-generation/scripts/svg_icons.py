"""Curated 24×24 filled SVG icons for ai-ppt-skill motifs.

Inline paths (no external icon pack) so svg_to_pptx keeps them as editable shapes.
Names map to common section themes used by beta_layouts.theme_for().
"""
from __future__ import annotations

import re

from text_fit import clip_label, e, safe_color, text_baseline_vcenter, text_display_width

# viewBox 0 0 24 24 — filled / silhouette style
ICON_PATHS: dict[str, str] = {
    # communication / agent
    "message": "M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2zm3 5h10v2H7V9zm0 4h7v2H7v-2z",
    "bot": "M12 2a2 2 0 0 1 2 2v1h3a2 2 0 0 1 2 2v3h1a1 1 0 1 1 0 2h-1v3a2 2 0 0 1-2 2h-3v1a2 2 0 1 1-4 0v-1H7a2 2 0 0 1-2-2v-3H4a1 1 0 1 1 0-2h1V7a2 2 0 0 1 2-2h3V4a2 2 0 0 1 2-2zM9 10a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 9 10zm6 0a1.2 1.2 0 1 0 0 2.4A1.2 1.2 0 0 0 15 10z",
    "users": "M9 11a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm6.5 1a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.5 20c0-3.1 2.7-5.5 6.5-5.5s6.5 2.4 6.5 5.5v1H2.5v-1zm12.2-4.2c1.3.6 2.3 1.7 2.3 3.2v2h4.5v-1c0-2.3-1.8-4-4.3-4.2h-2.5z",
    "voice": "M12 3a3 3 0 0 1 3 3v6a3 3 0 1 1-6 0V6a3 3 0 0 1 3-3zm-7 8a1 1 0 0 1 1 1 6 6 0 0 0 12 0 1 1 0 1 1 2 0 8 8 0 0 1-7 7.9V22h4a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h4v-2.1A8 8 0 0 1 5 12a1 1 0 0 1 1-1z",
    # infra / security
    "shield": "M12 2l8 3v6.5c0 4.8-3.2 8.2-8 9.5-4.8-1.3-8-4.7-8-9.5V5l8-3zm-1.2 12.7l5-5-1.4-1.4-3.6 3.6-1.8-1.8-1.4 1.4 3.2 3.2z",
    "lock": "M8 10V8a4 4 0 1 1 8 0v2h1.5A1.5 1.5 0 0 1 19 11.5v8A1.5 1.5 0 0 1 17.5 21h-11A1.5 1.5 0 0 1 5 19.5v-8A1.5 1.5 0 0 1 6.5 10H8zm2 0h4V8a2 2 0 1 0-4 0v2zm2 4a1.5 1.5 0 0 0-.5 2.9V19h1v-2.1A1.5 1.5 0 0 0 12 14z",
    "network": "M12 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM4.5 15a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zm15 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM12 9.5v2.2l-5.2 3.1-.9-1.6L11 10.4V9.5h1zm1 0v.9l5.1 3-.9 1.6L13 11.7V9.5h0z",
    "nodes": "M6 6a2.5 2.5 0 1 1 0 5A2.5 2.5 0 0 1 6 6zm12 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM6 13a2.5 2.5 0 1 1 0 5A2.5 2.5 0 0 1 6 13zm12 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8.2 9.8l7.6 4.4-.9 1.6-7.6-4.4.9-1.6zm7.6-1.6l.9 1.6-7.6 4.4-.9-1.6 7.6-4.4z",
    "globe": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2c-.7 0-2.1 1.8-2.6 5h5.2C14.1 5.8 12.7 4 12 4zm-4.7 7c.1-.7.3-1.4.5-2h8.4c.2.6.4 1.3.5 2H7.3zm.5 2c-.2.6-.4 1.3-.5 2h8.4c-.1-.7-.3-1.4-.5-2H7.8zM12 20c.7 0 2.1-1.8 2.6-5h-5.2c.5 3.2 1.9 5 2.6 5z",
    "cloud": "M7.5 19A4.5 4.5 0 0 1 6.1 10.2 5.5 5.5 0 0 1 16.7 9a4 4 0 0 1 .8 7.9H7.5z",
    # performance / data
    "rocket": "M12 2c3 2.2 5 5.5 5 9.5 0 2-.5 3.7-1.3 5.1l2.5 2.5-1.4 1.4-2.3-2.3A8.6 8.6 0 0 1 12 19a8.6 8.6 0 0 1-2.5-.8l-2.3 2.3-1.4-1.4 2.5-2.5A9.7 9.7 0 0 1 7 11.5C7 7.5 9 4.2 12 2zm0 5.5A2 2 0 1 0 12 11a2 2 0 0 0 0-3.5zM8.2 18.3c.6.7 1.6 1.5 2.8 2.1-.2-1-.6-2.1-1.2-3.1-.6.2-1.2.5-1.6 1zM15.8 18.3c-.4-.5-1-.8-1.6-1-.6 1-1 2.1-1.2 3.1 1.2-.6 2.2-1.4 2.8-2.1z",
    "zap": "M13 2L4.5 13.5h6L9 22l10-13h-6L13 2z",
    "chart": "M4 19h16v2H4v-2zm2-2V11h3v6H6zm5 0V5h3v12h-3zm5 0v-4h3v4h-3z",
    "trend": "M3 17.5l1.4 1.4 5.1-5.1 3 3L21 7.3 19.6 5.9l-6.1 6.1-3-3L3 17.5z",
    "cpu": "M8 3h2v2h4V3h2v2h2a2 2 0 0 1 2 2v2h2v2h-2v4h2v2h-2v2a2 2 0 0 1-2 2h-2v2h-2v-2H8v2H6v-2H4a2 2 0 0 1-2-2v-2H0v-2h2v-4H0V9h2V7a2 2 0 0 1 2-2h2V3zm0 6v6h8V9H8z",
    "memory": "M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm1 3v6h2V8H6zm4 0v6h2V8h-2zm4 0v6h2V8h-2zM7 18h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z",
    "database": "M12 2C7.6 2 4 3.3 4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5c0-1.7-3.6-3-8-3zm0 2c3.3 0 6 .7 6 1.5S15.3 7 12 7 6 6.3 6 5.5 8.7 4 12 4zm0 14c-3.3 0-6-.7-6-1.5V15c1.4.8 3.6 1.2 6 1.2s4.6-.4 6-1.2v1.5c0 .8-2.7 1.5-6 1.5zm0-4.3c-3.3 0-6-.7-6-1.5V10c1.4.8 3.6 1.2 6 1.2s4.6-.4 6-1.2v2.2c0 .8-2.7 1.5-6 1.5z",
    "timer": "M12 4a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm1 4h-2v5.2l3.8 2.3 1-1.7-2.8-1.6V8zM9 2h6v2H9V2z",
    "perf": "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 2a7 7 0 0 0-1 13.9V17h2v1.9A7 7 0 0 0 12 5zm.9 2.1l1.4 1.4-2.5 2.5A2 2 0 1 1 10.4 12l2.5-2.5z",
    # product / process
    "layers": "M12 3l9 4.5-9 4.5-9-4.5L12 3zm0 8.2l7.5-3.7 1.5.7-9 4.5-9-4.5 1.5-.7L12 11.2zm0 4l7.5-3.7 1.5.7-9 4.5-9-4.5 1.5-.7L12 15.2z",
    "puzzle": "M14 3a2 2 0 0 1 2 2v1h2.5A1.5 1.5 0 0 1 20 7.5V10h-1a2 2 0 1 0 0 4h1v2.5a1.5 1.5 0 0 1-1.5 1.5H16v1a2 2 0 1 1-4 0v-1H9.5A1.5 1.5 0 0 1 8 17.5V15H7a2 2 0 1 1 0-4h1V8.5A1.5 1.5 0 0 1 9.5 7H12V6a2 2 0 0 1 2-2z",
    "settings": "M12 8.5A3.5 3.5 0 1 1 12 15a3.5 3.5 0 0 1 0-6.5zM10.1 2h3.8l.4 2.2a7.2 7.2 0 0 1 1.7.9l2.1-.9 1.9 3.3-1.7 1.5c.1.5.2 1 .2 1.5s-.1 1-.2 1.5l1.7 1.5-1.9 3.3-2.1-.9a7.2 7.2 0 0 1-1.7.9L13.9 22h-3.8l-.4-2.2a7.2 7.2 0 0 1-1.7-.9l-2.1.9-1.9-3.3 1.7-1.5A7.6 7.6 0 0 1 5.5 12c0-.5.1-1 .2-1.5L4 9.1 5.9 5.8l2.1.9a7.2 7.2 0 0 1 1.7-.9L10.1 2z",
    "check": "M9.5 16.2L5.3 12l1.4-1.4 2.8 2.8 7-7L18 7.8l-8.5 8.4z",
    "alert": "M12 3l10 18H2L12 3zm0 5.5a1 1 0 0 0-1 1V14a1 1 0 1 0 2 0V9.5a1 1 0 0 0-1-1zm0 8.2a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z",
    "x": "M7.05 5.64L12 10.59l4.95-4.95 1.41 1.41L13.41 12l4.95 4.95-1.41 1.41L12 13.41l-4.95 4.95-1.41-1.41L10.59 12 5.64 7.05l1.41-1.41z",
    "money": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm1 5v1.1A3 3 0 0 1 15 11h-2.2c-.4 0-.8.3-.8.8s.4.7.9.7H13a3 3 0 0 1 0 6v1.1h-2V18a3 3 0 0 1-2.2-2.8h2.1c.5 0 .9-.3.9-.8 0-.4-.4-.7-.9-.7H11a3 3 0 0 1 0-6V7h2z",
    "file": "M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V8h4.5L13 3.5zM8 12h8v2H8v-2zm0 4h8v2H8v-2z",
    "star": "M12 3l2.5 6.5L21 10.2l-5 4.4 1.5 6.4L12 17.8 6.5 21l1.5-6.4-5-4.4 6.5-.7L12 3z",
    "target": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    "link": "M10.6 13.4a4 4 0 0 1 0-5.6l2.1-2.1a4 4 0 0 1 5.7 5.7l-1.2 1.1-1.4-1.4 1.2-1.1a2 2 0 0 0-2.8-2.8l-2.1 2.1a2 2 0 0 0 0 2.8l1.4 1.4-1.4 1.4-1.5-1.5zm2.8-2.8a4 4 0 0 1 0 5.6l-2.1 2.1a4 4 0 1 1-5.7-5.7l1.2-1.1 1.4 1.4-1.2 1.1a2 2 0 1 0 2.8 2.8l2.1-2.1a2 2 0 0 0 0-2.8L10.5 9l1.4-1.4 1.5 1.5z",
    "workflow": "M7 3a3 3 0 0 1 2.8 4H14a3 3 0 1 1 0 2h-4.2A3 3 0 1 1 7 3zm10 8a3 3 0 0 1 2.8 4H14a3 3 0 1 1 0 2h5.8A3 3 0 1 1 17 11zM7 14a3 3 0 0 1 2.8 4H14a3 3 0 1 1 0 2H9.8A3 3 0 1 1 7 14z",
    # ops / industry (Phase A expansion)
    "calendar": "M7 2h2v2h6V2h2v2h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3V2zm13 8H4v10h16V10zM6 14h4v4H6v-4z",
    "clock": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm1 5h-2v6l4.5 2.7 1-1.7L13 12.2V7z",
    "flag": "M5 3h2v18H5V3zm3 1h10l-2.5 4L18 12H8V4z",
    "bookmark": "M7 3h10a1 1 0 0 1 1 1v17l-6-3.5L6 21V4a1 1 0 0 1 1-1z",
    "inbox": "M4 4h16a2 2 0 0 1 2 2v4l-4 6H6L2 10V6a2 2 0 0 1 2-2zm2 8h12l2-3H4l2 3zm-2 2v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4H4z",
    "mail": "M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2.5l9 5.5 9-5.5V7L12 12.5 3 7v.5z",
    "phone": "M7 2h4l1.5 4.5-2.2 1.3a12 12 0 0 0 5.9 5.9l1.3-2.2L22 13v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 3-3z",
    "search": "M10.5 3a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm8.2 12.1l1.4 1.4-3.5 3.5-1.4-1.4 3.5-3.5z",
    "filter": "M3 5h18v2l-7 7v5l-4 2v-7L3 7V5z",
    "download": "M11 3h2v10.2l3.1-3.1 1.4 1.4L12 17.1 6.5 11.5l1.4-1.4L11 13.2V3zM5 19h14v2H5v-2z",
    "upload": "M12 3l5.5 5.5-1.4 1.4L13 7.8V18h-2V7.8L7.9 9.9 6.5 8.5 12 3zM5 19h14v2H5v-2z",
    "share": "M14 4a3 3 0 1 1 .8 5.9L10.4 12l4.4 2.1A3 3 0 1 1 13.6 16L8.7 13.6A3 3 0 1 1 8.7 10.4L13.6 8A3 3 0 0 1 14 4z",
    "copy": "M8 5h10a2 2 0 0 1 2 2v10h-2V7H8V5zm-3 3h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z",
    "edit": "M4 17.2V20h2.8l9-9-2.8-2.8-9 9zM17.1 7.1l1.8-1.8a1 1 0 0 1 1.4 0l1.4 1.4a1 1 0 0 1 0 1.4l-1.8 1.8-2.8-2.8z",
    "trash": "M9 3h6l1 2h4v2H4V5h4l1-2zm1 6h2v10h-2V9zm4 0h2v10h-2V9zM7 9h2v10H7V9z",
    "plus": "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z",
    "minus": "M5 11h14v2H5v-2z",
    "arrow_right": "M4 11h12.2l-3.6-3.6L14 6l6 6-6 6-1.4-1.4L16.2 13H4v-2z",
    "arrow_up": "M12 4l6 6-1.4 1.4L13 8.8V20h-2V8.8L7.4 11.4 6 10l6-6z",
    "refresh": "M12 4a8 8 0 0 1 7.5 5.2l1.8-.7A10 10 0 0 0 4.6 7.4L6 8.8A8 8 0 0 1 12 4zm0 16a8 8 0 0 1-7.5-5.2l-1.8.7A10 10 0 0 0 19.4 16.6L18 15.2A8 8 0 0 1 12 20z",
    "home": "M12 3l9 8h-3v9h-5v-6H11v6H6v-9H3l9-8z",
    "building": "M4 21V5a2 2 0 0 1 2-2h6v18H4zm10-10h6v10h-6V11zm2 2v2h2v-2h-2zM6 7v2h2V7H6zm0 4v2h2v-2H6zm0 4v2h2v-2H6z",
    "factory": "M3 21V10l5 3V10l5 3V7l8 4v10H3zm2-2h2v-3H5v3zm4 0h2v-3H9v3zm4 0h2v-3h-2v3zm4 0h2v-3h-2v3z",
    "truck": "M2 7h11v8H2V7zm11 2h4l3 3v3h-7V9zM5 17.5A1.5 1.5 0 1 0 5 20a1.5 1.5 0 0 0 0-2.5zm11 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    "cart": "M3 4h2l1 2h13l-2 8H8L6.5 6H3V4zm5 14a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm8 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    "bag": "M7 7V6a5 5 0 0 1 10 0v1h3v14H4V7h3zm2 0h6V6a3 3 0 0 0-6 0v1z",
    "gift": "M12 7H4v4h16V7h-8zm8 6H4v8h16v-8zM9 4.5A1.5 1.5 0 1 1 9 7.5 1.5 1.5 0 0 1 9 4.5zm6 0A1.5 1.5 0 1 1 15 7.5 1.5 1.5 0 0 1 15 4.5z",
    "heart": "M12 20s-7-4.4-9.2-8.1C1.2 9.2 2.6 6 5.8 6c1.8 0 3.1 1 3.9 2.2C10.5 7 11.8 6 13.6 6c3.2 0 4.6 3.2 3 5.9C19 15.6 12 20 12 20z",
    "thumb_up": "M8 10v10H4V10h4zm2 10l8-1.5V10h-3l1.5-5.5L14.2 3 9 10v10h1z",
    "scale": "M12 3l8 4v2h-3.2L19 15h-2.1l-1.7-5H12v10h-2V10H8.8L7.1 15H5l2.2-6H4V7l8-4z",
    "balance": "M4 5h16v2H4V5zm8 2l6 8H6l6-8zm-1 9h2v5h-2v-5z",
    "legal": "M6 3h12v2H6V3zm1 4h10l1 12H6L7 7zm3 3v6h2v-6h-2zm4 0v6h2v-6h-2z",
    "contract": "M6 2h9l4 4v16H6V2zm8 1.5V7h3.5L14 3.5zM8 11h8v2H8v-2zm0 4h8v2H8v-2z",
    "clipboard": "M9 3h6l1 2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2l1-2zm0 6v2h6V9H9zm0 4v2h6v-2H9z",
    "list": "M5 6h2v2H5V6zm4 0h10v2H9V6zM5 11h2v2H5v-2zm4 0h10v2H9v-2zM5 16h2v2H5v-2zm4 0h10v2H9v-2z",
    "kanban": "M4 4h5v16H4V4zm6 0h4v10h-4V4zm6 0h4v14h-4V4z",
    "board": "M3 4h18v14H3V4zm2 2v10h14V6H5zm2 12h10v2H7v-2z",
    "map": "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2V5zm6 1.1v13.2l6 2V8.1l-6-2z",
    "pin": "M12 2a5 5 0 0 1 5 5c0 3.5-5 11-5 11S7 10.5 7 7a5 5 0 0 1 5-5zm0 3.5A1.5 1.5 0 1 0 12 8a1.5 1.5 0 0 0 0-3z",
    "compass": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm2.5 5.5L10 10l-2.5 4.5L14 14l2.5-4.5z",
    "key": "M14 3a5 5 0 0 1 1.5 9.8L12 16.3V19H9v-2.2L7.2 15H5v-3h2.8L14 5.8A5 5 0 0 1 14 3zm3 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    "eye": "M12 5c5 0 9.3 3.2 11 7-1.7 3.8-6 7-11 7S2.7 15.8 1 12c1.7-3.8 6-7 11-7zm0 2.5A4.5 4.5 0 1 0 12 16a4.5 4.5 0 0 0 0-9z",
    "bell": "M12 3a6 6 0 0 1 6 6v3.5l1.5 2.5H4.5L6 12.5V9a6 6 0 0 1 6-6zm-3 15a3 3 0 0 0 6 0H9z",
    "team": "M8.5 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm7 1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 19c0-2.8 2.5-5 5.5-5s5.5 2.2 5.5 5v1H3v-1zm11.2-3.5c1.2.4 2.1 1.4 2.3 2.7V20H21v-1c0-2-1.6-3.5-3.8-3.5h-3z",
    "handshake": "M8 11l3-3 2 2 3-3 3 3-3 3h-2l-2 2-2-2H8l-2-2 2-2zm-4 2l3 3v4H4v-7zm16 0v7h-3v-4l3-3z",
    "growth": "M4 18h16v2H4v-2zm2-2V9h3v7H6zm5 0V5h3v11h-3zm5 0v-5h3v5h-3z",
    "funnel": "M4 4h16l-5 7v6l-6 3v-9L4 4z",
    "pyramid": "M12 3l9 16H3L12 3zm0 5.5L7.5 17h9L12 8.5z",
    "wheel": "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm0 2.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
    "cycle": "M12 4a8 8 0 0 1 7.2 4.6l1.7-.7A10 10 0 0 0 5.1 7.8L6.5 9.2A8 8 0 0 1 12 4zm0 16a8 8 0 0 1-7.2-4.6l-1.7.7A10 10 0 0 0 18.9 16.2L17.5 14.8A8 8 0 0 1 12 20z",
    "spark": "M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8L12 2z",
    "bolt": "M11 2h4L10 11h4L9 22l1-8H6L11 2z",
    "server": "M4 4h16v5H4V4zm0 7h16v5H4v-5zm0 7h16v3H4v-3zm3-13.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2zm0 7a1 1 0 1 1 0 2 1 1 0 0 1 0-2z",
    "code": "M8.5 6.5L3 12l5.5 5.5 1.4-1.4L5.8 12l4.1-4.1L8.5 6.5zm7 0l-1.4 1.4L18.2 12l-4.1 4.1 1.4 1.4L21 12l-5.5-5.5z",
    "terminal": "M3 5h18v14H3V5zm3 3l4 3-4 3v-2.2L7.8 11 6 9.2V8zm6 6h6v2h-6v-2z",
    "bug": "M9 7V5h6v2h2.5l1.5 2H18v2h2v2h-2v2h1.5L18 19H15v2H9v-2H6l-1.5-2H7v-2H5v-2h2V9H5.5L7 7H9zm2 4v6h2v-6h-2z",
    "flask": "M9 3h6v2h-1v5.2l5 8.3H5l5-8.3V5H9V3zm1.2 9.5L8.1 17h7.8l-2.1-4.5H10.2z",
    "atom": "M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm0-8c3.5 0 6.5 5.4 6.5 10S15.5 22 12 22 5.5 16.6 5.5 12 8.5 2 12 2zm7.5 6c1.8 3 1.8 7 0 10l-1.7-1c1.3-2.3 1.3-5.7 0-8l1.7-1zM4.5 8c-1.8 3-1.8 7 0 10l1.7-1c-1.3-2.3-1.3-5.7 0-8L4.5 8z",
    "book": "M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 0-3 3V4zm2 2v12.2A4.8 4.8 0 0 1 9 18h8V7a1 1 0 0 0-1-1H7z",
    "graduation": "M2 9l10-5 10 5-10 5L2 9zm4 5.2V17c0 1.7 2.7 3 6 3s6-1.3 6-3v-2.8l-6 3-6-3z",
    "camera": "M9 5l1.5-2h3L15 5h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4zm3 3.5A4.5 4.5 0 1 0 12 17a4.5 4.5 0 0 0 0-9z",
    "image": "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm3 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm-1 9l4-5 3 4 2-2 5 3H6z",
    "video": "M3 6h12a2 2 0 0 1 2 2v1.5l4-2.5v11l-4-2.5V16a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
    "mic": "M12 2a3 3 0 0 1 3 3v6a3 3 0 1 1-6 0V5a3 3 0 0 1 3-3zm-6 9a1 1 0 0 1 1 1 5 5 0 0 0 10 0 1 1 0 1 1 2 0 7 7 0 0 1-6 6.9V21h3a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h3v-2.1A7 7 0 0 1 5 12a1 1 0 0 1 1-1z",
    "wifi": "M12 18.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM5.6 13.1l1.5 1.5A7 7 0 0 1 12 13c1.9 0 3.6.7 4.9 1.9l1.5-1.5A9 9 0 0 0 12 11a9 9 0 0 0-6.4 2.1zM2.1 9.6l1.5 1.5A12 12 0 0 1 12 8a12 12 0 0 1 8.4 3.1l1.5-1.5A14 14 0 0 0 12 6 14 14 0 0 0 2.1 9.6z",
    "battery": "M3 8h16a2 2 0 0 1 2 2v1h1v2h-1v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2zm2 2v4h10v-4H5z",
    "sun": "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0-5h2v3h-2V2zm0 17h2v3h-2v-3zM2 11h3v2H2v-2zm17 0h3v2h-3v-2zM5.1 4.7l1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1zm10.3 10.3l1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1zM4.7 18.9l2.1-2.1 1.4 1.4-2.1 2.1-1.4-1.4zm12.7-12.7l2.1-2.1 1.4 1.4-2.1 2.1-1.4-1.4z",
    "moon": "M14.5 3.1A9 9 0 1 0 20.9 14 7 7 0 0 1 14.5 3.1z",
}

# theme_for() / section keywords → icon name
THEME_ICONS: dict[str, str] = {
    "dialogue": "message",
    "talk": "message",
    "chat": "message",
    "network": "network",
    "nodes": "nodes",
    "gateway": "globe",
    "shield": "shield",
    "secure": "lock",
    "lock": "lock",
    "rocket": "rocket",
    "speed": "zap",
    "perf": "perf",
    "memory": "memory",
    "file": "file",
    "doc": "file",
    "chart": "chart",
    "bars": "chart",
    "kpi": "trend",
    "crowd": "users",
    "users": "users",
    "voice": "voice",
    "money": "money",
    "biz": "money",
    "coin": "money",
    # F-31e expansion
    "process": "workflow",
    "workflow": "workflow",
    "risk": "alert",
    "action": "clipboard",
    "metrics": "chart",
    "evidence": "clipboard",
    "compare": "balance",
    "target": "target",
    "ops": "settings",
    "infra": "server",
    "data": "database",
    "ai": "bot",
    "legal": "legal",
    "growth": "growth",
}

KEYWORD_ICONS: list[tuple[str, str]] = [
    # Longer / higher-priority tokens first (substring order matters)
    ("安全网关", "shield"), ("跨平台", "link"), ("冷启动", "timer"),
    ("记忆", "memory"), ("本地", "shield"), ("安全", "shield"), ("网关", "globe"),
    ("感知", "nodes"), ("执行", "workflow"), ("范式", "bot"), ("共振", "users"),
    ("批评", "alert"), ("好评", "star"), ("商业", "money"),
    ("资本", "money"), ("性能", "perf"), ("并发", "cpu"),
    ("自动化", "workflow"), ("网络", "network"), ("技能", "puzzle"), ("插件", "puzzle"),
    ("模型", "cpu"), ("部署", "cloud"),
    # 不宜/禁忌 before bare 宜 — else 「不宜…」→ check
    ("不宜", "x"), ("禁忌", "x"), ("宜", "check"), ("忌", "x"),
    ("风险", "alert"), ("红灯", "alert"), ("黄灯", "alert"), ("绿灯", "check"),
    ("日历", "calendar"), ("日程", "calendar"), ("截止", "flag"), ("里程碑", "flag"),
    ("搜索", "search"), ("筛选", "filter"), ("下载", "download"), ("上传", "upload"),
    ("邮件", "mail"), ("消息", "mail"), ("电话", "phone"), ("客服", "phone"),
    ("工厂", "factory"), ("制造", "factory"), ("物流", "truck"), ("供应链", "truck"),
    ("采购", "cart"), ("零售", "bag"), ("增长", "growth"), ("漏斗", "funnel"),
    ("飞轮", "wheel"), ("闭环", "cycle"), ("循环", "cycle"), ("甘特", "kanban"),
    ("清单", "clipboard"), ("行动", "clipboard"), ("合同", "contract"),
    ("合规", "legal"), ("法务", "scale"), ("审计", "eye"), ("密钥", "key"),
    ("团队", "team"), ("组织", "building"), ("总部", "building"), ("地图", "map"),
    ("代码", "code"), ("研发", "flask"), ("实验", "flask"), ("服务器", "server"),
    ("培训", "graduation"), ("学习", "book"), ("视频", "video"), ("直播", "video"),
    ("通知", "bell"), ("刷新", "refresh"), ("首页", "home"),
    # F-31e keyword expansion
    ("指标", "chart"), ("KPI", "trend"), ("对比", "balance"), ("评估", "scale"),
    ("架构", "layers"), ("模块", "puzzle"), ("流程", "workflow"), ("步骤", "list"),
    ("目标", "target"), ("战略", "flag"), ("预算", "money"), ("成本", "money"),
    ("质量", "check"), ("缺陷", "bug"), ("监控", "eye"), ("告警", "bell"),
    ("数据", "database"), ("库表", "database"), ("接口", "link"), ("API", "code"),
    ("终端", "terminal"), ("算力", "cpu"), ("存储", "memory"), ("电池", "battery"),
    ("无线", "wifi"), ("定位", "pin"), ("导航", "compass"), ("图像", "image"),
    ("相机", "camera"), ("麦克风", "mic"), ("语音", "mic"), ("文档", "file"),
    ("分享", "share"), ("复制", "copy"), ("编辑", "edit"), ("删除", "trash"),
    ("新增", "plus"), ("减少", "minus"), ("向右", "arrow_right"), ("向上", "arrow_up"),
    ("太阳", "sun"), ("月亮", "moon"), ("原子", "atom"), ("火花", "spark"),
    ("握手", "handshake"), ("礼物", "gift"), ("爱心", "heart"), ("点赞", "thumb_up"),
    ("收件箱", "inbox"), ("书签", "bookmark"), ("时钟", "clock"), ("计时", "timer"),
    ("金字塔", "pyramid"), ("看板", "kanban"), ("图层", "layers"), ("设置", "settings"),
]


def resolve_icon(name: str | None = None, *, theme: str = "", title: str = "") -> str:
    """Pick best icon name from explicit name, theme key, or title keywords."""
    if name and name in ICON_PATHS:
        return name
    for candidate in (name or "", theme or ""):
        t = candidate.lower()
        if t in THEME_ICONS:
            return THEME_ICONS[t]
        if t in ICON_PATHS:
            return t
    blob = title or ""
    for key, icon in KEYWORD_ICONS:
        if key in blob:
            return icon
    return "nodes"


def icon(
    name: str,
    x: float,
    y: float,
    size: float = 24,
    *,
    fill: str = "#0070C0",
    opacity: float | None = None,
) -> str:
    """Place a 24×24 icon with top-left at (x,y)."""
    key = name if name in ICON_PATHS else resolve_icon(name)
    d = ICON_PATHS.get(key) or ICON_PATHS["nodes"]
    scale = size / 24.0
    fill = safe_color(fill)
    op = f' opacity="{opacity}"' if opacity is not None else ""
    return (
        f'<g transform="translate({x:.1f},{y:.1f}) scale({scale:.4f})" '
        f'fill="{fill}"{op}><path d="{d}"/></g>'
    )


def icon_centered(
    name: str,
    cx: float,
    cy: float,
    size: float = 24,
    *,
    fill: str = "#0070C0",
    opacity: float | None = None,
) -> str:
    return icon(name, cx - size / 2, cy - size / 2, size, fill=fill, opacity=opacity)


def icon_badge(
    cx: float,
    cy: float,
    r: float,
    color: str,
    name: str,
    *,
    soft: str | None = None,
    icon_ratio: float = 0.55,
) -> str:
    """Soft disk + colored stroke + centered icon (replaces number-only badges)."""
    color = safe_color(color)
    # Prefer hex+opacity over rgba() for vendor paint parsers (F-43 / review M4)
    isize = r * 2 * icon_ratio
    if soft:
        soft_svg = f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{safe_color(soft, color)}"/>'
    else:
        soft_svg = f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{color}" opacity="0.12"/>'
    return (
        f"{soft_svg}"
        f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{color}" stroke-width="2"/>'
        f"{icon_centered(name, cx, cy, isize, fill=color)}"
    )


def icon_chip(
    x: float,
    y: float,
    w: float,
    h: float,
    label: str,
    *,
    icon_name: str,
    bg: str,
    fg: str,
    font: str,
) -> str:
    """Pill with leading icon + label."""
    isize = min(18, h * 0.55)
    # Text starts after icon; budget by remaining width (CJK ≈ size)
    text_w = max(24.0, w - h * 0.85 - 8)
    font_size = 11 if h <= 24 else 13
    max_c = max(4, int(text_w / max(8.0, font_size * 1.02)))
    raw = str(label or "").strip()
    from text_fit import text_baseline_vcenter, text_display_width, text_optic_vcenter

    # Empty label (e.g. clip_label dropped an over-long tag) → drop the whole
    # chip; never render a pill with icon but no text (empty-shelf visual bug).
    if not raw:
        return ""
    if text_display_width(raw) > float(max_c) + 1e-6:
        return ""
    s = raw
    # Vertically center icon + label; horizontally center the icon+text group (F-56)
    text_px = text_display_width(s) * font_size
    gap = 6.0
    content_w = isize + gap + text_px
    left = x + max(4.0, (w - content_w) / 2)
    icon_cx = left + isize / 2
    text_x = left + isize + gap
    baseline = text_baseline_vcenter(y, h, font_size)
    optic = text_optic_vcenter(y, h, font_size)
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h/2}" fill="{safe_color(bg)}"/>'
        f"{icon_centered(icon_name, icon_cx, optic, isize, fill=safe_color(fg))}"
        f'<text x="{text_x:.1f}" y="{baseline:.1f}" font-family="{e(font)}" '
        f'font-size="{font_size}" font-weight="700" fill="{safe_color(fg)}">{e(s)}</text>'
    )


def meter_bar(
    x: float,
    y: float,
    w: float,
    h: float,
    pct: float,
    *,
    fill: str = "#2F6FB0",
    track: str = "#E1E6EB",
    min_fill_px: float = 0.0,
) -> str:
    """Horizontal progress meter 0–100%.

    Display value stays exact (0 and 100 unchanged). Optional ``min_fill_px`` only
    thickens a *non-zero, non-100* fill for visibility — never changes the % label (K01).
    """
    p = max(0.0, min(100.0, float(pct)))
    fw = w * p / 100.0
    if 0.0 < p < 100.0 and min_fill_px > 0:
        fw = max(fw, min(float(min_fill_px), w))
    fill = safe_color(fill, "#2F6FB0")
    track = safe_color(track, "#E1E6EB")
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h/2}" fill="{track}"/>'
        f'<rect x="{x}" y="{y}" width="{fw:.1f}" height="{h}" rx="{h/2}" fill="{fill}"/>'
    )


def delta_chip(
    x: float,
    y: float,
    w: float,
    h: float,
    label: str,
    *,
    positive: bool = True,
    font: str = "Microsoft YaHei, sans-serif",
) -> str:
    """Small +12% / −5% chip."""
    bg = safe_color("#E8F5E9" if positive else "#FFEBEE")
    fg = safe_color("#2E7D32" if positive else "#C62828")
    from text_fit import text_baseline_vcenter

    s = str(label or "").strip() or ("+0%" if positive else "0%")
    fs = max(11, h * 0.55)
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h/2}" fill="{bg}"/>'
        f'<text x="{x + w/2}" y="{text_baseline_vcenter(y, h, fs):.1f}" text-anchor="middle" '
        f'font-family="{e(font)}" font-size="{fs:.0f}" font-weight="700" '
        f'fill="{fg}">{e(s)}</text>'
    )


def harvey_ball(
    cx: float,
    cy: float,
    r: float,
    level: int | float,
    *,
    fill: str = "#2F6FB0",
    empty: str = "#E1E6EB",
) -> str:
    """Harvey ball level 0–4 (empty → quarter → half → three-quarter → full)."""
    try:
        lv = int(round(float(level)))
    except (TypeError, ValueError):
        lv = 0
    lv = max(0, min(4, lv))
    fill = safe_color(fill, "#2F6FB0")
    empty = safe_color(empty, "#E1E6EB")
    parts = [f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{empty}"/>']
    if lv <= 0:
        return "".join(parts)
    if lv >= 4:
        parts.append(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"/>')
        return "".join(parts)
    # pie slices from top, clockwise
    import math

    sweep = lv / 4.0 * 360.0
    rad0 = math.radians(-90)
    rad1 = math.radians(-90 + sweep)
    x0 = cx + r * math.cos(rad0)
    y0 = cy + r * math.sin(rad0)
    x1 = cx + r * math.cos(rad1)
    y1 = cy + r * math.sin(rad1)
    large = 1 if sweep > 180 else 0
    parts.append(
        f'<path d="M{cx},{cy} L{x0:.2f},{y0:.2f} A{r},{r} 0 {large} 1 {x1:.2f},{y1:.2f} Z" fill="{fill}"/>'
    )
    return "".join(parts)


def chevron_steps(
    x: float,
    y: float,
    w: float,
    h: float,
    labels: list[str],
    *,
    colors: list[str] | None = None,
    font: str = "Microsoft YaHei, sans-serif",
    fg: str = "#FFFFFF",
) -> str:
    """Horizontal chevron / arrow-step strip."""
    labs = [str(t).strip() for t in (labels or []) if str(t).strip()][:6]
    if not labs:
        return ""
    n = len(labs)
    gap = 6
    cw = (w - gap * (n - 1)) / n
    palette = [
        safe_color(c)
        for c in (colors or ["#1A3A5F", "#2F6FB0", "#5A8EC6", "#F5A623", "#9A7BB5", "#A3D977"])
    ]
    fg = safe_color(fg, "#FFFFFF")
    parts = []
    for i, lab in enumerate(labs):
        c = palette[i % len(palette)]
        left = x + i * (cw + gap)
        # chevron polygon
        tip = 14 if i < n - 1 else 0
        pts = (
            f"{left},{y} {left + cw - tip},{y} {left + cw},{y + h/2} "
            f"{left + cw - tip},{y + h} {left},{y + h}"
        )
        if i:
            pts = (
                f"{left},{y} {left + cw - tip},{y} {left + cw},{y + h/2} "
                f"{left + cw - tip},{y + h} {left},{y + h} {left + tip},{y + h/2}"
            )
        parts.append(f'<polygon points="{pts}" fill="{c}"/>')
        s = lab if text_display_width(str(lab)) <= 8.0 + 1e-6 else ""
        if not s:
            continue
        # Tip notches shift optical center — keep label mid of remaining bar; V-center via shared helper
        label_x = left + (cw - tip) / 2 + (tip / 2 if i else 0)
        parts.append(
            f'<text x="{label_x:.1f}" y="{text_baseline_vcenter(y, h, 12):.1f}" '
            f'text-anchor="middle" font-family="{e(font)}" font-size="12" font-weight="700" '
            f'fill="{fg}">{e(s)}</text>'
        )
    return "\n".join(parts)
