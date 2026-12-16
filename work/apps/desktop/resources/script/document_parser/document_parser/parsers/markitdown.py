"""使用 Microsoft MarkItDown 把文档转换成 Markdown。

转换会放在单独的 Python 子进程中运行。这样某个文件超时或转换失败时，不会把调用
本工具的主程序一起卡住。本模块不支持旧版 ``.doc`` 和 ``.ppt``。
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
from importlib.metadata import PackageNotFoundError, version
from importlib.util import find_spec
from pathlib import Path

from document_parser.engine.errors import (
    DependencyUnavailableError,
    ParserExecutionError,
    ParserTimeoutError,
)
from document_parser.engine.model import (
    DocumentSignals,
    ParseConfidence,
    ParsedDocument,
    ParseRequest,
    ParserCapability,
    ParserProvenance,
)
from document_parser.parsers.blocks import blocks_from_markdown


# 子进程启动时先执行这段引导代码：在 import markitdown 之前检查两个纯 Python 替身。
# 背景：markitdown 的依赖链上有两个「在模块顶层 import 原生扩展」的点，只要原生扩展在
# 目标机器上不可用，整个解析能力就会一起失效：
#   1) markitdown → magika → onnxruntime：原生动态库与系统 libc++ ABI 不兼容时，
#      可能因 std::pmr 等符号缺失而 ImportError；
#   2) markitdown → pdfminer.six → cryptography：Rust 扩展 _rust.abi3.so 约 12 MB，
#      且只有它需要 cffi；pdfminer 在模块顶层 import，连未加密的 PDF 也会触发。
# 两个替身都只实现调用方真正用到的接口，都不加载原生扩展。
# 路径由父进程替换为 parsers/ 下的绝对路径；替身文件缺失时：
#   * magika 退化为内联最小桩，各格式仍能按扩展名完成转换；
#   * cryptography 不做内联兜底（AES 不适合内联），PDF 会按「缺少依赖」明确报错。
# 两个替身分别由 DOCUMENT_PARSER_MAGIKA_SHIM 和 DOCUMENT_PARSER_CRYPTO_SHIM 控制：
# auto（默认，仅当真模块不可用时接管）/ always / never。
_SHIM_BOOTSTRAP = '''
# ---- 纯 Python 替身引导 ----
import os as _os, sys as _sys

_compat_warnings = []


def _install_shim(_name, _path):
    """按绝对路径加载替身模块；替身内部自行决定是否接管 sys.modules。"""
    try:
        if _path and _os.path.isfile(_path):
            import importlib.util as _ilu
            _spec = _ilu.spec_from_file_location(_name, _path)
            _mod = _ilu.module_from_spec(_spec)
            _sys.modules[_name] = _mod
            _spec.loader.exec_module(_mod)
            return _mod
    except Exception:
        pass
    return None


_magika_mode = (_os.environ.get("DOCUMENT_PARSER_MAGIKA_SHIM") or "auto").strip().lower()
if _magika_mode not in {"auto", "always", "never"}:
    _magika_mode = "auto"
if _magika_mode == "auto":
    try:
        import magika as _real_magika
    except BaseException:
        for _key in [k for k in list(_sys.modules) if k == "magika" or k.startswith("magika.")]:
            del _sys.modules[_key]
        _install_shim("magika_compat", __MAGIKA_SHIM_PATH__)
        _compat_warnings.append("Magika/ONNX Runtime 不可用，已使用纯 Python 文件类型兼容层")
elif _magika_mode == "always":
    for _key in [k for k in list(_sys.modules) if k == "magika" or k.startswith("magika.")]:
        del _sys.modules[_key]
    _install_shim("magika_compat", __MAGIKA_SHIM_PATH__)
    _compat_warnings.append("已按配置强制使用 Magika 纯 Python 兼容层")
_install_shim("cryptography_compat", __CRYPTOGRAPHY_SHIM_PATH__)
_crypto_module = _sys.modules.get("cryptography")
if extension.lower() == ".pdf" and str(getattr(_crypto_module, "__version__", "")).endswith("purepython-shim"):
    _compat_warnings.append("cryptography 原生扩展不可用，已使用 pdfminer 专用的纯 Python AES 兼容层")
if _magika_mode != "never" and "magika" not in _sys.modules:
    # 兜底：替身文件不可用时注册最小桩，让 markitdown 仍按扩展名完成转换
    import types as _types

    class _Output:
        label = "unknown"
        is_text = False
        mime_type = "application/octet-stream"
        extensions = []

    class _Prediction:
        output = _Output()

    class _Result:
        status = "unknown"
        prediction = _Prediction()

    class _Magika:
        def __init__(self, *args, **kwargs):
            pass

        def identify_stream(self, stream):
            return _Result()

        def identify_bytes(self, data, **kwargs):
            return _Result()

        def identify_path(self, path, *args, **kwargs):
            return _Result()

        def identify_paths(self, paths, *args, **kwargs):
            return [(path, _Result()) for path in paths]

    _stub = _types.ModuleType("magika")
    _stub.Magika = _Magika
    _stub.__version__ = "0.0.0-stub"
    _sys.modules["magika"] = _stub
    _compat_warnings.append("Magika 兼容文件加载失败，已使用最小扩展名检测")
# ---- 引导结束 ----
'''


def _shim_path(filename: str) -> str:
    """替身模块的绝对路径；随 parsers 包一起分发，不依赖 cwd / PYTHONPATH。"""
    return str(Path(__file__).resolve().parent / filename)


class MarkItDownParser:
    """调用 MarkItDown，并把返回内容整理成本项目统一的数据格式。"""

    # 解析器的固定名称，会记录在解析结果中。
    PARSER_ID = "microsoft.markitdown"
    # MarkItDown 可以直接处理的扩展名，不包含旧版 .doc 和 .ppt。
    NATIVE_FORMATS = {
        ".pdf",
        ".docx",
        ".pptx",
        ".xlsx",
        ".xls",
        ".html",
        ".htm",
        ".md",
        ".txt",
        ".csv",
        ".json",
        ".xml",
        ".zip",
        ".epub",
    }

    @property
    def capability(self) -> ParserCapability:
        """返回支持格式，并检查电脑上是否安装了 markitdown。"""

        # 这里只检查安装状态，暂时不真正加载 markitdown，启动会更快。
        dependency_available = find_spec("markitdown") is not None
        return ParserCapability(
            parser_id=self.PARSER_ID,
            provider="microsoft",
            display_name="Microsoft MarkItDown 解析器",
            formats=self.NATIVE_FORMATS,
            model_versions=["markitdown"],
            default_model_version="markitdown",
            requires_network=False,
            requires_gpu=False,
            available=dependency_available,
            unavailable_reason=(
                None
                if dependency_available
                else "未安装 markitdown[all]，请安装 requirements.txt"
            ),
        )

    def parse(
        self,
        request: ParseRequest,
        signals: DocumentSignals,
        *,
        timeout_seconds: int,
    ) -> ParsedDocument:
        """转换 Markdown，再整理段落、来源、版本和耗时等结果信息。"""

        capability = self.capability
        if not capability.available:
            raise DependencyUnavailableError(capability.unavailable_reason)
        # 这里单独统计 MarkItDown 转换花了多长时间。
        started = time.perf_counter()
        markdown, backend, warnings = _convert_with_markitdown(
            request.content,
            signals.extension,
            timeout_seconds=timeout_seconds,
        )
        duration_ms = int((time.perf_counter() - started) * 1000)
        # 把整篇 Markdown 拆成一段一段的结构化内容。
        blocks = blocks_from_markdown(markdown)
        return ParsedDocument(
            filename=request.filename,
            file_type=request.file_type,
            markdown=markdown,
            blocks=blocks,
            # 当前 MarkItDown 只给出文本，没有额外导出的图片文件。
            assets=[],
            warnings=warnings,
            # 有解析内容时暂记 0.9，没有内容时记 0；这不是内容质量评分。
            confidence=ParseConfidence(overall=0.9 if blocks else 0.0),
            provenance=ParserProvenance(
                parser_id=self.PARSER_ID,
                model=backend,
                version=_dependency_version(backend),
                parameters={
                    "plugins_enabled": False,
                    "conversion_backend": backend,
                    "source_extension": signals.extension,
                    "timeout_seconds": timeout_seconds,
                },
                markitdown_duration_ms=duration_ms,
                parse_duration_ms=duration_ms,
            ),
        )


def _convert_with_markitdown(
    content: bytes, extension: str, *, timeout_seconds: int
) -> tuple[str, str, list[str]]:
    """在临时目录中启动一个新 Python 进程，完成实际转换。

    新进程从临时输入文件读取内容，把结果写入 ``output.md``。退出码 20 表示缺依赖，
    21 表示转换失败。函数结束后，临时文件会自动删除。
    """
    # 下面这段字符串会交给新的 Python 进程执行；文件路径通过参数传入。
    script = r"""
