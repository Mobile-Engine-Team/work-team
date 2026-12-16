"""整个文档解析工具的公开入口。

外部代码只需要从 ``document_parser`` 导入函数和数据类型，不必了解内部目录结构。
命令行入口位于 ``document_parser.__main__``。
"""

from document_parser.app.config import LoggingConfig, ParserConfig, load_parser_config
from document_parser.app.run import (
    ExecutionStatus,
    InputFileInfo,
    ParseExecutionResult,
    parse_document,
)
from document_parser.engine.gateway import DocumentParserGateway
from document_parser.engine.model import (
    AssetKind,
    BlockKind,
    DocumentAsset,
    DocumentBlock,
    ParseConfidence,
    ParsedDocument,
    ParseRequest,
    ParserCapability,
    ParserProvenance,
    SourceAnchor,
)
from document_parser.recovery.model import (
    ErrorCategory, RecoveryConfig, RecoveryReport,
)
from document_parser.recovery.base import RecoveryHandler, RepairStrategy

__all__ = [
    "AssetKind",
    "BlockKind",
    "DocumentAsset",
    "DocumentBlock",
    "DocumentParserGateway",
    "ExecutionStatus",
    "InputFileInfo",
    "LoggingConfig",
    "ParseConfidence",
    "ParseExecutionResult",
    "ParsedDocument",
    "ParserCapability",
    "ParserConfig",
    "ParserProvenance",
    "ParseRequest",
    "SourceAnchor",
    "load_parser_config",
    "ErrorCategory",
    "RecoveryConfig",
    "RecoveryHandler",
    "RecoveryReport",
    "RepairStrategy",
    "parse_document",
]
