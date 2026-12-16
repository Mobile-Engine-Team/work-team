#!/usr/bin/env python3
"""Ingest common source files into an ai-ppt-skill project.

Supported:
  - .pdf
  - .docx
  - .xlsx / .xls / .csv
  - .txt / .md / .markdown
  - .png / .jpg / .jpeg / .webp / .gif / .bmp
  - .pptx (text extraction only; prefer parse_all.py for text+tables+media)
  - .xmind (mind map → hierarchical Markdown into source.txt)
  - directories (recurse common types)

Writes / appends:
  - source.txt
  - images/* (+ manifest.json)

Usage:
  python scripts/ingest_source.py --project <project> --input <file-or-dir> [--input ...]
  python scripts/ingest_source.py --project <project> --text "一句话主题"
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import shutil
import sys
from pathlib import Path

TEXT_EXT = {".txt", ".md", ".markdown"}
DOC_EXT = {".docx"}
SHEET_EXT = {".xlsx", ".xls", ".csv"}
PDF_EXT = {".pdf"}
PPT_EXT = {".pptx"}
XMIND_EXT = {".xmind"}
IMG_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}

_TEXT_MAX_CHARS = 2_000_000
_ZIP_PART_MAX = 8 * 1024 * 1024
_ZIP_TOTAL_MAX = 64 * 1024 * 1024
_SOURCE_TOTAL_MAX = 4_000_000  # cumulative source.txt soft cap


def _read_text_capped(path: Path, *, max_chars: int = _TEXT_MAX_CHARS) -> str:
    raw = path.read_bytes()[: max_chars * 4 + 16]
    text = raw.decode("utf-8", errors="replace")
    if len(text) > max_chars:
        return text[:max_chars] + "\n…[truncated]"
    return text


def _append_source(project: Path, block: str) -> None:
    path = project / "source.txt"
    prev = path.read_text(encoding="utf-8") if path.exists() else ""
    if len(prev) >= _SOURCE_TOTAL_MAX:
        print(f"WARN: source.txt already ≥{_SOURCE_TOTAL_MAX} chars; skip append", file=sys.stderr)
        return
    room = _SOURCE_TOTAL_MAX - len(prev)
    chunk = block if len(block) <= room else block[:room] + "\n…[truncated]"
    path.write_text(prev + ("" if not prev or prev.endswith("\n") else "\n") + chunk, encoding="utf-8")


def _manifest_path(project: Path) -> Path:
    return project / "images" / "manifest.json"


def _load_manifest(project: Path) -> dict:
    p = _manifest_path(project)
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return {"sources": [], "pages": [], "count": 0}


def _save_manifest(project: Path, data: dict) -> None:
    images = project / "images"
    images.mkdir(parents=True, exist_ok=True)
    _manifest_path(project).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _safe_stem(name: str) -> str:
    s = re.sub(r"[^\w\u4e00-\u9fff\-]+", "_", name, flags=re.UNICODE)
    return (s[:40] or "file").strip("_")


def ingest_text_blob(project: Path, text: str, *, label: str = "USER") -> None:
    text = (text or "").strip()
    if not text:
        return
    _append_source(project, f"===== {label} =====\n{text}\n")


def ingest_plain(project: Path, path: Path) -> None:
    raw = _read_text_capped(path)
    _append_source(project, f"===== FILE {path.name} =====\n{raw}\n")


def ingest_docx(project: Path, path: Path) -> None:
    """docx 摄入：标准库 OOXML（禁止 pip install python-docx）。正文优先走引擎 read_document。"""
    from docx_ooxml import extract_docx_media, extract_docx_text_tables

    def _md(headers: list[str], rows: list[list[str]]) -> str:
        return "\n".join(
            [" | ".join(headers)]
            + [" | ".join("-" for _ in headers)]
            + [" | ".join(r) for r in rows]
        )

    def _tobj(source: str, title: str, headers: list[str], rows: list[list[str]], **_kw) -> dict:
        return {"source": source, "title": title, "headers": headers, "rows": rows}

    text, _tables = extract_docx_text_tables(path, md_table=_md, table_obj=_tobj)
    lines = [ln for ln in text.splitlines() if ln.strip()]
    images_dir = project / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    def _keep(p: Path) -> bool:
        try:
            from describe_images import is_usable_raster

            if not is_usable_raster(p):
                p.unlink(missing_ok=True)
                return False
        except Exception:
            pass
        return True

    try:
        extracted = extract_docx_media(
            path,
            images_dir,
            name_prefix=f"docx_{_safe_stem(path.stem)}",
            keep_extracted=_keep,
            safe_stem=_safe_stem,
        )
    except Exception as ex:  # noqa: BLE001
        print(f"WARN: docx media extract: {ex}", file=sys.stderr)
        extracted = []
    saved = [f"../images/{p.name}" for p in extracted]
    _append_source(project, f"===== DOCX {path.name} =====\n" + "\n".join(lines) + "\n")
    if saved:
        man = _load_manifest(project)
        man["pages"].append({"source": path.name, "images": saved})
        man["count"] = int(man.get("count") or 0) + len(saved)
        man.setdefault("sources", []).append(
            {"type": "docx", "path": str(path), "images": len(saved)}
        )
        _save_manifest(project, man)


def ingest_sheet(project: Path, path: Path) -> None:
    ext = path.suffix.lower()
    lines: list[str] = [f"===== SHEET {path.name} ====="]
    if ext == ".csv":
        with path.open("r", encoding="utf-8", errors="ignore", newline="") as f:
            reader = csv.reader(f)
            for i, row in enumerate(reader):
                if i > 200:
                    lines.append("…(truncated)")
                    break
                lines.append(" | ".join(str(c).strip() for c in row))
    else:
        try:
            import openpyxl
        except ImportError as ex:
            raise SystemExit("openpyxl required: pip install openpyxl\n" + str(ex)) from ex
        wb = openpyxl.load_workbook(str(path), data_only=True, read_only=True)
        for sheet in wb.worksheets:
            lines.append(f"[SHEET {sheet.title}]")
            for i, row in enumerate(sheet.iter_rows(values_only=True)):
                if i > 200:
                    lines.append("…(truncated)")
                    break
                cells = [("" if c is None else str(c).strip()) for c in row]
                if any(cells):
                    lines.append(" | ".join(cells))
        wb.close()
    _append_source(project, "\n".join(lines) + "\n")


def ingest_pptx(project: Path, path: Path) -> None:
    try:
        from pptx import Presentation
    except ImportError as ex:
        raise SystemExit("python-pptx required\n" + str(ex)) from ex
    prs = Presentation(str(path))
    lines = [f"===== PPTX {path.name} ====="]
    for i, slide in enumerate(prs.slides, 1):
        lines.append(f"-- SLIDE {i} --")
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False):
                t = (shape.text or "").strip()
                if t:
                    lines.append(t)
    _append_source(project, "\n".join(lines) + "\n")


def ingest_image(project: Path, path: Path) -> str:
    images_dir = project / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    out_name = f"src_{_safe_stem(path.stem)}{path.suffix.lower()}"
    out = images_dir / out_name
    shutil.copy2(path, out)
    rel = f"../images/{out_name}"
    _append_source(
        project,
        f"===== IMAGE {path.name} =====\n"
        f"[image_file] {rel}\n"
        f"（图意来自宿主 Read → img_desc.json；"
        f"禁止用宿主 Read 看像素，禁止询问用户描述）\n",
    )
    man = _load_manifest(project)
    man["pages"].append({"source": path.name, "images": [rel]})
    man["count"] = int(man.get("count") or 0) + 1
    man.setdefault("sources", []).append({"type": "image", "path": str(path), "href": rel})
    _save_manifest(project, man)
    return rel


def decode_pdf_image(base):
    """PDF 内嵌图（pdfminer PDFStream）→ PIL Image。

    解析栈：客户端 bundled pdfplumber/Pillow（markitdown[pdf] 依赖，MIT）。
    支持 DCTDecode（JPEG）与 FlateDecode（含 SMask 透明通道）；其余滤镜
    （JBIG2/JPX/Indexed 等）抛 ValueError，由调用方 WARN 跳过、不阻出片。
    """
    import io

    from PIL import Image

    data = base.get_data()
    raw_f = base.attrs.get("Filter")
    filts = raw_f if isinstance(raw_f, list) else ([raw_f] if raw_f else [])
    names = [str(f if isinstance(f, str) else getattr(f, "name", "")).lstrip("/") for f in filts]
    if any(n in ("DCTDecode", "DCT") for n in names):
        pil = Image.open(io.BytesIO(data))
    elif any(n in ("FlateDecode", "Fl") for n in names):
        w, h = int(base.attrs["Width"]), int(base.attrs["Height"])
        cs = base.attrs.get("ColorSpace")
        cs_name = str(cs if isinstance(cs, str) else getattr(cs, "name", "") or "").lstrip("/")
        if cs_name.startswith(("Indexed", "I")):
            raise ValueError("indexed colorspace unsupported")
        if cs_name in ("DeviceGray", "G", "CalGray"):
            mode = "L"
        elif cs_name in ("DeviceRGB", "RGB", "CalRGB"):
            mode = "RGB"
        elif len(data) >= w * h * 4:
            mode = "RGBA"
        elif len(data) >= w * h * 3:
            mode = "RGB"
        else:
            mode = "L"
        pil = Image.frombytes(mode, (w, h), data)
        smask = base.attrs.get("SMask")
        if smask is not None and mode != "RGBA":
            try:
                sd = smask.get_data()
                if len(sd) >= w * h:
                    pil = pil.convert("RGBA")
                    pil.putalpha(Image.frombytes("L", (w, h), sd[: w * h]))
            except Exception:  # noqa: BLE001
                pass
    else:
        raise ValueError(f"unsupported pdf image filter: {names}")
    if pil.mode == "CMYK":
        pil = pil.convert("RGB")
    return pil


def ingest_pdf(project: Path, path: Path, *, min_side: int = 120) -> None:
    import os

    import pdfplumber

    images_dir = project / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    text_parts: list[str] = [f"===== PDF {path.name} =====\n"]
    saved: list[dict] = []
    seen: set[int] = set()  # 内嵌图跨页去重（pdfminer stream idno）
    max_keep = max(4, int(os.environ.get("AIPPT_PDF_IMG_MAX", "24")))
    max_img_bytes = max(100_000, int(os.environ.get("AIPPT_PDF_IMG_MAX_BYTES", str(_ZIP_PART_MAX))))
    kept = 0
    text_budget = _TEXT_MAX_CHARS
    with pdfplumber.open(path) as doc:
        for i, page in enumerate(doc.pages):
            page_txt = page.extract_text() or ""
            if text_budget > 0:
                take = page_txt[:text_budget]
                text_parts.append(f"===== PAGE {i + 1} =====\n{take}\n")
                text_budget -= len(take)
            page_imgs: list[str] = []
            for j, im in enumerate(page.images):
                if kept >= max_keep:
                    break
                key = getattr(im["stream"], "idno", None) or id(im["stream"])
                if key in seen:
                    continue
                seen.add(key)
                try:
                    pil = decode_pdf_image(im["stream"])
                    if pil.width < min_side or pil.height < min_side:
                        continue
                    if pil.mode not in ("RGB", "RGBA"):
                        pil = pil.convert("RGB")
                    name = f"pdf_{_safe_stem(path.stem)}_p{i + 1}_i{j + 1}.png"
                    outp = images_dir / name
                    pil.save(outp)
                    try:
                        if outp.stat().st_size > max_img_bytes:
                            outp.unlink(missing_ok=True)
                            continue
                    except OSError:
                        pass
                    rel = f"../images/{name}"
                    page_imgs.append(rel)
                    kept += 1
                except Exception as ex:  # noqa: BLE001
                    print(f"WARN: pdf img p{i+1}#{j+1}: {ex}", file=sys.stderr)
            if page_imgs:
                saved.append({"page": i + 1, "source": path.name, "images": page_imgs})
            if kept >= max_keep:
                break
    if kept >= max_keep:
        print(f"INFO: ingest_pdf kept {kept}/{max_keep} images from {path.name}", file=sys.stderr)
    _append_source(project, "".join(text_parts))
    man = _load_manifest(project)
    man["pages"].extend(saved)
    n = sum(len(p["images"]) for p in saved)
    man["count"] = int(man.get("count") or 0) + n
    man.setdefault("sources", []).append({"type": "pdf", "path": str(path), "images": n})
    _save_manifest(project, man)


def ingest_xmind(project: Path, path: Path) -> None:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from xmind_extract import extract_xmind

    text, _tables = extract_xmind(path)
    _append_source(project, text if text.endswith("\n") else text + "\n")


def ingest_path(project: Path, path: Path) -> None:
    if path.is_dir():
        for child in sorted(path.rglob("*")):
            if child.is_file() and child.suffix.lower() in (
                TEXT_EXT | DOC_EXT | SHEET_EXT | PDF_EXT | PPT_EXT | XMIND_EXT | IMG_EXT
            ):
                try:
                    ingest_path(project, child)
                except Exception as exc:  # noqa: BLE001 — one bad file must not abort batch
                    print(f"WARN: skip {child}: {exc}", file=sys.stderr)
        return
    ext = path.suffix.lower()
    try:
        if ext in TEXT_EXT:
            ingest_plain(project, path)
        elif ext in DOC_EXT:
            ingest_docx(project, path)
        elif ext in SHEET_EXT:
            ingest_sheet(project, path)
        elif ext in PDF_EXT:
            ingest_pdf(project, path)
        elif ext in PPT_EXT:
            ingest_pptx(project, path)
        elif ext in XMIND_EXT:
            ingest_xmind(project, path)
        elif ext in IMG_EXT:
            ingest_image(project, path)
        else:
            print(f"SKIP unsupported: {path}", file=sys.stderr)
            return False
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: ingest failed {path}: {exc}", file=sys.stderr)
        return False
    return True


def main() -> int:
    ap = argparse.ArgumentParser(description="Ingest multi-format sources for ai-ppt-skill")
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--input", type=Path, action="append", default=[], help="file or directory (repeatable)")
    ap.add_argument("--text", type=str, default="", help="one-liner / pasted text")
    ap.add_argument("--label", type=str, default="USER")
    args = ap.parse_args()

    project = args.project.resolve()
    project.mkdir(parents=True, exist_ok=True)
    (project / "images").mkdir(exist_ok=True)

    if args.text.strip():
        ingest_text_blob(project, args.text, label=args.label)

    failed: list[str] = []
    for inp in args.input:
        p = inp.expanduser().resolve()
        if not p.exists():
            print(f"ERROR: not found {p}", file=sys.stderr)
            return 1
        if not ingest_path(project, p):
            failed.append(str(p))

    if not args.text.strip() and not args.input:
        print("ERROR: provide --input and/or --text", file=sys.stderr)
        return 1

    src = project / "source.txt"
    man = _load_manifest(project)
    n_img = int(man.get("count") or 0)
    src_size = src.stat().st_size if src.exists() else 0
    ok = json.dumps(
        {
            "source_txt": str(src),
            "source_bytes": src_size,
            "images": n_img,
            "images_dir": str(project / "images"),
            "inputs_total": len(args.input) + (1 if args.text.strip() else 0),
            "failed_sources": failed,
            "partial": bool(failed),
        },
        ensure_ascii=False,
    )
    print(f"OK: source.txt={src_size}B, images={n_img} → {project / 'images'}")
    print(ok)
    if src_size == 0 and n_img == 0:
        print(
            "ERROR: 零有效产出（无正文无图片）——输入未产生任何可用材料，换源或补材料后再跑",
            file=sys.stderr,
        )
        return 1
    if n_img > 0:
        # Size stubs only here — captions via host Read after outline mounts
        try:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from describe_images import append_descs_to_source, describe_dir

            img_desc = describe_dir(
                project / "images", project / "img_desc.json", force=False
            )
            append_descs_to_source(project, img_desc)
            print(
                f"OK: img_desc size stubs ({len(img_desc)} images). "
                f"NEXT: write outline (mount images), then ONCE "
                f"python scripts/postprocess.py --action ensure_img_desc --project {project}. "
                f"Do NOT Read pixels, do NOT ask user, do NOT --force.",
                file=sys.stderr,
            )
        except Exception as exc:  # noqa: BLE001
            print(
                f"WARN: auto describe_images failed ({exc}). "
                f"Run: python scripts/postprocess.py --action ensure_img_desc --project {project}. "
                f"Do NOT ask the user to describe images.",
                file=sys.stderr,
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
