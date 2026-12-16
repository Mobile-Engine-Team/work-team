"""完成“解析一个文件”的完整流程。

顺序是：读取配置 → 检查路径 → 调用解析器 → 保存 Markdown → 返回结果。
中间如果出错，也尽量不直接让程序崩溃，而是返回一个清楚的错误状态。
"""

from __future__ import annotations

import mimetypes
import logging
import os
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any
from uuid import uuid4

from document_parser.app.config import PROJECT_ROOT, load_parser_config
from document_parser.common.enums import StringEnum
from document_parser.common.logger import get_parser_logger, write_parser_log
from document_parser.common.modeling import DataclassModel, require_int_range, require_type
from document_parser.engine.errors import (
    ConfigurationError,
    DependencyUnavailableError,
    ParserExecutionError,
    ParserTimeoutError,
    UnsupportedFormatError,
)
from document_parser.engine.gateway import DocumentParserGateway
from document_parser.engine.model import ParsedDocument
from document_parser.recovery.model import RecoveryConfig, RecoveryReport, RecoveryTrace


class ExecutionStatus(StringEnum):
    """本次解析的最终结果类型。"""

    # 解析和保存都成功。
    SUCCESS = "success"
    # 以下状态把不同错误分开，调用方能据此决定怎样处理。
    CONFIGURATION_ERROR = "configuration_error"
    INVALID_INPUT = "invalid_input"
    UNSUPPORTED_FORMAT = "unsupported_format"
    DEPENDENCY_ERROR = "dependency_error"
    TIMEOUT = "timeout"
    PARSE_ERROR = "parse_error"
    OUTPUT_ERROR = "output_error"
    INTERNAL_ERROR = "internal_error"


@dataclass(slots=True)
class InputFileInfo(DataclassModel):
    """检查输入文件后整理出的基本信息。"""

    # 统一保存绝对路径，避免程序从不同目录启动时找错文件。
    path: str
    filename: str
    extension: str
    # 根据扩展名猜测文件类型；猜不到就使用通用二进制类型。
    file_type: str
    size_bytes: int

    def __post_init__(self) -> None:
        for name in ("path", "filename", "extension", "file_type"):
            require_type(name, getattr(self, name), str)
        require_int_range("size_bytes", self.size_bytes, minimum=0)


@dataclass(slots=True)
class ParseExecutionResult(DataclassModel):
    """``parse_document()`` 返回的完整结果。

    成功时，``document`` 是解析内容，``output_path`` 是生成的文件路径；失败时这两个
    值通常为空，具体原因放在 ``status`` 和 ``message`` 中。
    """

    status: ExecutionStatus
    message: str
    input_file: InputFileInfo | None = None
    output_path: str | None = None
    parse_duration_ms: int = 0
    total_duration_ms: int = 0
    document: ParsedDocument | None = None
    recovery: RecoveryReport | None = None
    warnings: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        if not isinstance(self.status, ExecutionStatus):
            self.status = ExecutionStatus(self.status)
        require_type("message", self.message, str)
        require_int_range("parse_duration_ms", self.parse_duration_ms, minimum=0)
        require_int_range("total_duration_ms", self.total_duration_ms, minimum=0)
        require_type("warnings", self.warnings, list)
        for index, warning in enumerate(self.warnings):
            require_type(f"warnings[{index}]", warning, str)

    def cli_summary(self) -> dict[str, Any]:
        """生成给命令行打印的简短结果，不把整篇正文打印到终端。"""

        input_file = None
        if self.input_file is not None:
            input_file = {
                "path": self.input_file.path,
                "filename": self.input_file.filename,
                "extension": self.input_file.extension,
            }
        return {
            "status": self.status.value,
            "message": self.message,
            "input_file": input_file,
            "output_path": self.output_path,
            "parse_duration_ms": self.parse_duration_ms,
            "total_duration_ms": self.total_duration_ms,
            "warnings": list(self.warnings),
            "recovery": self.recovery.model_dump(mode="json") if self.recovery is not None else None,
        }


def _elapsed_ms(started: float) -> int:
    """计算从 started 到现在经过了多少毫秒。"""

    return int((time.perf_counter() - started) * 1000)


