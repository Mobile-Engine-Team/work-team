"""异常分类和恢复调度。

先调用原解析器；失败后统一分类，再决定是否检查文档、修复副本和重试。
分类与调度放在同一文件，避免为少量错误规则单独维护模块。每次请求独立计时、
独立记录结果，不修改原始文件，也不把详细过程直接加入接口返回值。
"""

from __future__ import annotations

import re
import time
from zipfile import BadZipFile
from typing import NoReturn

from document_parser.engine.errors import (
    DependencyUnavailableError, ParserTimeoutError, UnsupportedFormatError,
)
from document_parser.engine.model import DocumentSignals, ParsedDocument, ParseRequest
from document_parser.recovery.base import (
    ParseCallable, RepairStrategy, ReportCallback,
)
from document_parser.recovery.model import (
    Deadline, ErrorCategory, PackageDiagnosis, RecoveryConfig, RecoveryError, RecoveryTrace, error_info,
    RepairAction, RepairContext,
)
from document_parser.recovery.office import (
    DocumentPreprocessor, DocxRelationshipRepairStrategy,
    TruncatedOoxmlEocdRepairStrategy,
)

# 这些错误继续修改文档也无法解决，应立即停止，避免无意义的重试。
TERMINAL_CATEGORIES = {
    ErrorCategory.ENCRYPTED, ErrorCategory.UNSUPPORTED_FORMAT, ErrorCategory.DEPENDENCY_MISSING,
    ErrorCategory.TIMEOUT, ErrorCategory.RESOURCE_EXHAUSTED, ErrorCategory.SECURITY_LIMIT,
}


class ParseErrorClassifier:
    """先看明确的异常类型，再看文档证据，最后使用第三方错误兼容规则。"""

    def classify(
        self, error: Exception, diagnosis: PackageDiagnosis | None = None,
    ) -> RecoveryError:
        """返回安全分类摘要，不把异常中的路径和正文传到外部。"""

        if isinstance(error, ParserTimeoutError):
            return error_info(ErrorCategory.TIMEOUT)
        if isinstance(error, (DependencyUnavailableError, ModuleNotFoundError)):
            return error_info(ErrorCategory.DEPENDENCY_MISSING)
        if isinstance(error, UnsupportedFormatError):
            return error_info(ErrorCategory.UNSUPPORTED_FORMAT)
        if isinstance(error, MemoryError):
            return error_info(ErrorCategory.RESOURCE_EXHAUSTED)
        if isinstance(error, OSError) and error.errno in {12, 28}:
            return error_info(ErrorCategory.RESOURCE_EXHAUSTED)
        if diagnosis is not None:
            if diagnosis.error is not None:
                return diagnosis.error
            if diagnosis.missing:
                return error_info(ErrorCategory.RESOURCE_MISSING)
        if isinstance(error, BadZipFile):
            return error_info(ErrorCategory.STRUCTURE_DAMAGED)
        # 只匹配已知错误签名，普通 ffmpeg 警告不会命中；截取尾部避免扫描超长日志。
        text = str(error)[-32768:]
        if re.search(
            r"(?:MissingDependencyException|ModuleNotFoundError:|ImportError:|"
            r"GLIBC_[0-9.]+[^\n]*not found|dependencies needed to read .+ have not been installed)",
            text,
            re.I,
        ):
            return error_info(ErrorCategory.DEPENDENCY_MISSING)
        if re.search(r"(?:MemoryError|Cannot allocate memory|not enough memory)", text):
            return error_info(ErrorCategory.RESOURCE_EXHAUSTED)
        if re.search(r"(?:BadZipFile:|XMLSyntaxError:|not a zip file)", text, re.I):
            return error_info(ErrorCategory.STRUCTURE_DAMAGED)
        if re.search(r"(?:File is encrypted|password (?:is )?required|EncryptedDocumentError)", text, re.I):
            return error_info(ErrorCategory.ENCRYPTED)
        if re.search(r"There is no item named .+ in the archive", text):
            return error_info(ErrorCategory.RESOURCE_MISSING)
        if re.search(r"(?:NotImplementedError:|UnsupportedFormatException:)", text):
            return error_info(ErrorCategory.PARSER_COMPATIBILITY)
        return error_info(ErrorCategory.UNKNOWN)


