#!/usr/bin/env python3
"""一体化多源文件解析。

支持：PDF / docx / pptx / txt / xlsx / csv / html（本地或 URL）/ 图片 / xmind，逗号分隔多文件混合。
产出四件套：
  input.txt  (= source.txt 同步)
  tables.json
  images/
  img_desc.json

图片 VL 描述：聚智 Qwen-VL（环境变量可覆盖）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import sys
from pathlib import Path


# Memory budgets (F-45 / review 摄入 H1/H4)
_TEXT_MAX_CHARS = 2_000_000
_CSV_MAX_ROWS = 200
_ZIP_TOTAL_MAX = 64 * 1024 * 1024  # 64 MiB total decompress per package
_ZIP_PART_MAX = 8 * 1024 * 1024


def _read_text_capped(path: Path, *, max_chars: int = _TEXT_MAX_CHARS) -> str:
    """Read text with a hard character cap — avoid loading multi‑GB dumps."""
    try:
        size = path.stat().st_size
    except OSError:
        size = 0
    # Rough byte→char bound; UTF‑8 worst case still capped by decode slice
    raw = path.read_bytes()[: max_chars * 4 + 16]
    text = raw.decode("utf-8", errors="replace")
    if len(text) > max_chars or size > max_chars * 4:
        return text[:max_chars] + "\n…[truncated]"
    return text


def _image_wh(path: Path) -> tuple[int, int]:
    try:
        from PIL import Image

        with Image.open(path) as im:
            w, h = im.size
            if w > 0 and h > 0:
                return w, h
    except Exception:
        pass
    try:
        data = path.read_bytes()[:32]
        if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
            import struct

            return struct.unpack(">II", data[16:24])
    except Exception:
        pass
    return 0, 0


def _orientation(w: int, h: int) -> str:
    if not w or not h:
        return ""
    ar = w / max(h, 1)
    if ar >= 1.25:
        return "landscape"
    if ar <= 0.8:
        return "portrait"
    return "square"


def _cell_str(c) -> str:
    if c is None:
        return ""
    return str(c).replace("\n", " ").replace("|", "/").strip()[:200]


def _md_table(headers, rows) -> str:
    lines = [
        "| " + " | ".join(headers) + " |",
        "|" + "|".join(["---"] * len(headers)) + "|",
    ]
    for r in rows:
        r = list(r) + [""] * (len(headers) - len(r))
        r = r[: len(headers)]
        lines.append("| " + " | ".join(r) + " |")
    return "\n".join(lines)


def _table_obj(source, title, headers, rows, sheet="") -> dict:
    return {
        "source": source,
        "sheet": sheet,
        "title": title or sheet or source,
        "headers": [_cell_str(h) for h in headers],
        "rows": [[_cell_str(c) for c in r] for r in rows[:50]],
    }


def _extract_pdf(file_path: Path, *, max_chars: int = _TEXT_MAX_CHARS):
    import pdfplumber

    parts: list[str] = []
    total = 0
    truncated = False
    with pdfplumber.open(file_path) as doc:
        for page in doc.pages:
            if total >= max_chars:
                truncated = True
                break
            t = page.extract_text() or ""
            parts.append(t)
            total += len(t)
    text = "\n".join(parts)
    if truncated or len(text) > max_chars:
        # Same class of cap as _read_text_capped — a 10k-page PDF must not OOM
        # nor write a multi-hundred-MB source.txt (0811 M2; ingest_pdf already caps).
        text = text[:max_chars] + "\n…[truncated]"
    return text, []


def _extract_docx(file_path: Path):
    from docx_ooxml import extract_docx_text_tables

    return extract_docx_text_tables(
        file_path, md_table=_md_table, table_obj=_table_obj
    )


def _docx_parse_rich(file_path: Path, images_dir: Path, name_prefix: str = ""):
    """S0 docx：正文顺序抽图 + 内联标记 + 题注（标准库 OOXML，无 python-docx）。"""
    from docx_ooxml import parse_docx_rich

    return parse_docx_rich(
        file_path,
        images_dir,
        name_prefix=name_prefix,
        md_table=_md_table,
        table_obj=_table_obj,
        safe_stem=_safe_stem,
        keep_extracted=_keep_extracted,
    )


def _extract_txt(file_path: Path):
    return _read_text_capped(file_path), []


def _extract_excel(file_path: Path):
    import openpyxl

    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)
    parts, tables = [], []
    try:
        for ws in wb.worksheets:
            rows = []
            for i, r in enumerate(ws.iter_rows(values_only=True)):
                rows.append(r)
                if i >= _CSV_MAX_ROWS:  # header + 200
                    break
            if len(rows) < 2:
                continue
            headers = [_cell_str(c) for c in rows[0]]
            data = [[_cell_str(c) for c in r] for r in rows[1:] if any(c is not None for c in r)]
            if not data:
                continue
            parts.append(f"## 表格：{ws.title}\n" + _md_table(headers, data))
            tables.append(_table_obj(file_path.name, ws.title, headers, data, sheet=ws.title))
    finally:
        wb.close()
    return ("\n\n".join(parts) if parts else "[空工作簿]"), tables


def _extract_html(file_path):
    import bs4
    import httpx

    from url_safety import read_response_capped, validate_fetch_url

    target = str(file_path)
    is_url = target.startswith(("http://", "https://"))
    if is_url:
        bad = validate_fetch_url(target)
        if bad:
            raise ValueError(f"refusing URL fetch ({bad}): {target}")
        with httpx.stream(
            "GET",
            target,
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=30,
            follow_redirects=True,
        ) as resp:
            resp.raise_for_status()
            # Re-check final URL after redirects
            final = str(resp.url)
            bad2 = validate_fetch_url(final)
            if bad2:
                raise ValueError(f"refusing redirected URL ({bad2}): {final}")
            raw = read_response_capped(resp)
            ctype = resp.headers.get("content-type", "")
        # decode
        html = raw.decode("utf-8", errors="replace")
        if "charset=gb" in ctype.lower():
            for enc in ("gb18030", "gbk"):
                try:
                    html = raw.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
        src_label = target
    else:
        html = _read_text_capped(Path(file_path))
        src_label = Path(file_path).name

    soup = bs4.BeautifulSoup(html, "html.parser")
    title = soup.title.string.strip() if (soup.title and soup.title.string) else ""
    for tag in soup(["script", "style", "nav", "footer", "aside", "form", "noscript", "svg"]):
        tag.decompose()

    tables = []
    for ti, t in enumerate(soup.find_all("table"), 1):
        trs = t.find_all("tr")
        if len(trs) < 2:
            continue
        rows = []
        for tr in trs:
            cells = [_cell_str(c.get_text()) for c in tr.find_all(["td", "th"])]
            if cells:
                rows.append(cells)
        if len(rows) >= 2:
            tables.append(
                _table_obj(src_label, f"{title} 表{ti}" if title else f"表{ti}", rows[0], rows[1:])
            )

    text = "\n".join(line for line in soup.get_text("\n", strip=True).splitlines() if line)
    if len(text) < 80:
        text = (
            f"[注意] 该页面正文过少（{len(text)} 字符），可能是需 JS 渲染的动态页。"
            f"建议浏览器另存静态 HTML 或粘贴正文。\n\n{text}"
        )
    return (f"# {title}\n{text}" if title else text), tables


def _extract_pptx(file_path: Path):
    """Extract slide text + embedded tables from PPTX (source material, not layout)."""
    try:
        from pptx import Presentation
        from pptx.enum.shapes import MSO_SHAPE_TYPE
    except ImportError:
        return ("[需要 python-pptx：pip install python-pptx]", [])

    prs = Presentation(str(file_path))
    parts: list[str] = [f"# PPTX：{file_path.name}\n"]
    tables: list[dict] = []
    for i, slide in enumerate(prs.slides, 1):
        parts.append(f"\n## 幻灯片 {i}\n")
        texts: list[str] = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False):
                t = (shape.text or "").strip()
                if t:
                    texts.append(t)
            if getattr(shape, "has_table", False):
                tbl = shape.table
                headers = [_cell_str(c.text) for c in tbl.rows[0].cells] if tbl.rows else []
                rows = []
                for r in list(tbl.rows)[1:201]:
                    rows.append([_cell_str(c.text) for c in r.cells])
                if headers and rows:
                    title = f"{file_path.stem}_slide{i}_t{len(tables)+1}"
                    parts.append(f"### 表 {len(tables)+1}\n" + _md_table(headers, rows) + "\n")
                    tables.append(_table_obj(file_path.name, title, headers, rows))
            # grouped shapes: recurse lightly
            if getattr(shape, "shape_type", None) == MSO_SHAPE_TYPE.GROUP:
                for sp in shape.shapes:
                    if getattr(sp, "has_text_frame", False):
                        t = (sp.text or "").strip()
                        if t:
                            texts.append(t)
        if texts:
            parts.append("\n".join(texts) + "\n")
        else:
            parts.append("（本页无文本框）\n")
    return "".join(parts), tables


def extract_text(file_path):
    target = str(file_path)
    if target.startswith(("http://", "https://")):
        return _extract_html(file_path)
    fp = Path(file_path)
    ext = fp.suffix.lower()
    if ext == ".pdf":
        return _extract_pdf(fp)
    if ext == ".docx":
        return _extract_docx(fp)
    if ext == ".pptx":
        return _extract_pptx(fp)
    if ext in {".txt", ".md", ".markdown"}:
        return _extract_txt(fp)
    if ext == ".xlsx":
        return _extract_excel(fp)
    if ext == ".csv":
        import csv

        rows: list[list[str]] = []
        with fp.open("r", encoding="utf-8", errors="replace", newline="") as fh:
            for i, row in enumerate(csv.reader(fh)):
                rows.append(row)
                if i >= _CSV_MAX_ROWS:  # header + 200 data rows
                    break
        if len(rows) < 2:
            return _read_text_capped(fp), []
        headers, data = rows[0], rows[1:_CSV_MAX_ROWS + 1]
        md = f"## CSV：{fp.name}\n" + _md_table(headers, data)
        return md, [_table_obj(fp.name, fp.stem, headers, data)]
    if ext in {".html", ".htm"}:
        return _extract_html(fp)
    if ext == ".xls":
        return ("[不支持 .xls，请另存为 .xlsx]", [])
    if ext in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        return (
            f"# ===== 图片：{fp.name} =====\n"
            f"[image_file] {fp.name}\n"
            f"（图意见 img_desc.json；图意用宿主 Read 看图后写入，或按文件名/题注挂图）\n",
            [],
        )
    if ext == ".xmind":
        from xmind_extract import extract_xmind

        return extract_xmind(fp)
    return (f"[不支持的文件类型: {ext}]", [])


def _safe_stem(name: str, max_len: int = 40) -> str:
    s = re.sub(r"[^\w\-]+", "_", name or "src").strip("_")
    return (s or "src")[:max_len]


def _img_ext(raw_ext: str) -> str | None:
    e = (raw_ext or "png").lower().lstrip(".")
    if e in ("emf", "wmf"):
        return None  # never fake as PNG — breaks VL / export
    if e in ("jpg", "jpeg"):
        return ".jpg"
    if e in ("png", "gif", "webp", "bmp", "tif", "tiff"):
        return f".{e}"
    return ".png"


def _keep_extracted(path: Path) -> bool:
    """Drop tiny spacers after write; uses describe_images heuristics when available."""
    try:
        from describe_images import is_usable_raster

        if is_usable_raster(path):
            return True
        path.unlink(missing_ok=True)
        return False
    except Exception:
        if path.stat().st_size < 800:
            path.unlink(missing_ok=True)
            return False
        return True


def _copy_standalone_image(file_path: Path, images_dir: Path, name_prefix: str = "") -> list[Path]:
    """Treat a bare image file as an extracted asset (for --input photo.png)."""
    ext = file_path.suffix.lower()
    if ext not in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        return []
    prefix = _safe_stem(name_prefix or file_path.stem)
    dest = images_dir / f"{prefix}{ext if ext != '.jpeg' else '.jpg'}"
    n = 1
    while dest.exists():
        dest = images_dir / f"{prefix}_{n}{ext if ext != '.jpeg' else '.jpg'}"
        n += 1
    dest.write_bytes(file_path.read_bytes())
    return [dest] if _keep_extracted(dest) else []


def extract_images(file_path: Path, images_dir: Path, name_prefix: str = ""):
    ext = file_path.suffix.lower()
    if ext in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        return _copy_standalone_image(file_path, images_dir, name_prefix)
    images = []
    if ext not in {".pdf", ".docx", ".pptx"}:
        return images
    prefix = _safe_stem(name_prefix or file_path.stem)
    try:
        if ext == ".pptx":
            import zipfile

            with zipfile.ZipFile(file_path, "r") as zf:
                media = [n for n in zf.namelist() if n.startswith("ppt/media/")]
                max_keep = 24
                max_bytes = _ZIP_PART_MAX
                total_budget = _ZIP_TOTAL_MAX
                total_read = 0
                for ii, name in enumerate(sorted(media), 1):
                    if len(images) >= max_keep or total_read >= total_budget:
                        break
                    raw_ext = Path(name).suffix.lower().lstrip(".") or "png"
                    img_ext = _img_ext(raw_ext)
                    if img_ext is None:
                        continue
                    info = zf.getinfo(name)
                    if info.file_size > max_bytes:
                        print(
                            f"WARN: skip oversized ppt media {name} ({info.file_size}B)",
                            file=sys.stderr,
                        )
                        continue
                    if total_read + info.file_size > total_budget:
                        print(
                            f"WARN: ppt media budget exhausted ({total_budget}B); stop extract",
                            file=sys.stderr,
                        )
                        break
                    data = zf.read(name)
                    # skip tiny placeholders
                    if len(data) < 800:
                        continue
                    if len(data) > max_bytes:
                        continue
                    total_read += len(data)
                    p = images_dir / f"{prefix}_media_{ii}{img_ext}"
                    n = 1
                    while p.exists():
                        p = images_dir / f"{prefix}_media_{ii}_{n}{img_ext}"
                        n += 1
                    p.write_bytes(data)
                    if _keep_extracted(p):
                        images.append(p)
            return images
        if ext == ".pdf":
            import hashlib
            import io
            import os

            import pdfplumber

            from ingest_source import decode_pdf_image

            # Huge product guides can embed 10万+ duplicate xrefs — never dump all.
            max_keep = max(4, int(os.environ.get("AIPPT_PDF_IMG_MAX", "24")))
            min_bytes = max(800, int(os.environ.get("AIPPT_PDF_IMG_MIN_BYTES", "12000")))
            max_img_bytes = max(100_000, int(os.environ.get("AIPPT_PDF_IMG_MAX_BYTES", str(8 * 1024 * 1024))))
            seen_id: set[int] = set()
            seen_hash: set[str] = set()
            skipped = 0
            with pdfplumber.open(file_path) as doc:
                for pn, page in enumerate(doc.pages, 1):
                    if len(images) >= max_keep:
                        break
                    for ii, im in enumerate(page.images, 1):
                        if len(images) >= max_keep:
                            break
                        key = getattr(im["stream"], "idno", None) or id(im["stream"])
                        if key in seen_id:
                            skipped += 1
                            continue
                        seen_id.add(key)
                        try:
                            pil = decode_pdf_image(im["stream"])
                        except Exception:
                            skipped += 1
                            continue
                        if pil.width < 1 or pil.height < 1:
                            skipped += 1
                            continue
                        buf = io.BytesIO()
                        pil.save(buf, format="PNG")
                        data = buf.getvalue()
                        if len(data) < min_bytes or len(data) > max_img_bytes:
                            skipped += 1
                            continue
                        digest = hashlib.md5(data).hexdigest()
                        if digest in seen_hash:
                            skipped += 1
                            continue
                        seen_hash.add(digest)
                        p = images_dir / f"{prefix}_page_{pn}_img_{ii}.png"
                        n = 1
                        while p.exists():
                            p = images_dir / f"{prefix}_page_{pn}_img_{ii}_{n}.png"
                            n += 1
                        p.write_bytes(data)
                        if _keep_extracted(p):
                            images.append(p)
                        else:
                            skipped += 1
            if skipped or len(images) >= max_keep:
                print(
                    f"INFO: PDF image extract kept {len(images)}/{max_keep} "
                    f"(skipped {skipped} tiny/dup/over-cap; set AIPPT_PDF_IMG_MAX to raise)",
                    file=sys.stderr,
                )
        elif ext == ".docx":
            from docx_ooxml import extract_docx_media

            images.extend(
                extract_docx_media(
                    file_path,
                    images_dir,
                    name_prefix=prefix,
                    keep_extracted=_keep_extracted,
                    safe_stem=_safe_stem,
                )
            )
    except Exception as e:  # noqa: BLE001
        print(f"WARNING: 提取图片失败 {file_path.name}: {e}", file=sys.stderr)
    return images


def main() -> int:
    ap = argparse.ArgumentParser(description="多源解析 PDF/docx/pptx/txt/xlsx/html/图片/xmind（可混合）")
    ap.add_argument("--input", required=True, help="文件/URL，或逗号分隔多个")
    ap.add_argument("--output", required=True, help="输出目录（项目根）")
    ap.add_argument(
        "--images-only",
        action="store_true",
        help="只抽图片、图注和 tables.json，不覆盖 source.txt / input.txt（正文已由 read_document 写入）",
    )
    args = ap.parse_args()
    images_only = bool(args.images_only)

    output_dir = Path(args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    images_dir = output_dir / "images"
    images_dir.mkdir(exist_ok=True)

    raw_inputs = [s.strip() for s in str(args.input).split(",") if s.strip()]
    text_parts, all_tables, all_images = [], [], []
    doc_descs: dict[str, str] = {}
    failed: list[dict] = []  # per-source failures (S4 contract: rc!=0 only when ALL fail)
    image_failed: list[dict] = []
    ok_text_chars = 0  # real body chars from ok sources (headers excluded)

    for i, raw in enumerate(raw_inputs, 1):
        if raw.startswith(("http://", "https://")):
            src_label, fp = raw, raw
            is_url = True
        else:
            fp = Path(raw).resolve()
            if not fp.is_file():
                print(f"ERROR: 不存在 {fp}", file=sys.stderr)
                return 1
            src_label, is_url = fp.name, False

        prefix = f"s{i}_{Path(fp).stem}"
        imgs: list[Path] = []
        # S0: docx takes the body-order rich walk (markers + captions + images
        # in one pass); other types (and docx on rich-parse failure) keep the
        # old split. Per-file tolerance (0811 M2) preserved.
        docx_rich = False
        if not is_url and fp.suffix.lower() == ".docx":
            try:
                text, tables, imgs, ddesc = _docx_parse_rich(fp, images_dir, name_prefix=prefix)
                docx_rich = True
                doc_descs.update(ddesc)
            except Exception as exc:  # noqa: BLE001
                print(
                    f"WARN: [{src_label}] docx 正文顺序解析失败，回落旧解析：{exc}",
                    file=sys.stderr,
                )
        src_ok = True
        if not docx_rich:
            try:
                text, tables = extract_text(fp)
            except Exception as exc:
                print(f"WARN: [{src_label}] 文本解析失败，跳过该源：{exc}", file=sys.stderr)
                failed.append({"source": src_label, "stage": "text", "error": str(exc)})
                text, tables, src_ok = "", [], False
        if src_ok:
            text_parts.append(f"# ===== 来源 {i}：{src_label} =====\n{text}")
            ok_text_chars += len(text.strip())
        all_tables.extend(tables)
        print(f"[{src_label}] 文本 {len(text)} 字符, 表格 {len(tables)} 张", file=sys.stderr)
        if not is_url and not docx_rich:
            try:
                imgs = extract_images(Path(fp), images_dir, name_prefix=prefix)
            except Exception as exc:  # noqa: BLE001
                print(f"WARN: [{src_label}] 抽图失败，跳过：{exc}", file=sys.stderr)
                image_failed.append({"source": src_label, "stage": "images", "error": str(exc)})
                imgs = []
        all_images.extend(imgs)

    input_text = "\n\n".join(text_parts)
    if not images_only:
        (output_dir / "input.txt").write_text(input_text, encoding="utf-8")
        (output_dir / "source.txt").write_text(input_text, encoding="utf-8")
    (output_dir / "tables.json").write_text(
        json.dumps(all_tables, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    img_desc = {}
    # S0: doc-caption prefill → desc_source="doc" (zero VL cost). describe_dir
    # below merges img_desc.json and skips VL for entries with a non-empty desc.
    if doc_descs:
        pre_path = output_dir / "img_desc.json"
        pre: dict = {}
        if pre_path.is_file():
            try:
                loaded = json.loads(pre_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    pre = loaded
            except Exception:
                pre = {}
        filled = 0
        for name, cap in doc_descs.items():
            img_path = images_dir / name
            if not img_path.is_file():
                continue
            cur = pre.get(name)
            if isinstance(cur, dict) and str(cur.get("desc") or "").strip():
                continue  # never overwrite an existing desc (rerun safety)
            w, h = _image_wh(img_path)
            pre[name] = {
                "desc": cap,
                "width": w,
                "height": h,
                "orientation": _orientation(w, h),
                "desc_source": "doc",
            }
            filled += 1
        if filled:
            pre_path.write_text(json.dumps(pre, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"OK: S0 题注预写 {filled} 张 (desc_source=doc，免 VL)", file=sys.stderr)
    # Size stubs only at parse time; captions come from host Read after outline mounts.
    try:
        from describe_images import append_descs_to_source, describe_dir

        img_desc = describe_dir(images_dir, output_dir / "img_desc.json", force=False)
        if not images_only:
            append_descs_to_source(output_dir, img_desc)
    except Exception as exc:  # noqa: BLE001
        print(f"WARN: describe_images failed ({exc}); writing size-only img_desc", file=sys.stderr)
        for img in all_images:
            w, h = _image_wh(img)
            img_desc[img.name] = {"desc": "", "width": w, "height": h, "orientation": _orientation(w, h)}
        (output_dir / "img_desc.json").write_text(
            json.dumps(img_desc, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    result = {
        "input_txt": str(output_dir / "input.txt"),
        "source_txt": str(output_dir / "source.txt"),
        "tables_json": str(output_dir / "tables.json"),
        "tables_count": len(all_tables),
        "text_length": len(input_text),
        "images_count": len(all_images),
        "img_desc": str(output_dir / "img_desc.json"),
        "described": sum(
            1 for v in img_desc.values() if isinstance(v, dict) and str(v.get("desc") or "").strip()
        ),
        "sources_total": len(raw_inputs),
        "sources_ok": len(raw_inputs) - len(failed),
        "failed_sources": failed,
        "image_extract_failed": image_failed,
        "partial": bool(failed or image_failed),
        "images_only": images_only,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if failed:
        print(
            f"WARN: {len(failed)}/{len(raw_inputs)} 来源解析失败（见 failed_sources）",
            file=sys.stderr,
        )
        if not text_parts:
            print("ERROR: 所有来源解析失败，无有效内容；换源或补材料后再跑", file=sys.stderr)
            return 1
    if images_only and not failed:
        pass
    elif ok_text_chars == 0 and not all_tables and not all_images:
        print(
            "ERROR: 零有效产出（正文/表格/图片均为空）——源可能损坏或不可读，换源或补材料后再跑",
            file=sys.stderr,
        )
        return 1
    if all_images:
        print(
            "NEXT: After writing outline (mount images[] / section.img), run ONCE:\n"
            f"  python scripts/postprocess.py --action ensure_img_desc --project {output_dir}\n"
            "Then Read img_desc.json / IMAGE_DESC_BLOCK. "
            "Do NOT Read image pixels. Do NOT ask the user. "
            "Do NOT re-run VL with --force.",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
