"""Extract XMind (.xmind) mind maps into indented Markdown for source.txt.

Supports:
  - XMind Zen / 2020+  → content.json inside the zip
  - XMind 8 / classic  → content.xml inside the zip

No third-party deps (stdlib zipfile + json + ElementTree).
"""
from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


def _clean_title(text: str) -> str:
    s = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    # Collapse internal newlines so headings stay single-line
    s = re.sub(r"\s*\n\s*", " ", s)
    return s.strip()


def _note_plain(notes) -> str:
    """Normalize notes field from JSON topic."""
    if notes is None:
        return ""
    if isinstance(notes, str):
        return notes.strip()
    if isinstance(notes, dict):
        plain = notes.get("plain")
        if isinstance(plain, dict):
            return str(plain.get("content") or "").strip()
        if isinstance(plain, str):
            return plain.strip()
        html = notes.get("html") or notes.get("content")
        if isinstance(html, dict):
            return str(html.get("content") or "").strip()
        if isinstance(html, str):
            # crude strip tags
            return re.sub(r"<[^>]+>", "", html).strip()
    return ""


def _json_children(topic: dict) -> list[dict]:
    ch = topic.get("children") or {}
    if not isinstance(ch, dict):
        return []
    out: list[dict] = []
    for key in ("attached", "detached", "summary"):
        items = ch.get(key) or []
        if isinstance(items, list):
            out.extend(t for t in items if isinstance(t, dict))
    return out


def _walk_json_topic(topic: dict, depth: int, lines: list[str], *, max_heading: int = 6) -> None:
    title = _clean_title(str(topic.get("title") or ""))
    if not title:
        title = "（未命名主题）"
    if depth < max_heading:
        lines.append(f"{'#' * (depth + 1)} {title}")
    else:
        indent = "  " * (depth - max_heading)
        lines.append(f"{indent}- {title}")
    note = _note_plain(topic.get("notes"))
    if note:
        for nl in note.splitlines():
            nl = nl.strip()
            if nl:
                pad = "  " if depth < max_heading else ("  " * (depth - max_heading + 1))
                lines.append(f"{pad}> {nl}")
    labels = topic.get("labels") or []
    if isinstance(labels, list) and labels:
        lab = "、".join(str(x).strip() for x in labels if str(x).strip())
        if lab:
            pad = "  " if depth < max_heading else ("  " * (depth - max_heading + 1))
            lines.append(f"{pad}*标签*: {lab}")
    for child in _json_children(topic):
        _walk_json_topic(child, depth + 1, lines, max_heading=max_heading)


def _local(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1]
    return tag


def _xml_title(el: ET.Element) -> str:
    for child in el:
        if _local(child.tag) == "title":
            return _clean_title("".join(child.itertext()))
    return ""


def _xml_notes(el: ET.Element) -> str:
    for child in el:
        if _local(child.tag) != "notes":
            continue
        plain_bits: list[str] = []
        for n in child.iter():
            if _local(n.tag) in ("plain", "t") and (n.text or "").strip():
                plain_bits.append(n.text.strip())
        if plain_bits:
            return " ".join(plain_bits)
        # fallback: all text under notes
        return _clean_title("".join(child.itertext()))
    return ""


def _xml_child_topics(el: ET.Element) -> list[ET.Element]:
    out: list[ET.Element] = []
    for child in el:
        if _local(child.tag) != "children":
            continue
        for topics in child:
            if _local(topics.tag) != "topics":
                continue
            for t in topics:
                if _local(t.tag) == "topic":
                    out.append(t)
    return out


def _walk_xml_topic(el: ET.Element, depth: int, lines: list[str], *, max_heading: int = 6) -> None:
    title = _xml_title(el) or "（未命名主题）"
    if depth < max_heading:
        lines.append(f"{'#' * (depth + 1)} {title}")
    else:
        indent = "  " * (depth - max_heading)
        lines.append(f"{indent}- {title}")
    note = _xml_notes(el)
    if note:
        pad = "  " if depth < max_heading else ("  " * (depth - max_heading + 1))
        lines.append(f"{pad}> {note}")
    for child in _xml_child_topics(el):
        _walk_xml_topic(child, depth + 1, lines, max_heading=max_heading)


