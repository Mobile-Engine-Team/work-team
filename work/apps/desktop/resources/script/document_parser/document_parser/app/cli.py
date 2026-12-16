"""处理命令行输入和输出。

用户执行 ``python -m document_parser ...`` 后，入口文件会调用这里的 ``main()``。
本文件读取 ``--input`` 等参数，再把实际解析工作交给 ``parse_document()``。
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence

from document_parser.app.run import ExecutionStatus, ParseExecutionResult, parse_document


# 程序结束时会把一个数字交给操作系统：0 是成功，其他数字代表不同失败原因。
EXIT_CODES = {
    ExecutionStatus.SUCCESS: 0,
    ExecutionStatus.CONFIGURATION_ERROR: 2,
    ExecutionStatus.INVALID_INPUT: 2,
    ExecutionStatus.UNSUPPORTED_FORMAT: 3,
    ExecutionStatus.DEPENDENCY_ERROR: 4,
    ExecutionStatus.TIMEOUT: 5,
    ExecutionStatus.PARSE_ERROR: 6,
    ExecutionStatus.OUTPUT_ERROR: 7,
    ExecutionStatus.INTERNAL_ERROR: 1,
}


class CliArgumentError(ValueError):
    """表示命令行参数写错了，例如漏写 ``--input``。"""


class JsonArgumentParser(argparse.ArgumentParser):
    """参数写错时先抛出异常，让 main() 也能按统一的 JSON 格式返回错误。"""

    def error(self, message: str) -> None:
        raise CliArgumentError(message)


def _parse_boolean(value: str) -> bool:
    """把命令行的 true/false 转成布尔值，拒绝含糊写法。"""

    normalized = value.strip().lower()
    if normalized == "true":
        return True
    if normalized == "false":
        return False
    raise argparse.ArgumentTypeError("必须填写 true 或 false")


def _build_parser() -> argparse.ArgumentParser:
    """定义命令行允许填写哪些参数。"""

    parser = JsonArgumentParser(description="将单个本地文档解析为 Markdown")
    parser.add_argument("--input", required=True, help="待解析文件路径")
    parser.add_argument("--output", required=True, help="输出目录")
    parser.add_argument("--output-filename", help="覆盖输出 Markdown 文件名")
    parser.add_argument(
        "--recovery-enabled",
        type=_parse_boolean,
        default=None,
        metavar="true|false",
        help="覆盖本次解析的 Recovery 开关；不填写时使用配置文件",
    )
    return parser


def _emit(result: ParseExecutionResult) -> None:
    """在终端打印一行结果摘要；解析出的正文不会打印，只会写入 .md 文件。"""

    _configure_console_encoding()
    print(json.dumps(result.cli_summary(), ensure_ascii=False, separators=(",", ":")))


def _configure_console_encoding() -> None:
    """让 Windows 终端正确显示中文。"""

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    try:
        sys.stderr.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass


def main(argv: Sequence[str] | None = None) -> int:
    """读取参数，解析一个文件，打印结果，最后返回退出码。"""

    _configure_console_encoding()
    try:
        args = _build_parser().parse_args(argv)
    except CliArgumentError as exc:
        result = ParseExecutionResult(
            status=ExecutionStatus.INVALID_INPUT,
            message=f"命令行参数错误：{exc}",
        )
        _emit(result)
        return EXIT_CODES[result.status]

    result = parse_document(
        args.input,
        args.output,
        output_filename=args.output_filename,
        recovery_enabled=args.recovery_enabled,
    )
    _emit(result)
    return EXIT_CODES[result.status]


if __name__ == "__main__":
    raise SystemExit(main())
