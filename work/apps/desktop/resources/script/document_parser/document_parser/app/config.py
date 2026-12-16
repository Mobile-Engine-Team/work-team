"""读取并校验交付目录根部的 ``parser_config.json``。

配置加载集中在本模块，其他模块只依赖校验后的 ``ParserConfig``。这样配置文件格式
变化时只需要修改一处，也能保证 CLI 和 Python API 使用完全相同的超时值。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from document_parser.common.modeling import (
    DataclassModel,
    require_int_range,
    require_non_empty_string,
    require_type,
)
from document_parser.engine.errors import ConfigurationError
from document_parser.recovery.model import RecoveryConfig


# 根据本模块位置定位项目根目录，不依赖调用者从哪个目录启动 Python。
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = PROJECT_ROOT / "config" / "parser_config.json"


@dataclass(slots=True, frozen=True)
class LoggingConfig(DataclassModel):
    """保留原日志配置结构；日志已统一改为控制台 ``print``。"""

    enabled: bool = False
    directory: str = "logs"
    level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    retention_days: int = 30

    def __post_init__(self) -> None:
        require_type("logging.enabled", self.enabled, bool)
        require_non_empty_string("logging.directory", self.directory)
        if self.level not in {"DEBUG", "INFO", "WARNING", "ERROR"}:
            raise ValueError("logging.level 必须是 DEBUG、INFO、WARNING 或 ERROR")
        require_int_range("logging.retention_days", self.retention_days, minimum=1)


@dataclass(slots=True, frozen=True)
class ParserConfig(DataclassModel):
    """经过校验后可供解析流程直接使用的只读配置。"""

    # 首次解析、诊断、修复及重试共用的秒数，必须为正整数。
    parse_timeout_seconds: int
    logging: LoggingConfig = field(default_factory=LoggingConfig)
    recovery: RecoveryConfig = field(default_factory=RecoveryConfig)

    def __post_init__(self) -> None:
        require_int_range("parse_timeout_seconds", self.parse_timeout_seconds, minimum=1)
        require_type("logging", self.logging, LoggingConfig)
        require_type("recovery", self.recovery, RecoveryConfig)

    @classmethod
    def from_dict(cls, values: dict[str, Any]) -> ParserConfig:
        """严格解析配置对象，拒绝未知字段和隐式类型转换。"""

        allowed = {"parse_timeout_seconds", "logging", "recovery"}
        unknown = set(values) - allowed
        if unknown:
            raise ValueError(f"未知配置字段：{', '.join(sorted(unknown))}")
        if "parse_timeout_seconds" not in values:
            raise ValueError("缺少配置字段：parse_timeout_seconds")

        logging_values = values.get("logging", {})
        recovery_values = values.get("recovery", {})
        require_type("logging", logging_values, dict)
        require_type("recovery", recovery_values, dict)

        logging_allowed = {"enabled", "directory", "level", "retention_days"}
        logging_unknown = set(logging_values) - logging_allowed
        if logging_unknown:
            raise ValueError(f"未知 logging 字段：{', '.join(sorted(logging_unknown))}")
        recovery_allowed = {"enabled", "max_repair_attempts"}
        recovery_unknown = set(recovery_values) - recovery_allowed
        if recovery_unknown:
            raise ValueError(f"未知 recovery 字段：{', '.join(sorted(recovery_unknown))}")

        return cls(
            parse_timeout_seconds=values["parse_timeout_seconds"],
            logging=LoggingConfig(**logging_values),
            recovery=RecoveryConfig(**recovery_values),
        )


def _read_json_object(path: Path, *, label: str) -> dict[str, Any]:
    """读取一个 UTF-8 JSON 对象，并把底层异常转换成统一配置异常。

    ``label`` 用于区分错误信息中的配置来源，避免调用方只看到笼统的 JSON 错误。
    """

    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ConfigurationError(f"无法读取{label}：{path}（{exc}）") from exc
    try:
        value = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ConfigurationError(
            f"{label}不是有效 JSON：{path}（第 {exc.lineno} 行第 {exc.colno} 列）"
        ) from exc
    # ParserConfig 需要键值结构，数组、字符串等合法 JSON 也不能作为配置使用。
    if not isinstance(value, dict):
        raise ConfigurationError(f"{label}顶层必须是 JSON 对象：{path}")
    return value


def load_parser_config() -> ParserConfig:
    """读取并返回配置；配置缺失或字段非法时抛出 ``ConfigurationError``。"""

    values = _read_json_object(DEFAULT_CONFIG_PATH, label="默认配置文件")
    try:
        return ParserConfig.from_dict(values)
    except (TypeError, ValueError) as exc:
        raise ConfigurationError(f"解析配置校验失败：{exc}") from exc