import sys
import traceback
from pathlib import Path

source, output, backend, warning_file, extension = sys.argv[1:6]
__SHIM_BOOTSTRAP__


def write_warnings():
    Path(warning_file).write_text("\n".join(_compat_warnings), encoding="utf-8")


def try_pdfminer_fallback(exc):
    # pdfplumber/Pillow/PDFium 不可用时保留基础 PDF 文本提取。
    if extension.lower() != ".pdf":
        return False
    try:
        from pdfminer.high_level import extract_text
        extracted = extract_text(source)
        Path(output).write_text(extracted, encoding="utf-8")
        Path(backend).write_text("pdfminer.six", encoding="utf-8")
        missing = getattr(exc, "name", None)
        if missing:
            reason = f"缺少或无法加载 {missing}"
        elif type(exc).__name__ == "MissingDependencyException":
            reason = "PDF 可选依赖不可用"
        else:
            reason = f"MarkItDown PDF 链路报错（{type(exc).__name__}）"
        _compat_warnings.append(
            f"{reason}，已回退到 pdfminer.six 基础文本提取；复杂排版、表格或图片可能丢失"
        )
        if not extracted.strip():
            _compat_warnings.append("pdfminer.six 未提取到文本；该 PDF 可能是扫描件，需要 OCR 才能识别")
        write_warnings()
        return True
    except Exception:
        return False

