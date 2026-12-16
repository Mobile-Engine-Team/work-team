"""不调用第三方库的轻量输入预检。

这里仅提取低成本且确定的信息，不打开 PDF/Office 文件。未来需要页数、扫描比例等
深度特征时，应新增独立深度检查器，避免每次解析都在路由前重复重活。
"""

from pathlib import Path

from document_parser.engine.model import DocumentSignals, ParseRequest


class SimpleSourceInspector:
    """从文件名和已读取字节生成基础 ``DocumentSignals``。"""

    def inspect(self, request: ParseRequest) -> DocumentSignals:
        """统一扩展名大小写，并记录字节数和可直接判断的文本层信息。"""

        # 没有扩展名时使用 .bin，让后续路由稳定进入“不支持格式”分支。
        extension = Path(request.filename).suffix.lower() or ".bin"
        # 纯文本格式无需打开内容即可确认存在文本层；其他格式保持未知 None。
        has_text_layer = (
            True if extension in {".md", ".txt", ".html", ".csv"} else None
        )
        return DocumentSignals(
            extension=extension,
            size_bytes=len(request.content),
            has_text_layer=has_text_layer,
        )
