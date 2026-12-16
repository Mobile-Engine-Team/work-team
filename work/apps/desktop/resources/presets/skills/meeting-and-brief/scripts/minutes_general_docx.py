#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
minutes_general_docx.py · 通用章节式会议纪要 docx 生成器（默认模板 · v1.7）

结构锚定 WorkBuddy 效果基准（章节式 + 议题三段式 + 签署栏），
规范见 references/minutes-general-template.md。

调用：
    from minutes_general_docx import build_minutes_general
    build_minutes_general(data, output_path)

data schema（所有值均为占位符示意，构建 data 时一律以原稿为准）：
    {
      "标题": "{组织} {会议名}会议纪要",
      "副标题": "会议编号：{编号}｜{日期}（{星期}）{时间}",   # 或 "{日期}（{星期}）{时间} | {地点} | 记录人：{记录人}"
      "基本信息": [["会议名称", "…"], ["会议时间", "…"], ...],  # 2 列键值表；原稿区分参会方式时拆「现场参会/线上参会/请假」行
      "出席人员": {
          "表头": ["序号", "姓名", "部门", "职务", "出席情况"],
          "行": [["1", "…", "…", "…", "…"], ...],
      },
      "议程": ["…", "…"],                                     # 实际发生的议题清单，临时插入项标「（临时）」
      "议题": [
          {
            "标题": "议题一：…（action title）",
            "段落": [                                          # 三段式，标签加粗
                {"标签": "汇报情况", "条目": ["{汇报内容}（{姓名}）：…"]},
                {"标签": "讨论要点", "条目": ["…"]},
                {"标签": "讨论结论", "条目": ["…"]},
            ],
          },
      ],
      "决议": ["…", "…"],                                      # 不加无信息量日期后缀
      "待办": {
          "表头": ["序号", "待办事项", "负责人", "截止日期", "优先级"],
          "行": [
              ["1", "…", "…", "YYYY-MM-DD（周X）", "…"],      # 档1：绝对日期，推算值括注原话
              ["2", "…", "…", "{里程碑口径原话}", ""],         # 档2：不换算成硬日期；优先级无信号留空
              ["3", "…", "…", "", ""],                         # 档3：无时间线索留空待补
          ],
      },
      "风险与遗留问题": ["{风险名}：{说明}（{姓名}）", ...],    # 可选，原稿有风险讨论才出
      "附件与参考资料": ["{材料名}（{姓名}）", ...],            # 可选，原稿有提及才出
      "下次会议": ["时间：…", "地点：…", "预计议题：…"],        # 可省
      "签署栏": {"记录人": "", "审核人": "", "批准人": "", "日期": ""},  # 原稿可提取的预填，其余留空
      "文末注": "{校正说明}",                                   # 可选，仅在发生星期校正等需统一说明时输出
    }
