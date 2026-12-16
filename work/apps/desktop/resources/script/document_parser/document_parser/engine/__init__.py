"""稳定数据模型、文件检查和解析调度引擎。

engine 位于 app 与具体 parsers 之间：向上提供统一 Gateway 和模型，向下调用已注册
解析器。这里不包含 CLI、输出文件写入或具体厂商转换细节。
"""

from document_parser.engine.gateway import DocumentParserGateway
from document_parser.engine.model import ParsedDocument, ParseRequest, ParserCapability

__all__ = [
    "DocumentParserGateway",
    "ParsedDocument",
    "ParserCapability",
    "ParseRequest",
]
