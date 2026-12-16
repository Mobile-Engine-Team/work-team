"""
magika_shim —— markitdown 的 magika 纯 Python 替身（零依赖，绕开 onnxruntime）。

用途 / 背景
-----------
markitdown 在模块顶层 `import magika`，而 magika 又 `import onnxruntime`。
在 macOS 13.x 上，onnxruntime >= 1.24 的 wheel 是按 macOS 14 构建的，加载时会因
`std::pmr::monotonic_buffer_resource` 符号缺失而 ImportError（退出码 21），
导致 markitdown 完全不可用。

本文件只实现 markitdown 真正用到的那一小部分 magika 接口：
    Magika().identify_stream(file_stream) -> Result(status, prediction.output.{label,is_text,mime_type,extensions})
用「文件头魔数 + ZIP 内容探测 + 文本启发式」替代 onnxruntime 的神经网络推理。

markitdown 对 magika 结果的处理逻辑（见 _markitdown.py:_get_stream_info_guesses）：
  - status == "ok" 且 label != "unknown" 时，用本文件的判断结果；
  - 否则回退到「调用方传入的扩展名/MIME」这条纯 mimetypes 路径。
因此这里对没有把握的格式统一返回 status="unknown"，让 markitdown 安全回退，
绝不比其原有行为更差。

用法（在 import markitdown 之前导入本模块即可，1 行搞定）
------------------------------------------------------
    import magika_shim          # noqa: F401  —— 会把自身注册为 sys.modules["magika"]
    from markitdown import MarkItDown

    md = MarkItDown()
    print(md.convert("demo.docx").text_content)

只要本文件在 sys.path 上（与转换脚本同目录，或通过 PYTHONPATH 指定），
即可完全避开 onnxruntime，无需安装/卸载任何依赖包。
"""

from __future__ import annotations

import io
import importlib.machinery
import json
import re
import sys
import types
import zipfile

__all__ = ["Magika", "MagikaResult", "Prediction", "Output", "identify_bytes"]

_UNKNOWN_LABEL = "unknown"
_UNKNOWN_MIME = "application/octet-stream"

# 文件头魔数 -> (label, mime, [extensions], is_text)
_MAGIC = (
    (b"%PDF", "pdf", "application/pdf", ["pdf"], False),
    (b"\x89PNG\r\n\x1a\n", "png", "image/png", ["png"], False),
    (b"\xff\xd8\xff", "jpeg", "image/jpeg", ["jpg", "jpeg"], False),
    (b"GIF87a", "gif", "image/gif", ["gif"], False),
    (b"GIF89a", "gif", "image/gif", ["gif"], False),
    (b"RIFF", "webp", "image/webp", ["webp"], False),  # RIFF....WEBP 稍后精确判定
    (b"\x1f\x8b", "gzip", "application/gzip", ["gz", "tar"], False),
    (b"BZh", "bzip2", "application/x-bzip2", ["bz2"], False),
    (b"\xfd7zXZ\x00", "xz", "application/x-xz", ["xz"], False),
    (b"7z\xbc\xaf\x27\x1c", "7z", "application/x-7z-compressed", ["7z"], False),
    (b"Rar!\x1a\x07", "rar", "application/vnd.rar", ["rar"], False),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "ole", "application/x-ole-storage",
     ["doc", "xls", "ppt"], False),
)

# OOXML / ODF / EPUB 容器内标志路径 -> (label, mime, [extensions], is_text)
_ZIP_CONTAINERS = (
    ("word/document.xml", "docx",
     "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
     ["docx"], False),
    ("xl/workbook.xml", "xlsx",
     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
     ["xlsx"], False),
    ("ppt/presentation.xml", "pptx",
     "application/vnd.openxmlformats-officedocument.presentationml.presentation",
     ["pptx"], False),
    ("content.xml", "odt", "application/vnd.oasis.opendocument.text", ["odt"], False),
    ("META-INF/manifest.xml", "ods",
     "application/vnd.oasis.opendocument.spreadsheet", ["ods"], False),
    ("EPUB/package.opf", "epub", "application/epub+zip", ["epub"], False),
    ("mimetype", "zip", "application/zip", ["zip"], False),
)

_HTML_RE = re.compile(rb"^\s*(?:<!DOCTYPE\s+html|<!--[\s\S]{0,200}?-->\s*<|<html\b|<head\b|<body\b|<div\b|<p\b|<meta\b)", re.I)
_XML_RE = re.compile(rb"^\s*<\?xml\b|<rss\b|<feed\b", re.I)
_JSON_RE = re.compile(rb"^\s*[\[{](?:\s*[\"}\]{]|\s*\d|\s*true|\s*false|\s*null)")


