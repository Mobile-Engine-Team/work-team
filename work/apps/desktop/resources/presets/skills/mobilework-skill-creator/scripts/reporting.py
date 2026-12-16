"""MobileWork 的离线报告、受限附件预览与本机反馈服务。"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import socket
import struct
import threading
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET

from . import safety
from .aggregate_benchmark import load_benchmark_plan, load_run_evidence, load_run_results, resolve_run_status
from .safety import SafetyError, atomic_write, read_bytes, read_text, safe_path, safe_root, scan_text, walk_files

SKILL_ROOT = Path(__file__).resolve().parents[1]
MAX_FILE = 10 * 1024 * 1024
MAX_TOTAL = 50 * 1024 * 1024
MAX_FEEDBACK = 256 * 1024
TEXT_SUFFIXES = {".txt", ".md", ".json", ".csv", ".py", ".js", ".ts", ".tsx", ".jsx", ".yaml", ".yml", ".xml", ".html", ".htm", ".css", ".sh", ".toml", ".sql", ".log", ".r", ".rs", ".go", ".java", ".c", ".h"}
BRAND_ASSETS = (
    ("__MOBILEWORK_CHINA_MOBILE_LOGO__", "assets/china-mobile-logo.png", "image/png", "99afb2fb734998278de327f5f6e3a4039df5f2509294ea95c4a2c0e5e9881315"),
    ("__MOBILEWORK_PRODUCT_MARK__", "assets/mobilework-product-icon.png", "image/png", "746d22647741c9701256f32a0385169b801728cc43e19ddbf1f5b8906a7e6717"),
)


def safe_json(value: object) -> str:
    """JSON 数据只放入 inert script 节点，转义 HTML 解析器的终止字符。"""
    def scan_strings(item, depth=0):
        if depth > 100:
            raise SafetyError("report: nesting-limit")
        if isinstance(item, str):
            scan_text(item, label="report")
        elif isinstance(item, dict):
            for key, member in item.items():
                scan_strings(key, depth + 1)
                scan_strings(member, depth + 1)
        elif isinstance(item, (list, tuple)):
            for member in item:
                scan_strings(member, depth + 1)
    scan_strings(value)
    try:
        data = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError):
        raise SafetyError("report: invalid-json-data") from None
    scan_text(data, label="report")
    return data.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def render_template(template: str, payload: dict) -> str:
    if template not in {"assets/eval_review.html", "assets/benchmark.html", "eval-viewer/viewer.html"}:
        raise SafetyError("report: unknown-template")
    source = read_text(SKILL_ROOT, template, max_bytes=MAX_FILE)
    if source.count("__MOBILEWORK_DATA__") != 1 or source.count("__MOBILEWORK_STYLES__") != 1:
        raise SafetyError("report: invalid-template")
    if not re.search(r'<style id="mobilework-report-style">\s*__MOBILEWORK_STYLES__\s*</style>', source):
        raise SafetyError("report: invalid-style-slot")
    # 内置样式随报告嵌入；输入数据不能选择样式文件或引入外部依赖。
    styles = read_text(SKILL_ROOT, "assets/mobilework-report.css", max_bytes=MAX_FILE)
    if not styles.strip() or re.search(r'</style\b|@import\b|url\s*\(', styles, re.I):
        raise SafetyError("report: unsafe-stylesheet")
    if any(marker in styles for marker in ("__MOBILEWORK_STYLES__", "__MOBILEWORK_DATA__", "__SCRIPT_HASH__", *(item[0] for item in BRAND_ASSETS))):
        raise SafetyError("report: invalid-stylesheet")
    source = source.replace("__MOBILEWORK_STYLES__", styles)
    # 只读取随技能分发的固定品牌文件；payload 不接受资源路径或摘要覆盖。
    for marker, relative, mime, expected_hash in BRAND_ASSETS:
        if source.count(marker) != 1 or not re.search(r'<img\b[^<>]*\ssrc="' + re.escape(marker) + r'"[^<>]*>', source):
            raise SafetyError("report: invalid-brand-slot")
        raw = read_bytes(SKILL_ROOT, relative, max_bytes=MAX_FILE)
        if hashlib.sha256(raw).hexdigest() != expected_hash or _image_mime(raw, Path(relative).suffix, "brand") != mime:
            raise SafetyError("report: invalid-brand-asset")
        source = source.replace(marker, "data:" + mime + ";base64," + base64.b64encode(raw).decode("ascii"))
    script_match = re.search(r'<script id="app-script">([\s\S]*?)</script>', source)
    if not script_match:
        raise SafetyError("report: missing-script")
    script_hash = base64.b64encode(hashlib.sha256(script_match.group(1).encode()).digest()).decode()
    # 浏览器导出复用 Python 扫描器的表达式，避免两套规则漂移。
    client_scan = {
        "patterns": [{"source": pattern.pattern, "flags": "i" if pattern.flags & re.I else ""} for _name, pattern in safety._SECRET_PATTERNS],
        "assignment": {"source": re.sub(r"^\(\?[a-z]+\)", "", safety._ASSIGNMENT.pattern), "flags": "gim"},
        "placeholder": {"source": safety._PLACEHOLDER.pattern, "flags": "i"},
    }
    # 最后插入不可信数据；其中同名标记保持字面值，不能被后续替换。
    page = source.replace("__SCRIPT_HASH__", script_hash).replace("__MOBILEWORK_DATA__", safe_json({**payload, "client_scan": client_scan}))
    if len(page.encode()) > MAX_TOTAL:
        raise SafetyError("report: total-size-limit")
    return page


def read_json(root: Path, relative: str) -> object:
    text = read_text(root, relative, max_bytes=MAX_FILE)
    scan_text(text, label=relative)
    try:
        return json.loads(text, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (ValueError, RecursionError):
        raise SafetyError("report-input: invalid-json") from None


def _xml(raw: bytes, label: str) -> ET.Element:
    label = "attachment"
    if len(raw) > MAX_FILE or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise SafetyError(f"{label}: unsafe-xml")
    try:
        text = raw.decode("utf-8-sig")
        scan_text(text, label=label)
        root = ET.fromstring(text)
        for element in root.iter():
            for content in (element.text, element.tail, *element.attrib.values()):
                if content:
                    scan_text(content, label=label)
        return root
    except (UnicodeError, ET.ParseError):
        raise SafetyError(f"{label}: invalid-xml") from None


def xlsx_cells(raw: bytes, label: str = "attachment.xlsx") -> list[dict]:
    """只读取单元格显示文本；不执行公式，不打开归档外路径。"""
    label = "attachment.xlsx"
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except (zipfile.BadZipFile, ValueError):
        raise SafetyError(f"{label}: invalid-xlsx") from None
    with archive:
        entries = archive.infolist()
        if len(entries) > 4096 or sum(item.file_size for item in entries) > MAX_TOTAL:
            raise SafetyError(f"{label}: archive-size-limit")
        seen: set[str] = set()
        for item in entries:
            name = item.filename
            path = PurePosixPath(name)
            if name in seen or name.startswith("/") or "\\" in name or any(part in {"..", "."} for part in name.rstrip("/").split("/")) or re.match(r"^[A-Za-z]:", name):
                raise SafetyError(f"{label}: archive-path")
            seen.add(name)
            mode = (item.external_attr >> 16) & 0o170000
            if mode not in (0, 0o100000, 0o040000) or item.flag_bits & 1:
                raise SafetyError(f"{label}: archive-special-file")
            if item.file_size > MAX_FILE or not path.parts:
                raise SafetyError(f"{label}: archive-entry-size-limit")
            lowered = name.lower()
            if "vbaproject" in lowered or "externallinks/" in lowered or lowered.endswith(".bin"):
                raise SafetyError(f"{label}: active-workbook-content")
        if "xl/workbook.xml" not in seen:
            raise SafetyError(f"{label}: missing-workbook")
        trees: dict[str, ET.Element] = {}
        extracted = 0
        for item in entries:
            if item.is_dir():
                continue
            try:
                with archive.open(item) as stream:
                    content = stream.read(MAX_FILE + 1)
            except (zipfile.BadZipFile, RuntimeError, OSError, NotImplementedError):
                raise SafetyError(f"{label}: unreadable-workbook") from None
            extracted += len(content)
            if len(content) > MAX_FILE or extracted > MAX_TOTAL or len(content) != item.file_size:
                raise SafetyError(f"{label}: archive-size-limit")
            if item.filename.endswith((".xml", ".rels")):
                tree = _xml(content, label)
                trees[item.filename] = tree
                for node in tree.iter():
                    if node.tag.rsplit("}", 1)[-1] == "Relationship" and (node.get("TargetMode", "").lower() == "external" or ":" in node.get("Target", "") or node.get("Target", "").startswith("/")):
                        raise SafetyError(f"{label}: external-workbook-reference")
            else:
                scan_text(content.decode("utf-8", errors="replace"), label=label)
        strings = []
        if "xl/sharedStrings.xml" in trees:
            for element in trees["xl/sharedStrings.xml"]:
                strings.append("".join(node.text or "" for node in element.iter() if node.tag.rsplit("}", 1)[-1] == "t"))
        relationships = {}
        rels = trees.get("xl/_rels/workbook.xml.rels")
        if rels is not None:
            for element in rels:
                target = element.get("Target", "")
                if ".." in PurePosixPath(target).parts:
                    raise SafetyError(f"{label}: workbook-reference-path")
                relationships[element.get("Id")] = "xl/" + target.removeprefix("./")
        titles = {}
        for element in trees["xl/workbook.xml"].iter():
            if element.tag.rsplit("}", 1)[-1] == "sheet":
                relation = next((v for k, v in element.attrib.items() if k.rsplit("}", 1)[-1] == "id"), "")
                titles[relationships.get(relation, "")] = element.get("name", "工作表")
        sheets = []
        cell_count = 0
        for name, tree in sorted(trees.items()):
            if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", name):
                continue
            rows = []
            for row in tree.iter():
                if row.tag.rsplit("}", 1)[-1] != "row":
                    continue
                cells = []
                for cell in row:
                    if cell.tag.rsplit("}", 1)[-1] != "c":
                        continue
                    cell_count += 1
                    if cell_count > 100_000:
                        raise SafetyError(f"{label}: cell-count-limit")
                    parts = {child.tag.rsplit("}", 1)[-1]: child for child in cell}
                    if "f" in parts:
                        value = "[公式未执行]"
                    elif cell.get("t") == "s":
                        try:
                            index = int(parts["v"].text or "")
                            if index < 0:
                                raise ValueError()
                            value = strings[index]
                        except (ValueError, KeyError, IndexError):
                            raise SafetyError(f"{label}: invalid-shared-string") from None
                    elif cell.get("t") == "inlineStr":
                        value = "".join(node.text or "" for node in cell.iter() if node.tag.rsplit("}", 1)[-1] == "t")
                    else:
                        value = parts["v"].text or "" if "v" in parts else ""
                    cells.append({"cell": cell.get("r", ""), "text": value})
                rows.append(cells)
            sheets.append({"name": titles.get(name, PurePosixPath(name).stem), "rows": rows})
        if not sheets:
            raise SafetyError(f"{label}: missing-worksheets")
        return sheets


def _image_mime(raw: bytes, suffix: str, label: str) -> str:
    label = "attachment"
    valid = False
    mime = ""
    if suffix == ".png" and raw.startswith(b"\x89PNG\r\n\x1a\n"):
        cursor, dimensions, ended = 8, None, False
        while cursor + 12 <= len(raw):
            size = int.from_bytes(raw[cursor:cursor + 4], "big")
            tag = raw[cursor + 4:cursor + 8]
            end = cursor + 12 + size
            if end > len(raw):
                break
            content = raw[cursor + 8:cursor + 8 + size]
            checksum = int.from_bytes(raw[cursor + 8 + size:end], "big")
            if zlib.crc32(tag + content) & 0xffffffff != checksum:
                break
            if cursor == 8 and tag == b"IHDR" and len(content) == 13:
                dimensions = struct.unpack(">II", content[:8])
            if tag == b"IEND":
                ended = size == 0 and end == len(raw)
                break
            cursor = end
        valid = bool(ended and dimensions and all(0 < size <= 16384 for size in dimensions) and dimensions[0] * dimensions[1] <= 50_000_000)
        mime = "image/png"
    elif suffix in {".jpg", ".jpeg"}:
        valid = len(raw) > 4 and raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9")
        mime = "image/jpeg"
    elif suffix == ".gif":
        valid = len(raw) >= 14 and raw[:6] in {b"GIF87a", b"GIF89a"} and raw.endswith(b";")
        if valid:
            width, height = struct.unpack("<HH", raw[6:10])
            valid = 0 < width <= 16384 and 0 < height <= 16384 and width * height <= 50_000_000
        mime = "image/gif"
    elif suffix == ".webp":
        valid = len(raw) >= 20 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP" and int.from_bytes(raw[4:8], "little") + 8 == len(raw)
        mime = "image/webp"
    elif suffix == ".svg":
        tree = _xml(raw, label)
        allowed_tags = {"svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc", "defs", "linearGradient", "radialGradient", "stop", "clipPath", "mask"}
        for node in tree.iter():
            if node.tag.rsplit("}", 1)[-1] not in allowed_tags:
                raise SafetyError(f"{label}: unsafe-svg-element")
            for key, value in node.attrib.items():
                local = key.rsplit("}", 1)[-1].lower()
                if local.startswith("on") or local in {"href", "src", "style", "base"} or re.search(r"url\s*\(|(?:https?|data|javascript|file):", value, re.I):
                    raise SafetyError(f"{label}: unsafe-svg-attribute")
        valid = tree.tag.rsplit("}", 1)[-1] == "svg"
        mime = "image/svg+xml"
    if not valid:
        raise SafetyError(f"{label}: invalid-image")
    return mime


def embed_file(root: Path, relative: str) -> dict:
    raw = read_bytes(root, relative, max_bytes=MAX_FILE)
    scan_text(raw.decode("utf-8", errors="replace"), label=relative)
    suffix = PurePosixPath(relative).suffix.lower()
    name = PurePosixPath(relative).name
    if suffix in TEXT_SUFFIXES or not suffix:
        try:
            content = raw.decode("utf-8-sig")
        except UnicodeError:
            raise SafetyError("attachment: non-utf8-text") from None
        return {"name": name, "type": "text", "content": content, "size": len(raw)}
    if suffix in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}:
        mime = _image_mime(raw, suffix, relative)
        return {"name": name, "type": "image", "mime": mime, "data_uri": "data:" + mime + ";base64," + base64.b64encode(raw).decode(), "size": len(raw)}
    if suffix == ".xlsx":
        return {"name": name, "type": "xlsx", "sheets": xlsx_cells(raw, relative), "size": len(raw)}
    return {"name": name, "type": "unsupported", "content": "该格式不提供内嵌预览，请在可信应用中检查原文件。", "size": len(raw)}


def find_runs(workspace: Path) -> list[dict]:
    root = safe_root(workspace)
    files = walk_files(root)
    plan = load_benchmark_plan(root, set(files))
    if len(files) > 10_000:
        raise SafetyError("workspace: file-count-limit")
    total = 0
    for relative in files:
        size = safe_path(root, relative, must_exist=True).stat().st_size
        if size > MAX_FILE:
            raise SafetyError("workspace: file-size-limit")
        total += size
        if total > MAX_TOTAL:
            raise SafetyError("workspace: total-size-limit")
    prefixes = set()
    expected_configurations = set()
    for relative in files:
        parts = PurePosixPath(relative).parts
        if "outputs" in parts:
            prefixes.add("/".join(parts[:parts.index("outputs")]))
        elif parts[-1] in {"execution.json", "grading.json", "timing.json", "usage.json"}:
            prefixes.add("/".join(parts[:-1]))
        elif parts[-1] == "eval_metadata.json":
            parent = "/".join(parts[:-1])
            outputs = f"{parent}/outputs" if parent else "outputs"
            if safe_path(root, outputs).is_dir():
                prefixes.add(parent)
            metadata = read_json(root, relative)
            if not isinstance(metadata, dict):
                raise SafetyError("metadata: expected-object")
            configurations = metadata.get("configurations", [])
            if not isinstance(configurations, list):
                raise SafetyError("metadata: invalid-configurations")
            for configuration in configurations:
                if not isinstance(configuration, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", configuration):
                    raise SafetyError("metadata: invalid-configuration")
                expected_configurations.add("/".join(filter(None, (parent, configuration))))
    planned_results = {}
    if plan:
        planned_results = {run["run_id"]: run for group in load_run_results(root).values() for run in group}
        if prefixes - planned_results.keys():
            raise SafetyError("benchmark-plan: unplanned-run")
        prefixes = set(planned_results)
    else:
        for configuration in expected_configurations:
            matching = {prefix for prefix in prefixes if prefix.startswith(configuration + "/run-")}
            if not matching:
                prefixes.add(configuration)
    runs = []
    for prefix in sorted(prefixes):
        def sibling(name: str) -> str:
            return f"{prefix}/{name}" if prefix else name
        metadata, grading, timing, execution = {}, None, None, None
        ancestors = PurePosixPath(prefix).parts if prefix else ()
        candidates = ["/".join((*ancestors[:depth], "eval_metadata.json")) for depth in range(len(ancestors), -1, -1)]
        for candidate in candidates:
            if candidate in files:
                metadata = read_json(root, candidate)
                if not isinstance(metadata, dict):
                    raise SafetyError("metadata: expected-object")
                break
        for filename in ("execution.json", "grading.json", "timing.json"):
            candidate = sibling(filename)
            if candidate in files:
                value = read_json(root, candidate)
                if not isinstance(value, dict):
                    raise SafetyError("run-record: expected-object")
                if filename == "execution.json":
                    execution = value
                elif filename == "grading.json":
                    grading = value
                else:
                    timing = value
        output_prefix = sibling("outputs") + "/"
        outputs = [embed_file(root, rel) for rel in files if rel.startswith(output_prefix)]
        execution_status = (execution or {}).get("status")
        grading_status = (grading or {}).get("status")
        expectations = (grading or {}).get("expectations", [])
        if not isinstance(expectations, list) or any(not isinstance(item, dict) or type(item.get("passed")) is not bool for item in expectations):
            raise SafetyError("grading: invalid-expectations")
        total, passed = len(expectations), sum(item["passed"] for item in expectations)
        status = resolve_run_status(execution_status, grading_status, total, passed)
        usage, completion, _, token_status = load_run_evidence(root, prefix, files, execution or {}, timing or {})
        if prefix in planned_results:
            status = planned_results[prefix]["status"]
        elif completion and completion["status"] != "completed":
            status = {"failed": "fail", "timeout": "timeout", "cancelled": "blocked"}[completion["status"]]
        runs.append({"id": prefix or "run", "eval_id": metadata.get("eval_id", planned_results.get(prefix, {}).get("eval_id")), "prompt": metadata.get("prompt", "未提供提示词"), "outputs": outputs, "grading": grading, "timing": timing, "execution": execution, "usage": usage, "tokens_status": token_status, "status": status})
    return runs


def read_feedback(root: Path) -> dict:
    if not safe_path(root, "feedback.json").exists():
        return {"status": "in_progress", "reviews": []}
    value = read_json(root, "feedback.json")
    if not isinstance(value, dict) or not isinstance(value.get("reviews", []), list):
        raise SafetyError("feedback.json: invalid-feedback")
    return value


def load_previous_iteration(workspace: Path) -> dict:
    root = safe_root(workspace)
    feedback = read_feedback(root)
    result = {run["id"]: {"outputs": run["outputs"], "grading": run["grading"], "feedback": ""} for run in find_runs(root)}
    for review in feedback.get("reviews", []):
        if not isinstance(review, dict) or not isinstance(review.get("run_id"), str) or not isinstance(review.get("feedback", ""), str):
            raise SafetyError("feedback.json: invalid-review")
        result.setdefault(review["run_id"], {"outputs": []})["feedback"] = review.get("feedback", "")
    return result


def generate_review_html(runs: list[dict], skill_name: str, previous: dict | None = None, benchmark: dict | None = None, *, feedback: dict | None = None, session: dict | None = None) -> str:
    if not isinstance(runs, list) or any(not isinstance(run, dict) or not isinstance(run.get("id"), str) for run in runs) or len({run["id"] for run in runs}) != len(runs):
        raise SafetyError("report: invalid-runs")
    collections = [run.get("outputs", []) for run in runs]
    if previous:
        if not isinstance(previous, dict) or any(not isinstance(value, dict) for value in previous.values()):
            raise SafetyError("report: invalid-previous-results")
        collections.extend(value.get("outputs", []) for value in previous.values())
    for outputs in collections:
        if not isinstance(outputs, list) or any(not isinstance(file, dict) for file in outputs):
            raise SafetyError("report: invalid-outputs")
        for file in outputs:
            if file.get("type") != "image":
                continue
            uri = file.get("data_uri", "")
            if not isinstance(uri, str) or len(uri) > MAX_FILE * 4 // 3 + 128:
                raise SafetyError("report: image-size-limit")
            match = re.fullmatch(r"data:(image/(?:png|jpeg|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)", uri)
            if not match:
                raise SafetyError("report: invalid-image-uri")
            try:
                raw = base64.b64decode(match.group(2), validate=True)
            except ValueError:
                raise SafetyError("report: invalid-image-encoding") from None
            if len(raw) > MAX_FILE:
                raise SafetyError("report: image-size-limit")
            suffix = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg"}[match.group(1)]
            safety.scan_file(raw, "attachment" + suffix, allow_binary=True)
            _image_mime(raw, suffix, "attachment")
    return render_template("eval-viewer/viewer.html", {"skill_name": skill_name, "runs": runs, "previous": previous or {}, "benchmark": benchmark, "feedback": feedback or {"reviews": []}, "session": session or {"mode": "static"}})


class _ReviewHTTPServer(ThreadingHTTPServer):
    # Windows SO_REUSEADDR can admit a second listener on the same endpoint.
    # The feedback token belongs to one server, so require exclusive binding.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def make_review_server(workspace: Path, runs: list[dict], skill_name: str, previous: dict | None = None, benchmark: dict | None = None, *, port: int = 0) -> ThreadingHTTPServer:
    root = safe_root(workspace)
    token = secrets.token_urlsafe(32)
    run_ids = {run["id"] for run in runs}
    lock = threading.Lock()
    feedback = read_feedback(root)

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def log_message(self, *_args):
            pass

        def send_payload(self, status: int, data: bytes, content_type: str = "application/json; charset=utf-8"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(data)

        def valid_host(self) -> bool:
            return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

        def do_GET(self):
            if not self.valid_host():
                self.send_payload(403, b'{"error":"host"}')
                return
            if self.path != "/":
                self.send_payload(404, b'{"error":"not-found"}')
                return
            with lock:
                page = generate_review_html(runs, skill_name, previous, benchmark, feedback=feedback, session={"mode": "server", "token": token})
            self.send_payload(200, page.encode(), "text/html; charset=utf-8")

        def do_POST(self):
            nonlocal feedback
            origin = f"http://127.0.0.1:{self.server.server_port}"
            if self.path != "/feedback":
                self.send_payload(404, b'{"error":"not-found"}')
                return
            supplied = self.headers.get("X-MobileWork-Token", "")
            if not self.valid_host() or self.headers.get("Origin") != origin or not re.fullmatch(r"[A-Za-z0-9_-]{43}", supplied) or not hmac.compare_digest(supplied, token):
                self.send_payload(403, b'{"error":"origin-or-token"}')
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if self.headers.get("Transfer-Encoding") or length < 1 or length > MAX_FEEDBACK:
                self.send_payload(413, b'{"error":"body-size"}')
                return
            if self.headers.get("Content-Type", "").split(";", 1)[0].strip() != "application/json":
                self.send_payload(415, b'{"error":"content-type"}')
                return
            self.connection.settimeout(5)
            try:
                raw = self.rfile.read(length)
                if len(raw) != length:
                    raise ValueError()
                text = raw.decode("utf-8")
                scan_text(text, label="feedback")
                value = json.loads(text)
                if not isinstance(value, dict) or set(value) - {"status", "reviews"} or not isinstance(value.get("status"), str) or value["status"] not in {"in_progress", "complete"} or not isinstance(value.get("reviews"), list):
                    raise ValueError()
                ids = set()
                for review in value["reviews"]:
                    if not isinstance(review, dict) or set(review) != {"run_id", "feedback"} or not isinstance(review.get("run_id"), str) or review["run_id"] not in run_ids or review["run_id"] in ids or not isinstance(review["feedback"], str) or len(review["feedback"]) > 16_000:
                        raise ValueError()
                    scan_text(review["feedback"], label="feedback")
                    ids.add(review["run_id"])
                if value["status"] == "complete" and ids != run_ids:
                    raise ValueError()
                with lock:
                    atomic_write(root, "feedback.json", json.dumps(value, ensure_ascii=False, indent=2).encode())
                    feedback = value
            except (ValueError, UnicodeError, SafetyError, TimeoutError, OSError, RecursionError):
                self.send_payload(400, b'{"error":"invalid-feedback"}')
                return
            self.send_payload(200, b'{"saved":true}')

    return _ReviewHTTPServer(("127.0.0.1", port), Handler)