_LOG_LEVELS = {
    ExecutionStatus.SUCCESS: logging.INFO,
    ExecutionStatus.INVALID_INPUT: logging.WARNING,
    ExecutionStatus.UNSUPPORTED_FORMAT: logging.WARNING,
    ExecutionStatus.DEPENDENCY_ERROR: logging.WARNING,
    ExecutionStatus.TIMEOUT: logging.WARNING,
    ExecutionStatus.CONFIGURATION_ERROR: logging.ERROR,
    ExecutionStatus.PARSE_ERROR: logging.ERROR,
    ExecutionStatus.OUTPUT_ERROR: logging.ERROR,
    ExecutionStatus.INTERNAL_ERROR: logging.ERROR,
}

_SAFE_LOG_MESSAGES = {
    ExecutionStatus.SUCCESS: "解析成功",
    ExecutionStatus.CONFIGURATION_ERROR: "解析配置不可用",
    ExecutionStatus.INVALID_INPUT: "输入或输出参数无效",
    ExecutionStatus.UNSUPPORTED_FORMAT: "不支持的文件格式",
    ExecutionStatus.DEPENDENCY_ERROR: "解析依赖不可用",
    ExecutionStatus.TIMEOUT: "解析超时",
    ExecutionStatus.PARSE_ERROR: "解析器执行失败",
    ExecutionStatus.OUTPUT_ERROR: "解析结果写入失败",
    ExecutionStatus.INTERNAL_ERROR: "内部错误",
}


def _safe_filename(value: object) -> str | None:
    """只提取文件名用于日志，不记录调用者的完整目录。"""

    if not isinstance(value, (str, Path)):
        return None
    try:
        return Path(value).name or None
    except (OSError, ValueError):
        return None


def _input_info(path: Path) -> InputFileInfo:
    """确认输入路径确实是文件，并收集文件名、类型和大小。"""

    # 把用户写的路径转换成明确的绝对路径。
    resolved = path.expanduser().resolve()
    if not resolved.exists():
        raise ValueError(f"输入文件不存在：{resolved}")
    if not resolved.is_file():
        raise ValueError(f"输入路径不是文件：{resolved}")
    file_type = mimetypes.guess_type(resolved.name)[0] or "application/octet-stream"
    return InputFileInfo(
        path=str(resolved),
        filename=resolved.name,
        extension=resolved.suffix.lower() or ".bin",
        file_type=file_type,
        size_bytes=resolved.stat().st_size,
    )


def _output_name(source_filename: str, override: str | None) -> str:
    """决定输出文件名，并阻止文件被写到指定输出目录之外。

    没有自定义名称时，例如 ``report.pdf`` 会生成 ``report.md``。
    """

    if override is None:
        return f"{Path(source_filename).stem}.md"
    normalized = override.strip()
    posix = PurePosixPath(normalized)
    windows = PureWindowsPath(normalized)
    if (
        not normalized
        or normalized in {".", ".."}
        or ".." in normalized
        or "/" in normalized
        or "\\" in normalized
        or posix.is_absolute()
        or windows.is_absolute()
        or bool(windows.drive)
        or Path(normalized).suffix.lower() != ".md"
    ):
        raise ValueError("output_filename 必须是安全的单一 .md 文件名")
    return normalized


