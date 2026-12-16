"""恢复组件的轻量接口，不依赖任何具体文档格式或修复实现。"""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

from document_parser.engine.model import DocumentSignals, ParsedDocument, ParseRequest
from document_parser.recovery.model import RecoveryTrace, RepairContext, RepairResult


ReportCallback = Callable[[RecoveryTrace], None]
ParseCallable = Callable[..., ParsedDocument]


class RepairStrategy(Protocol):
    """文档修复策略协议；每个策略必须声明自己支持的格式。"""

    strategy_id: str
    supported_extensions: frozenset[str]

    def supports(self, context: RepairContext) -> bool:
        """根据格式和诊断证据判断是否适用，不修改输入。"""
        ...

    def repair(self, context: RepairContext) -> RepairResult:
        """生成修复副本及内部修改记录，交回调度器验证。"""
        ...


class RecoveryHandler(Protocol):
    """Gateway 可注入的恢复组件协议。"""

    def supports_extension(self, extension: str) -> bool:
        """返回该组件是否具有指定格式的实际修复能力。"""
        ...

    def parse(self, request: ParseRequest, signals: DocumentSignals, *,
              parse: ParseCallable, timeout_seconds: float,
              on_recovery: ReportCallback | None = None) -> ParsedDocument:
        """执行原解析，并只在生成有效修复副本后重试。"""
        ...
