"""给不同解析错误取不同的“类型名称”。

这些类不需要自己实现方法，因为父类 ``Exception`` 已经提供了异常所需的功能，
包括保存错误消息、被 ``raise`` 抛出以及被 ``except`` 捕获。子类的作用是给错误分类，
让上层代码可以针对不同错误返回不同状态。

例如：

``raise ParserTimeoutError("解析超过 300 秒")`` 会创建并抛出超时异常；
``except ParserTimeoutError as exc`` 只会捕获这一类超时异常。
"""


class DocumentParserError(Exception):
    """所有“预料之中的解析错误”共同继承的父类。"""


class ConfigurationError(DocumentParserError):
    """配置文件读不到、JSON 格式错误，或者配置值不符合要求。"""


class UnsupportedFormatError(DocumentParserError):
    """文件扩展名不在支持列表中，例如 .doc 或 .ppt。"""


class DependencyUnavailableError(DocumentParserError):
    """没有安装 MarkItDown，或者缺少处理某种格式所需的依赖。"""


class ParserTimeoutError(DocumentParserError):
    """MarkItDown 子进程运行太久，超过配置的秒数。"""


class ParserExecutionError(DocumentParserError):
    """MarkItDown 已经启动，但执行失败或没有生成结果文件。"""
