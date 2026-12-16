#!/usr/bin/env python3
"""docx 解析：仅标准库 zipfile + xml.etree（不依赖 python-docx）。

正文优先由引擎 ``read_document`` 写入；本模块供 ``parse_all`` / ``ingest_source``
在需要挂图、题注、``tables.json`` 时使用。客户端禁止为此 pip install。
"""
from __future__ import annotations

import hashlib
import mimetypes
import re
import zipfile
from pathlib import Path
from typing import Callable
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
VML_IMAGEDATA = "{urn:schemas-microsoft-com:vml}imagedata"
R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"

_DOCX_CAPTION_RE = re.compile(
    r"^\s*(?:图|Figure|Fig\.?)\s*[0-9０-９一二三四五六七八九十]"
    r"[0-9０-９一二三四五六七八九十\-\.]*\s*[：:]\s*\S"
)
_DOCX_CAPTION_MAX = 80

_IMG_OK = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp"}


def _qn_local(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1]
    return tag


def _para_text(el: ET.Element) -> str:
    return "".join(t.text or "" for t in el.iter(f"{W}t")).strip()


def _rids_of(el: ET.Element) -> list[str]:
    rids: list[str] = []
    for blip in el.iter(f"{A}blip"):
        rid = blip.get(f"{R}embed") or blip.get(f"{R}link")
        if rid:
            rids.append(rid)
    for vml in el.iter(VML_IMAGEDATA):
        rid = vml.get(R_ID)
        if rid:
            rids.append(rid)
    return rids


def _table_rows(tbl: ET.Element) -> list[list[str]]:
    rows: list[list[str]] = []
    for tr in tbl.findall(f"{W}tr"):
        cells: list[str] = []
        for tc in tr.findall(f"{W}tc"):
            cells.append(_para_text(tc).replace("\n", " "))
        if cells:
            rows.append(cells)
    return rows


def _load_rels(zf: zipfile.ZipFile) -> dict[str, str]:
    """rId -> Target path under package (e.g. media/image1.png)."""
    name = "word/_rels/document.xml.rels"
    if name not in zf.namelist():
        return {}
    root = ET.fromstring(zf.read(name))
    out: dict[str, str] = {}
    for rel in root:
        if _qn_local(rel.tag) != "Relationship":
            continue
        rid = rel.get("Id") or ""
        target = rel.get("Target") or ""
        if not rid or not target:
            continue
        # External links skipped later
        if rel.get("TargetMode", "").lower() == "external":
            continue
        # Normalize to word/...
        if target.startswith("/"):
            target = target.lstrip("/")
        elif not target.startswith("word/"):
            target = f"word/{target}"
        out[rid] = target
    return out


def _img_ext_from_target(target: str, content_type: str = "") -> str | None:
    raw = Path(target).suffix.lower().lstrip(".")
    if content_type:
        guessed = mimetypes.guess_extension(content_type.split(";")[0].strip())
        if guessed:
            raw = guessed.lstrip(".")
    if raw in ("emf", "wmf"):
        return None
    ext = f".{raw}" if raw else ".png"
    if ext == ".jpeg":
        ext = ".jpg"
    if ext not in _IMG_OK:
        return None
    return ext