class Output:
    """对应 magika 的 PredictionOutput（markitdown 只读这 4 个字段）。"""

    __slots__ = ("label", "mime_type", "extensions", "is_text", "score", "group")

    def __init__(self, label: str, mime_type: str, extensions: list[str], is_text: bool,
                 score: float = 1.0, group: str | None = None):
        self.label = label
        self.mime_type = mime_type
        self.extensions = extensions
        self.is_text = is_text
        self.score = score
        self.group = group if group is not None else ("text" if is_text else "binary")

    def __repr__(self) -> str:  # pragma: no cover
        return f"Output(label={self.label!r}, mime_type={self.mime_type!r}, is_text={self.is_text})"


class Prediction:
    __slots__ = ("output",)
    __dict_keys_dummy = None  # 阻止 __slots__ 外的属性赋值

    def __init__(self, output: Output):
        self.output = output

    def __repr__(self) -> str:  # pragma: no cover
        return f"Prediction(output={self.output!r})"


class MagikaResult:
    """对应 magika 的 MagikaResult：status in {"ok","unknown"}。"""

    __slots__ = ("status", "prediction", "error", "dl")

    def __init__(self, status: str, prediction: Prediction, error: str | None = None):
        self.status = status
        self.prediction = prediction
        self.error = error
        self.dl = None

    @property
    def ok(self) -> bool:
        return self.status == "ok"

    def __bool__(self) -> bool:
        return self.ok

    def __repr__(self) -> str:  # pragma: no cover
        return f"MagikaResult(status={self.status!r}, output={self.prediction.output!r})"


def _unknown() -> MagikaResult:
    return MagikaResult(
        "unknown",
        Prediction(Output(_UNKNOWN_LABEL, _UNKNOWN_MIME, [], False, 0.0, "unknown")),
    )


def _ok(label: str, mime: str, extensions: list[str], is_text: bool) -> MagikaResult:
    return MagikaResult("ok", Prediction(Output(label, mime, extensions, is_text)))


def _detect_zip_stream(stream) -> MagikaResult:
    """OOXML/ODF/EPUB 都是 ZIP 容器：只读中央目录，不把整个文件读进内存。"""
    try:
        with zipfile.ZipFile(stream) as zf:
            names = set(zf.namelist())
            if "mimetype" in names:
                try:
                    if zf.read("mimetype").strip() == b"application/epub+zip":
                        return _ok("epub", "application/epub+zip", ["epub"], False)
                except Exception:
                    pass
            for marker, label, mime, exts, is_text in _ZIP_CONTAINERS:
                if marker in names:
                    return _ok(label, mime, exts, is_text)
    except Exception:
        pass
    return _ok("zip", "application/zip", ["zip"], False)


def _detect_zip_bytes(data: bytes) -> MagikaResult:
    return _detect_zip_stream(io.BytesIO(data))


def _detect_text(head: bytes) -> MagikaResult:
    """文本类只用启发式判断：HTML > XML > JSON > CSV > 普通文本。"""
    if not head:
        return _ok("empty", "inode/x-empty", ["txt"], True)

    sample = head
    text: str | None = None
    for enc in ("utf-8", "utf-16", "gb18030"):
        try:
            text = sample.decode(enc)
            break
        except (UnicodeDecodeError, LookupError):
            continue

    if text is None:
        # 允许末尾半个多字节字符被截断
        try:
            text = sample.decode("utf-8", errors="strict") if sample.endswith(b"\n") else None
        except UnicodeDecodeError:
            text = None
        if text is None:
            stripped = sample.decode("utf-8", errors="ignore")
            raw = sample.decode("utf-8", errors="replace")
            printable = sum(1 for ch in raw if ch.isprintable() or ch in "\r\n\t")
            if not raw or printable / len(raw) < 0.85:
                return _unknown()
            text = stripped

    # NUL 字节通常意味着二进制
    if "\x00" in text:
        return _unknown()

    if _HTML_RE.search(sample):
        return _ok("html", "text/html", ["html", "htm"], True)
    if _XML_RE.search(sample):
        return _ok("xml", "text/xml", ["xml"], True)
    if _JSON_RE.search(sample):
        try:
            json.loads(text)
            return _ok("json", "application/json", ["json"], True)
        except Exception:
            pass

    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) >= 2:
        comma_lines = sum(1 for ln in lines if "," in ln or "\t" in ln)
        if comma_lines / len(lines) >= 0.8:
            delim = "," if sum(1 for ln in lines if "," in ln) >= sum(1 for ln in lines if "\t" in ln) else "\t"
            return _ok("csv", "text/csv", ["csv"] if delim == "," else ["tsv"], True)

    return _ok("txt", "text/plain", ["txt"], True)