try:
    from markitdown import MarkItDown
    with Path(source).open("rb") as stream:
        result = MarkItDown(enable_plugins=False).convert_stream(
            stream,
            file_extension=extension,
        )
    Path(output).write_text(result.text_content, encoding="utf-8")
    Path(backend).write_text("markitdown", encoding="utf-8")
    write_warnings()
except ModuleNotFoundError as exc:
    if try_pdfminer_fallback(exc):
        raise SystemExit(0)
    # 使用固定前缀和退出码，让父进程不依赖第三方异常模块路径也能识别依赖问题。
    print(f"DOCUMENT_PARSER_DEPENDENCY_ERROR:{exc}", file=sys.stderr)
    raise SystemExit(20)
except ImportError as exc:
    if try_pdfminer_fallback(exc):
        raise SystemExit(0)
    # 例：onnxruntime 动态库加载失败；属运行环境依赖问题，按缺依赖上报便于定位。
    print(f"DOCUMENT_PARSER_DEPENDENCY_ERROR:{exc}", file=sys.stderr)
    raise SystemExit(20)
except Exception as exc:
    if try_pdfminer_fallback(exc):
        raise SystemExit(0)
    if type(exc).__name__ == "MissingDependencyException":
        print(f"DOCUMENT_PARSER_DEPENDENCY_ERROR:{exc}", file=sys.stderr)
        raise SystemExit(20)
    traceback.print_exc(file=sys.stderr)
    raise SystemExit(21)
"""
    script = script.replace("__SHIM_BOOTSTRAP__", _SHIM_BOOTSTRAP)
    # 先替换 cryptography（长名在前），再替换 magika，避免前缀误伤
    script = script.replace(
        "__CRYPTOGRAPHY_SHIM_PATH__", repr(_shim_path("cryptography_compat.py"))
    )
    script = script.replace("__MAGIKA_SHIM_PATH__", repr(_shim_path("magika_compat.py")))

    # 每次解析都使用自己的临时目录，多个任务同时运行也不会互相覆盖文件。
    with tempfile.TemporaryDirectory(prefix="markitdown-run-") as temporary:
        directory = Path(temporary)
        source = directory / f"source{extension}"
        output = directory / "output.md"
        backend = directory / "backend.txt"
        warning_file = directory / "warnings.txt"
        error_log = directory / "error.log"
        source.write_bytes(content)
        # Windows 下不弹出额外的黑色命令行窗口。
        creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        try:
            with error_log.open("w", encoding="utf-8") as errors:
                completed = subprocess.run(
                    [
                        sys.executable, "-c", script,
                        str(source), str(output), str(backend), str(warning_file), extension,
                    ],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=errors,
                    timeout=timeout_seconds,
                    creationflags=creation_flags,
                    check=False,
                )
        except subprocess.TimeoutExpired as exc:
            raise ParserTimeoutError(
                f"MarkItDown 解析超过 {timeout_seconds} 秒"
            ) from exc

        # 根据子进程的退出码，把错误整理成上层能够识别的异常。
        message = error_log.read_text(encoding="utf-8").strip()
        if completed.returncode == 20:
            detail = message.removeprefix("DOCUMENT_PARSER_DEPENDENCY_ERROR:")
            raise DependencyUnavailableError(f"MarkItDown 依赖缺失：{detail}")
        if completed.returncode != 0 or not output.is_file():
            raise ParserExecutionError(
                f"MarkItDown 转换失败（退出码 {completed.returncode}）：{message}"
            )
        backend_name = backend.read_text(encoding="utf-8").strip() if backend.is_file() else "markitdown"
        warnings = warning_file.read_text(encoding="utf-8").splitlines() if warning_file.is_file() else []
        return output.read_text(encoding="utf-8"), backend_name, warnings


def _dependency_version(package: str) -> str:
    """读取实际转换后端的安装版本，并记录到解析结果中。"""

    try:
        return version(package)
    except PackageNotFoundError:
        return "unknown"
