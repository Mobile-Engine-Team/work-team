"""文档解析控制台日志；保留统一入口，便于以后切换其他输出方式。"""

from __future__ import annotations

import logging
import os
import sys
import threading
from pathlib import Path
from typing import Any


LOGGER_NAME = "document_parser.runtime"
_logger: logging.Logger | None = None
_logger_key: tuple[Any, ...] | None = None
_lock = threading.RLock()
_warned_pids: set[int] = set()


def _warn_once(message: str) -> None:
    """同一进程只向 stderr 提示一次日志故障。"""

    process_id = os.getpid()
    with _lock:
        if process_id in _warned_pids:
            return
        _warned_pids.add(process_id)
    print(f"[document_parser] 日志不可用，解析将继续：{message}", file=sys.stderr)


def _close_handlers(logger: logging.Logger) -> None:
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass


def _null_logger(process_id: int) -> logging.Logger:
    logger = logging.getLogger(f"{LOGGER_NAME}.disabled.{process_id}")
    _close_handlers(logger)
    logger.addHandler(logging.NullHandler())
    logger.propagate = False
    logger.disabled = False
    return logger


def get_parser_logger(config: Any, *, project_root: Path) -> logging.Logger:
    """返回占位 logger；实际消息统一由 ``write_parser_log`` 输出到控制台。"""

    global _logger, _logger_key

    process_id = os.getpid()
    directory = Path(config.directory).expanduser()
    if not directory.is_absolute():
        directory = project_root / directory
    directory = directory.resolve()
    key = (
        process_id,
        config.enabled,
        str(directory),
        config.level,
        config.retention_days,
    )
    with _lock:
        if _logger is not None and _logger_key == key:
            return _logger
        if _logger is not None:
            _close_handlers(_logger)

        _logger = _null_logger(process_id)
        _logger_key = key
        return _logger


def write_parser_log(
    logger: logging.Logger,
    level: int,
    event: str,
    message: str = "",
    **fields: Any,
) -> None:
    """打印一条安全摘要；保留原参数协议供现有调用方继续使用。"""

    try:
        print(message)
    except Exception as exc:
        _warn_once(str(exc))


def close_parser_logger() -> None:
    """清理当前进程的占位 logger；保留原 API 便于现有调用方兼容。"""

    global _logger, _logger_key

    with _lock:
        if _logger is not None:
            _close_handlers(_logger)
        _logger = None
        _logger_key = None
