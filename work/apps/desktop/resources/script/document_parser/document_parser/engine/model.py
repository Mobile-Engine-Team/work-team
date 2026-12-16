"""解析器与调用层之间共享的稳定 dataclass 数据协议。"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import PurePosixPath, PureWindowsPath
from typing import Any
from uuid import UUID, uuid4

from document_parser.common.enums import StringEnum
from document_parser.common.modeling import (
    DataValidationError,
    DataclassModel,
    require_int_range,
    require_non_empty_string,
    require_number_range,
    require_type,
)


class BlockKind(StringEnum):
    """统一文档块类型，供检索、切片或后续知识库流程使用。"""

    HEADING = "heading"
    PARAGRAPH = "paragraph"
    LIST = "list"
    TABLE = "table"
    IMAGE = "image"
    FORMULA = "formula"
    HEADER = "header"
    FOOTER = "footer"


class AssetKind(StringEnum):
    """解析结果附属二进制资源的类型。"""

    IMAGE = "image"
    ATTACHMENT = "attachment"


@dataclass(slots=True)
class ParseRequest(DataclassModel):
    """Gateway 交给具体解析器的内存请求。"""

    filename: str
    file_type: str
    content: bytes
    parser_id: str | None = None
    options: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        require_non_empty_string("filename", self.filename)
        require_non_empty_string("file_type", self.file_type)
        require_type("content", self.content, bytes)
        if self.parser_id is not None:
            require_type("parser_id", self.parser_id, str)
        require_type("options", self.options, dict)


@dataclass(slots=True)
class DocumentSignals(DataclassModel):
    """轻量预检产生的文件特征。"""

    extension: str
    size_bytes: int
    page_count: int | None = None
    has_text_layer: bool | None = None
    scanned_page_ratio: float | None = None
    language_hint: str | None = None

    def __post_init__(self) -> None:
        require_type("extension", self.extension, str)
        require_int_range("size_bytes", self.size_bytes, minimum=0)
        if self.page_count is not None:
            require_int_range("page_count", self.page_count, minimum=0)
        if self.has_text_layer is not None:
            require_type("has_text_layer", self.has_text_layer, bool)
        if self.scanned_page_ratio is not None:
            require_number_range("scanned_page_ratio", self.scanned_page_ratio, minimum=0, maximum=1)
        if self.language_hint is not None:
            require_type("language_hint", self.language_hint, str)


@dataclass(slots=True)
class ParserCapability(DataclassModel):
    """解析器对外声明的身份、格式和前置条件。"""

    parser_id: str
    provider: str
    display_name: str
    formats: set[str]
    model_versions: list[str] = field(default_factory=list)
    default_model_version: str | None = None
    requires_network: bool = False
    requires_gpu: bool = False
    available: bool = True
    unavailable_reason: str | None = None

    def __post_init__(self) -> None:
        for name in ("parser_id", "provider", "display_name"):
            require_non_empty_string(name, getattr(self, name))
        require_type("formats", self.formats, set)
        require_type("model_versions", self.model_versions, list)


@dataclass(slots=True)
class SourceAnchor(DataclassModel):
    """文档块回到原始文档位置的定位信息。"""

    page_number: int | None = None
    bbox: tuple[float, float, float, float] | None = None
    section_path: list[str] = field(default_factory=list)
    table_cell: str | None = None
    original_text: str | None = None

    def __post_init__(self) -> None:
        if self.page_number is not None:
            require_int_range("page_number", self.page_number, minimum=1)
        if self.bbox is not None and (not isinstance(self.bbox, tuple) or len(self.bbox) != 4):
            raise DataValidationError("bbox 必须是包含四个坐标的 tuple")
        require_type("section_path", self.section_path, list)


@dataclass(slots=True)
class DocumentBlock(DataclassModel):
    """解析器无关的最小内容块。"""

    kind: BlockKind
    markdown: str
    id: UUID = field(default_factory=uuid4)
    anchor: SourceAnchor = field(default_factory=SourceAnchor)
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not isinstance(self.kind, BlockKind):
            self.kind = BlockKind(self.kind)
        require_type("markdown", self.markdown, str)
        require_type("id", self.id, UUID)
        if isinstance(self.anchor, dict):
            self.anchor = SourceAnchor(**self.anchor)
        require_type("anchor", self.anchor, SourceAnchor)
        require_type("metadata", self.metadata, dict)


_MISSING = object()


@dataclass(slots=True, init=False)
class DocumentAsset(DataclassModel):
    """Markdown 引用的图片或附件；path 必须是安全相对路径。"""

    path: str
    kind: AssetKind
    file_type: str
    content: bytes
    metadata: dict[str, Any]

    def __init__(
        self,
        path: str,
        kind: AssetKind,
        file_type: str | object = _MISSING,
        content: bytes | object = _MISSING,
        metadata: dict[str, Any] | None = None,
        *,
        media_type: str | None = None,
    ) -> None:
        if file_type is _MISSING:
            file_type = media_type
        elif media_type is not None and media_type != file_type:
            raise DataValidationError("file_type 与 media_type 不能冲突")
        if content is _MISSING:
            raise DataValidationError("content 不能为空")
        self.path = path
        self.kind = kind
        self.file_type = file_type  # type: ignore[assignment]
        self.content = content  # type: ignore[assignment]
        self.metadata = {} if metadata is None else metadata
        self.__post_init__()

    def __post_init__(self) -> None:
        require_type("path", self.path, str)
        normalized = self.path.replace("\\", "/").strip()
        path = PurePosixPath(normalized)
        windows_path = PureWindowsPath(normalized)
        if (
            not normalized
            or path.is_absolute()
            or bool(windows_path.drive)
            or ".." in path.parts
            or normalized.endswith("/")
        ):
            raise DataValidationError("资源 path 必须是安全的相对文件路径")
        self.path = str(path)
        if not isinstance(self.kind, AssetKind):
            self.kind = AssetKind(self.kind)
        require_non_empty_string("file_type", self.file_type)
        require_type("content", self.content, bytes)
        require_type("metadata", self.metadata, dict)


@dataclass(slots=True)
class ParseConfidence(DataclassModel):
    """0～1 的基础解析可信度。"""

    text: float = 1.0
    layout: float = 1.0
    reading_order: float = 1.0
    table: float = 1.0
    overall: float = 1.0

    def __post_init__(self) -> None:
        for name in ("text", "layout", "reading_order", "table", "overall"):
            require_number_range(name, getattr(self, name), minimum=0, maximum=1)


@dataclass(slots=True, init=False)
class ParserProvenance(DataclassModel):
    """记录实际解析器、版本、参数和耗时。"""

    parser_id: str
    model: str | None
    version: str
    parameters: dict[str, Any]
    markitdown_duration_ms: int
    parse_duration_ms: int
    peak_memory_mb: int | None

    def __init__(
        self,
        parser_id: str,
        model: str | None = None,
        version: str = "unknown",
        parameters: dict[str, Any] | None = None,
        markitdown_duration_ms: int = 0,
        parse_duration_ms: int | object = _MISSING,
        peak_memory_mb: int | None = None,
        *,
        elapsed_ms: int | None = None,
    ) -> None:
        if parse_duration_ms is _MISSING:
            parse_duration_ms = 0 if elapsed_ms is None else elapsed_ms
        elif elapsed_ms is not None and elapsed_ms != parse_duration_ms:
            raise DataValidationError("parse_duration_ms 与 elapsed_ms 不能冲突")
        self.parser_id = parser_id
        self.model = model
        self.version = version
        self.parameters = {} if parameters is None else parameters
        self.markitdown_duration_ms = markitdown_duration_ms
        self.parse_duration_ms = parse_duration_ms  # type: ignore[assignment]
        self.peak_memory_mb = peak_memory_mb
        self.__post_init__()

    def __post_init__(self) -> None:
        require_non_empty_string("parser_id", self.parser_id)
        require_type("version", self.version, str)
        require_type("parameters", self.parameters, dict)
        require_int_range("markitdown_duration_ms", self.markitdown_duration_ms, minimum=0)
        require_int_range("parse_duration_ms", self.parse_duration_ms, minimum=0)
        if self.peak_memory_mb is not None:
            require_int_range("peak_memory_mb", self.peak_memory_mb, minimum=0)


@dataclass(slots=True, init=False)
class ParsedDocument(DataclassModel):
    """所有解析模型返回的最终统一文档。"""

    filename: str
    file_type: str
    markdown: str
    blocks: list[DocumentBlock]
    confidence: ParseConfidence
    provenance: ParserProvenance
    document_id: UUID
    assets: list[DocumentAsset]
    warnings: list[str]
    alternatives: list[dict[str, Any]]
    schema_name: str
    schema_version: str
    created_at: datetime

    def __init__(
        self,
        filename: str,
        file_type: str | object = _MISSING,
        markdown: str = "",
        blocks: list[DocumentBlock] | None = None,
        confidence: ParseConfidence | None = None,
        provenance: ParserProvenance | None = None,
        document_id: UUID | None = None,
        assets: list[DocumentAsset] | None = None,
        warnings: list[str] | None = None,
        alternatives: list[dict[str, Any]] | None = None,
        schema_name: str = "ParsedDocument",
        schema_version: str = "3.1",
        created_at: datetime | None = None,
        *,
        media_type: str | None = None,
    ) -> None:
        if file_type is _MISSING:
            file_type = media_type
        elif media_type is not None and media_type != file_type:
            raise DataValidationError("file_type 与 media_type 不能冲突")
        self.filename = filename
        self.file_type = file_type  # type: ignore[assignment]
        self.markdown = markdown
        self.blocks = [] if blocks is None else blocks
        self.confidence = ParseConfidence() if confidence is None else confidence
        if provenance is None:
            raise DataValidationError("provenance 不能为空")
        self.provenance = provenance
        self.document_id = uuid4() if document_id is None else document_id
        self.assets = [] if assets is None else assets
        self.warnings = [] if warnings is None else warnings
        self.alternatives = [] if alternatives is None else alternatives
        self.schema_name = schema_name
        self.schema_version = schema_version
        self.created_at = datetime.now(timezone.utc) if created_at is None else created_at
        self.__post_init__()

    def __post_init__(self) -> None:
        require_non_empty_string("filename", self.filename)
        require_non_empty_string("file_type", self.file_type)
        require_type("markdown", self.markdown, str)
        require_type("blocks", self.blocks, list)
        require_type("assets", self.assets, list)
        require_type("warnings", self.warnings, list)
        self.blocks = [DocumentBlock(**item) if isinstance(item, dict) else item for item in self.blocks]
        self.assets = [DocumentAsset(**item) if isinstance(item, dict) else item for item in self.assets]
        if isinstance(self.confidence, dict):
            self.confidence = ParseConfidence(**self.confidence)
        if isinstance(self.provenance, dict):
            self.provenance = ParserProvenance(**self.provenance)
        require_type("confidence", self.confidence, ParseConfidence)
        require_type("provenance", self.provenance, ParserProvenance)
        require_type("document_id", self.document_id, UUID)
        require_type("alternatives", self.alternatives, list)
        for index, warning in enumerate(self.warnings):
            require_non_empty_string(f"warnings[{index}]", warning)
        require_type("created_at", self.created_at, datetime)
