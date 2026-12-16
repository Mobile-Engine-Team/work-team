"""支持通过 ``python -m document_parser`` 运行命令行工具。"""

from document_parser.app.cli import main


if __name__ == "__main__":
    raise SystemExit(main())