def _write_markdown(output_path: Path, markdown: str) -> None:
    """安全地保存 Markdown，避免意外留下只写了一半的文件。

    程序先写一个临时文件，确认写完后再一次性替换正式文件。
    """

    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="",
            dir=output_path.parent,
            prefix=f".{output_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as stream:
            temporary_path = Path(stream.name)
            stream.write(markdown)
            stream.flush()
            os.fsync(stream.fileno())
        # 临时文件写完整后，再把它替换成正式文件。
        os.replace(temporary_path, output_path)
    finally:
        # 如果上面失败了，删除可能残留的临时文件。
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def parse_document(
    input_path: str | Path,
    output_dir: str | Path,
    *,
    output_filename: str | None = None,
    recovery_enabled: bool | None = None,
) -> ParseExecutionResult:
    """解析一个本地文件，把 Markdown 写入目标目录，并返回执行结果。

    Args:
        input_path: 待解析本地文件路径。
        output_dir: Markdown 输出目录；不存在时在解析成功后自动创建。
        output_filename: 可选输出名；为空时使用源文件主名称加 ``.md``。
        recovery_enabled: 本次调用是否启用恢复；``None`` 时沿用配置文件。

    Returns:
        ``ParseExecutionResult``，可通过 ``status`` 判断成功还是失败。
    """

    # 从函数刚开始计时，包含读配置、读文件、解析和保存的全部时间。
    total_started = time.perf_counter()
    execution_id = uuid4().hex
    info: InputFileInfo | None = None
    parse_duration_ms = 0
    logger: logging.Logger | None = None
    recovery_report: RecoveryReport | None = None

    def capture_recovery(report: RecoveryTrace) -> None:
        """接口只保存五项摘要，详细过程继续用于日志；两者不依赖日志开关。"""
        nonlocal recovery_report
        recovery_report = report.to_report()
        if logger is None:
            return
        common = {
            "execution_id": execution_id,
            "document_filename": info.filename if info is not None else None,
        }
        write_parser_log(
            logger, logging.WARNING, "recovery_started", report.initial_error.message,
            category=report.initial_error.category.value, **common,
        )
        for action in report.actions:
            write_parser_log(
                logger, logging.INFO if action.status == "applied" else logging.WARNING,
                "recovery_action", action.message,
                strategy=action.strategy, action_status=action.status,
                modified_count=action.modified_count,
                removed_images=action.removed_images,
                references=[
                    {"part": ref.part, "relationship_id": ref.relationship_id,
                     "removed_images": ref.removed_images}
                    for ref in action.references
                ],
                recovery_duration_ms=action.duration_ms, **common,
            )
        write_parser_log(
            logger, logging.INFO if report.recovered else logging.WARNING,
            "recovery_completed", "恢复解析成功" if report.recovered else "恢复未成功",
            recovered=report.recovered, repair_attempts=report.repair_attempts,
            category=report.final_error.category.value if report.final_error else None,
            stop_reason=report.stop_reason, **common,
        )

    def result(status: ExecutionStatus, message: str, **updates: Any) -> ParseExecutionResult:
        """用统一格式组装返回结果，避免每个错误分支重复写相同代码。"""

        result_warnings = list(updates.pop("warnings", []))
        if recovery_report is not None:
            result_warnings.append(f"文档恢复：{recovery_report.message}")

        execution_result = ParseExecutionResult(
            status=status,
            message=message,
            input_file=info,
            parse_duration_ms=parse_duration_ms,
            total_duration_ms=_elapsed_ms(total_started),
            recovery=recovery_report,
            warnings=result_warnings,
            **updates,
        )
        if logger is not None:
            write_parser_log(
                logger,
                _LOG_LEVELS[status],
                "parse_completed",
                _SAFE_LOG_MESSAGES[status],
                execution_id=execution_id,
                document_filename=(
                    info.filename if info is not None else _safe_filename(input_path)
                ),
                extension=info.extension if info is not None else None,
                size_bytes=info.size_bytes if info is not None else None,
                status=status.value,
                output_filename=_safe_filename(execution_result.output_path),
                parse_duration_ms=execution_result.parse_duration_ms,
                total_duration_ms=execution_result.total_duration_ms,
            )
        return execution_result

    # 第 1 步：读取 parser_config.json，并检查 parse_timeout_seconds 是否为正整数。
    # 例如：文件不存在、JSON 少了括号、字段名写错，都会在这里返回配置错误。
    try:
        config = load_parser_config()
    except ConfigurationError as exc:
        # ConfigurationError 由 app/config.py 主动抛出，表示配置不能使用。
        return result(ExecutionStatus.CONFIGURATION_ERROR, str(exc))

    # 外部调用参数只覆盖本次执行，不修改冻结的全局配置对象或配置文件。
    if recovery_enabled is not None and not isinstance(recovery_enabled, bool):
        return result(
            ExecutionStatus.INVALID_INPUT,
            "recovery_enabled 必须是 bool 或 None",
        )
    effective_recovery = (
        config.recovery
        if recovery_enabled is None
        else RecoveryConfig(
            enabled=recovery_enabled,
            max_repair_attempts=config.recovery.max_repair_attempts,
        )
    )

    # 配置可用后再启动日志；日志自身失败只提示，不会改变本次解析状态。
    logger = get_parser_logger(config.logging, project_root=PROJECT_ROOT)
    write_parser_log(
        logger,
        logging.INFO,
        "parse_started",
        execution_id=execution_id,
        document_filename=_safe_filename(input_path),
    )

    # 第 2 步：把 input_path 转成绝对路径，确认它存在并且是文件，然后取得文件名、
    # 扩展名、文件类型和文件大小。这里只检查文件，还没有解析文件内容。
    try:
        source = Path(input_path)
        info = _input_info(source)
    except (OSError, TypeError, ValueError) as exc:
        # OSError：读取路径信息时发生系统错误，例如没有访问权限。
        # TypeError：input_path 的类型不能转换为路径。
        # ValueError：文件不存在，或者传入的是文件夹而不是文件。
        return result(ExecutionStatus.INVALID_INPUT, str(exc))

    # 第 3 步：计算最终输出位置。例如输入 report.pdf、输出目录 outputs，最终路径就是
    # outputs/report.md。这里只计算和检查路径，尚未创建目录，也没有写文件。
    try:
        output_directory = Path(output_dir).expanduser().resolve()
        resolved_output_filename = _output_name(info.filename, output_filename)
    except (OSError, TypeError, ValueError) as exc:
        # OSError：系统无法解析输出路径。
        # TypeError：output_dir 或 output_filename 的类型不正确。
        # ValueError：自定义文件名不安全，例如不是 .md、包含 ..、/ 或反斜杠。
        return result(ExecutionStatus.INVALID_INPUT, f"输出参数无效：{exc}")

    # 第 4 步：开始真正解析。Gateway 会读取文件内容、检查扩展名，然后调用 MarkItDown
    # 子进程转换文件，最后把 Markdown、段落、耗时等内容整理成 ParsedDocument。
    gateway = DocumentParserGateway(recovery_config=effective_recovery)
    parse_started = time.perf_counter()
    try:
        document = gateway.parse_file(
            Path(info.path),
            filename=info.filename,
            file_type=info.file_type,
            timeout_seconds=config.parse_timeout_seconds,
            on_recovery=capture_recovery,
        )
        parse_duration_ms = _elapsed_ms(parse_started)
    except UnsupportedFormatError as exc:
        # 文件扩展名不在支持列表中，例如旧版 .doc、.ppt 或未知格式。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.UNSUPPORTED_FORMAT, str(exc))
    except DependencyUnavailableError as exc:
        # 没安装 MarkItDown，或者某种文件格式所需的依赖缺失。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.DEPENDENCY_ERROR, str(exc))
    except ParserTimeoutError as exc:
        # MarkItDown 子进程运行时间超过配置中的 parse_timeout_seconds。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.TIMEOUT, str(exc))
    except ParserExecutionError as exc:
        # 子进程已经运行，但转换失败、异常退出，或者没有生成 output.md。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.PARSE_ERROR, str(exc))
    except (OSError, ValueError) as exc:
        # OSError 常见于此时读取源文件失败；ValueError 表示解析请求中的值不合法。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.INVALID_INPUT, str(exc))
    except Exception as exc:
        # 最后的保险：捕获上面没有预料到的第三方或程序错误，保证仍返回统一结构。
        # 它必须放在最后，因为 Exception 范围很大，放前面会“抢走”所有具体异常。
        parse_duration_ms = _elapsed_ms(parse_started)
        return result(ExecutionStatus.INTERNAL_ERROR, f"内部错误：{exc}")
    finally:
        # finally 不管成功、失败还是提前 return 都一定执行，用来释放解析器资源。
        # 当前 close() 没有实际动作，这是给以后可能使用的进程池或连接预留的接口。
        gateway.close()

    # 第 5 步：只有第 4 步成功后才创建输出目录，并把 Markdown 写入 .md 文件。
    # 写入时先生成临时文件，写完后再替换正式文件，避免留下只写了一半的结果。
    output_path = output_directory / resolved_output_filename
    try:
        _write_markdown(output_path, document.markdown)
    except (OSError, ValueError) as exc:
        # 常见原因：没有写入权限、磁盘空间不足、目录或文件名不被系统接受。
        return result(ExecutionStatus.OUTPUT_ERROR, f"写入解析结果失败：{exc}")

    # 前面五步都完成，返回成功状态、输出路径以及完整解析结果。
    return result(
        ExecutionStatus.SUCCESS,
        "解析成功",
        output_path=str(output_path),
        document=document,
        warnings=document.warnings,
    )
