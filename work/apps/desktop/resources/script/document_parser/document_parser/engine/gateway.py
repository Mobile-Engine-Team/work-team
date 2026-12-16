"""解析流程的“调度员”。

它先检查文件格式，再把文件交给合适的具体解析器。目前只有 MarkItDown 解析器；
以后增加其他解析器时，主要在这里补充分配规则。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from document_parser.engine.errors import UnsupportedFormatError
from document_parser.engine.inspect import SimpleSourceInspector
from document_parser.engine.model import ParsedDocument, ParseRequest, ParserCapability
from document_parser.parsers.markitdown import MarkItDownParser
from document_parser.recovery.base import RecoveryHandler, ReportCallback
from document_parser.recovery.model import RecoveryConfig


class DocumentParserGateway:
    """检查文件并把它交给 MarkItDown 解析器；本类不负责保存输出文件。"""

    PARSER_ID = MarkItDownParser.PARSER_ID

    def __init__(self, parser: MarkItDownParser | None = None, *,
                 recovery_config: RecoveryConfig | None = None,
                 recovery_handler: RecoveryHandler | None = None) -> None:
        # 没有传入其他解析器时，就使用默认的 MarkItDown 解析器。
        self._parser = parser or MarkItDownParser()
        self._inspector = SimpleSourceInspector()
        # 显式注入优先；默认配置关闭时不创建恢复处理器，解析链路完全旁路。
        if recovery_handler is not None:
            self._recovery: RecoveryHandler | None = recovery_handler
        else:
            config = recovery_config or RecoveryConfig()
            if config.enabled:
                # 具体 Office 恢复实现按需加载；关闭时核心解析链不加载 recovery handler。
                from document_parser.recovery.handler import DocumentRecoveryHandler

                self._recovery = DocumentRecoveryHandler(config)
            else:
                self._recovery = None

    def list_parsers(self) -> list[ParserCapability]:
        """返回当前解析器支持的格式和依赖是否可用等信息。"""

        return [self._parser.capability]

    def parse(self, request: ParseRequest, *, timeout_seconds: int,
              on_recovery: ReportCallback | None = None) -> ParsedDocument:
        """检查解析器名称和文件格式，然后执行转换。"""

        if request.parser_id not in (None, self.PARSER_ID):
            raise ValueError(f"当前仅支持解析器：{self.PARSER_ID}")
        # 先拒绝不支持的格式，避免白白启动一个新进程。
        signals = self._inspector.inspect(request)
        if signals.extension not in self._parser.capability.formats:
            raise UnsupportedFormatError(f"当前不支持文件格式：{signals.extension}")
        # 没有恢复组件或没有该格式的修复策略时，保持原解析调用和异常完全不变。
        if self._recovery is None or not self._recovery.supports_extension(signals.extension):
            return self._parser.parse(request, signals, timeout_seconds=timeout_seconds)
        return self._recovery.parse(
            request,
            signals,
            parse=self._parser.parse,
            timeout_seconds=timeout_seconds,
            on_recovery=on_recovery,
        )

    def parse_file(
        self,
        path: Path,
        *,
        timeout_seconds: int,
        filename: str | None = None,
        file_type: str = "application/octet-stream",
        options: dict[str, Any] | None = None,
        on_recovery: ReportCallback | None = None,
    ) -> ParsedDocument:
        """读取指定文件，再调用上面的 parse()。"""

        # 先把文件读成二进制内容，再连同文件信息包装成 ParseRequest。
        return self.parse(
            ParseRequest(
                filename=filename or path.name,
                file_type=file_type,
                content=path.read_bytes(),
                parser_id=self.PARSER_ID,
                options=options or {},
            ),
            timeout_seconds=timeout_seconds,
            on_recovery=on_recovery,
        )

    def close(self) -> None:
        """清理解析器资源；当前版本没有需要清理的内容。"""
