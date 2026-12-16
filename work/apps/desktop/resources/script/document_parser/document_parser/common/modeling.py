"""标准库 dataclass 的共享校验、复制和 JSON 序列化工具。"""

from __future__ import annotations

import base64
from dataclasses import fields, is_dataclass, replace
from datetime import datetime
from enum import Enum
from typing import Any
from uuid import UUID


class DataValidationError(ValueError):
    """输入数据不符合公开模型约定。"""


def require_type(name: str, value: Any, expected: type | tuple[type, ...]) -> None:
    """执行严格类型检查；bool 不作为 int 接受。"""

    if expected is int and isinstance(value, bool):
        raise DataValidationError(f"{name} 必须是 int")
    if not isinstance(value, expected):
        if isinstance(expected, tuple):
            label = " 或 ".join(item.__name__ for item in expected)
        else:
            label = expected.__name__
        raise DataValidationError(f"{name} 必须是 {label}")


def require_non_empty_string(name: str, value: Any) -> None:
    require_type(name, value, str)
    if not value:
        raise DataValidationError(f"{name} 不能为空")


def require_int_range(
    name: str,
    value: Any,
    *,
    minimum: int | None = None,
    maximum: int | None = None,
) -> None:
    require_type(name, value, int)
    if minimum is not None and value < minimum:
        raise DataValidationError(f"{name} 必须大于或等于 {minimum}")
    if maximum is not None and value > maximum:
        raise DataValidationError(f"{name} 必须小于或等于 {maximum}")


def require_number_range(
    name: str,
    value: Any,
    *,
    minimum: float,
    maximum: float,
) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise DataValidationError(f"{name} 必须是数字")
    if value < minimum or value > maximum:
        raise DataValidationError(f"{name} 必须在 {minimum}～{maximum} 之间")


def json_ready(value: Any) -> Any:
    """递归转换为 json.dumps 可直接处理的基础类型。"""

    if is_dataclass(value) and not isinstance(value, type):
        return {item.name: json_ready(getattr(value, item.name)) for item in fields(value)}
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, bytes):
        return base64.urlsafe_b64encode(value).decode("ascii")
    if isinstance(value, dict):
        return {str(key): json_ready(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_ready(item) for item in value]
    if isinstance(value, (set, frozenset)):
        return [json_ready(item) for item in sorted(value, key=str)]
    return value


def python_ready(value: Any) -> Any:
    """递归转换 dataclass，但保留 Enum、UUID、datetime 和 bytes 对象。"""

    if is_dataclass(value) and not isinstance(value, type):
        return {item.name: python_ready(getattr(value, item.name)) for item in fields(value)}
    if isinstance(value, dict):
        return {key: python_ready(item) for key, item in value.items()}
    if isinstance(value, list):
        return [python_ready(item) for item in value]
    if isinstance(value, tuple):
        return tuple(python_ready(item) for item in value)
    if isinstance(value, set):
        return {python_ready(item) for item in value}
    if isinstance(value, frozenset):
        return frozenset(python_ready(item) for item in value)
    return value


class DataclassModel:
    """保留原 Pydantic 模型常用方法，降低调用方迁移成本。"""

    def model_dump(self, *, mode: str = "python") -> dict[str, Any]:
        if mode not in {"python", "json"}:
            raise ValueError("mode 只支持 python 或 json")
        if mode == "json":
            return json_ready(self)
        dumped = python_ready(self)
        assert isinstance(dumped, dict)
        return dumped

    def model_copy(self, *, update: dict[str, Any] | None = None):
        return replace(self, **(update or {}))
