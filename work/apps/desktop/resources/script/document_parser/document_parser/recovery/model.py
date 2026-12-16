"""恢复模块的数据约定。

对外只提供两项配置和五项报告字段。下面的 dataclass 是一次恢复过程中的内部
记录，用来传递 ZIP/XML 检查结果、执行策略和写日志，不直接放进接口返回值。
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Literal

from document_parser.common.enums import StringEnum
from document_parser.common.modeling import (
    DataclassModel,
    require_int_range,
    require_type,
)
from document_parser.engine.errors import ParserTimeoutError
from document_parser.engine.model import ParseRequest


@dataclass(slots=True, frozen=True)
class RecoveryConfig(DataclassModel):
    """用户可调整的恢复选项；安全限制由 Office 模块内部统一维护。"""

    enabled: bool = True
    # 一次修复成功生成副本后才会重试解析；0 表示只诊断、不执行修复。
    max_repair_attempts: int = 1

    def __post_init__(self) -> None:
        require_type("recovery.enabled", self.enabled, bool)
        require_int_range("recovery.max_repair_attempts", self.max_repair_attempts, minimum=0, maximum=1)


class ErrorCategory(StringEnum):
    """稳定的异常分类代码，便于调用方筛选和统计问题。"""

    STRUCTURE_DAMAGED = "structure_damaged"
    RESOURCE_MISSING = "resource_missing"
    ENCRYPTED = "encrypted"
    UNSUPPORTED_FORMAT = "unsupported_format"
    DEPENDENCY_MISSING = "dependency_missing"
    PARSER_COMPATIBILITY = "parser_compatibility"
    TIMEOUT = "timeout"
    RESOURCE_EXHAUSTED = "resource_exhausted"
    SECURITY_LIMIT = "security_limit"
    UNKNOWN = "unknown"


@dataclass(slots=True)
class RecoveryReport(DataclassModel):
    """接口中的 recovery：仅保留定位问题所需的主要信息。"""

    # 始终描述触发恢复的首次错误；重试后的最终失败原因写在 message 中。
    error_category: ErrorCategory
    # 成功时说明跳过的资源，失败时说明终止原因；不包含正文或原始堆栈。
    message: str
    recovered: bool = False
    repair_attempts: int = 0
    # 未执行策略时为 None；存在多次修复时记录最后执行的策略。
    strategy: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.error_category, ErrorCategory):
            self.error_category = ErrorCategory(self.error_category)
        require_type("recovery.recovered", self.recovered, bool)
        require_int_range("recovery.repair_attempts", self.repair_attempts, minimum=0)
        require_type("recovery.message", self.message, str)


@dataclass
class RecoveryError:
    """内部使用的错误分类和安全摘要，不保存第三方异常原文。"""

    category: ErrorCategory
    message: str


# 统一维护可展示的摘要；避免第三方异常夹带路径、文档正文或外部资源地址。
ERROR_MESSAGES = {
    ErrorCategory.STRUCTURE_DAMAGED: "文档压缩包、XML 或核心部件结构损坏",
    ErrorCategory.RESOURCE_MISSING: "文档内部引用的资源不存在",
    ErrorCategory.ENCRYPTED: "文档已加密，无法自动修复或解密",
    ErrorCategory.UNSUPPORTED_FORMAT: "当前解析器不支持该文档格式",
    ErrorCategory.DEPENDENCY_MISSING: "解析所需依赖不可用",
    ErrorCategory.PARSER_COMPATIBILITY: "解析器遇到不兼容的文档特征",
    ErrorCategory.TIMEOUT: "文档解析及恢复超过时间预算",
    ErrorCategory.RESOURCE_EXHAUSTED: "解析或恢复所需的系统资源不足",
    ErrorCategory.SECURITY_LIMIT: "文档触发恢复模块的安全或资源限制",
    ErrorCategory.UNKNOWN: "解析失败，尚无可确认的自动修复原因",
}


def error_info(category: ErrorCategory) -> RecoveryError:
    """把分类代码转换成安全摘要，供检查器和异常分类器共用。"""

    return RecoveryError(category, ERROR_MESSAGES[category])


@dataclass
class AffectedReference:
    """一处失效关系的包内位置，只用于内部诊断和日志。"""

    part: str
    relationship_id: str
    removed_images: int = 0


@dataclass
class RepairAction:
    """记录一次策略的结果；执行状态与最终解析是否成功分开统计。"""

    strategy: str
    status: Literal["applied", "refused", "no_change", "failed", "validation_failed"]
    modified_count: int = 0
    removed_images: int = 0
    references: list[AffectedReference] = field(default_factory=list)
    message: str = ""
    duration_ms: int = 0


@dataclass
class RecoveryTrace:
    """每个请求独立的内部记录；调用层通过 to_report() 获取精简报告。"""

    initial_error: RecoveryError
    recovered: bool = False
    repair_attempts: int = 0
    final_error: RecoveryError | None = None
    actions: list[RepairAction] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    stop_reason: str | None = None

    def to_report(self) -> RecoveryReport:
        """将详细过程压缩为五个字段，内容损失仍必须在摘要中说明。"""

        parts = ["恢复解析成功" if self.recovered else "恢复未成功"]
        parts.extend(self.warnings)
        if not self.recovered:
            # 策略拒绝修复等具体原因优先保留，再附上最终错误和停止位置。
            if self.actions and self.actions[-1].message:
                parts.append(self.actions[-1].message)
            if self.final_error is not None:
                parts.append(self.final_error.message)
            if self.stop_reason is not None:
                parts.append(f"终止原因：{self.stop_reason}")
        return RecoveryReport(
            recovered=self.recovered,
            repair_attempts=self.repair_attempts,
            error_category=self.initial_error.category,
            strategy=self.actions[-1].strategy if self.actions else None,
            message="；".join(parts),
        )


@dataclass
class Deadline:
    """首次解析和所有恢复步骤共用一个截止时间，重试不会重置计时。"""

    expires_at: float

    @classmethod
    def after(cls, seconds: float) -> Deadline:
        """使用单调时钟创建预算，避免系统时间调整影响超时判断。"""

        return cls(time.monotonic() + seconds)

    def remaining(self) -> float:
        """返回剩余秒数；没有预算时立即终止，不再启动新的解析进程。"""

        remaining = self.expires_at - time.monotonic()
        if remaining <= 0:
            raise ParserTimeoutError("文档解析及恢复超过总时间预算")
        return remaining


@dataclass
class MissingReference:
    """检查器发现的失效引用，保留所属 XML 和关系文件以定位修改范围。"""

    part: str
    rels_part: str | None
    relationship_id: str
    is_image: bool


@dataclass
class PackageDiagnosis:
    """只读检查结果；XML 树在修复前必须复制，不能直接修改此处内容。"""

    entries: dict[str, bytes] = field(default_factory=dict)
    roots: dict[str, Any] = field(default_factory=dict)
    missing: list[MissingReference] = field(default_factory=list)
    error: RecoveryError | None = None
    supported: bool = False


@dataclass
class RepairContext:
    """交给策略的输入、检查证据和剩余时间，不依赖调用方磁盘目录。"""

    request: ParseRequest
    extension: str
    error: RecoveryError
    diagnosis: PackageDiagnosis
    deadline: Deadline


@dataclass
class RepairResult:
    """策略生成的新副本和修改记录，交由调度器验证后再重试。"""

    content: bytes
    action: RepairAction
    warnings: list[str] = field(default_factory=list)