def _from_content_json(raw: bytes) -> list[str]:
    data = json.loads(raw.decode("utf-8"))
    sheets = data if isinstance(data, list) else [data]
    lines: list[str] = []
    for i, sheet in enumerate(sheets):
        if not isinstance(sheet, dict):
            continue
        root = sheet.get("rootTopic") or sheet.get("root")
        if not isinstance(root, dict):
            continue
        sheet_title = _clean_title(str(sheet.get("title") or ""))
        if len(sheets) > 1 and sheet_title:
            lines.append(f"# 画布：{sheet_title}")
            # Root starts at depth 1 under sheet heading
            _walk_json_topic(root, 1, lines)
        else:
            _walk_json_topic(root, 0, lines)
        if i < len(sheets) - 1:
            lines.append("")
    return lines


def _from_content_xml(raw: bytes) -> list[str]:
    # Strip default namespace so lookups stay simple
    text = raw.decode("utf-8", errors="replace")
    text = re.sub(r'\sxmlns="[^"]+"', "", text, count=1)
    root = ET.fromstring(text)
    lines: list[str] = []
    sheets = [el for el in root.iter() if _local(el.tag) == "sheet"]
    if not sheets and _local(root.tag) == "sheet":
        sheets = [root]
    for i, sheet in enumerate(sheets):
        sheet_title = ""
        for child in sheet:
            if _local(child.tag) == "title":
                sheet_title = _clean_title("".join(child.itertext()))
                break
        topics = [el for el in sheet if _local(el.tag) == "topic"]
        if not topics:
            # sometimes nested deeper
            topics = [el for el in sheet.iter() if _local(el.tag) == "topic"]
            topics = topics[:1] if topics else []
        if not topics:
            continue
        if len(sheets) > 1 and sheet_title:
            lines.append(f"# 画布：{sheet_title}")
            _walk_xml_topic(topics[0], 1, lines)
        else:
            _walk_xml_topic(topics[0], 0, lines)
        if i < len(sheets) - 1:
            lines.append("")
    return lines


def extract_xmind_markdown(path: Path | str) -> str:
    """Return Markdown outline text from a .xmind file."""
    fp = Path(path)
    if not fp.is_file():
        raise FileNotFoundError(fp)
    try:
        zf = zipfile.ZipFile(fp, "r")
    except zipfile.BadZipFile as exc:
        raise ValueError(f"不是有效的 .xmind（ZIP）: {fp.name}") from exc

    with zf:
        names = set(zf.namelist())
        # Prefer Zen/2020+ JSON
        json_name = next((n for n in ("content.json", "Content.json") if n in names), None)
        if json_name is None:
            json_name = next((n for n in names if n.lower().endswith("content.json")), None)
        if json_name:
            lines = _from_content_json(zf.read(json_name))
            if lines:
                return "\n".join(lines).strip() + "\n"

        xml_name = next((n for n in ("content.xml", "Content.xml") if n in names), None)
        if xml_name is None:
            xml_name = next((n for n in names if n.lower().endswith("content.xml")), None)
        if xml_name:
            lines = _from_content_xml(zf.read(xml_name))
            if lines:
                return "\n".join(lines).strip() + "\n"

    raise ValueError(f".xmind 内未找到 content.json / content.xml: {fp.name}")


def extract_xmind(path: Path | str) -> tuple[str, list]:
    """parse_all-compatible: (text, tables)."""
    fp = Path(path)
    body = extract_xmind_markdown(fp)
    header = f"# ===== 脑图（XMind）：{fp.name} =====\n"
    return header + body, []
