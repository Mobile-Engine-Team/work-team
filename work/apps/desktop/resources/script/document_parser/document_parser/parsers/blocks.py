"""把完整 Markdown 转换成统一标题块和段落块。

这是一个刻意保持简单、行为稳定的切块器，不是完整 CommonMark 解析器。它不识别
代码块、复杂嵌套列表或原生表格语义；若未来需要这些能力，应在此模块整体升级语法
解析方式，不要把格式特例散落到具体解析器中。
"""

from document_parser.engine.model import BlockKind, DocumentBlock, SourceAnchor


def blocks_from_markdown(text: str) -> list[DocumentBlock]:
    """按空行和 Markdown 标题切块，并维护每个块所在的标题路径。

    规则：空行结束段落；以 ``#`` 开头的非空行创建标题；其他连续行合并为段落。
    返回块的顺序与原 Markdown 完全一致。
    """

    blocks: list[DocumentBlock] = []
    # 当前标题栈，例如 ["第一章", "1.1 范围"]，写入每个块的 section_path。
    section_path: list[str] = []
    # 连续普通文本先缓存，遇到空行、标题或 EOF 时一次性提交为段落。
    paragraph_lines: list[str] = []

    def flush_paragraph() -> None:
        """将累计文本提交为一个段落，并清空缓存。"""

        if not paragraph_lines:
            return
        paragraph = "\n".join(paragraph_lines).strip()
        blocks.append(
            DocumentBlock(
                kind=BlockKind.PARAGRAPH,
                markdown=paragraph,
                anchor=SourceAnchor(
                    section_path=section_path.copy(),
                    original_text=paragraph,
                ),
            )
        )
        paragraph_lines.clear()

    for raw_line in text.splitlines():
        # 当前实现忽略行首尾空白；如果未来支持代码块，需要先调整此规则。
        line = raw_line.strip()
        if not line:
            flush_paragraph()
            continue
        if line.startswith("#"):
            flush_paragraph()
            # 连续 # 的数量表示标题级别，例如 ### 为三级标题。
            level = len(line) - len(line.lstrip("#"))
            title = line[level:].strip()
            # 同级标题替换旧分支；高级标题出现时截断其下级路径。
            section_path[:] = section_path[: max(0, level - 1)]
            section_path.append(title)
            blocks.append(
                DocumentBlock(
                    kind=BlockKind.HEADING,
                    markdown=line,
                    anchor=SourceAnchor(
                        section_path=section_path.copy(), original_text=title
                    ),
                )
            )
        else:
            paragraph_lines.append(line)
    # 文档末尾通常没有空行，必须显式提交最后一段。
    flush_paragraph()
    return blocks