def parse_docx_rich(
    file_path: Path,
    images_dir: Path,
    *,
    name_prefix: str = "",
    md_table: Callable[[list[str], list[list[str]]], str],
    table_obj: Callable[..., dict],
    safe_stem: Callable[[str], str],
    keep_extracted: Callable[[Path], bool],
) -> tuple[str, list[dict], list[Path], dict[str, str]]:
    """Body-order text + images + captions. Returns (text, tables, images, doc_descs)."""
    images_dir.mkdir(parents=True, exist_ok=True)
    prefix = safe_stem(name_prefix or file_path.stem)

    with zipfile.ZipFile(file_path) as zf:
        if "word/document.xml" not in zf.namelist():
            raise ValueError("not a docx package (missing word/document.xml)")
        rels = _load_rels(zf)
        body = ET.fromstring(zf.read("word/document.xml")).find(f"{W}body")
        if body is None:
            raise ValueError("docx has no w:body")

        seq: list[tuple[str, object]] = []
        for child in list(body):
            tag = child.tag
            if tag == f"{W}p":
                for rid in _rids_of(child):
                    seq.append(("image", rid))
                text = _para_text(child)
                if text:
                    seq.append(("para", text))
            elif tag == f"{W}tbl":
                for rid in _rids_of(child):
                    seq.append(("image", rid))
                seq.append(("table", child))

        seen_hash: set[str] = set()
        images: list[Path] = []

        def extract_rid(rid: str) -> Path | None:
            target = rels.get(rid)
            if not target or "media/" not in target.replace("\\", "/"):
                return None
            # content types optional
            ext = _img_ext_from_target(target)
            if ext is None:
                return None
            try:
                info = zf.getinfo(target)
            except KeyError:
                # try alternate slash
                alt = target.replace("\\", "/")
                try:
                    info = zf.getinfo(alt)
                    target = alt
                except KeyError:
                    return None
            if info.file_size > 8 * 1024 * 1024:
                return None
            blob = zf.read(target)
            if len(blob) < 800:
                return None
            digest = hashlib.md5(blob).hexdigest()
            if digest in seen_hash:
                return None
            seen_hash.add(digest)
            p = images_dir / f"{prefix}_image_{len(images) + 1}{ext}"
            n = 1
            while p.exists():
                p = images_dir / f"{prefix}_image_{len(images) + 1}_{n}{ext}"
                n += 1
            p.write_bytes(blob)
            if keep_extracted(p):
                images.append(p)
                return p
            return None

        parts: list[str] = []
        tables: list[dict] = []
        for kind, payload in seq:
            if kind == "para":
                parts.append(str(payload))
            elif kind == "image":
                p = extract_rid(str(payload))
                if p is not None:
                    parts.append(f"[image_file] {p.name}")
            else:
                rows = _table_rows(payload)  # type: ignore[arg-type]
                if len(rows) >= 2:
                    headers, data = rows[0], rows[1:]
                    parts.append(f"## 表格 {len(tables) + 1}\n" + md_table(headers, data))
                    tables.append(
                        table_obj(file_path.name, f"表格 {len(tables) + 1}", headers, data)
                    )

    text = "\n".join(parts)
    doc_descs = _harvest_captions(text)
    return text, tables, images, doc_descs


def extract_docx_text_tables(
    file_path: Path,
    *,
    md_table: Callable[[list[str], list[list[str]]], str],
    table_obj: Callable[..., dict],
) -> tuple[str, list[dict]]:
    """Paragraph + table text only (no images)."""
    with zipfile.ZipFile(file_path) as zf:
        body = ET.fromstring(zf.read("word/document.xml")).find(f"{W}body")
        if body is None:
            return "", []
        parts: list[str] = []
        tables: list[dict] = []
        for child in list(body):
            if child.tag == f"{W}p":
                t = _para_text(child)
                if t:
                    parts.append(t)
            elif child.tag == f"{W}tbl":
                rows = _table_rows(child)
                if len(rows) >= 2:
                    headers, data = rows[0], rows[1:]
                    parts.append(f"## 表格 {len(tables) + 1}\n" + md_table(headers, data))
                    tables.append(
                        table_obj(file_path.name, f"表格 {len(tables) + 1}", headers, data)
                    )
        return "\n".join(parts), tables