def identify_bytes(data: bytes) -> MagikaResult:
    """核心检测：等价于 magika.identify_bytes 的最小实现。"""
    if not isinstance(data, (bytes, bytearray, memoryview)):
        raise TypeError("identify_bytes expects bytes-like object")
    data = bytes(data)
    head = data[:8192]

    for magic, label, mime, exts, is_text in _MAGIC:
        if head.startswith(magic):
            if label == "webp" and b"WEBP" not in head[:16]:
                continue  # RIFF 但不是 WEBP（可能是 wav/avi）
            if label == "ole":
                return _unknown()  # 老式 doc/xls/ppt 交给 markitdown 按扩展名回退
            return _ok(label, mime, exts, is_text)

    if head.startswith(b"PK\x03\x04") or head.startswith(b"PK\x05\x06"):
        return _detect_zip_bytes(data)

    return _detect_text(head)


class Magika:
    """magika.Magika 的替身，接口与用法一致（构造开销为 0，不需要模型文件）。"""

    def __init__(self, *args, **kwargs):
        # 兼容 magika.Magika(model_dir=..., prediction_mode=...) 之类的调用
        self.model_dir = kwargs.get("model_dir", None)
        self.prediction_mode = kwargs.get("prediction_mode", "high_confidence")
        self.prediction_mode_threshold = kwargs.get("prediction_mode_threshold", 0.5)

    # ---- magika 公开 API 的最小闭环 ----
    def identify_stream(self, stream) -> MagikaResult:
        cur = stream.tell()
        try:
            stream.seek(0)
            head = stream.read(8192)
            # ZIP 容器走流式中央目录探测，避免把大文件整体读进内存
            if head.startswith(b"PK\x03\x04") or head.startswith(b"PK\x05\x06"):
                try:
                    stream.seek(0)
                    return _detect_zip_stream(stream)
                except Exception:
                    stream.seek(0)
                    return _detect_zip_bytes(stream.read())
            return identify_bytes(head)
        finally:
            stream.seek(cur)

    def identify_bytes(self, data: bytes, **kwargs) -> MagikaResult:
        return identify_bytes(data)

    def identify_path(self, path, *args, **kwargs) -> MagikaResult:
        with open(path, "rb") as fh:
            return self.identify_stream(fh)

    def identify_paths(self, paths, *args, **kwargs):
        return [(p, self.identify_path(p)) for p in paths]


# ---------------------------------------------------------------------------
# 自注册：`import magika_shim` 之后，markitdown 的 `import magika` 会拿到本模块
# ---------------------------------------------------------------------------
_self = sys.modules[__name__]
_self.__version__ = "1.0.0"          # 部分代码会读 magika.__version__
# 规范化 __spec__：否则别处调用 importlib.util.find_spec("magika") 会抛
# ValueError: magika.__spec__ is None，而不是正常返回 spec。
_self.__spec__ = importlib.machinery.ModuleSpec("magika", loader=None, origin=__file__)
sys.modules.setdefault("magika", _self)

# magika 的子模块（个别代码会 import magika.magika.Magika），补齐别名避免 ImportError
if "magika.magika" not in sys.modules:
    _sub = types.ModuleType("magika.magika")
    _sub.Magika = Magika
    _sub.MagikaResult = MagikaResult
    _sub.Prediction = Prediction
    _sub.PredictionOutput = Output
    sys.modules["magika.magika"] = _sub
    _self.magika = _sub

if __name__ == "__main__":  # 自测：python3 magika_shim.py
    for probe, expect in ((b"%PDF-1.7\n", "pdf"), (b"<html><body>hi</body></html>", "html"),
                          (b'{"a": 1}', "json"), (b"a,b\n1,2\n3,4\n", "csv"),
                          (b"hello world\n", "txt"), (b"\x00\x01\x02binary", "unknown")):
        got = identify_bytes(probe)
        print(f"{expect:>8} -> {got.status:>7} {got.prediction.output.label}")
