"""具体解析模型实现。

后续解析器在此目录并列扩展，并通过 ``engine.gateway`` 注册；调用层不得直接导入
具体解析器，以免业务代码与厂商实现耦合。
"""

from document_parser.parsers.markitdown import MarkItDownParser

__all__ = ["MarkItDownParser"]