class RepairStrategyRegistry:
    """顺序即优先级；同名策略不能重复注册。"""

    def __init__(self, strategies: list[RepairStrategy] | None = None):
        """按传入顺序注册策略，靠前的策略优先执行。"""

        self._strategies: list[RepairStrategy] = []
        for strategy in strategies or []:
            self.register(strategy)

    def register(self, strategy: RepairStrategy) -> None:
        """注册单项修复能力，拒绝同名策略，避免调度结果不确定。"""

        if any(item.strategy_id == strategy.strategy_id for item in self._strategies):
            raise ValueError("修复策略名称不能重复")
        extensions = getattr(strategy, "supported_extensions", None)
        if not isinstance(extensions, frozenset) or not extensions:
            raise ValueError("修复策略必须声明非空的 supported_extensions")
        if any(not item.startswith(".") or item != item.lower() for item in extensions):
            raise ValueError("修复策略扩展名必须是带点的小写格式")
        self._strategies.append(strategy)

    def select(self, context: RepairContext, used: set[str]) -> RepairStrategy | None:
        """选取第一个适用且尚未执行的策略；无匹配项时返回 None。"""

        return next((strategy for strategy in self._strategies
                     if strategy.strategy_id not in used and strategy.supports(context)), None)

    def supports_extension(self, extension: str) -> bool:
        """仅当至少一个已注册策略声明支持该格式时才进入恢复链路。"""

        return any(extension in strategy.supported_extensions for strategy in self._strategies)