"""
import os
import sys

from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

from consult_docx_utils import set_run_font, setup_page, add_page_field

BODY_FONT = "宋体"
HEADER_FILL = "D9E2F3"
OUTER_BORDER = ("8", "595959")   # single 8 磅 深灰（表格外框）
INNER_BORDER = ("4", "BFBFBF")   # single 4 磅 浅灰（表格内框）
CN_NUM = "一二三四五六七八九十"


# ============ 低层辅助 ============

def _add_para(doc, text="", size=11, bold=False, align="left",
              line_spacing=1.5, space_before=0, space_after=0,
              indent_first=False, font=BODY_FONT):
    p = doc.add_paragraph()
    p.alignment = {"center": WD_ALIGN_PARAGRAPH.CENTER,
                   "right": WD_ALIGN_PARAGRAPH.RIGHT,
                   "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}.get(align, WD_ALIGN_PARAGRAPH.LEFT)
    pf = p.paragraph_format
    pf.line_spacing = line_spacing
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    if indent_first:
        pf.first_line_indent = Pt(size * 2)
    if text:
        run = p.add_run(text)
        set_run_font(run, font, size, bold)
    return p


def _add_heading(doc, text, size=16, space_before=12, space_after=6):
    """章节标题：加粗 + 段前段后距，不用 Word 内置样式（避免样式漂移）。"""
    return _add_para(doc, text, size=size, bold=True,
                     space_before=space_before, space_after=space_after)


def _set_cell(cell, text, bold=False, size=11, align="left",
              fill=None, font=BODY_FONT):
    cell.text = ""
    p = cell.paragraphs[0]
    p.alignment = {"center": WD_ALIGN_PARAGRAPH.CENTER,
                   "right": WD_ALIGN_PARAGRAPH.RIGHT}.get(align, WD_ALIGN_PARAGRAPH.LEFT)
    pf = p.paragraph_format
    pf.line_spacing = 1.2
    pf.space_before = Pt(1)
    pf.space_after = Pt(1)
    for i, line in enumerate(str(text).split("\n")):
        if i > 0:
            p = cell.add_paragraph()
            p.alignment = cell.paragraphs[0].alignment
            pf = p.paragraph_format
            pf.line_spacing = 1.2
            pf.space_before = Pt(1)
            pf.space_after = Pt(1)
        run = p.add_run(line)
        set_run_font(run, font, size, bold)
    cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
    if fill:
        _shade_cell(cell, fill)


def _shade_cell(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def _set_table_borders(table):
    """分级边框：外框粗深灰、内框细浅灰（对齐 WorkBuddy 实测值）。"""
    tbl = table._tbl
    tblPr = tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        sz, color = OUTER_BORDER if edge in ("top", "left", "bottom", "right") else INNER_BORDER
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), sz)
        el.set(qn("w:color"), color)
        borders.append(el)
    tblPr.append(borders)


def _set_col_widths(table, widths_cm):
    """按 cm 设列宽；table.autofit 关闭后逐列逐格回填。"""
    table.autofit = False
    table.allow_autofit = False
    for row in table.rows:
        for idx, w in enumerate(widths_cm):
            if idx < len(row.cells):
                row.cells[idx].width = Cm(w)


def _add_grid_table(doc, header, rows, widths=None, center_cols=None, header_fill=HEADER_FILL):
    """带表头底色的全边框表。header=None → 无表头键值表。"""
    center_cols = center_cols or set()
    n_cols = len((header or rows[0])) if (header or rows) else 0
    if n_cols == 0:
        return None
    table = doc.add_table(rows=0, cols=n_cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    _set_table_borders(table)
    if header:
        r = table.add_row()
        for i, h in enumerate(header):
            _set_cell(r.cells[i], h, bold=True, align="center", fill=header_fill)
    for row in rows:
        r = table.add_row()
        for i, v in enumerate(row):
            align = "center" if i in center_cols else "left"
            _set_cell(r.cells[i], v, align=align)
    if widths:
        _set_col_widths(table, widths)
    return table


# ============ 主构建函数 ============

def build_minutes_general(data, output_path):
    """按 8 章节结构生成通用正式会议纪要 docx。"""
    doc = Document()
    section = setup_page(doc, top=2.54, bottom=2.54, left=3.18, right=3.18)

    fp = section.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_page_field(fp, font_name=BODY_FONT, size=9, label_with_total=False)

    # 表外标题 + 副标题
    _add_para(doc, data["标题"], size=22, bold=True, align="center",
              line_spacing=1.3, space_after=4)
    if data.get("副标题"):
        _add_para(doc, data["副标题"], size=11, align="center", space_after=6)

    # 章节动态编号（可选章节缺省时，后续章节号自动前移）
    sec = [0]

    def _chapter(title):
        sec[0] += 1
        num = CN_NUM[sec[0] - 1] if sec[0] <= 10 else str(sec[0])
        _add_heading(doc, f"{num}、{title}")

    # 会议基本信息（键值表，标签列加粗）
    info_rows = [[k, v] for k, v in data.get("基本信息", [])]
    _chapter("会议基本信息")
    _add_grid_table(doc, ["项目", "内容"], info_rows,
                    widths=[3.5, 11.5], center_cols={0})

    # 出席人员
    att = data.get("出席人员") or {}
    _chapter("出席人员")
    _add_grid_table(doc, att.get("表头"), att.get("行", []),
                    widths=[1.2, 2.2, 3.2, 4.2, 4.2],
                    center_cols={0, 4})

    # 会议议程
    _chapter("会议议程")
    for i, a in enumerate(data.get("议程", []), 1):
        _add_para(doc, f"{i}. {a}", indent_first=False)

    # 会议议题与讨论结论（议题三段式）
    _chapter("会议议题与讨论结论")
    for topic in data.get("议题", []):
        _add_para(doc, topic["标题"], size=14, bold=True,
                  space_before=10, space_after=4)
        for blk in topic.get("段落", []):
            items = blk.get("条目", [])
            if len(items) == 1:
                # 单条目：标签与内容同段
                p = _add_para(doc, "", space_after=2)
                r1 = p.add_run(f"{blk['标签']}：")
                set_run_font(r1, BODY_FONT, 11, True)
                r2 = p.add_run(items[0])
                set_run_font(r2, BODY_FONT, 11, False)
            else:
                # 多条目：标签独立成段，条目逐段编号
                _add_para(doc, f"{blk['标签']}：", bold=True, space_after=2)
                for j, item in enumerate(items, 1):
                    _add_para(doc, f"{j}. {item}", space_after=2)

    # 会议决议
    _chapter("会议决议")
    for i, r in enumerate(data.get("决议", []), 1):
        _add_para(doc, f"{i}. {r}")

    # 待办事项
    todo = data.get("待办") or {}
    _chapter("待办事项")
    _add_grid_table(doc, todo.get("表头"), todo.get("行", []),
                    widths=[1.2, 7.0, 2.0, 2.8, 1.8],
                    center_cols={0, 2, 3, 4})

    # 风险与遗留问题（可选 · 原稿有风险讨论才出）
    if data.get("风险与遗留问题"):
        _chapter("风险与遗留问题")
        for line in data["风险与遗留问题"]:
            _add_para(doc, line)

    # 附件与参考资料（可选 · 原稿有提及才出）
    if data.get("附件与参考资料"):
        _chapter("附件与参考资料")
        for line in data["附件与参考资料"]:
            _add_para(doc, line)

    # 下次会议安排（可选）
    if data.get("下次会议"):
        _chapter("下次会议安排")
        for line in data["下次会议"]:
            _add_para(doc, line)

    # 签署栏（2x2 表，可提取字段预填，其余留空）
    _chapter("签署栏")
    sg = data.get("签署栏") or {}
    _add_grid_table(
        doc, None,
        [[f"记录人：{sg.get('记录人', '_______________')}",
          f"审核人：{sg.get('审核人', '_______________')}"],
         [f"批准人：{sg.get('批准人', '_______________')}",
          f"日期：{sg.get('日期', '_______________')}"]],
        widths=[7.5, 7.5],
    )

    # 文末注（星期校正注等 · 可选）
    if data.get("文末注"):
        _add_para(doc, data["文末注"], size=9, space_before=10)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    doc.save(output_path)
    return output_path


# ============ CLI ============

if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(f"用法: python {sys.argv[0]} input.yaml output.docx")
        sys.exit(1)
    import yaml
    with open(sys.argv[1], encoding="utf-8") as f:
        payload = yaml.safe_load(f)
    print(f"已生成: {build_minutes_general(payload, sys.argv[2])}")
