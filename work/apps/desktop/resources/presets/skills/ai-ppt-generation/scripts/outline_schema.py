#!/usr/bin/env python3
"""Outline page-list SSOT: accept ``pages`` or legacy ``slides``, canonicalize to ``pages``.

Glue only — does not invent content, change hang floor, or rewrite dense fields.
"""

from __future__ import annotations

from typing import Any


def get_outline_pages(data: dict | list | None) -> list:
    """Return the page/slide list (may be empty). Prefer non-empty ``pages``."""
    if isinstance(data, list):
        return data
    if not isinstance(data, dict):
        return []
    pages = data.get("pages")
    slides = data.get("slides")
    if isinstance(pages, list) and pages:
        return pages
    if isinstance(slides, list) and slides:
        return slides
    if isinstance(pages, list):
        return pages
    if isinstance(slides, list):
        return slides
    return []


def canonicalize_pages_key(data: dict) -> bool:
    """In-place: ensure content list lives under ``pages``; drop ``slides`` alias.

    Returns True when the dict was mutated.
    """
    if not isinstance(data, dict):
        return False
    pages = data.get("pages")
    slides = data.get("slides")
    changed = False
    if isinstance(slides, list) and slides and (not isinstance(pages, list) or not pages):
        data["pages"] = slides
        changed = True
    if "slides" in data:
        data.pop("slides", None)
        changed = True
    return changed


def load_outline_pages(data: Any) -> list:
    """Alias for callers that already hold parsed JSON."""
    return get_outline_pages(data if isinstance(data, (dict, list)) else None)