class DocumentRecoveryHandler:
    """解析器外围的调度员，负责有限修复、验证和重试，不执行具体 XML 修改。"""

    def __init__(self, config: RecoveryConfig | None = None, *,
                 registry: RepairStrategyRegistry | None = None,
                 preprocessor: DocumentPreprocessor | None = None):
        """默认注册 DOCX 修复策略；测试或扩展时可以传入其他注册器和检查器。"""

        self.config = config or RecoveryConfig()
        self.registry = (
            registry
            if registry is not None
            else RepairStrategyRegistry([
                TruncatedOoxmlEocdRepairStrategy(),
                DocxRelationshipRepairStrategy(),
            ])
        )
        self.preprocessor = preprocessor or DocumentPreprocessor()
        self.classifier = ParseErrorClassifier()

    def supports_extension(self, extension: str) -> bool:
        """关闭恢复或没有对应格式策略时，让 Gateway 完全旁路本组件。"""

        return self.config.enabled and self.registry.supports_extension(extension)

    def parse(self, request: ParseRequest, signals: DocumentSignals, *,
              parse: ParseCallable, timeout_seconds: float,
              on_recovery: ReportCallback | None = None) -> ParsedDocument:
        """执行一次原解析；只有生成并验证了修复副本后才执行一次重试。"""

        # 该保护使直接使用 handler 的调用方也获得与 Gateway 相同的旁路行为。
        if not self.supports_extension(signals.extension):
            return parse(request, signals, timeout_seconds=timeout_seconds)

        deadline = Deadline.after(timeout_seconds)
        initial_exception: Exception
        try:
            # 首次解析沿用调用方给出的完整超时值，不因加载 recovery 而改变参数。
            return parse(request, signals, timeout_seconds=timeout_seconds)
        except Exception as exc:
            initial_exception = exc
            initial_error = self.classifier.classify(initial_exception)

        # 明确不可修复的错误不读取或修改文档。
        if initial_error.category in TERMINAL_CATEGORIES:
            report = RecoveryTrace(initial_error=initial_error)
            self._fail(
                report,
                initial_error,
                "budget_exhausted" if initial_error.category is ErrorCategory.TIMEOUT
                else "non_repairable",
                initial_exception,
                on_recovery,
            )

        try:
            diagnosis = self.preprocessor.inspect(request.content, signals.extension, deadline)
            deadline.remaining()
        except Exception as inspection_error:
            report = RecoveryTrace(initial_error=initial_error)
            info = self.classifier.classify(inspection_error)
            self._fail(
                report,
                info,
                "budget_exhausted" if info.category is ErrorCategory.TIMEOUT
                else "inspection_failed",
                initial_exception,
                on_recovery,
                recovery_cause=inspection_error,
            )

        initial_error = self.classifier.classify(initial_exception, diagnosis)
        report = RecoveryTrace(initial_error=initial_error)
        if self.config.max_repair_attempts == 0:
            self._fail(report, initial_error, "attempt_limit", initial_exception, on_recovery)

        context = RepairContext(request, signals.extension, initial_error, diagnosis, deadline)
        try:
            strategy = self.registry.select(context, set())
        except Exception as strategy_error:
            self._fail(
                report,
                self.classifier.classify(strategy_error),
                "strategy_selection_failed",
                initial_exception,
                on_recovery,
                recovery_cause=strategy_error,
            )
        if strategy is None:
            self._fail(
                report,
                initial_error,
                "invalid_package" if diagnosis.error is not None else "no_strategy",
                initial_exception,
                on_recovery,
            )

        report.repair_attempts = 1
        started = time.monotonic()
        try:
            repaired = strategy.repair(context)
            deadline.remaining()
        except Exception as repair_error:
            report.actions.append(RepairAction(
                strategy=strategy.strategy_id,
                status="failed",
                message="修复策略执行失败",
                duration_ms=int((time.monotonic() - started) * 1000),
            ))
            info = self.classifier.classify(repair_error)
            self._fail(
                report,
                info,
                "budget_exhausted" if info.category is ErrorCategory.TIMEOUT
                else "repair_failed",
                initial_exception,
                on_recovery,
                recovery_cause=repair_error,
            )

        repaired.action.duration_ms = int((time.monotonic() - started) * 1000)
        report.actions.append(repaired.action)
        changed = repaired.content != request.content
        if repaired.action.status != "applied" or not changed:
            if repaired.action.status == "applied" and not changed:
                repaired.action.status = "no_change"
            reason = {
                "refused": "unsafe_repair",
                "failed": "repair_failed",
                "validation_failed": "validation_failed",
            }.get(repaired.action.status, "no_change")
            self._fail(report, initial_error, reason, initial_exception, on_recovery)

        # 修复副本必须通过相同检查；验证失败时绝不触发第二次解析。
        try:
            validated = self.preprocessor.inspect(repaired.content, signals.extension, deadline)
            deadline.remaining()
        except Exception as validation_error:
            repaired.action.status = "validation_failed"
            info = self.classifier.classify(validation_error)
            self._fail(
                report,
                info,
                "budget_exhausted" if info.category is ErrorCategory.TIMEOUT
                else "validation_failed",
                initial_exception,
                on_recovery,
                recovery_cause=validation_error,
            )
        if validated.error is not None or validated.missing:
            repaired.action.status = "validation_failed"
            self._fail(
                report,
                validated.error or error_info(ErrorCategory.RESOURCE_MISSING),
                "validation_failed",
                initial_exception,
                on_recovery,
            )

        report.warnings.extend(repaired.warnings)
        repaired_request = request.model_copy(update={"content": repaired.content})
        repaired_signals = signals.model_copy(update={"size_bytes": len(repaired.content)})
        try:
            result = parse(
                repaired_request,
                repaired_signals,
                timeout_seconds=deadline.remaining(),
            )
        except Exception as retry_exception:
            self._fail(
                report,
                self.classifier.classify(retry_exception),
                "retry_failed",
                retry_exception,
                on_recovery,
                recovery_cause=initial_exception,
            )

        report.recovered = True
        report.final_error = None
        report.stop_reason = None
        self._notify(on_recovery, report)
        return result

    def _fail(self, report: RecoveryTrace, error: RecoveryError, reason: str,
              parser_error: Exception, callback: ReportCallback | None, *,
              recovery_cause: Exception | None = None) -> NoReturn:
        """记录恢复结果并透传实际解析错误，不用恢复摘要替换它。"""

        report.final_error = error
        report.stop_reason = reason
        self._notify(callback, report)
        if recovery_cause is not None and recovery_cause is not parser_error:
            raise parser_error from recovery_cause
        raise parser_error

    @staticmethod
    def _notify(callback: ReportCallback | None, report: RecoveryTrace) -> None:
        """恢复报告属于旁路信息，回调异常不能改变解析成功或失败结果。"""

        if callback is None:
            return
        try:
            callback(report)
        except Exception:
            # 回调由调用层用于日志和报告；它失败时仍保持原解析结果。
            return