def extract_docx_media(
    file_path: Path,
    images_dir: Path,
    *,
    name_prefix: str,
    keep_extracted: Callable[[Path], bool],
    safe_stem: Callable[[str], str],
) -> list[Path]:
    """Rels-order media dump (fallback when rich walk unavailable)."""
    images_dir.mkdir(parents=True, exist_ok=True)
    prefix = safe_stem(name_prefix)
    images: list[Path] = []
    with zipfile.ZipFile(file_path) as zf:
        media = [n for n in zf.namelist() if n.startswith("word/media/")]
        for i, name in enumerate(media, 1):
            ext = _img_ext_from_target(name)
            if ext is None:
                continue
            info = zf.getinfo(name)
            if info.file_size > 8 * 1024 * 1024:
                continue
            blob = zf.read(name)
            if len(blob) < 800:
                continue
            p = images_dir / f"{prefix}_image_{len(images) + 1}{ext}"
            n = 1
            while p.exists():
                p = images_dir / f"{prefix}_image_{len(images) + 1}_{n}{ext}"
                n += 1
            p.write_bytes(blob)
            if keep_extracted(p):
                images.append(p)
    return images


def _harvest_captions(text: str) -> dict[str, str]:
    """Pair [image_file] markers with adjacent 图N： captions (same logic as legacy)."""
    doc_descs: dict[str, str] = {}
    if "[image_file]" not in text:
        return doc_descs
    lines = text.splitlines()
    marker_at: dict[int, str] = {}
    for idx, ln in enumerate(lines):
        m = re.match(r"^\[image_file\]\s+(\S+)$", ln.strip())
        if m:
            marker_at[idx] = m.group(1)

    def _clean_caption(raw: str) -> tuple[str, str]:
        s = re.sub(
            r"^\s*(?:图|Figure|Fig\.?)\s*[0-9０-９一二三四五六七八九十]"
            r"[0-9０-９一二三四五六七八九十\-\.]*\s*[：:]\s*",
            "",
            raw.strip(),
        )
        tail = ""
        m2 = re.search(
            r"(?:图|Figure|Fig\.?)\s*[0-9０-９一二三四五六七八九十]"
            r"[0-9０-９一二三四五六七八九十\-\.]*\s*[：:]",
            s,
        )
        if m2 and m2.start() >= 4:
            tail = s[m2.start() :]
            s = s[: m2.start()]
            tm = re.match(
                r"(?:图|Figure|Fig\.?)\s*[0-9０-９一二三四五六七八九十]"
                r"[0-9０-９一二三四五六七八九十\-\.]*\s*[：:]\s*",
                tail,
            )
            if tm:
                tail = tail[tm.end() :]
        for pat in (
            r"（[一二三四五六七八九十０-９0-9]+）",
            r"[0-9０-９][\.、][一-鿿A-Za-z]",
            r"。",
        ):
            mm = re.search(pat, s)
            if mm:
                s = s[: mm.start()]
        s = s.strip()
        return (s or raw.strip())[:_DOCX_CAPTION_MAX], tail.strip()[:_DOCX_CAPTION_MAX]

    used_caption_lines: set[int] = set()
    for idx, name in marker_at.items():
        group = [idx]
        caption_line: int | None = None
        seen = 0
        j = idx + 1
        while j < len(lines) and seen < 2:
            cand = lines[j].strip()
            if not cand:
                j += 1
                continue
            if cand.startswith("[image_file]"):
                if len(group) >= 3:
                    break
                group.append(j)
                j += 1
                continue
            if cand.startswith("## "):
                break
            seen += 1
            if _DOCX_CAPTION_RE.match(cand):
                caption_line = j
                break
            j += 1
        if caption_line is not None:
            head, tail = _clean_caption(lines[caption_line])
            used_caption_lines.add(caption_line)
            if head:
                for gi in group:
                    doc_descs[marker_at[gi]] = head
            if tail and len(group) >= 2:
                doc_descs[marker_at[group[0]]] = tail
            continue
        k = idx - 1
        while k >= 0 and not lines[k].strip():
            k -= 1
        if k >= 0 and k not in used_caption_lines and k not in marker_at:
            prev = lines[k].strip()
            if _DOCX_CAPTION_RE.match(prev):
                kk = k - 1
                while kk >= 0 and not lines[kk].strip():
                    kk -= 1
                if kk not in marker_at:
                    head, _tail = _clean_caption(prev)
                    if head:
                        doc_descs[name] = head
                        used_caption_lines.add(k)
    return doc_descs
