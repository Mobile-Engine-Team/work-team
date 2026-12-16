"""把已写好的内容页和壳层收成一套 PPTX。

画布与壳几何权威：1280×720（`themes/shell_geometry.json`；槽顶约 132，无 mist 底栏横框）。
快速 PptxGenJS 瘦壳读同一几何表。

质量档要求完整大纲（OPT-TE-17）+ layout/page_N.json 里有逻辑、版式和非空 design_note。
坐标线索不足 2 处、笔记列数与主卡不符、小形状/文本框量级为 Soft。槽内 HTML 不是骨架原文。
快速档要求全稿一个 style_recipe，
并把骨架上的配方变量改成这个配方。相邻版式：写页时 Agent 自觉换；
质量档连续同框架记入 QA_OPEN，不因此停导出；快速档 WARN 软偏好 + PptxGen 引擎可静默改版（禁止组装脚本改写大纲）。
配图页用图文对开、双栏、半幅大图、主图或图片网格。壳层几何仍由绘制函数用 SVG 标记计算，
再由 shell_html 誊成 HTML。

导出：
- 交付文件是 `{任务名称}_output/{任务名称}{MMDD}.pptx`。任务名称取大纲标题。
- 质量档：始终 html2pptx。
- 快速档默认 PptxGenJS（OPT-TE-05，`--engine pptxgen`）；评估通过前保留
  `--engine html2pptx` 旧路径并排验收。勿在评估完成前删除 html2pptx 快速路径。
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote
from xml.etree import ElementTree as ET

SKILL = Path(__file__).resolve().parent.parent
MODES = {
    "矩阵网格": "matrix-grid.html",
    "自由分区": "free-zones.html",
    "横向流程": "h-flow.html",
    "纵向时间线": "v-timeline.html",
    "环形循环": "cycle.html",
    "树形层次": "tree.html",
    "中心辐射": "radial.html",
    "金字塔": "pyramid.html",
    "图文对开": "split.html",
    "双栏": "two-col.html",
    "半幅大图": "half.html",
    "主图": "hero.html",
    "图片网格": "mosaic.html",
    "矩形条": "bars.html",
    "大号数字": "stat.html",
    "对比栏": "compare.html",
    "文本要点": "text.html",
    "图标加文字": "icon-rows.html",
}
# 有 <article> 时才核对。0 表示这一页还没按骨架填格，留给旧的最小夹具。
FAST_CELLS = {
    "矩阵网格": {4},
    "自由分区": {2},
    "对比栏": {2},
    "文本要点": {3, 4, 5},
    "图标加文字": {3, 4, 5},
    "横向流程": {3, 4},
    "纵向时间线": {3, 4},
    "环形循环": {4},
    "树形层次": {4},
    "中心辐射": {4},
    "金字塔": {3},
}
LOGICS = {"并列", "流程", "循环", "层次", "辐射", "矩阵", "棱锥", "自由组合"}


def _recipes() -> set[str]:
    """快速档风格配方的唯一权威在 fast_recipe.RECIPES；这里只做集合视图。

    与 stamp_fast 同款防御：运行目录可能不是本目录，先保证 scripts/ 在
    sys.path 再 import，与既有兄弟模块导入惯例一致。
    """
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from fast_recipe import RECIPES as _R

    return set(_R)


RECIPES = _recipes()  # 模块加载时一次性展开；fast_recipe 无反向依赖，安全
# 禁色与 docs/html-delivery-spec.md 第 4 节保持一致：1E5BB5 是他方产品主色，其余是青色。
FORBIDDEN = (
    "#1E5BB5",
    "#6DB3F2",
    "#0891B2",
    "#06B6D4",
)
CONTENT_LAYOUTS = {
    "文本": {"文本要点", "图标加文字", "自由分区"},
    "图文": {"图文对开", "双栏", "半幅大图"},
    "数据": {"矩形条", "大号数字"},
    "对比": {"对比栏", "矩阵网格"},
    "时间线": {"横向流程", "纵向时间线", "环形循环"},
    "图片展示": {"主图", "图片网格"},
}
TEXT_LOGIC_LAYOUT = {"层次": "树形层次", "辐射": "中心辐射", "棱锥": "金字塔"}
QUALITY_FONTS = {18, 20, 22, 24, 28, 32, 40, 56, 72}
# 快速档字号：正文可到 12，卡标题可到 14/16，KPI 可到 36/48。
FAST_FONTS = {10, 12, 14, 16, 18, 20, 24, 36, 48, 60, 72}
FAST_BODY_FONTS = {10, 12, 14, 16}
FAST_TITLE_FONTS = {14, 16, 20, 24}
FAST_STAT_FONTS = {36, 48, 60, 72}
PPTXGEN_LAYOUTS = {
    "文本要点",
    "图标加文字",
    "矩阵网格",
    "横向流程",
    "纵向时间线",
    "对比栏",
    "自由分区",
    "大号数字",
    "数据表格",
    # 配图构件（layouts.mjs 已映射；评估期允许快速档贴材料图）
    "图文对开",
    "半幅大图",
    "双栏",
    "主图",
    "图片网格",
    "左文右图",
    "痛点墙",
    "演进步骤",
    "清单侧栏",
    "三重收益",
    "图文特写",
}
PINNED_LIBREOFFICE = "25.8.7"
# SPEC §1.2.5：下列为 Soft 参考值，组装仅 WARN，禁止因此 ERROR 打回。
QUALITY_SOFT_CHARS = 260
QUALITY_SOFT_ELEMENTS = 40
QUALITY_SOFT_PILLS = 6
# OPT-TE-24b Soft：te23c 形状量级。约 40 只是追求，不升 Hard。
TE23C_SMALL_SHAPES = 25
TE23C_TEXT_BOXES = 18
SHAPE_ASPIRATION = 40
# OPT-TE-24：空高卡 / 视觉家族。260/40 仍是 Soft，不要把下面几项抬进去。
EMPTY_TALL_MIN_H = 300
EMPTY_TALL_MAX_TEXT_BLOCKS = 2
VISUAL_FAMILY_CAP = 2
FLOW_LINE_PX = 32
FLOW_CHARS_PER_LINE = 18
_NON_CONTENT_ROLES = frozenset(
    {
        "cover",
        "toc",
        "contents",
        "ending",
        "end",
        "closing",
        "section",
        "chapter",
        "lit_toc",
        "a_lit_toc",
        "a_chapter",
        "目录",
        "封面",
        "尾页",
        "封底",
        "点亮",
        "章节",
        "结束",
    }
)
_TEXT_BLOCK_TAGS = frozenset(
    {
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "li",
        "b",
        "strong",
        "span",
        "div",
        "td",
        "th",
        "figcaption",
        "label",
        "article",
        "section",
    }
)
_LOCAL_IMAGE_SUFFIXES = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"})
_COORD_CUE_RE = re.compile(
    r"y\s*[=:：]\s*\d+(?:\.\d+)?|(?:高度|宽度|高|宽)\s*[:：=]?\s*\d+(?:\.\d+)?",
    re.I,
)


def read_json(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise SystemExit(f"不是对象: {path}")
    return data


def content_pages(outline: dict) -> list[dict]:
    pages = outline.get("pages")
    if not isinstance(pages, list):
        return []
    return [p for p in pages if isinstance(p, dict)]


def written_content_pages(html_dir: Path) -> list[Path]:
    """已写内容页：``c*.html`` 且非空（判据来自 ``pipeline_state.content_page_written``）。

    空文件 = 这一页没写（写到一半崩溃 / 占位）。补壳 / 换肤会把它变成"空白内容页"
    被当成交付页导出（2026-10-30 实测：空 ``c02.html`` 补壳后进了 slide_order）。
    """
    from pipeline_state import content_page_written

    out: list[Path] = []
    if not html_dir.is_dir():
        return out
    for path in sorted(html_dir.glob("c*.html")):
        if content_page_written(html_dir, path.name):
            out.append(path)
    return out


def slot_inner(html: str) -> str:
    match = re.search(r'<div id="slot"[^>]*>', html)
    if match is None:
        return html
    start = match.end()
    depth = 1
    index = start
    while index < len(html) and depth:
        if html.startswith("<div", index):
            depth += 1
            index += 4
            continue
        if html.startswith("</div>", index):
            depth -= 1
            if depth == 0:
                return html[start:index]
            index += 6
            continue
        index += 1
    return html[start:]


def compact(text: str) -> str:
    return re.sub(r"\s+", "", text)


class _HollowCardParser(HTMLParser):
    """高卡片里文字没有落到下段，或浅底块下半截是空的，算内部留白。

    标题写在顶部不算失败。判据（命中其一即记 hollow）：
    1. 卡片里有带 top 的文字，但最下方文字底边仍高于卡高的六成；
       没有 top 的流式文字（``<p>`` 等）只有估算高度达到卡高六成才算填满，
       短流式段落不再放过高卡；
    2. 卡内有非白填充，文字却没有落进填充；
    3. 浅底块几乎顶到卡底，块内文字贴顶、块尾仍空。
    ``flow_hollow`` 只收高度 ≥300 且流式文字未填满的卡，供空高卡 Hard。
    """

    def __init__(self) -> None:
        super().__init__()
        self.stack: list[dict] = []
        self.hollow: list[int] = []
        self.flow_hollow: list[int] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        style = ""
        band = ""
        attr: dict[str, str] = {}
        for key, value in attrs:
            attr[key] = value or ""
            if key == "style" and value:
                style = value
            elif key == "data-band" and value:
                band = value.strip().lower()
        height = _px(style, "height")
        top = _px(style, "top")
        white = bool(re.search(r"background\s*:\s*(?:#fff\b|#ffffff\b|white\b)", style, re.I))
        gradient = "linear-gradient" in style.lower()
        parent_kpi = bool(self.stack and self.stack[-1].get("kpi"))
        self.stack.append(
            {
                "watch": (white or gradient) and height is not None and height >= 240,
                "height": height or 0,
                "top": top,
                "text_top": None,
                "text_bottom": None,
                "explicit": False,
                "fill_top": None,
                "fill_height": None,
                "fill_text_bottom": None,
                "text_below_fill": False,
                "flow_chars_here": 0,
                "flow_blocks": 0,
                "flow_chars": 0,
                "kpi": band == "kpi" or parent_kpi,
                "content_imgs": 0,
            }
        )
        if tag.lower() == "img" and _img_is_content(attr, style):
            for ancestor in self.stack:
                ancestor["content_imgs"] += 1
        if not white and height is not None:
            # 记录祖先白卡里第一个非白填充块的绝对顶，用来判断文字是否落进底块区
            absolute = sum(f["top"] or 0 for f in self.stack)
            for ancestor in self.stack[:-1]:
                if ancestor["watch"] and ancestor["fill_top"] is None:
                    ancestor["fill_top"] = absolute
                    ancestor["fill_height"] = height
                    break

    def handle_data(self, data: str) -> None:
        if not data.strip() or not self.stack:
            return
        # 文字相对最近的定位祖先定位；把祖先链上所有 top 累加，得到相对槽的偏移
        top = sum(f["top"] or 0 for f in self.stack)
        current = self.stack[-1]
        owns_top = current["top"] is not None and not current["watch"]
        if current["top"] is None or current["watch"]:
            current["flow_chars_here"] += len(re.sub(r"\s+", "", data))
        for ancestor in self.stack:
            if not ancestor["watch"]:
                continue
            if ancestor["text_top"] is None:
                ancestor["text_top"] = top
            if owns_top:
                ancestor["explicit"] = True
                bottom = top + FLOW_LINE_PX
                if ancestor["text_bottom"] is None or bottom > ancestor["text_bottom"]:
                    ancestor["text_bottom"] = bottom
            if ancestor["fill_top"] is not None and top >= ancestor["fill_top"]:
                ancestor["text_below_fill"] = True
                relative = top - ancestor["fill_top"] + FLOW_LINE_PX
                ancestor["fill_text_bottom"] = (
                    relative
                    if ancestor["fill_text_bottom"] is None
                    else max(ancestor["fill_text_bottom"], relative)
                )

    def handle_endtag(self, tag: str) -> None:
        if not self.stack:
            return
        frame = self.stack.pop()
        chars = frame["flow_chars_here"]
        positioned = frame["top"] is not None and not frame["watch"]
        if chars and not positioned:
            if frame["watch"]:
                frame["flow_chars"] += chars
                frame["flow_blocks"] += 1
            else:
                for ancestor in self.stack:
                    if ancestor["watch"]:
                        ancestor["flow_chars"] += chars
                        ancestor["flow_blocks"] += 1
        if not frame["watch"]:
            return
        height = frame["height"]
        flow_px = _flow_fill_px(frame["flow_blocks"], frame["flow_chars"])
        explicit_reaches = False
        if frame["explicit"]:
            card_top = frame["top"] or 0
            reached = frame["text_bottom"] or 0
            explicit_reaches = reached - card_top >= height * 0.60
        flow_reaches = flow_px >= height * 0.60
        sparse_flow = bool(frame["flow_blocks"]) and not explicit_reaches and not flow_reaches
        # 空高卡 Hard 与文字块计数同一豁免：KPI 带、内容图不算空高。hollow 留白仍照记。
        flow_exempt = bool(frame.get("kpi") or frame.get("content_imgs"))
        if frame["text_top"] is None and not flow_reaches:
            self.hollow.append(height)
            if height >= EMPTY_TALL_MIN_H and frame["flow_blocks"] and not flow_exempt:
                self.flow_hollow.append(height)
            return
        if (frame["explicit"] or frame["flow_blocks"]) and not explicit_reaches and not flow_reaches:
            self.hollow.append(height)
            if height >= EMPTY_TALL_MIN_H and sparse_flow and not flow_exempt:
                self.flow_hollow.append(height)
            return
        if frame["fill_top"] is not None and not frame["text_below_fill"]:
            self.hollow.append(height)
            return
        # 浅底块几乎顶到卡底，但块内文字贴顶、块尾仍是空的
        if (
            frame["fill_top"] is not None
            and frame["text_below_fill"]
            and frame["fill_height"] is not None
            and frame["fill_top"] + frame["fill_height"] >= frame["height"] * 0.90
            and frame["fill_text_bottom"] is not None
            and frame["fill_height"] - frame["fill_text_bottom"] > frame["fill_height"] * 0.45
        ):
            self.hollow.append(height)


def _px(style: str, prop: str) -> int | None:
    match = re.search(rf"(?:^|;)\s*{prop}\s*:\s*(\d+)\s*px", style, re.I)
    if not match:
        return None
    return int(match.group(1))


def _bare_num(style: str, prop: str) -> int | None:
    """读到 ``prop:N`` 且无 ``px`` 时的裸数字；已有 ``Npx`` 则返回 None。"""
    if _px(style, prop) is not None:
        return None
    match = re.search(rf"(?:^|;)\s*{prop}\s*:\s*(\d+)\s*(?:;|$)", style, re.I)
    if not match:
        return None
    return int(match.group(1))


def bare_coord_unit_errors(inner: str) -> list[str]:
    """绝对定位主块缺 ``px`` → Hard（OPT-TE-26）。

    ``main_blocks`` / 铺满门只认 ``Npx``；缺单位时整块被丢弃，密度门会静默
    ``return []`` 或把 ``left`` 当成 0 误报重叠。此处显式点名，禁止空放行。
    """
    props = ("top", "left", "width", "height")
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        bare = [prop for prop in props if _bare_num(style, prop) is not None]
        if not bare:
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        if width is None:
            width = _bare_num(style, "width")
        if height is None:
            height = _bare_num(style, "height")
        # 与 main_blocks 同门槛：只拦会被计成主块的框
        if width is None or height is None or width < 200 or height < 48:
            continue
        joined = "/".join(bare)
        return [f"主块未计入：{joined} 须写 Npx（禁 top:0 / left:48 无单位）"]
    return []


def slide_shell_errors(html: str) -> list[str]:
    """内容页缺完整 slide 壳的**结构性**缺失 → Hard。

    质量档 c*.html 必须是完整文档（以 ``html/shells/<id>.html`` 为骨架）：
    ``.slide`` 壳（模板色阶注入与 content.css 色阶选择器都挂在它上面）+
    ``#slot`` 槽。只写槽内片段时样式全丢、壳层页题/页码缺失——几何审计
    只看槽内坐标会静默放行，此处显式拦截。

    content.css 引用缺失**不**在此 Hard：组装器会把模板色阶内联进
    ``.slide``（refresh_content_pages），部分夹具/旧工程也不引 css；
    该情况由 validate 循环记 QA_OPEN 提示。
    """
    errors: list[str] = []
    if not re.search(r'<div\s+class="slide"', html, re.I):
        errors.append(
            "内容页缺 .slide 壳：以 html/shells/<模板id>.html 为骨架写整页"
            "（引 ../chrome/content.css + .slide + #slot），禁止只写槽内片段"
        )
    if not re.search(r'<div id="slot"', html, re.I):
        errors.append("内容页缺 #slot 槽容器：槽外内容会被壳层审计漏计")
    return errors


def _content_css_token_classes() -> list[str]:
    """从技能自带 chrome/content.css 解析令牌类清单（单一事实源，不手抄）。

    content.css 更新新增令牌时此处自动跟随，无需同步改脚本。解析失败
    （文件缺失/损坏）时返回空清单 → 检查退化为「未链 css」软提示，不误伤。
    """
    css_path = SKILL / "html" / "chrome" / "content.css"
    try:
        css = css_path.read_text(encoding="utf-8")
    except OSError:
        return []
    tokens = set()
    for sel in re.findall(r'\.([A-Za-z][\w-]*)', css):
        tokens.add(sel)
    # 样式令牌（非状态类）白名单外排除：状态类如 slide-header 是结构类，也
    # 属于令牌；此处不排除任何类，含 svg/fill 等以 .foo 形式出现的都在内。
    return sorted(tokens)


# 解析一次并缓存（脚本单进程生命周期内 content.css 不变）。
_CONTENT_CSS_TOKENS: list[str] | None = None

# 结构类：壳层必备（slide/slide-header/title/page-no/#slot），由壳模板或
# refresh_content_pages 的内联注入保证样式，未链 css 时不构成「样式丢失」。
_STRUCTURAL_CLASSES = frozenset({"slide", "slide-header", "title", "page-no"})


def content_css_tokens() -> list[str]:
    global _CONTENT_CSS_TOKENS
    if _CONTENT_CSS_TOKENS is None:
        _CONTENT_CSS_TOKENS = _content_css_token_classes()
    return _CONTENT_CSS_TOKENS


def slide_css_usage_errors(html: str) -> tuple[list[str], list[str]]:
    """内容页 content.css 依赖分级检查 → (hard_errors, qa_hints)。

    已链 content.css → 全放行。未链时按「用了令牌类却没有可用定义」分级：

    - 用了令牌类且既未链接也未内联定义 → **Hard**：样式必然丢失
      （如 .icon-seat 无座位尺寸/对齐，图标错位；.card-white 无底色）。
    - 用了令牌类且全部有内联定义 → QA 提示：基础样式在，但模板特化
      规则（如 beta 阴影、report 卡圆角）可能缺，提示确认。
    - 完全未用令牌类 → 静默通过：自足页不产生提示噪音。
    """
    if re.search(r'chrome/content\.css', html, re.I):
        return [], []
    body = re.sub(r'<(script|style)\b[^>]*>.*?</\1>', '', html, flags=re.I | re.S)
    # style 块单独留存（不剔除），用于内联定义检查。
    style_blocks = ' '.join(
        re.findall(r'<style\b[^>]*>(.*?)</style>', html, flags=re.I | re.S)
    )
    tokens = content_css_tokens()
    if not tokens:
        # 清单不可用时退化为软提示，不误伤。
        return [], [
            "内容页未引 ../chrome/content.css：请确认 .slide 内联样式已覆盖所用令牌"
        ]
    used = set()
    for attr in re.findall(r'class="([^"]*)"', body):
        used.update(
            cls
            for cls in attr.split()
            # 结构类由壳层保证 / 组装器注入，不参与「样式丢失」判定。
            if cls in tokens and cls not in _STRUCTURAL_CLASSES
        )
    if not used:
        # 未用令牌：自足页，静默通过（旧版对这类页也发提示，噪音）。
        return [], []
    missing = [
        cls
        for cls in sorted(used)
        if not re.search(r'[.#]' + re.escape(cls) + r'(?![\w-])', style_blocks)
    ]
    if missing:
        return [
            "内容页用了 content.css 令牌类但未链该文件且未内联定义："
            + ", ".join(missing)
            + " —— 样式必然丢失，请补 <link rel=\"stylesheet\" href=\"../chrome/content.css\">"
        ], []
    return [], [
        "内容页未引 ../chrome/content.css 但令牌已内联定义：模板特化样式"
        "（data-template 选择器）不生效，建议补链"
    ]


def focus_band_clip_risk_errors(inner: str) -> list[str]:
    """``data-band=focus`` 在 ``overflow:hidden`` 下内高预算超带高 → Hard（OPT-TE-27）。

    典型踩坑：底带 height:80 + 标题行 + 40px 胶囊被裁。flex 排胶囊本身不 Hard
    （现稿多页可用），但裁切风险必须在 ``--check-only`` 阶段点名。
    """
    errors: list[str] = []
    for match in re.finditer(
        r"<div\b([^>]*data-band\s*=\s*[\"']focus[\"'][^>]*)>",
        inner,
        re.I,
    ):
        attrs = match.group(1)
        style_m = re.search(r"style=\"([^\"]*)\"", attrs, re.I)
        if not style_m:
            continue
        style = style_m.group(1)
        if not re.search(r"overflow\s*:\s*hidden", style, re.I):
            continue
        band_h = _px(style, "height")
        if band_h is None:
            continue
        pad_y = 0
        pad_m = re.search(r"padding\s*:\s*([^;]+)", style, re.I)
        if pad_m:
            parts = [int(p) for p in re.findall(r"(\d+)\s*px", pad_m.group(1), re.I)]
            if len(parts) == 1:
                pad_y = parts[0] * 2
            elif len(parts) == 2:
                pad_y = parts[0] * 2
            elif len(parts) >= 3:
                pad_y = parts[0] + parts[2]
        # 取开标签后 1200 字符作底带片段（足够覆盖胶囊行）
        start = match.end()
        chunk = inner[start : start + 1200]
        child_heights = [
            int(h) for h in re.findall(r"height\s*:\s*(\d+)\s*px", chunk, re.I)
        ]
        pill_h = max((h for h in child_heights if 24 <= h <= 48), default=0)
        # 底带自身 display:flex + align-items → 标签与胶囊同一行
        single_row = bool(
            re.search(r"display\s*:\s*flex", style, re.I)
            and re.search(r"align-items\s*:\s*center", style, re.I)
        )
        if single_row:
            need = pad_y + max(pill_h, 24 if pill_h else 0)
        else:
            # 上标题、下胶囊两行（如 c10 边界门禁）
            label_h = 24
            gap = 8 if pill_h else 0
            need = pad_y + label_h + gap + pill_h
        if need > band_h:
            errors.append(
                f"底带 focus 内高预算约 {need}px > 带高 {band_h}px（overflow:hidden 会裁切胶囊）"
            )
            break
    return errors


def focus_band_flex_soft_warns(inner: str) -> list[str]:
    """底带用 flex 排胶囊 → Soft（建议改绝对定位，html2pptx 更稳）。"""
    if not re.search(r"data-band\s*=\s*[\"']focus[\"']", inner, re.I):
        return []
    if re.search(
        r"data-band\s*=\s*[\"']focus[\"'][^>]*>[^<]*<[^>]*display\s*:\s*flex",
        inner,
        re.I | re.S,
    ) or re.search(
        r"data-band\s*=\s*[\"']focus[\"'][^>]*style=\"[^\"]*display\s*:\s*flex",
        inner,
        re.I,
    ):
        return ["底带 focus 胶囊建议改绝对定位（flex 在 html2pptx 易丢位/裁切）"]
    return []


def _flow_fill_px(blocks: int, chars: int) -> int:
    """流式文字估算占高。短段落只有一两行，不算填满高卡。"""
    if blocks <= 0 and chars <= 0:
        return 0
    lines = max(blocks, (chars + FLOW_CHARS_PER_LINE - 1) // FLOW_CHARS_PER_LINE)
    return lines * FLOW_LINE_PX


def design_note_coord_cues(note: str) -> int:
    """``y=`` / 高 / 宽 坐标线索条数。不足 2 处为 Soft；空笔记仍 Hard。"""
    return len(_COORD_CUE_RE.findall(note or ""))


def _slot_visible_chars(inner: str) -> int:
    plain = re.sub(r"<[^>]+>", "", inner)
    plain = re.sub(r"\s+", "", plain)
    return len(plain)


def _slot_element_count(inner: str) -> int:
    return len(re.findall(r"<(?:div|span|p|h[1-6]|article|svg|line|path|polygon|polyline|circle|rect|ellipse|img)\b", inner, re.I))


def _slot_pill_count(inner: str) -> int:
    """短词胶囊：9999 全圆角标签，或高 24–40 的 mist 半高圆角块。"""
    count = 0
    for match in re.finditer(r"<(?:div|span)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if re.search(r"border-radius\s*:\s*9999px", style, re.I):
            count += 1
            continue
        height = _px(style, "height")
        radius = _px(style, "border-radius")
        if height is None or height < 24 or height > 40:
            continue
        if not re.search(r"#E8F0FE|#F0F5FF|#D4E4FC|var\(--mist\)", style, re.I):
            continue
        if radius is not None and radius >= max(10, height // 2 - 4):
            count += 1
    return count


def quality_structure_errors(inner: str, note: str = "") -> list[str]:
    """质量档铺满 Hard（SPEC §1.2.5）：白卡堆、空井、留白过大、底带缺失/实色。

    字数/元素/胶囊见 ``quality_density_soft_warns``，不在此 ERROR。
    """
    geom = len(re.findall(r"<(?:line|path|polygon|polyline|circle|rect|ellipse)\b", inner, re.I))
    numbers = len(re.findall(r">\s*0[1-9]\s*<", inner))
    whites = len(re.findall(r"background\s*:\s*(?:#fff\b|#ffffff\b|white\b)", inner, re.I))
    errors: list[str] = []
    if numbers < 2 and geom < 1:
        errors.append("质量档槽内没有序号，也没有图形")
    if whites >= 4 and geom < 6:
        errors.append("质量档仍是多张白卡片加少量连线")
    parser = _HollowCardParser()
    parser.feed(inner)
    if parser.hollow:
        errors.append("质量档白卡片内部留白过大")
    wells = _WellParser()
    wells.feed(inner)
    if wells.bad:
        errors.append("质量档浅底块是空井")
    errors.extend(bottom_band_errors(inner, note))
    errors.extend(solid_white_card_errors(inner))
    return errors


def quality_density_soft_warns(inner: str, note: str = "") -> list[str]:
    """SPEC §1.2.5 Soft：字数/元素/胶囊参考值；仅 WARN，禁止凑数返工。"""
    warns: list[str] = []
    chars = _slot_visible_chars(inner)
    if chars < QUALITY_SOFT_CHARS:
        warns.append(
            f"质量档槽内文字 {chars} < 参考 {QUALITY_SOFT_CHARS}（Soft）—"
            f"优先拆页或加大分区，禁止补写句子凑数"
        )
    elements = _slot_element_count(inner)
    if elements < QUALITY_SOFT_ELEMENTS:
        warns.append(
            f"质量档槽内元素 {elements} < 参考 {QUALITY_SOFT_ELEMENTS}（Soft）—"
            f"可加图标/连线；禁止空形状凑数，不因此打回"
        )
    warns.extend(bottom_band_soft_warns(inner, note))
    return warns


_TEXT_BOX_TAGS = frozenset(
    {
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "li",
        "label",
        "figcaption",
        "span",
        "td",
        "th",
        "div",
        "b",
        "strong",
    }
)


class _VisibleTextBoxCounter(HTMLParser):
    """带直接可见文字的文本块。嵌套标签各自计数，父级不因子级文字加一。"""

    def __init__(self) -> None:
        super().__init__()
        self.count = 0
        self._direct: list[bool] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._direct.append(False)

    def handle_data(self, data: str) -> None:
        if data.strip() and self._direct:
            self._direct[-1] = True

    def handle_endtag(self, tag: str) -> None:
        if not self._direct:
            return
        had = self._direct.pop()
        if had and tag.lower() in _TEXT_BOX_TAGS:
            self.count += 1


def _visible_text_boxes(inner: str) -> int:
    parser = _VisibleTextBoxCounter()
    parser.feed(inner)
    parser.close()
    return parser.count


def _smallish_shape_count(inner: str) -> int:
    """SVG 基本形，加上绝对定位的小块（宽≤160 或高≤80，大主卡除外）。"""
    count = len(
        re.findall(
            r"<(?:line|path|polygon|polyline|circle|rect|ellipse)\b",
            inner,
            re.I,
        )
    )
    for match in re.finditer(r"<(?:div|span)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        if width is not None and height is not None and width >= 200 and height >= 72:
            continue
        if width is None and height is None:
            continue
        if (width is not None and width <= 160) or (height is not None and height <= 80):
            count += 1
    return count


def quality_shape_volume_soft_warns(inner: str) -> list[str]:
    """OPT-TE-24b Soft：小形状少于 te23c 25，或文本框少于 18。仅 WARN。

    不足 25 时顺带写明约 40 只是追求。已达到 25 不再单独为 40 告警。
    """
    warns: list[str] = []
    shapes = _smallish_shape_count(inner)
    texts = _visible_text_boxes(inner)
    if shapes < TE23C_SMALL_SHAPES:
        warns.append(
            f"质量档小形状 {shapes} < te23c 参考 {TE23C_SMALL_SHAPES}（Soft）—"
            f"拆短标签、图标、连线；约 {SHAPE_ASPIRATION} 个只是追求。"
            f"禁止空形状凑数，不因此打回"
        )
    if texts < TE23C_TEXT_BOXES:
        warns.append(
            f"质量档文本框 {texts} < te23c 参考 {TE23C_TEXT_BOXES}（Soft）—"
            f"拆短标签；禁止补写句子凑数，不因此打回"
        )
    return warns


def quality_type_scale_soft_warns(inner: str, content_type: str = "") -> list[str]:
    """OPT-TE-20/23c Soft：大标题宜 ≥40；数据/KPI 数字宜 ≥48（条高须 ≥100，禁矮条裁切）。不 ERROR。"""
    sizes = {int(item) for item in re.findall(r"font-size\s*:\s*(\d+)\s*px", inner, re.I)}
    if not sizes:
        return []
    warns: list[str] = []
    if max(sizes) < 40:
        warns.append("质量档未见 ≥40px 标题档字号（Soft；大标题宜 40）")
    needs_kpi = content_type == "数据" or bool(
        re.search(r'data-role=["\']kpi["\']|class=["\'][^"\']*\bkpi\b', inner, re.I)
    )
    if needs_kpi and max(sizes) < 48:
        warns.append("数据/KPI 页未见 ≥48px 字号（Soft；条高≥100 时数字+标签须完整可见）")
    return warns


def bottom_band_errors(inner: str, note: str) -> list[str]:
    """底带 Hard：须有带（或豁免）且非实色深底；mist 渐变。胶囊个数见 Soft。"""
    if "底带豁免" in note and "源词不足" in note:
        tag = re.search(r"<[^>]*data-band=\"bottom\"[^>]*>", inner, re.I)
        if not tag:
            return ["质量档写了源词不足豁免但仍缺少底部信息带"]
        return []
    if "底带豁免" in note:
        return []
    tag = re.search(r"<[^>]*data-band=\"bottom\"[^>]*>", inner, re.I)
    if not tag:
        return ["质量档缺少底部信息带，且 design_note 未写底带豁免"]
    style = tag.group(0)
    errors: list[str] = []
    # var(--gradient-*) 引用与 linear-gradient 字面量等价（变量在 content.css
    # 里即渐变）；只认字面量会把 token 写法误判成实色。
    if not _bg_is_gradient(style):
        if re.search(r"#003E6E|#0A2540", style, re.I):
            errors.append("质量档底部信息带是实色深底")
        else:
            errors.append("质量档底部信息带不是 mist 渐变")
    return errors


def bottom_band_soft_warns(inner: str, note: str) -> list[str]:
    """胶囊个数 Soft（SPEC §1.2.5）。"""
    if "底带豁免" in note:
        return []
    tag = re.search(r"<[^>]*data-band=\"bottom\"[^>]*>", inner, re.I)
    if not tag:
        return []
    pills = _slot_pill_count(inner)
    if pills < QUALITY_SOFT_PILLS:
        return [
            f"质量档胶囊 {pills} < 参考 {QUALITY_SOFT_PILLS}（Soft）—"
            f"源词不足可 design_note 写「底带豁免：源词不足」；不因此打回"
        ]
    return []


class _WellParser(HTMLParser):
    """浅底块高过 120px、块内文字节点不超过 1 个，算空井。"""

    def __init__(self) -> None:
        super().__init__()
        self.stack: list[dict] = []
        self.bad = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        style = ""
        for key, value in attrs:
            if key == "style" and value:
                style = value
        height = _px(style, "height")
        mist = bool(re.search(r"#E8F0FE|#F0F5FF|#D4E4FC", style, re.I))
        self.stack.append({"well": bool(mist and height is not None and height > 120), "texts": 0})

    def handle_data(self, data: str) -> None:
        if not data.strip():
            return
        for frame in reversed(self.stack):
            if frame["well"]:
                frame["texts"] += 1
                break

    def handle_endtag(self, tag: str) -> None:
        if not self.stack:
            return
        frame = self.stack.pop()
        if frame["well"] and frame["texts"] <= 1:
            self.bad = True


ANATOMY_LAYOUTS = {"矩阵网格", "对比栏", "自由分区", "文本要点", "图标加文字"}


def anatomy_errors(inner: str) -> list[str]:
    """并列/网格/对比页六件套指引（SPEC §1.2.5 Soft）。调用方应 WARN，勿 ERROR。"""
    seats = 0
    bars = 0
    for match in re.finditer(r"<div\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        width = _px(style, "width")
        height = _px(style, "height")
        if (
            width is not None
            and height is not None
            and 40 <= width <= 48
            and 40 <= height <= 48
            and re.search(r"#E8F0FE|#F0F5FF|#D4E4FC", style, re.I)
        ):
            seats += 1
        if (
            width is not None
            and height is not None
            and 4 <= height <= 8
            and 24 <= width <= 120
            and re.search(r"#0070C0|#2B7DE9|var\(--main\)", style, re.I)
        ):
            bars += 1
    warns: list[str] = []
    if seats < 2:
        warns.append("质量档并列项缺少图标座（Soft）")
    if bars < 1:
        warns.append("质量档并列项缺少主色短条（Soft）")
    return warns


def anatomy_page_must_fix_warns(inner: str, layout_mode: str = "", logic: str = "") -> list[str]:
    """并列 / 流程 / 对比栏缺图标座，或流程、对比栏缺 SVG。

    Soft：写入 QA_OPEN，只记不改页（禁为 Soft 开改页/第4轮）。不因此整本 ERROR。胶囊个数不在这里。
    文案禁止「必改」——弱模型会把 Soft 当 Hard 返工。
    """
    blob = f"{layout_mode}|{logic}"
    if not any(key in blob for key in ("并列", "流程", "对比栏")):
        return []
    warns: list[str] = []
    if not re.search(r"icon-seat", inner, re.I):
        warns.append("Soft（只记不改页）：缺少 .icon-seat（并列/流程/对比栏）")
    if (("流程" in blob) or ("对比栏" in blob)) and not re.search(r"<svg\b", inner, re.I):
        warns.append("Soft（只记不改页）：流程/对比栏缺少 SVG")
    return warns


def _content_css_gradient_vars() -> frozenset[str]:
    """从技能自带 chrome/content.css 解析「值含渐变」的 CSS 变量名。

    页面写 ``background: var(--gradient-light)`` 与写 ``linear-gradient(...)``
    字面量等价（变量在 css 里就是渐变），检查器须两者都认，否则惩罚用
    token 的正确写法。css 更新时此处自动跟随，不手抄清单。
    """
    css_path = SKILL / "html" / "chrome" / "content.css"
    try:
        css = css_path.read_text(encoding="utf-8")
    except OSError:
        return frozenset()
    grads = set()
    for name, value in re.findall(r"--([\w-]+)\s*:\s*([^;}]+)", css):
        if "gradient" in value.lower():
            grads.add(name)
    return frozenset(grads)


_GRADIENT_VARS: frozenset[str] | None = None


def gradient_css_vars() -> frozenset[str]:
    global _GRADIENT_VARS
    if _GRADIENT_VARS is None:
        _GRADIENT_VARS = _content_css_gradient_vars()
    return _GRADIENT_VARS


def _bg_is_gradient(style: str) -> bool:
    """style 的 background 是否为渐变：字面量或渐变变量引用都算。"""
    if "gradient" in style.lower():
        return True
    grads = gradient_css_vars()
    if not grads:
        return False
    return any(
        re.search(r"var\(\s*--" + re.escape(name) + r"\s*\)", style, re.I)
        for name in grads
    )


def _warn_quality(prefix: str, items: list[str]) -> None:
    for item in items:
        print(f"WARN: {prefix}{item}", file=sys.stderr)
    if items:
        print(
            "ACT=CHECK=PASS_SOFT：WARN/QA_OPEN 禁止开改页回合、禁第4轮、禁反复 assemble；"
            "仅 stderr 含 ERROR: / CHECK=FAIL_HARD 才改本页（Hard≤3轮）；"
            "写页期禁整读 source_map/source/outline.json；页够则全量 assemble 一次",
            file=sys.stderr,
        )


def solid_white_card_errors(inner: str) -> list[str]:
    """主卡填充用色阶渐变。两张以上纯白主卡不算完成。"""
    whites = 0
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        if width is None or height is None or width < 280 or height < 72:
            continue
        # 渐变放行：字面量或 var(--gradient-*) 引用都算（同 bottom_band_errors）。
        if _bg_is_gradient(style):
            continue
        if re.search(r"background\s*:\s*(?:#fff\b|#ffffff\b|white\b)", style, re.I):
            whites += 1
    if whites >= 2:
        return ["质量档主卡仍是纯白底"]
    return []


def main_blocks(inner: str) -> list[tuple[int, int, int, int]]:
    """槽内主块 (top, bottom, left, width)。图标座和短条不计入。"""
    blocks: list[tuple[int, int, int, int]] = []
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        top = _px(style, "top")
        left = _px(style, "left")
        if width is None or height is None or top is None:
            continue
        # 宽门槛 200：四步流程卡约 268×200，若用 280 会漏计导致 h-flow 假「空疏」
        if width < 200 or height < 48:
            continue
        blocks.append((top, top + height, left if left is not None else 0, width))
    return blocks


def content_slot_height(template: str) -> int:
    """内容槽高度。权威是 themes/shell_geometry.json 的 chrome.content_h。"""
    data = json.loads((SKILL / "themes" / "shell_geometry.json").read_text(encoding="utf-8"))
    templates = data["templates"]
    entry = templates[template] if template in templates else templates.get("biz") or next(iter(templates.values()))
    return int(entry["chrome"]["content_h"])


_LAYER_NUMBER = re.compile(
    r"^(?:[（(]\d{1,2}[）)]|\d{1,2}[.、．]?|第[0-9一二三四五六七八九十]{1,3}[步项]?)"
)
_LAYER_NUMBER_ONLY = re.compile(
    r"^(?:[（(]?\d{1,2}[）).、．]?|第[0-9一二三四五六七八九十]{1,3}[步项]?|[一二三四五六七八九十])$"
)


def content_layer_gaps(inner: str) -> list[str]:
    """内容页要同时有编号、短标签、说明，且短标签与说明不是同一段。缺一层只记清单。"""
    cleaned = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", "", inner, flags=re.I | re.S)
    texts = [re.sub(r"\s+", "", piece) for piece in re.findall(r">([^<]+)<", cleaned)]
    texts = [text for text in texts if text]
    missing: list[str] = []
    if not any(_LAYER_NUMBER.match(text) for text in texts):
        missing.append("编号")
    # 短标签是 2–7 字，不能拿说明那一段兼充
    if not any(2 <= len(text) <= 7 and not _LAYER_NUMBER_ONLY.match(text) for text in texts):
        missing.append("短标签")
    if not any(len(text) >= 8 for text in texts):
        missing.append("说明")
    if not missing:
        return []
    return ["内容页缺少" + "、".join(missing)]


class _EmptyTallCardParser(HTMLParser):
    """高 ≥300px、文字块 ≤2、卡内无内容图 → 空高卡。

    ``[data-band=kpi]`` 及其子节点豁免。内容 ``<img>``（非小于 80px 的图标）豁免。
    图框旁的文字卡、KPI 条本身不在此列。
    """

    def __init__(self) -> None:
        super().__init__()
        self.stack: list[dict] = []
        self.bad_heights: list[int] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = {key: (value or "") for key, value in attrs}
        style = attr.get("style", "")
        height = _px(style, "height")
        width = _px(style, "width")
        band = attr.get("data-band", "").strip().lower()
        parent_kpi = bool(self.stack and self.stack[-1]["kpi"])
        self.stack.append(
            {
                "tag": tag.lower(),
                "height": height,
                "width": width,
                "kpi": band == "kpi" or parent_kpi,
                "content_imgs": 0,
                "text_blocks": 0,
                "saw_text": False,
            }
        )
        if tag.lower() == "img" and _img_is_content(attr, style):
            for ancestor in self.stack:
                ancestor["content_imgs"] += 1

    def handle_data(self, data: str) -> None:
        if not data.strip() or not self.stack:
            return
        self.stack[-1]["saw_text"] = True

    def handle_endtag(self, tag: str) -> None:
        if not self.stack:
            return
        frame = self.stack.pop()
        own_text = frame["saw_text"] and frame["tag"] in _TEXT_BLOCK_TAGS
        blocks = frame["text_blocks"] + (1 if own_text else 0)
        if own_text:
            for ancestor in self.stack:
                ancestor["text_blocks"] += 1
        if frame["tag"] not in {"div", "article", "section"}:
            return
        height = frame["height"]
        if height is None or height < EMPTY_TALL_MIN_H:
            return
        if frame["kpi"] or frame["content_imgs"] > 0:
            return
        width = frame["width"]
        if width is not None and width < 160:
            return
        if blocks <= EMPTY_TALL_MAX_TEXT_BLOCKS:
            self.bad_heights.append(height)


def _img_is_content(attr: dict[str, str], style: str) -> bool:
    """小于 80px 的图标图不算内容图，不能拿来豁免空高卡。"""
    width = _px(style, "width")
    height = _px(style, "height")
    raw_w = attr.get("width", "")
    raw_h = attr.get("height", "")
    if width is None and raw_w.isdigit():
        width = int(raw_w)
    if height is None and raw_h.isdigit():
        height = int(raw_h)
    if width is not None and height is not None and width < 80 and height < 80:
        return False
    if width is not None and width < 80 and height is None:
        return False
    if height is not None and height < 80 and width is None:
        return False
    return True


def empty_tall_card_errors(inner: str) -> list[str]:
    """空高卡 Hard：高≥300 且文字块≤2 无图，或流式文字没有填满高卡。

    与 ``slot_density_errors`` 并列，由 ``validate`` 写入 errors。KPI 带与内容图豁免。
    """
    cards = _EmptyTallCardParser()
    cards.feed(inner)
    hollow = _HollowCardParser()
    hollow.feed(inner)
    errors: list[str] = []
    if cards.bad_heights:
        shown = "、".join(f"{item}px" for item in cards.bad_heights)
        errors.append(f"空高卡：高度≥300px 且文字块≤2、卡内无图（{shown}）")
    extra = [item for item in hollow.flow_hollow if item not in cards.bad_heights]
    if extra:
        shown = "、".join(f"{item}px" for item in extra)
        errors.append(f"空高卡：流式文字未填满高卡（{shown}）")
    return errors


def slot_density_errors(inner: str, slot_h: int = 548) -> list[str]:
    """区块间距、槽底留白、主区覆盖、左右同高。没有绝对定位主块时不查。"""
    blocks = main_blocks(inner)
    if not blocks:
        return []
    errors: list[str] = []
    min_top = min(block[0] for block in blocks)
    max_bottom = max(block[1] for block in blocks)
    bottom_gap = slot_h - max_bottom
    if bottom_gap > 50:
        errors.append(f"主内容区底端离槽底 {bottom_gap}px，超过 50px")
    intervals: list[list[int]] = []
    for top, bottom, _left, _width in sorted(blocks):
        if not intervals or top > intervals[-1][1]:
            intervals.append([top, bottom])
        else:
            intervals[-1][1] = max(intervals[-1][1], bottom)
    for index in range(len(intervals) - 1):
        gap = intervals[index + 1][0] - intervals[index][1]
        if gap > 100:
            errors.append(f"区块间距 {gap}px，超过 100px")
    span = max_bottom - min_top
    if span < int(slot_h * 0.70):
        errors.append(f"主内容区只覆盖 {span}px，不足槽高的七成")
    # 只对「高分栏主柱」查同顶同底；侧栏内多张短卡堆叠不触发（OPT-TE-22b）
    tall = [b for b in blocks if (b[1] - b[0]) >= int(slot_h * 0.55)]
    for index, left_block in enumerate(tall):
        for right_block in tall[index + 1 :]:
            overlap = min(left_block[1], right_block[1]) - max(left_block[0], right_block[0])
            if overlap < 40 or abs(left_block[2] - right_block[2]) < 40:
                continue
            if abs(left_block[0] - right_block[0]) > 16 or abs(left_block[1] - right_block[1]) > 16:
                errors.append("左右分栏没有同一顶、同一底")
                return errors
    return errors


def slot_overlap_errors(inner: str) -> list[str]:
    """主块矩形明显相交（非仅描边）→ Hard。防 KPI 条被白卡盖住一类严重错版。"""
    blocks = main_blocks(inner)
    if len(blocks) < 2:
        return []
    for index, a in enumerate(blocks):
        at, ab, al, aw = a
        ar = al + aw
        for b in blocks[index + 1 :]:
            bt, bb, bl, bw = b
            br = bl + bw
            ox = min(ar, br) - max(al, bl)
            oy = min(ab, bb) - max(at, bt)
            if ox > 24 and oy > 24:
                return [f"主块矩形相交约 {int(ox)}×{int(oy)}px（重叠错版）"]
    return []


def layout_signature(inner: str) -> str:
    """槽内主卡的列数和行带（粗粒度，供诊断）。相邻 Hard 用 skeleton_fingerprint。"""
    cards: list[tuple[int, int]] = []
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        top = _px(style, "top")
        if width is None or height is None or top is None:
            continue
        if width < 280 or height < 72 or height > 560:
            continue
        cards.append((top // 32, width // 80))
    if not cards:
        return "flat"
    bands = len({card[0] for card in cards})
    return f"{bands}b{len(cards)}n{cards[0][1]}w"


def skeleton_fingerprint(inner: str) -> str:
    """骨架指纹：主卡行带×宽高桶 + 是否有图/连线。相邻内容页相同 → Hard ERROR。

    比 layout_signature 更细，避免「三等宽卡墙」换文案仍过门。
    """
    cards: list[tuple[int, int, int]] = []
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        top = _px(style, "top")
        if width is None or height is None or top is None:
            continue
        if width < 280 or height < 72 or height > 560:
            continue
        cards.append((top // 48, width // 100, height // 80))
    has_img = 1 if re.search(r"<img\b", inner, re.I) else 0
    has_wire = 1 if (
        re.search(r"<line\b|<polygon\b|<polyline\b", inner, re.I)
        or has_arrow(inner)
    ) else 0
    if not cards:
        return f"flat|img{has_img}|wire{has_wire}"
    packed = ",".join(f"{b}:{w}x{h}" for b, w, h in sorted(cards))
    return f"n{len(cards)}|{packed}|img{has_img}|wire{has_wire}"


def visual_family_signature(inner: str) -> str:
    """视觉家族：高卡数（≥300）、近似列数、有无 KPI、有无图。

    比 ``skeleton_fingerprint`` 粗。微小 SVG 箭头不改变家族；相邻指纹 Hard 仍单独保留。
    """
    lefts: list[int] = []
    tall = 0
    for match in re.finditer(r"<(?:div|article|section)\b([^>]*)>", inner, re.I):
        blob = match.group(1)
        style_match = re.search(r'style="([^"]*)"', blob, re.I)
        if style_match is None:
            continue
        style = style_match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        if width is None or height is None:
            continue
        if width < 200 or height < 72 or height > 560:
            continue
        lefts.append(_px(style, "left") or 0)
        if height >= EMPTY_TALL_MIN_H:
            tall += 1
    cols = 0
    last: int | None = None
    for left in sorted(lefts):
        if last is None or left - last > 80:
            cols += 1
        last = left
    has_kpi = 1 if re.search(r'data-band\s*=\s*["\']kpi["\']', inner, re.I) else 0
    has_img = 1 if re.search(r"<img\b", inner, re.I) else 0
    return f"t{tall}c{cols}k{has_kpi}i{has_img}"


_CN_COL = {
    "一": 1,
    "单": 1,
    "两": 2,
    "二": 2,
    "双": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
}
_NOTE_COL_RE = re.compile(r"(?<!第)([一二两三四五六双单])\s*(?:张)?\s*(卡|列|栏)")


def _row_card_columns(inner: str) -> int:
    """同一行带上的主卡列数，取最宽的一行。门槛与视觉家族一致。"""
    rows: dict[int, list[int]] = {}
    for match in re.finditer(r"<(?:div|article|section)\b([^>]*)>", inner, re.I):
        blob = match.group(1)
        style_match = re.search(r'style="([^"]*)"', blob, re.I)
        if style_match is None:
            continue
        style = style_match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        if width is None or height is None:
            continue
        if width < 200 or height < 72 or height > 560:
            continue
        top = _px(style, "top") or 0
        left = _px(style, "left") or 0
        rows.setdefault(top // 48, []).append(left)
    best = 0
    for lefts in rows.values():
        cols = 0
        last: int | None = None
        for left in sorted(lefts):
            if last is None or left - last > 80:
                cols += 1
            last = left
        best = max(best, cols)
    return best


def _observed_card_columns(inner: str) -> set[int]:
    """视觉家族列数，以及主卡最宽一行的列数。0 表示没检出主卡。"""
    found: set[int] = set()
    row = _row_card_columns(inner)
    if row:
        found.add(row)
    match = re.search(r"c(\d+)", visual_family_signature(inner))
    if match:
        cols = int(match.group(1))
        if cols:
            found.add(cols)
    return found


def design_note_html_soft_warns(note: str, inner: str) -> list[str]:
    """笔记写了三卡/三列/两栏/双栏/四卡等，与槽内主卡列数不一致 → Soft。"""
    phrases: list[tuple[str, int]] = []
    seen: set[int] = set()
    for match in _NOTE_COL_RE.finditer(note or ""):
        count = _CN_COL[match.group(1)]
        if count in seen:
            continue
        seen.add(count)
        phrases.append((match.group(0), count))
    if not phrases:
        return []
    observed = _observed_card_columns(inner)
    expected = {count for _phrase, count in phrases}
    if observed & expected:
        return []
    shown = "/".join(phrase for phrase, _count in phrases)
    actual = _row_card_columns(inner)
    if actual == 0 and observed:
        actual = min(observed)
    return [
        f"design_note 写了{shown}，槽内主卡列数约为 {actual}（Soft）—"
        f"改卡片列数或改笔记，不因此打回"
    ]


ARROW_LAYOUTS = {"横向流程", "纵向时间线", "环形循环"}
CONNECTOR_LAYOUTS = ARROW_LAYOUTS | {"对比栏", "中心辐射", "树形层次"}


def parallel_logic_ratio_warns(logics: list[str]) -> list[str]:
    """质量档 Soft：并列主关系占比过高时提示换流程/层次/对比等。"""
    if len(logics) < 4:
        return []
    parallel = sum(1 for item in logics if item == "并列")
    ratio = parallel / len(logics)
    if ratio > 0.5:
        return [
            f"内容页 logic=并列 占比 {parallel}/{len(logics)}"
            f"（{ratio:.0%}）超过 50%，易成工厂卡墙；改用流程/层次/对比/辐射等"
        ]
    return []


def image_hang_ratio_warns(
    preference: str,
    image_option: str,
    pages_with_img: int,
    content_n: int,
) -> list[str]:
    """质量档清单：图文并重且为多配图时，挂图页占比低于 40% 记入清单。精简不计入。"""
    if content_n < 4:
        return []
    if image_option in ("", "none", "no", "不需要", "lite", "lite_candidates"):
        return []
    if preference not in ("balanced", "visual", "图文并重", "偏视觉"):
        return []
    ratio = pages_with_img / content_n
    if ratio < 0.4:
        return [
            f"挂图内容页 {pages_with_img}/{content_n}（{ratio:.0%}）低于 40%，记入清单。"
            f"已降级且未挂上的页不另找图补足"
        ]
    return []


def image_slot_geometry_warns(inner: str) -> list[str]:
    """质量档 Soft：挂图页图框宜达半幅/对开下限（OPT-TE-23）。

    半幅/主图类：图高≥280；对开/半幅意图：图宽≥520 或图高≥420。
    矮 inset 图（高&lt;200）冒充图文页 → WARN。
    """
    warns: list[str] = []
    if not re.search(r"<img\b", inner, re.I):
        return warns
    sizes: list[tuple[float, float]] = []
    for match in re.finditer(
        r"<(?:div|section|figure|article)\b[^>]*style=\"([^\"]*)\"[^>]*>\s*<img\b",
        inner,
        re.I | re.S,
    ):
        style = match.group(1)
        width = _px(style, "width")
        height = _px(style, "height")
        if width is not None and height is not None:
            sizes.append((width, height))
    # also img with inline width/height
    for match in re.finditer(r"<img\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        width = _px(style, "width")
        height = _px(style, "height")
        if width is not None and height is not None and width >= 200:
            sizes.append((width, height))
    if not sizes:
        return ["挂图页未检出带宽高的图框，宜用 .img-frame 绝对定位（高≥280）"]
    max_h = max(h for _w, h in sizes)
    max_w = max(w for w, _h in sizes)
    if max_h < 200:
        warns.append(f"挂图最大高度仅 {int(max_h)}px，禁止矮图冒充半幅（宜≥420 或顶图≥280）")
    elif max_h < 280:
        warns.append(f"挂图最大高度 {int(max_h)}px < 280，顶图/半幅宜加高并 object-fit:cover")
    if max_w < 520 and max_h < 420:
        warns.append(
            f"挂图最大宽 {int(max_w)}px、高 {int(max_h)}px，对开/半幅宜宽≥520 或高≥420"
        )
    return warns


def factory_wall_soft_warns(inner: str) -> list[str]:
    """质量档 Soft：同构卡墙几何（重复 icon path / 统一战略条 y / 等宽三卡）。

    不升 Hard；与 skeleton_fingerprint 相邻 Hard 互补，抓单页内部工厂感。
    """
    warns: list[str] = []
    paths = re.findall(r'<path\b[^>]*\bd=["\']([^"\']+)["\']', inner, re.I)
    if len(paths) >= 3:
        from collections import Counter

        common = Counter(paths).most_common(1)
        if common and common[0][1] >= 3:
            warns.append(
                f"同构卡墙：同一 icon path 重复 {common[0][1]} 次，宜换语义图标"
            )
    focus_tops: list[int] = []
    for match in re.finditer(
        r'<(?:div|section)\b[^>]*(?:data-band=["\']focus["\']|band-focus)[^>]*style=["\']([^"\']*)["\']',
        inner,
        re.I,
    ):
        top = _px(match.group(1), "top")
        if top is not None:
            focus_tops.append(int(top))
    # also style-first then class
    for match in re.finditer(
        r'<(?:div|section)\b[^>]*style=["\']([^"\']*)["\'][^>]*(?:data-band=["\']focus["\']|band-focus)',
        inner,
        re.I,
    ):
        top = _px(match.group(1), "top")
        if top is not None:
            focus_tops.append(int(top))
    cards: list[tuple[int, int, int]] = []
    for match in re.finditer(r"<(?:div|article)\b[^>]*style=\"([^\"]*)\"", inner, re.I):
        style = match.group(1)
        if not re.search(r"position\s*:\s*absolute", style, re.I):
            continue
        width = _px(style, "width")
        height = _px(style, "height")
        top = _px(style, "top")
        left = _px(style, "left")
        if width is None or height is None or top is None or left is None:
            continue
        if width < 280 or height < 72 or height > 560:
            continue
        cards.append((int(left), int(top), int(width)))
    if len(cards) == 3:
        widths = {c[2] // 20 for c in cards}
        tops = {c[1] // 16 for c in cards}
        if len(widths) == 1 and len(tops) == 1:
            warns.append("同构卡墙：等宽三卡同顶，宜改列数/错落或换主区样式填充")
    if not re.search(
        r"card-blue|data-card=[\"'](?:blue|solid)[\"']|data-band=[\"'](?:kpi|focus)[\"']|"
        r"band-kpi|band-focus",
        inner,
        re.I,
    ):
        # 仅当有多卡时提示缺主色组件
        if len(cards) >= 2:
            warns.append(
                "主区样式组件未落地：多卡页宜含 .card-blue / data-band=kpi|focus 之一"
            )
    return warns


NOTE_AXES = {
    "布局框架": ("网格", "分栏", "流程", "时间线", "辐射", "层次", "棱锥", "图文", "主图"),
    # OPT-TE-20：先匹配长词，避免「左右」类前缀误伤（当前词表互不前缀包含）
    "主区样式": (
        "上KPI横排",
        "底战略条",
        "左白右蓝",
        "主色满幅带",
        "浅底分区",
        "左右对开",
        "白卡组",
    ),
    "视觉重心": ("偏左", "居中", "偏右", "偏上", "偏下"),
}


def has_arrow(inner: str) -> bool:
    if re.search(r'data-shape="arrow"', inner):
        return True
    if re.search(r"<polygon\b", inner, re.I):
        return True
    return bool(
        re.search(r"transparent", inner, re.I)
        and re.search(r"border-(?:left|right|top|bottom)\s*:[^;\"']*solid", inner, re.I)
    )


def note_axes(note: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for key, values in NOTE_AXES.items():
        for value in values:
            if f"{key}：{value}" in note or f"{key}:{value}" in note:
                found[key] = value
                break
    return found


def content_type_errors(content_type: str, layout_mode: str, logic: str) -> list[str]:
    if content_type not in CONTENT_LAYOUTS:
        return ["content_type 不在规定集合里"]
    special = TEXT_LOGIC_LAYOUT.get(logic)
    if content_type == "文本" and special:
        if layout_mode != special:
            return [f"logic 为{logic}时版式应为{special}"]
        return []
    if layout_mode in set(TEXT_LOGIC_LAYOUT.values()):
        return ["该版式只在文本子类型且 logic 为层次、辐射或棱锥时使用"]
    if layout_mode not in CONTENT_LAYOUTS[content_type]:
        return [f"{content_type}不能用版式{layout_mode}"]
    return []


def _nearest_ladder_size(size: int, ladder: set[int]) -> str:
    """给阶梯外字号附最近合法值，写手一次改对（如 19 → 18 或 20）。"""
    candidates = sorted(ladder)
    best = min(abs(item - size) for item in candidates)
    nearest = sorted(item for item in candidates if abs(item - size) == best)
    return " 或 ".join(str(item) for item in nearest)


def font_errors(mode: str, inner: str) -> list[str]:
    errors: list[str] = []
    sizes = {int(item) for item in re.findall(r"font-size\s*:\s*(\d+)\s*px", inner, re.I)}
    if mode == "quality":
        for size in sorted(item for item in sizes if item not in QUALITY_FONTS):
            errors.append(
                f"质量档字号 {size}px 不在阶梯内（改 {_nearest_ladder_size(size, QUALITY_FONTS)}）"
            )
        return errors
    for size in sorted(item for item in sizes if item not in FAST_FONTS):
        errors.append(
            f"快速档字号 {size}px 不在规定档里（改 {_nearest_ladder_size(size, FAST_FONTS)}）"
        )
    seen: set[str] = set()
    for tag in re.findall(r"<p\b[^>]*>", inner, re.I):
        match = re.search(r"font-size\s*:\s*(\d+)\s*px", tag, re.I)
        if not match:
            continue
        size = int(match.group(1))
        if 'data-shape="stat"' in tag:
            if size not in FAST_STAT_FONTS:
                seen.add(f"统计数字是 {size}px，只能是 36、48、60 或 72")
        elif size not in FAST_BODY_FONTS:
            seen.add(f"正文或图注是 {size}px，只能是 10、12、14、16")
    for tag in re.findall(r"<h3\b[^>]*>", inner, re.I):
        match = re.search(r"font-size\s*:\s*(\d+)\s*px", tag, re.I)
        if match and int(match.group(1)) not in FAST_TITLE_FONTS:
            seen.add(f"卡片标题是 {match.group(1)}px，只能是 14、16、20 或 24")
    errors.extend(sorted(seen))
    return errors


def fill_edge_errors(report: list) -> list[str]:
    """转换报告里文字压到实心块边缘的条数。记入 qa-issues，不因此撤掉已生成的 PPTX。"""
    errors: list[str] = []
    for page in report:
        if not isinstance(page, dict):
            continue
        name = str(page.get("page") or "")
        warned = page.get("warned")
        if not isinstance(warned, list):
            continue
        for item in warned:
            if not isinstance(item, dict):
                continue
            reason = str(item.get("reason") or "")
            if "text crosses fill edge" in reason:
                errors.append(f"{name}: {reason}" if name else reason)
    return errors


def fast_missing_marker(inner: str) -> bool:
    if re.search(r"<(?:line|polygon|polyline|path)\b", inner, re.I):
        return False
    if re.search(r"border-(?:left|top)\s*:", inner, re.I):
        return False
    if re.search(r"<img\b", inner, re.I):
        return False
    if re.search(r'data-shape="', inner):
        return False
    return True


def fast_visual_recipe_errors(inner: str) -> list[str]:
    """快速档每页：mist 浅卡 + 实心主色卡 + 卡阴影。"""
    errors: list[str] = []
    if not re.search(r"#F0F5FF|#E8F0FE|#D4E4FC", inner, re.I):
        errors.append("快速档缺少 mist 浅卡")
    if not re.search(
        r"background\s*:\s*var\(--main\)|background-color\s*:\s*var\(--main\)",
        inner,
        re.I,
    ):
        errors.append("快速档缺少实心主色强调卡")
    if not re.search(r"box-shadow\s*:", inner, re.I):
        errors.append("快速档缺少卡阴影")
    return errors


def fast_copy_density_errors(inner: str) -> list[str]:
    """OPT-TE-11：快速档字量/行数地板（追密度）。

    纯文本槽地板 180；含 `<img` 的图文半槽地板 140。禁半句省略号；禁未替换占位。
    """
    errors: list[str] = []
    plain = re.sub(r"<[^>]+>", "", inner)
    plain = re.sub(r"\s+", "", plain)
    chars = len(re.findall(r"[\u4e00-\u9fffA-Za-z0-9]", plain))
    floor = 140 if re.search(r"<img\b", inner, re.I) else 180
    if chars < floor:
        errors.append(f"快速档槽内可见字过少（{chars}<{floor}），须保留导语与多行短要点")
    lines = len(re.findall(r"<(?:p|li)\b", inner, re.I))
    min_lines = 6 if re.search(r"<img\b", inner, re.I) else 8
    if lines < min_lines:
        errors.append(f"快速档卡内要点行过少（{lines}<{min_lines}），每栏目宜≥4 行")
    if re.search(r">\s*导语\s*<", inner):
        errors.append("快速档导语占位未替换")
    if re.search(r">\s*要点\s*<", inner) or re.search(r">\s*标题\s*<", inner):
        errors.append("快速档仍有未替换的标题/要点占位")
    if "…" in plain or "..." in plain:
        errors.append("快速档说明性文字含省略号截断")
    # 绝对宽超槽（常见 1200+ 边）且未用 max-width:100% 时易溢出
    for match in re.finditer(r"width\s*:\s*(\d+)px", inner, re.I):
        if int(match.group(1)) > 1200:
            errors.append(f"快速档槽内元素宽度 {match.group(1)}px 超过槽宽，易溢出")
            break
    return errors


_TEXT_TYPES = frozenset({"文本"})
_VISUAL_TYPES = frozenset({"图文", "数据", "对比", "时间线", "图片展示"})
_CHARTISH = frozenset({"数据", "对比", "时间线"})


def presentation_preference_errors(
    preference: str, content_types: list[str]
) -> list[str]:
    """按内容页 content_type 占比硬拦 text/chart/balanced。"""
    if preference in {"", "agent"} or not content_types:
        return []
    total = len(content_types)
    text_n = sum(1 for item in content_types if item in _TEXT_TYPES)
    chart_n = sum(1 for item in content_types if item in _CHARTISH)
    visual_n = sum(1 for item in content_types if item in _VISUAL_TYPES)
    errors: list[str] = []
    if preference == "text":
        if text_n / total < 0.6:
            errors.append(
                f"presentation_preference=text 要求文本类内容页≥60%，当前 {text_n}/{total}"
            )
        if chart_n / total > 0.4:
            errors.append(
                f"presentation_preference=text 要求图表类≤40%，当前 {chart_n}/{total}"
            )
    elif preference == "chart":
        if chart_n / total < 0.6:
            errors.append(
                f"presentation_preference=chart 要求数据/对比/时间线≥60%，当前 {chart_n}/{total}"
            )
        for index in range(1, len(content_types)):
            if (
                content_types[index] in _TEXT_TYPES
                and content_types[index - 1] in _TEXT_TYPES
            ):
                errors.append(
                    f"presentation_preference=chart 禁止连续纯文本要点（P{index}–P{index + 1}）"
                )
                break
    elif preference == "balanced":
        if visual_n < 1 and total >= 2:
            errors.append(
                "presentation_preference=balanced 至少要有一页图文/数据/对比/时间线/图片展示"
            )
        run = 0
        for index, item in enumerate(content_types, 1):
            if item in _TEXT_TYPES:
                run += 1
                if run > 2:
                    errors.append(
                        f"presentation_preference=balanced 纯文本侧不得连续超过两页（至 P{index}）"
                    )
                    break
            else:
                run = 0
    return errors


def image_option_errors(
    option: str,
    pages_with_img: int,
    *,
    material_count: int = 0,
) -> list[str]:
    """按配图方案核对挂图内容页数。源图与生图都计入。

    lite / lite_candidates：上限 2 Soft；有料却零挂 Soft。
    multi：整本零挂 Soft。调用方一律进 qa，**不升 Hard**。
    """
    if option in {"", "none"}:
        if pages_with_img > 0:
            return [f"image_option=none 但有 {pages_with_img} 个内容页挂了图"]
        return []
    if option in {"lite", "lite_candidates"}:
        if pages_with_img > 2:
            return [
                f"image_option={option} 最多 2 个内容页挂图（源图与生图合计），当前 {pages_with_img}"
            ]
        if pages_with_img == 0 and material_count > 0:
            return [
                f"image_option={option} 材料图可用 {material_count} 张但挂图内容页=0 — "
                f"宜挂 1–2 个内容页（page.images / section.img）；开场强调即可，不挡发布"
            ]
        return []
    if option in {"multi", "multi_candidates"} and pages_with_img == 0:
        return [
            f"image_option={option} 当前挂图内容页=0 — "
            "宜写 image-plan 并为合适页挂源图/生图；开场强调即可，不挡发布"
        ]
    return []


def _material_image_count(project: Path) -> int:
    """工程 images/ 根下可用材料图张数（不含 _unused）。"""
    root = project / "images"
    if not root.is_dir():
        return 0
    exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
    return sum(
        1
        for p in root.iterdir()
        if p.is_file() and p.suffix.lower() in exts
    )


class _TallCardParser(HTMLParser):
    """卡高达到 360px 且文字节点少：白底空卡拒；mist/主色实心卡允许 2 文节点。"""

    def __init__(self) -> None:
        super().__init__()
        self.stack: list[dict] = []
        self.bad = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        style = ""
        for key, value in attrs:
            if key == "style" and value:
                style = value
        height = _px(style, "height")
        filled = bool(
            re.search(r"#E8F0FE|#F0F5FF|#D4E4FC|var\(--main\)|#0070C0|#2B7DE9", style, re.I)
            or "linear-gradient" in style.lower()
        )
        self.stack.append(
            {
                "tall": height is not None and height >= 360,
                "filled": filled,
                "texts": 0,
            }
        )

    def handle_data(self, data: str) -> None:
        if not data.strip():
            return
        for frame in self.stack:
            if frame["tall"]:
                frame["texts"] += 1

    def handle_endtag(self, tag: str) -> None:
        if not self.stack:
            return
        frame = self.stack.pop()
        if not frame["tall"]:
            return
        need = 2 if frame["filled"] else 3
        if frame["texts"] < need:
            self.bad = True


def fast_layout_errors(layout_mode: str, inner: str) -> list[str]:
    errors: list[str] = []
    tall = _TallCardParser()
    tall.feed(inner)
    if tall.bad:
        errors.append("快速档卡片过高且几乎没有文字")
    if re.search(r"<img\b", inner, re.I) and not re.search(r"<article\b", inner, re.I):
        errors.append("配图页有图但没有步骤文字")
    if re.search(r">\s*要点\s*<", inner) or re.search(r">\s*图注\s*<", inner):
        errors.append("快速档还有未替换的占位")
    if re.search(r"border-radius\s*:\s*10px", inner, re.I):
        errors.append("快速档还留着 10px 圆角")
    plain = re.sub(r"<[^>]+>", "", inner)
    if "…" in plain or "..." in plain:
        errors.append("步骤或命令被省略号截断")
    if layout_mode in ARROW_LAYOUTS and not has_arrow(inner):
        errors.append("流程页缺少箭头")
    articles = len(re.findall(r"<article\b", inner, re.I))
    if layout_mode in {"图文对开", "双栏", "半幅大图", "主图", "图片网格"} and not re.search(
        r"<img\b", inner, re.I
    ):
        errors.append("配图页缺少 img")
    if re.search(r'<img\b[^>]*\bsrc="[^"]+"', inner, re.I):
        if not re.search(r"aspect-ratio\s*:", inner, re.I):
            errors.append("配图页图框没有按文件比例写 aspect-ratio")
        elif re.search(r"aspect-ratio\s*:\s*1\s*/\s*1\b", inner, re.I):
            errors.append("配图页还留着占位比例 1/1")
        if layout_mode in {"图文对开", "双栏", "半幅大图", "主图"}:
            if re.search(r"align-self\s*:\s*start", inner, re.I) or re.search(
                r"height\s*:\s*320px", inner, re.I
            ):
                errors.append("图框没有铺满所在列")
            elif not re.search(r"flex\s*:\s*1|height\s*:\s*100%", inner, re.I):
                errors.append("图框没有铺满所在列")
    if layout_mode == "矩形条":
        bars = len(re.findall(r'data-shape="bar"', inner))
        if bars < 2 or bars > 6:
            errors.append(f"矩形条需要 2 到 6 条，当前 {bars} 条")
        return errors
    if layout_mode == "大号数字":
        stats = len(re.findall(r'data-shape="stat"', inner))
        if stats < 1 or stats > 4:
            errors.append(f"大号数字需要 1 到 4 个，当前 {stats} 个")
        return errors
    if layout_mode == "图片网格":
        images = len(re.findall(r"<img\b", inner, re.I))
        if images not in {4, 6}:
            errors.append(f"图片网格需要 4 张或 6 张，当前 {images} 张")
        return errors
    if layout_mode == "主图":
        if articles < 1:
            errors.append("主图页缺少步骤文字")
        return errors
    if layout_mode in {"图文对开", "双栏", "半幅大图"}:
        if articles != 1:
            errors.append(f"{layout_mode}需要 1 个文字格")
        return errors
    allowed = FAST_CELLS.get(str(layout_mode))
    if allowed and articles and articles not in allowed:
        shown = "或".join(str(count) for count in sorted(allowed))
        errors.append(f"格子数 {articles} 与版式要求的 {shown} 不一致")
    return errors


_IMG_SRC_RE = re.compile(r'<img\b[^>]*\bsrc=["\']([^"\']+)["\']', re.I)


def _resolve_project_image(project: Path, name: str) -> Path | None:
    """选用列：带目录就只认这个路径；只有文件名时才在三个内容图目录里找。"""
    raw = (name or "").strip().strip("`").strip()
    if not raw or raw in {"—", "-", "无", "N/A", "n/a"}:
        return None
    norm = raw.replace("\\", "/")
    if "/" in norm:
        return _find_content_image(project, norm)
    base = Path(norm).name
    if not base or base in {".", ".."}:
        return None
    for folder in (
        project / "images",
        project / "generated",
        project / ".temp" / "generated",
    ):
        candidate = folder / base
        if candidate.is_file():
            return candidate
    return None


_PLAN_PAGE_RE = re.compile(r"^P?\s*(\d+)\b", re.IGNORECASE)
_PLAN_IMG_RE = re.compile(
    r"(?:images/|\.\./images/)?([^\s|/]+\.(?:png|jpe?g|webp|gif|bmp))",
    re.IGNORECASE,
)


def _parse_plan_page_num(cell: str) -> int | None:
    """接受 ``5`` / ``P5`` / ``P5 标题``。"""
    text = str(cell or "").strip()
    if text.isdigit():
        return int(text)
    m = _PLAN_PAGE_RE.match(text)
    return int(m.group(1)) if m else None


def _basename_from_plan_cell(cell: str) -> str:
    text = str(cell or "").strip().replace("\\", "/")
    if not text or text in {"-", "—", "n/a", "N/A"}:
        return ""
    m = _PLAN_IMG_RE.search(text)
    if m:
        return Path(m.group(1)).name
    name = Path(text).name
    return name if "." in name else ""


def parse_image_plan_rows(project: Path) -> dict[int, dict[str, str]]:
    """``.temp/image-plan.md`` → {页码: status/chosen/source}。

    兼容两套表头：
    - 规范 10 列：页码|主题|…|状态|选用|落选|来源
    - 弱模型短表：页|槽位|来源|图片|状态（页列可为 ``P5 标题``）
    """
    path = project / ".temp" / "image-plan.md"
    if not path.is_file():
        return {}
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return {}
    out: dict[int, dict[str, str]] = {}
    header: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if not cells:
            continue
        # 表头行
        joined = "|".join(cells).lower()
        if "页" in cells[0] or "page" in cells[0].lower() or "页码" in joined:
            if set(cells) <= {"-", "—", ":---", ":---:"} or all(
                c.startswith(":") or c.replace("-", "") == "" for c in cells
            ):
                continue
            if any(k in joined for k in ("主题", "槽位", "状态", "选用", "图片", "来源")):
                header = [c.lower() for c in cells]
                continue
        if all(set(c) <= set("-: ") for c in cells):
            continue
        page_n = _parse_plan_page_num(cells[0])
        if page_n is None:
            continue
        status = ""
        chosen = ""
        source = ""
        if header:
            for i, h in enumerate(header):
                if i >= len(cells):
                    break
                val = cells[i]
                if "状态" in h or h == "status":
                    status = val
                elif "选用" in h or h in {"chosen", "file", "img"}:
                    # 选用列是最强信号。含「图片」但带「描述」的列（图片内容描述）
                    # 是文案不是文件名——曾抢先污染 chosen，把真选用列挡在门外。
                    if not chosen:
                        chosen = _basename_from_plan_cell(val) or val
                elif "来源" in h or h == "source":
                    source = val
            if not chosen:
                for i, h in enumerate(header):
                    # 短表「图片」列兜底；「图片内容描述」（含"描述"）跳过
                    if i < len(cells) and "图片" in h and "描述" not in h:
                        chosen = _basename_from_plan_cell(cells[i])
                        break
        else:
            # 无表头：规范 10 列 或 短表 5 列
            if len(cells) >= 8 and cells[0].isdigit():
                status = cells[6] if len(cells) > 6 else ""
                chosen = _basename_from_plan_cell(cells[7] if len(cells) > 7 else "")
                source = cells[9] if len(cells) > 9 else ""
            else:
                # 短表：页 | 槽位 | 来源 | 图片 | 状态
                source = cells[2] if len(cells) > 2 else ""
                chosen = _basename_from_plan_cell(cells[3] if len(cells) > 3 else "")
                status = cells[4] if len(cells) > 4 else ""
                if not chosen:
                    for cell in cells[1:]:
                        hit = _basename_from_plan_cell(cell)
                        if hit:
                            chosen = hit
                            break
        if chosen and not _basename_from_plan_cell(chosen):
            # 非路径占位（「已挂」写错列）丢掉
            if "挂" in chosen or chosen in {"配图", "材料图", "生图"}:
                chosen = ""
            else:
                chosen = _basename_from_plan_cell(chosen)
        topic = ""
        if header:
            for i, h in enumerate(header):
                if i < len(cells) and ("主题" in h or "title" in h or "页" == h):
                    # 页列若含标题（P5 市场规模）已在 cells[0]
                    pass
                if i < len(cells) and ("主题" in h or h in {"topic", "title"}):
                    topic = cells[i]
                    break
        if not topic:
            # ``P5 市场规模与预测`` → 主题
            rest = _PLAN_PAGE_RE.sub("", cells[0], count=1).strip()
            topic = rest
        out[page_n] = {
            "status": status,
            "chosen": chosen,
            "source": source,
            "topic": topic,
        }
    return out


def parse_image_plan_chosen(project: Path) -> dict[int, str]:
    """``.temp/image-plan.md`` → {页码: 选用文件名}（空选用也占位）。"""
    return {page: row["chosen"] for page, row in parse_image_plan_rows(project).items()}


_CHROME_TYPES = frozenset(
    {
        "cover",
        "toc",
        "ending",
        "end",
        "closing",
        "封面",
        "目录",
        "结束页",
        "尾页",
    }
)


def _is_chrome_outline_page(page: dict) -> bool:
    pt = str(page.get("page_type") or page.get("type") or "").strip().lower()
    if pt in _CHROME_TYPES:
        return True
    motif = str(page.get("page_motif") or "").strip().lower()
    return motif in {"cover", "toc", "ending"}


def _content_abs_indices(pages: list) -> list[int]:
    return [
        i
        for i, page in enumerate(pages, 1)
        if isinstance(page, dict) and not _is_chrome_outline_page(page)
    ]


def _resolve_plan_page_index(pages: list, plan_page: int, topic: str = "") -> int | None:
    """plan 页码 → outline 绝对下标。

    兼容：Agent 写绝对页（含封面）与 ``image_plan.py`` 内容页从 1 起编。
    """
    if plan_page < 1 or not pages:
        return None
    if plan_page <= len(pages):
        page = pages[plan_page - 1]
        if isinstance(page, dict) and not _is_chrome_outline_page(page):
            return plan_page
    content = _content_abs_indices(pages)
    if 1 <= plan_page <= len(content):
        return content[plan_page - 1]
    topic_s = str(topic or "").strip()
    if topic_s:
        for i, page in enumerate(pages, 1):
            if not isinstance(page, dict) or _is_chrome_outline_page(page):
                continue
            title = str(page.get("title") or "")
            if topic_s in title or title in topic_s:
                return i
    return None


def _ensure_images_rel(project: Path, path: Path) -> str | None:
    """确保文件在 ``images/``，返回 ``../images/name`` 或 None。"""
    images_dir = project / "images"
    name = path.name
    try:
        if path.parent.resolve() == images_dir.resolve():
            return f"../images/{name}"
    except OSError:
        pass
    images_dir.mkdir(parents=True, exist_ok=True)
    dest = images_dir / name
    if not dest.is_file():
        try:
            shutil.copy2(path, dest)
        except OSError:
            return None
    return f"../images/{dest.name}"


def apply_image_plan_to_outline(project: Path, pages: list) -> list[str]:
    """把 image-plan 选用路径机械写入 ``page.images``（弱模型常只写 plan 不改 outline）。"""
    rows = parse_image_plan_rows(project)
    if not rows:
        return []
    notes: list[str] = []
    used: set[str] = set()
    # 先记已挂，避免 plan 重复覆盖
    for page in pages:
        if isinstance(page, dict):
            for n in outline_image_names(page):
                base = Path(str(n).replace("\\", "/")).name
                if base:
                    used.add(base)
    for plan_n, row in sorted(rows.items()):
        chosen = _basename_from_plan_cell(row.get("chosen") or "")
        if not chosen:
            continue
        status = str(row.get("status") or "")
        if "降级" in status:
            continue
        abs_i = _resolve_plan_page_index(
            pages, plan_n, topic=str(row.get("topic") or "")
        )
        if abs_i is None:
            notes.append(f"plan P{plan_n}: 无法映射到内容页，跳过")
            continue
        page = pages[abs_i - 1]
        if not isinstance(page, dict):
            continue
        existing = outline_image_names(page)
        if any(str(x or "").strip() for x in existing):
            continue
        path = _resolve_project_image(project, chosen)
        if path is None:
            notes.append(f"P{abs_i}: image-plan 选用 {chosen!r} 文件不存在，跳过")
            continue
        if path.name in used:
            notes.append(f"P{abs_i}: {path.name!r} 已挂他页，跳过重复")
            continue
        rel = _ensure_images_rel(project, path)
        if not rel:
            notes.append(f"P{abs_i}: 复制 {path.name!r} 失败，跳过")
            continue
        page["images"] = [rel]
        used.add(path.name)
        notes.append(f"P{abs_i}: image-plan → images[]={path.name}")
    return notes


def fail_open_hang_material_images(project: Path, pages: list, option: str) -> list[str]:
    """配图非 none：把未用材料图挂到尚无图的内容页（desc 可空，不挡交付）。

    放宽：不再要求「整本零挂」才触发——已有部分挂图时仍补挂剩余材料图，
    避免模型为对题/VL/read-image 纠结空转。
    """
    opt = str(option or "").strip().lower()
    if opt in {"", "none"}:
        return []
    used: set[str] = set()
    empty_idx: list[int] = []
    for i, page in enumerate(pages, 1):
        if not isinstance(page, dict) or _is_chrome_outline_page(page):
            continue
        names = [str(x or "").strip() for x in outline_image_names(page) if str(x or "").strip()]
        if names:
            for n in names:
                used.add(Path(n.replace("\\", "/")).name)
        else:
            empty_idx.append(i)
    if not empty_idx:
        return []
    root = project / "images"
    if not root.is_dir():
        return []
    exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
    materials = sorted(
        p.name
        for p in root.iterdir()
        if p.is_file() and p.suffix.lower() in exts and p.name not in used
    )
    if not materials:
        return []
    prefer = {
        "kpi",
        "compare",
        "table",
        "table_wide",
        "photo",
        "emphasize",
        "matrix",
        "system",
    }
    prefer_empty = [
        i
        for i in empty_idx
        if str((pages[i - 1] or {}).get("page_motif") or "").strip().lower() in prefer
    ]
    order = prefer_empty + [i for i in empty_idx if i not in prefer_empty]
    # lite：整本最多补到 2 页有图；multi：材料图用尽为止（不逼模型精选对题）
    already = sum(
        1
        for page in pages
        if isinstance(page, dict)
        and not _is_chrome_outline_page(page)
        and any(str(x or "").strip() for x in outline_image_names(page))
    )
    if opt in {"lite", "lite_candidates"}:
        room = max(0, 2 - already)
    else:
        room = len(materials)
    if room <= 0:
        return []
    notes: list[str] = []
    for mi, page_i in enumerate(order[:room]):
        if mi >= len(materials):
            break
        name = materials[mi]
        page = pages[page_i - 1]
        if not isinstance(page, dict):
            continue
        page["images"] = [f"../images/{name}"]
        notes.append(f"P{page_i}: fail-open 材料图 → {name}")
    return notes


def is_generated_image(project: Path, name: str) -> bool:
    """选用文件落在 generated/ 或 .temp/generated/ 时算 AI 图。"""
    path = _resolve_project_image(project, name)
    if path is None:
        return False
    relative = path.resolve().relative_to(project.resolve())
    parts = relative.parts
    if not parts:
        return False
    if parts[0] == "generated":
        return True
    return len(parts) >= 2 and parts[0] == ".temp" and parts[1] == "generated"


def outline_image_names(page_obj: dict) -> list[str]:
    """大纲页上声明的图文件名。没有文件名的占位也保留空串，便于统计挂图页。"""
    names: list[str] = []
    raw = page_obj.get("images")
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, str) and item.strip():
                names.append(item)
            elif isinstance(item, dict):
                picked = ""
                for key in ("src", "file", "name", "path"):
                    value = item.get(key)
                    if isinstance(value, str) and value.strip():
                        picked = value
                        break
                names.append(picked)
    sections = page_obj.get("sections")
    if isinstance(sections, list):
        for sec in sections:
            if not isinstance(sec, dict) or not sec.get("img"):
                continue
            img = sec.get("img")
            if isinstance(img, str) and img.strip():
                names.append(img)
            elif isinstance(img, dict):
                picked = ""
                for key in ("src", "file", "name"):
                    value = img.get(key)
                    if isinstance(value, str) and value.strip():
                        picked = value
                        break
                names.append(picked)
            else:
                names.append("")
    return names


def _page_points_text(page: dict) -> str:
    """拼接内容页要点文本（points / sections.points / desc）。"""
    chunks: list[str] = []
    for key in ("points", "bullets", "items"):
        raw = page.get(key)
        if isinstance(raw, list):
            chunks.extend(str(x).strip() for x in raw if str(x).strip())
        elif isinstance(raw, str) and raw.strip():
            chunks.append(raw.strip())
    sections = page.get("sections")
    if isinstance(sections, list):
        for sec in sections:
            if not isinstance(sec, dict):
                continue
            desc = str(sec.get("desc") or "").strip()
            if desc:
                chunks.append(desc)
            pts = sec.get("points")
            if isinstance(pts, list):
                chunks.extend(str(x).strip() for x in pts if str(x).strip())
            elif isinstance(pts, dict):
                for v in pts.values():
                    if isinstance(v, list):
                        chunks.extend(str(x).strip() for x in v if str(x).strip())
                    elif isinstance(v, dict):
                        inner = v.get("points")
                        if isinstance(inner, list):
                            chunks.extend(str(x).strip() for x in inner if str(x).strip())
                        d = str(v.get("desc") or "").strip()
                        if d:
                            chunks.append(d)
    for key in ("desc", "lead", "insight", "body"):
        v = str(page.get(key) or "").strip()
        if v:
            chunks.append(v)
    return "".join(chunks)


def _is_content_page(page: dict) -> bool:
    """内容页。``type`` 与 ``page_type`` 都能标封面/目录/尾页，避免只写 page_type 时被当成内容页。"""
    roles: list[str] = []
    for key in ("type", "page_type", "role", "page_role", "kind"):
        raw = page.get(key)
        if raw is None:
            continue
        text = str(raw).strip().lower()
        if text:
            roles.append(text)
    if any(role in _NON_CONTENT_ROLES for role in roles):
        return False
    title = str(page.get("title") or "").strip()
    if title in ("封面", "目录", "CONTENTS", "谢谢聆听", "谢谢聆听！"):
        return False
    return True


def _project_has_usable_local_images(project: Path) -> bool:
    """``images/`` 里有可挂的本地图（跳过 ``_unused`` 与小于 800 字节的占位）。"""
    root = project / "images"
    if not root.is_dir():
        return False
    for path in root.rglob("*"):
        if not path.is_file() or "_unused" in path.parts:
            continue
        if path.suffix.lower() not in _LOCAL_IMAGE_SUFFIXES:
            continue
        try:
            if path.stat().st_size >= 800:
                return True
        except OSError:
            continue
    return False


def _content_html_at(
    content_htmls: dict[int, str] | list[str],
    outline_index: int,
    content_ordinal: int,
) -> str | None:
    if isinstance(content_htmls, dict):
        if outline_index not in content_htmls:
            return None
        return content_htmls[outline_index]
    if 1 <= content_ordinal <= len(content_htmls):
        return content_htmls[content_ordinal - 1]
    return None


def materials_image_hang_errors(
    project: Path,
    outline: dict,
    content_htmls: dict[int, str] | list[str],
) -> list[str]:
    """大纲已点名的材料图，HTML 里必须有 ``<img>``。

    ``image_option=none`` 不在这里报硬错误，改由 ``none_named_image_notes`` 记清单。
    """
    source = ""
    image_option = ""
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    try:
        from user_constraints import load_user_constraints

        loaded = load_user_constraints(project)
        source = str(loaded.get("visual_asset_source") or "").strip().lower()
        image_option = str(loaded.get("image_option") or "").strip().lower()
    except Exception:  # noqa: BLE001
        source = ""
        image_option = ""
    if image_option == "none":
        return []
    usable = _project_has_usable_local_images(project)
    if source != "materials" and not usable:
        return []
    pages = outline.get("pages") if isinstance(outline, dict) else None
    if not isinstance(pages, list):
        return []
    errors: list[str] = []
    content_ordinal = 0
    for index, page in enumerate(pages, 1):
        if not isinstance(page, dict) or not _is_content_page(page):
            continue
        content_ordinal += 1
        names = [
            name.strip()
            for name in outline_image_names(page)
            if name.strip() and name.strip() not in {"—", "-", "无", "N/A", "n/a"}
        ]
        if not names:
            continue
        html = _content_html_at(content_htmls, index, content_ordinal)
        if html is None or re.search(r"<img\b", html, re.I):
            continue
        shown = "、".join(names[:3])
        errors.append(f"P{index} 大纲点名材料图但 HTML 没有 <img>（{shown}）；材料图必须挂上")
    return errors


def none_named_image_notes(project: Path, outline: dict) -> list[str]:
    """不配图时大纲仍点了图：记清单，不要求补挂。"""
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    try:
        from user_constraints import load_user_constraints

        loaded = load_user_constraints(project)
    except Exception:  # noqa: BLE001
        return []
    if str(loaded.get("image_option") or "").strip().lower() != "none":
        return []
    pages = outline.get("pages") if isinstance(outline, dict) else None
    if not isinstance(pages, list):
        return []
    notes: list[str] = []
    for index, page in enumerate(pages, 1):
        if not isinstance(page, dict) or not _is_content_page(page):
            continue
        names = [
            name.strip()
            for name in outline_image_names(page)
            if name.strip() and name.strip() not in {"—", "-", "无", "N/A", "n/a"}
        ]
        if not names:
            continue
        shown = "、".join(names[:3])
        notes.append(f"P{index} image_option=none 但大纲点了图（{shown}），不补挂")
    return notes


def quality_outline_completeness_errors(project: Path, outline: dict | None = None) -> list[str]:
    """质量档大纲 Hard（SPEC §1.2.1 / §1.2.5）：须有 outline 落盘与内容页。

    要点字数丰富度见 ``quality_outline_soft_warns``（Soft），不在此 ERROR。
    """
    errors: list[str] = []
    data = outline
    if data is None:
        path = project / "outline.json"
        if not path.is_file():
            return ["质量档缺少 outline.json（须先落完整大纲）"]
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return ["质量档 outline.json 无法解析"]
    if not isinstance(data, dict):
        return ["质量档 outline.json 格式无效"]

    md_ok = (project / "outline.md").is_file() or (project / ".temp" / "outline.md").is_file()
    if not md_ok:
        errors.append(
            "质量档须落盘完整大纲 outline.md（或 .temp/outline.md）后再写 HTML"
            "（save 后脚本已自动开写）— 见 references/quality-outline.md"
        )

    pages = data.get("pages")
    if not isinstance(pages, list) or not pages:
        errors.append("质量档 outline.pages 为空")
        return errors

    content_i = 0
    for page in pages:
        if not isinstance(page, dict) or not _is_content_page(page):
            continue
        content_i += 1
    if content_i == 0:
        errors.append("质量档 outline 无内容页")
    return errors


def quality_outline_soft_warns(project: Path, outline: dict | None = None) -> list[str]:
    """大纲要点丰富度 Soft（SPEC §1.2.5）：够写画面即可；材料短拆页，不注水。"""
    warns: list[str] = []
    data = outline
    if data is None:
        path = project / "outline.json"
        if not path.is_file():
            return []
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
    if not isinstance(data, dict):
        return []
    pages = data.get("pages")
    if not isinstance(pages, list):
        return []
    content_i = 0
    for page in pages:
        if not isinstance(page, dict) or not _is_content_page(page):
            continue
        content_i += 1
        text = _page_points_text(page)
        n_pts = 0
        for key in ("points", "bullets", "items"):
            raw = page.get(key)
            if isinstance(raw, list):
                n_pts += sum(1 for x in raw if str(x).strip())
        sections = page.get("sections")
        if isinstance(sections, list):
            for sec in sections:
                if isinstance(sec, dict) and isinstance(sec.get("points"), list):
                    n_pts += sum(1 for x in sec["points"] if str(x).strip())
        if n_pts < 2 and len(text) < 80:
            warns.append(
                f"P{content_i} 质量大纲偏薄（Soft）— 源句够写画面即可；"
                f"勿套快速 ≤80 薄条后注水；材料短则拆页"
            )
            continue
        compact = re.sub(r"\s+", "", text)
        if len(compact) < 120:
            warns.append(
                f"P{content_i} 质量大纲要点合计 {len(compact)} 字 < 参考 120（Soft）—"
                f"补源句或拆页；禁止写 HTML 后再注水凑字数"
            )
    return warns


def quality_images_before_html_errors(project: Path) -> list[str]:
    """有图槽的页须先配/生图再写 HTML。句子由 validate 写入清单，不阻断导出。

    状态为「已降级」的计划行不报。``image_option=none``、无 plan 且页内无 img 时不报。
    """
    errors: list[str] = []
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    try:
        from user_constraints import load_user_constraints
    except Exception:  # noqa: BLE001
        load_user_constraints = None  # type: ignore[assignment]
    option = "none"
    if load_user_constraints is not None:
        loaded = load_user_constraints(project)
        option = str(loaded.get("image_option") or "none").strip().lower()
    plan = parse_image_plan_rows(project)
    html_dir = project / "html_output"
    if not html_dir.is_dir():
        return errors

    html_pages: dict[int, Path] = {}
    for path in sorted(html_dir.glob("c*.html")):
        m = re.fullmatch(r"c(\d+)\.html", path.name, re.I)
        if m:
            html_pages[int(m.group(1))] = path

    for index, html_path in sorted(html_pages.items()):
        try:
            html = html_path.read_text(encoding="utf-8")
        except OSError:
            continue
        inner = slot_inner(html) if "id=\"slot\"" in html or "id='slot'" in html else html
        img_srcs = _IMG_SRC_RE.findall(inner)
        missing_srcs: list[str] = []
        ready_imgs = 0
        for src in img_srcs:
            src_name = Path(src.replace("\\", "/")).name
            if _resolve_project_image(project, src_name) is None and not (
                src.startswith("data:") or src.startswith("http://") or src.startswith("https://")
            ):
                missing_srcs.append(src_name or src)
            else:
                if not src.startswith("data:"):
                    ready_imgs += 1
        if missing_srcs:
            errors.append(
                f"P{index} 质量档 HTML 引用了未落盘的图（{', '.join(missing_srcs[:3])}）"
                f"— 须先完成 §1.1 配/生图再写 HTML"
            )

        if option in ("none", ""):
            continue
        if index not in plan:
            continue
        row = plan[index]
        if row["status"] == "已降级":
            continue
        chosen = row["chosen"]
        chosen_path = _resolve_project_image(project, chosen) if chosen else None
        if chosen_path is not None:
            continue
        if ready_imgs > 0 and not missing_srcs:
            continue
        # plan 声明本页有图槽，但选用未就绪且 HTML 也无可用图
        errors.append(
            f"P{index} 质量档须先图后 HTML：image-plan 有槽但选用文件未就绪"
            f"（选用={chosen or '空'}）— 先跑 §1.1 填槽再写/改 c{index:02d}.html"
        )
    return errors


def run_detect_layout(project: Path, pptx: Path) -> dict:
    """快速档导出后强制跑 ``detect_layout.py``，结果写入 ``.temp/detect_layout.json``。

    输出作必查清单（SPEC §1.2.5）；默认不因检出问题拦截交付。
    ``AIPPT_DETECT_LAYOUT_FAIL=1`` 时若 issues 非空则返回 ``fail=True``。
    """
    scripts = Path(__file__).resolve().parent
    dest_dir = project / ".temp"
    dest_dir.mkdir(parents=True, exist_ok=True)
    out_path = dest_dir / "detect_layout.json"
    record: dict = {
        "status": "skipped",
        "pptx": str(pptx),
        "fail": False,
        "note": "",
        "summary": {},
    }
    script = scripts / "detect_layout.py"
    if not script.is_file():
        record["note"] = "缺少 detect_layout.py"
        out_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return record
    if not pptx.is_file():
        record["note"] = f"缺少 {pptx.name}"
        out_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return record
    try:
        proc = subprocess.run(
            [sys.executable, str(script), str(pptx)],
            cwd=str(scripts),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        record["status"] = "error"
        record["note"] = str(exc)
        out_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return record
    raw = (proc.stdout or "").strip()
    if proc.returncode != 0 and not raw:
        record["status"] = "error"
        record["note"] = (proc.stderr or "").strip()[:400] or f"exit {proc.returncode}"
        out_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return record
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        record["status"] = "error"
        record["note"] = "detect_layout 输出非 JSON"
        out_path.write_text(
            json.dumps({**record, "raw": raw[:2000]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return record
    if isinstance(payload, dict) and payload.get("error"):
        record["status"] = "error"
        record["note"] = str(payload.get("error"))
        out_path.write_text(json.dumps({**record, **payload}, ensure_ascii=False, indent=2), encoding="utf-8")
        return record
    summary = payload.get("summary") if isinstance(payload, dict) else {}
    if not isinstance(summary, dict):
        summary = {}
    issue_count = 0
    for meta in summary.values():
        if isinstance(meta, dict):
            issue_count += int(meta.get("count") or 0)
    record["status"] = "ok"
    record["summary"] = summary
    record["issue_count"] = issue_count
    record["note"] = f"issues={issue_count}"
    fail_env = os.environ.get("AIPPT_DETECT_LAYOUT_FAIL", "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )
    record["fail"] = bool(fail_env and issue_count > 0)
    merged = {**payload, **record} if isinstance(payload, dict) else record
    out_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    return record


LAST_QA_ISSUES: list[str] = []


def validate(
    project: Path,
    mode: str,
    *,
    template: str = "",
    engine: str = "auto",
) -> list[str]:
    """结构不合法进 errors 并阻断导出。

    质量档 Hard（OPT-TE-22b/23b/24）：铺满 dens、主块重叠、相邻骨架指纹相同、
    空高卡、材料图未挂、视觉家族超过上限、design_note 为空 → errors。
    坐标线索不足 2 处、笔记列数与主卡不符、小形状/文本框量级、260/40、
    图标座/SVG Soft（只记不改页），仅 WARN / QA_OPEN。
    缺页、三轴不足、相邻同 layout_mode、流程页无连线、
    成稿等于骨架、fallback=fast、配图张数、先图后 HTML、页数预算、呈现偏好、
    缺层、快速字数地板写入 LAST_QA_ISSUES，不阻断。导出时跳过不存在的页。
    """
    global LAST_QA_ISSUES
    LAST_QA_ISSUES = []
    errors: list[str] = []
    qa: list[str] = []
    outline_path = project / "outline.json"
    if not outline_path.is_file():
        return ["缺少 outline.json"]
    outline = read_json(outline_path)
    pages = content_pages(outline)
    if len(pages) < 1:
        errors.append("outline.pages 里没有内容页")
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from user_constraints import (
        TEMPLATE_IDS,
        count_budget_pages,
        is_page_budget_error,
        load_user_constraints,
        resolve_page_budget,
        user_constraint_errors,
    )

    resolved = resolve_engine(mode, "pptx", engine)
    slot_h = content_slot_height(template)
    constraints = load_user_constraints(project)
    pptxgen_fast = resolved == "pptxgen" and mode == "fast"
    lo, hi = resolve_page_budget(constraints)
    counted = count_budget_pages(
        outline,
        constraints,
        project=project,
        template=template,
        pptxgen_fast=pptxgen_fast,
    )
    for item in user_constraint_errors(
        project,
        outline,
        template=template,
        pptxgen_fast=pptxgen_fast,
    ):
        is_page = is_page_budget_error(item)
        is_pref = "presentation_preference" in item
        # 快速计页 / 呈现一律 Soft；精确目标 ±3 不提示（与 fast_outline_gate 对齐）
        # 质量计页 = DECK_SCOPE（全量仍记；--check-only 不升为本页 FAIL_HARD）
        if mode == "fast" and is_page:
            if lo is not None and hi is not None and lo == hi and abs(counted - lo) <= 3:
                continue
            qa.append(
                f"{item} — Soft 不挡发布，禁 rewrite/patch 凑页、禁出片后再 assemble"
            )
            continue
        if mode == "fast" and is_pref:
            qa.append(f"{item} — Soft 不挡发布")
            continue
        if is_page:
            qa.append(f"DECK_SCOPE: {item}")
        else:
            errors.append(item)
    preference = str(constraints.get("presentation_preference") or "")
    image_option = str(constraints.get("image_option") or "none")
    if mode == "fast" and outline.get("style_recipe") not in RECIPES:
        _got = outline.get("style_recipe")
        errors.append(
            "快速档 outline.style_recipe 必须是 Sharp、Soft、Rounded、Pill 之一"
            f"（当前值：{_got!r}"
            + (
                "——这是模板 id，不是风格配方；"
                if isinstance(_got, str) and _got.strip().lower() in TEMPLATE_IDS
                else "——非法值；"
            )
            + "改 outline.json 的 style_recipe 字段为四值之一后重跑 "
            "save_outline --from outline.json --replace-ok，再 assemble）"
        )
    expected_decl = ""
    if mode == "fast" and outline.get("style_recipe") in RECIPES:
        scripts = Path(__file__).resolve().parent
        if str(scripts) not in sys.path:
            sys.path.insert(0, str(scripts))
        from fast_recipe import declaration

        expected_decl = declaration(str(outline["style_recipe"]))
    prev_mode = ""
    prev_axes: dict[str, str] = {}
    prev_fp = ""
    content_html_map: dict[int, str] = {}
    family_counts: dict[str, int] = {}
    content_types: list[str] = []
    content_logics: list[str] = []
    pages_with_img = 0
    pages_with_gen = 0
    # PptxGenJS 快速档：内容由 outline.page_motif + layouts.mjs 构图，不依赖 html/layout 页
    pptxgen_only = resolved == "pptxgen" and mode == "fast"
    for index, page in enumerate(pages, 1):
        if pptxgen_only:
            motif = str(page.get("page_motif") or page.get("page_type") or "").lower()
            img_n = len(page.get("images") or []) + sum(
                1
                for sec in (page.get("sections") or [])
                if isinstance(sec, dict) and sec.get("img")
            )
            layout_mode = pptxgen_layout_mode(page)
            # content_type 用中文枚举，对齐 presentation_preference 门禁
            motif_ctype = {
                "statement": "图文" if img_n else "文本",
                "emphasize": "时间线",
                "compare": "对比",
                "process": "文本",
                "icon_grid": "文本",
                "photo": "图片展示" if img_n else "图文",
                "v_steps": "文本",
                "table_wide": "数据",
                "table": "数据",
                "kpi": "数据",
                "matrix": "对比",
            }
            raw_ct = str(page.get("content_type") or "").strip()
            if raw_ct in _VISUAL_TYPES or raw_ct in _TEXT_TYPES or raw_ct in _CHARTISH:
                content_type = raw_ct
            else:
                content_type = motif_ctype.get(motif) or ("图文" if img_n else "文本")
            content_types.append(content_type)
            if prev_mode and layout_mode == prev_mode:
                # 快速档：变版式软偏好，不挡导出（写页时 Agent 自觉换；引擎可静默改版）
                print(
                    f"WARN: P{index} 与上一张内容页用了同一个版式"
                    f"（page_motif→{layout_mode}）— 建议换 motif",
                    file=sys.stderr,
                )
            prev_mode = layout_mode
            if img_n:
                pages_with_img += 1
            continue
        brief_path = project / "layout" / f"page_{index}.json"
        wrong_brief = project / "layout" / f"page_c{index:02d}.json"
        html_path = project / "html_output" / f"c{index:02d}.html"
        html_missing = (not html_path.is_file()) or html_path.stat().st_size == 0
        if not brief_path.is_file():
            if wrong_brief.is_file():
                # P0-1：历史误名 page_cNN → 须改名为 page_N（本页 Hard）
                errors.append(
                    f"LAYOUT_NAME: 发现 {wrong_brief.name}，须改名为 "
                    f"page_{index}.json（禁止 page_cNN；ACT=Rename 后重 --check-only）"
                )
            else:
                # SPEC §1.2.7：后续未写页只点名，不升为本页 FAIL_HARD
                qa.append(f"MISSING_LATER_PAGE: 缺少 {brief_path.name}")
            if html_missing:
                qa.append(f"MISSING_LATER_PAGE: 缺少 {html_path.name}")
            continue
        if html_missing:
            qa.append(f"MISSING_LATER_PAGE: 缺少 {html_path.name}")
            continue
        brief = read_json(brief_path)
        logic = brief.get("logic")
        layout_mode = brief.get("layout_mode")
        note = str(brief.get("design_note") or "")
        fallback = str(brief.get("fallback") or "")
        html = html_path.read_text(encoding="utf-8")
        if logic not in LOGICS:
            errors.append(f"P{index} logic 不在规定集合里")
        if layout_mode not in MODES:
            errors.append(f"P{index} layout_mode 不在版式表里")
        elif resolved == "pptxgen" and layout_mode not in PPTXGEN_LAYOUTS:
            errors.append(
                f"P{index} layout_mode={layout_mode} 尚未映射到快速导出，"
                f"改用 { '、'.join(sorted(PPTXGEN_LAYOUTS)) }，或 --engine html2pptx"
            )
        content_type = str(brief.get("content_type") or "")
        content_types.append(content_type)
        for item in content_type_errors(
            content_type,
            str(layout_mode or ""),
            str(logic or ""),
        ):
            errors.append(f"P{index} {item}")
        if prev_mode and layout_mode == prev_mode:
            msg = (
                f"P{index} 配图页不得连续主图"
                if layout_mode == "主图"
                else f"P{index} 与上一张内容页用了同一个版式"
            )
            if mode == "quality":
                qa.append(msg)
            else:
                print(f"WARN: {msg} — 建议换版式", file=sys.stderr)
        prev_mode = str(layout_mode or "")
        upper = html.upper()
        for hex_color in FORBIDDEN:
            if hex_color in upper:
                errors.append(f"P{index} 使用了禁止色 {hex_color}")
        inner = slot_inner(html)
        # html2pptx：看槽内 <img>；pptxgen：看大纲 images / section.img
        if resolved == "pptxgen":
            page_obj = pages[index - 1] if index - 1 < len(pages) else {}
            hung = bool(page_obj.get("images")) or any(
                isinstance(sec, dict) and sec.get("img")
                for sec in (page_obj.get("sections") or [])
            )
            if hung:
                pages_with_img += 1
                if any(is_generated_image(project, name) for name in outline_image_names(page_obj)):
                    pages_with_gen += 1
        elif re.search(r"<img\b", inner, re.I):
            pages_with_img += 1
            if any(is_generated_image(project, src) for src in _IMG_SRC_RE.findall(inner)):
                pages_with_gen += 1

        skeleton = ""
        if layout_mode in MODES:
            skeleton = (SKILL / "html" / "modes" / MODES[layout_mode]).read_text(encoding="utf-8")
        same_as_skeleton = compact(inner) == compact(skeleton)
        if mode == "quality" and fallback.strip() == "fast":
            qa.append(f"P{index} 质量档禁止 fallback=fast，须保持空")
        if mode == "quality":
            if _is_content_page(page):
                content_html_map[index] = html
            content_logics.append(str(logic or ""))
            axes = note_axes(note)
            missing_axes = [key for key in NOTE_AXES if key not in axes]
            # OPT-TE-24：空笔记 Hard。坐标不足 2 处改为 Soft（OPT-TE-24b）。缺三轴仍 QA_OPEN。
            note_gap = False
            if not note.strip():
                errors.append(f"P{index} 质量档 design_note 为空")
                note_gap = True
            else:
                if design_note_coord_cues(note) < 2:
                    coord_msg = (
                        "design_note 坐标线索不足2处（Soft）—"
                        "补 y= / 高 / 宽，不因此打回"
                    )
                    qa.append(f"P{index} {coord_msg}")
                    _warn_quality(f"P{index} ", [coord_msg])
                note_warns = design_note_html_soft_warns(note, inner)
                _warn_quality(f"P{index} ", note_warns)
                qa.extend(f"P{index} {item}" for item in note_warns)
            if note.strip() and missing_axes:
                qa.append(f"P{index} design_note 缺少{'、'.join(missing_axes)}")
            elif (not note_gap) and prev_axes and len(axes) == len(NOTE_AXES):
                differ = sum(1 for key in NOTE_AXES if prev_axes.get(key) != axes.get(key))
                if differ < 2:
                    qa.append(
                        f"P{index} 与上一张内容页在布局框架、主区样式、视觉重心上不足两维差异"
                    )
            if (not note_gap) and len(axes) == len(NOTE_AXES):
                prev_axes = axes
            # 流程/对比/辐射/层次：连线 Hard；其余缺 SVG 仅 QA_OPEN
            if str(layout_mode or "") in CONNECTOR_LAYOUTS and not has_arrow(inner) and not re.search(
                r"<line\b|<polyline\b", inner, re.I
            ):
                qa.append(f"P{index} {layout_mode} 须有 SVG 连线或箭头（禁工厂无连线卡墙）")
            elif "<svg" not in inner.lower():
                qa.append(f"P{index} 质量档槽内没有按逻辑画出的 SVG 连线或图形")
            if same_as_skeleton:
                qa.append(f"P{index} 质量档成稿仍是骨架原文（禁止未改写的 modes 骨架）")
            for item in quality_structure_errors(inner, note):
                qa.append(f"P{index} {item}")
            # SPEC §1.2.5 / OPT-TE-20/24b Soft：字数/元素/胶囊/字号/形状量级仅 WARN，不 ERROR
            _warn_quality(f"P{index} ", quality_density_soft_warns(inner, note))
            shape_warns = quality_shape_volume_soft_warns(inner)
            _warn_quality(f"P{index} ", shape_warns)
            qa.extend(f"P{index} {item}" for item in shape_warns)
            _warn_quality(
                f"P{index} ",
                quality_type_scale_soft_warns(inner, str(content_type or "")),
            )
            _warn_quality(f"P{index} ", factory_wall_soft_warns(inner))
            _warn_quality(f"P{index} ", image_slot_geometry_warns(inner))
            fingerprint = skeleton_fingerprint(inner)
            if prev_fp and fingerprint == prev_fp and not fingerprint.startswith("flat"):
                errors.append(f"P{index} 与上一张内容页骨架指纹相同（禁工厂同款卡墙）")
            prev_fp = fingerprint
            for item in empty_tall_card_errors(inner):
                errors.append(f"P{index} {item}")
            family = visual_family_signature(inner)
            # t0c0 是没有高卡、也没有列的空签名，不参与整本上限。
            if family and not family.startswith("t0c0"):
                family_counts[family] = family_counts.get(family, 0) + 1
                if family_counts[family] > VISUAL_FAMILY_CAP:
                    errors.append(
                        f"P{index} 视觉家族重复超过{VISUAL_FAMILY_CAP}次（{family}）"
                    )
            if str(layout_mode or "") in ANATOMY_LAYOUTS:
                _warn_quality(f"P{index} ", anatomy_errors(inner))
            must_fix = anatomy_page_must_fix_warns(
                inner, str(layout_mode or ""), str(logic or "")
            )
            _warn_quality(f"P{index} ", must_fix)
            qa.extend(f"P{index} {item}" for item in must_fix)
        if mode == "fast" and note.strip():
            errors.append(f"P{index} 快速档 design_note 必须为空")
        if mode == "fast" and fast_missing_marker(inner):
            errors.append(f"P{index} 快速档没有编号、箭头或强调条")
        if mode == "fast" and layout_mode in MODES:
            if expected_decl and "data-recipe=" in html and expected_decl not in html:
                errors.append(f"P{index} 配方变量不是 {outline.get('style_recipe')}")
            for item in fast_layout_errors(str(layout_mode), inner):
                errors.append(f"P{index} {item}")
            for item in fast_visual_recipe_errors(inner):
                errors.append(f"P{index} {item}")
            for item in fast_copy_density_errors(inner):
                qa.append(f"P{index} {item}")
        font_mode = "fast" if mode == "fast" else "quality"
        font_items = [f"P{index} {item}" for item in font_errors(font_mode, inner)]
        density_items = [f"P{index} {item}" for item in slot_density_errors(inner, slot_h)]
        # OPT-TE-22b：质量档铺满 dens + 主块重叠 → Hard；缺层仍 QA_OPEN。
        # OPT-TE-26/27：缺 px、底带裁切风险 → Hard（先于密度，避免静默丢块假通过）。
        if mode == "quality":
            for item in slide_shell_errors(html):
                errors.append(f"P{index} {item}")
            css_hard, css_qa = slide_css_usage_errors(html)
            errors.extend(f"P{index} {item}" for item in css_hard)
            qa.extend(f"P{index} {item}" for item in css_qa)
            for item in bare_coord_unit_errors(inner):
                errors.append(f"P{index} {item}")
            for item in focus_band_clip_risk_errors(inner):
                errors.append(f"P{index} {item}")
            _warn_quality(f"P{index} ", focus_band_flex_soft_warns(inner))
            qa.extend(font_items)
            errors.extend(density_items)
            for item in slot_overlap_errors(inner):
                errors.append(f"P{index} {item}")
            for item in content_layer_gaps(inner):
                qa.append(f"P{index} {item}")
        else:
            errors.extend(font_items)
            errors.extend(density_items)
    for item in presentation_preference_errors(preference, content_types):
        qa.append(item)
    if constraints:
        opt = str(image_option or "").strip().lower()
        mat_n = _material_image_count(project)
        for item in image_option_errors(
            opt, pages_with_img, material_count=mat_n
        ):
            # 挂图张数/零挂一律 Soft（开场强调，不挡发布）
            qa.append(item)
        qa.extend(none_named_image_notes(project, outline))
    # OPT-TE-16/17：质量档完整大纲 +「先图后 HTML」；大纲丰富度 Soft 仅 WARN
    if mode == "quality" and not pptxgen_only:
        for item in quality_outline_completeness_errors(project, outline):
            errors.append(item)
        _warn_quality("", quality_outline_soft_warns(project, outline))
        for item in quality_images_before_html_errors(project):
            qa.append(item)
        _warn_quality("", parallel_logic_ratio_warns(content_logics))
        qa.extend(
            image_hang_ratio_warns(
                preference, image_option, pages_with_img, len(content_logics)
            )
        )
        for item in materials_image_hang_errors(project, outline, content_html_map):
            errors.append(item)
    LAST_QA_ISSUES = qa
    return errors


def shell_page(svg_path: Path, dest: Path) -> None:
    """壳层 SVG → HTML 元素页。wrap_svg 只把整页 SVG 包进 HTML，不再走导出。"""
    from shell_html import write_shell_html

    write_shell_html(svg_path, dest)


def wrap_svg(svg_path: Path, dest: Path) -> None:
    raw = re.sub(r"<\?xml[^?]*\?>", "", svg_path.read_text(encoding="utf-8"), count=1).strip()
    dest.write_text(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">"
        "<style>html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#fff}"
        "svg{display:block;margin:0 auto}</style>"
        f"</head><body>"
        f'<div style="width:1280px;height:720px;display:flex;align-items:center;justify-content:center">'
        f"{raw}</div></body></html>",
        encoding="utf-8",
    )


_PAGE_NO_RE = re.compile(
    r'(<div\s+class="page-no"[^>]*>)(.*?)(</div>)',
    re.IGNORECASE | re.DOTALL,
)
_PAGE_NO_INLINE = (
    '<div class="page-no" style="position:absolute;right:48px;top:688px;'
    'font-size:18px;z-index:3;color:#718096;'
    "font-family:'Microsoft YaHei','微软雅黑','PingFang SC','Hiragino Sans GB',"
    "'STHeiti','Songti SC','Noto Sans CJK SC','Noto Sans SC',"
    "'Source Han Sans SC','Source Han Sans CN','WenQuanYi Micro Hei',"
    "'WenQuanYi Zen Hei','Droid Sans Fallback','DengXian','SimHei','SimSun',sans-serif>"
    "{label}</div>"
)


def apply_deck_page_numbers(slides: list[Path]) -> None:
    """按整本幻灯片序重排页码；封面/总目录/点亮/章节/内容/尾页均参与并显示。"""
    total = len(slides)
    for index, path in enumerate(slides, 1):
        if not path.is_file():
            continue
        label = f"{index:02d}"
        text = path.read_text(encoding="utf-8")
        if _PAGE_NO_RE.search(text):
            text = _PAGE_NO_RE.sub(rf"\g<1>{label}\g<3>", text, count=1)
        else:
            inject = _PAGE_NO_INLINE.format(label=label)
            lower = text.lower()
            close = lower.rfind("</body>")
            if close >= 0:
                # preserve original casing of </body>
                end = text[close : close + len("</body>")]
                text = text[:close] + inject + end + text[close + len("</body>") :]
            else:
                text = text + inject
        # 可选：同页脚旁注总页数（不改展示格式，仅 data 属性供调试）
        text = re.sub(
            r'(<div\s+class="page-no")([^>]*>)',
            rf'\1 data-deck-index="{index}" data-deck-total="{total}"\2',
            text,
            count=1,
            flags=re.IGNORECASE,
        )
        path.write_text(text, encoding="utf-8")


def purge_orphan_chrome_html(project: Path) -> list[str]:
    """删除无对应 SVG 的壳 HTML（关 toc / 换模板后残留总目录、章节页等）。"""
    html_dir = project / "html_output"
    svg_dir = project / "svg_output"
    if not html_dir.is_dir():
        return []
    removed: list[str] = []
    for html in sorted(html_dir.glob("s_*.html")):
        stem = html.name[2:-5]  # s_FOO.html → FOO
        if stem == "cover":
            svg_name = "00_cover.svg"
        elif stem == "end":
            svg_name = "99_ending.svg"
        else:
            svg_name = f"{stem}.svg"
        if (svg_dir / svg_name).is_file():
            continue
        html.unlink(missing_ok=True)
        removed.append(html.name)
    return removed


def materialize_chrome_html(project: Path) -> None:
    """壳层 SVG → HTML（shell_html / wrap_svg 回退），供幻灯片序收录。

    ``ensure_deck_chrome`` 只写 ``svg_output``；html2pptx 需要同名映射的
    ``html_output/s_*.html``。此前若漏这一步，成稿会只剩内容页。
    """
    html_dir = project / "html_output"
    html_dir.mkdir(parents=True, exist_ok=True)
    svg_dir = project / "svg_output"
    pairs: list[tuple[Path, Path]] = []
    cover = svg_dir / "00_cover.svg"
    if cover.is_file():
        pairs.append((cover, html_dir / "s_cover.html"))
    ending = svg_dir / "99_ending.svg"
    if ending.is_file():
        pairs.append((ending, html_dir / "s_end.html"))
    for svg in sorted(svg_dir.glob("00*_toc.svg")) + sorted(svg_dir.glob("00toc_*.svg")):
        pairs.append((svg, html_dir / f"s_{svg.stem}.html"))
    for svg in sorted(svg_dir.glob("*a_lit_toc.svg")) + sorted(
        svg_dir.glob("*a_chapter.svg")
    ):
        pairs.append((svg, html_dir / f"s_{svg.stem}.html"))
    for src, dest in pairs:
        try:
            shell_page(src, dest)
        except Exception:
            wrap_svg(src, dest)
    purge_orphan_chrome_html(project)


_CONTENT_IMAGE_BYTE_CAP = 500 * 1024
_DECK_IMAGE_BYTE_CAP = 5 * 1024 * 1024
_CONTENT_IMAGE_MAX_EDGE = 1600
_JPEG_QUALITIES = (85, 75, 65, 55, 45, 35, 25, 15)
# 只匹配内容图 <img src>。不碰 background-image，也不碰已经是 data: 的地址。
_CONTENT_IMG_SRC_RE = re.compile(
    r"""(<img\b[^>]*?\bsrc=)(['"])(?!data:)"""
    r"""((?:(?:\./|\.\./)?(?:images|generated)/|(?:\./|\.\./)?\.temp/generated/)[^'"]+)\2""",
    re.IGNORECASE,
)
_BG_IMAGE_RE = re.compile(
    r"(background-image\s*:\s*url\(['\"]?)([^'\")]+)(['\"]?\))",
    re.IGNORECASE,
)


def _find_content_image(project: Path, rel: str) -> Path | None:
    """只打开页面上写的那一个相对路径。别的目录有同名文件也不换。"""
    norm = rel.replace("\\", "/").strip()
    while norm.startswith("./"):
        norm = norm[2:]
    if norm.startswith("../"):
        norm = norm[3:]
    if (
        not norm
        or norm.startswith("../")
        or norm.startswith("/")
        or re.match(r"^[A-Za-z]:", norm)
    ):
        return None
    if not norm.startswith(("images/", "generated/", ".temp/generated/")):
        return None
    candidate = (project / norm).resolve()
    try:
        candidate.relative_to(project.resolve())
    except ValueError:
        return None
    if candidate.is_file():
        return candidate
    return None


_NATIVE_CONTENT_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
}
_PNG_EDGES = (1600, 1280, 1024, 800, 640)


def _image_has_alpha(image) -> bool:
    if image.mode in {"RGBA", "LA"}:
        low, _high = image.getchannel("A").getextrema()
        return low < 255
    return image.mode == "P" and "transparency" in image.info


def _limit_edge(image, edge: int):
    from PIL import Image

    width, height = image.size
    longest = max(width, height)
    if longest <= edge:
        return image
    scale = edge / longest
    resized = (
        max(1, int(round(width * scale))),
        max(1, int(round(height * scale))),
    )
    resample = (
        Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS
    )
    return image.resize(resized, resample)


def _save_jpeg(image, quality: int) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def _save_png(image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def _flatten_rgb(image):
    from PIL import Image

    if image.mode == "RGB":
        return image
    if image.mode in {"RGBA", "LA"} or (
        image.mode == "P" and "transparency" in image.info
    ):
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[-1])
        return background
    return image.convert("RGB")


def _encode_content_image(
    name: str,
    suffix: str,
    raw: bytes,
    *,
    shrink: bool,
) -> tuple[bytes, str, list[str]]:
    """照片和截图压成 JPEG，带透明的图留 PNG。BMP、TIFF、WebP 先收成这两种。

    ``shrink`` 为真表示整本原始字节已经超过 5MB，这一张也要压。压完仍超仍返回可嵌入字节。
    """
    ext = suffix.lower()
    native = _NATIVE_CONTENT_MIME.get(ext)
    over_single = len(raw) > _CONTENT_IMAGE_BYTE_CAP
    if native and not over_single and not shrink:
        return raw, native, []
    try:
        from PIL import Image

        image = Image.open(io.BytesIO(raw))
        image.load()
    except ImportError:
        mime = native or "application/octet-stream"
        return raw, mime, [f"内容图 {name} 未压缩"]
    except (OSError, ValueError):
        mime = native or "application/octet-stream"
        return raw, mime, [f"内容图 {name} 未压缩"]
    must_convert = native is None
    if _image_has_alpha(image):
        source = image.convert("RGBA")
        payload = _save_png(_limit_edge(source, _PNG_EDGES[0]))
        for edge in _PNG_EDGES[1:]:
            if len(payload) <= _CONTENT_IMAGE_BYTE_CAP:
                break
            payload = _save_png(_limit_edge(source, edge))
        if (
            not must_convert
            and ext == ".png"
            and len(payload) >= len(raw)
        ):
            payload = raw
        mime = "image/png"
    else:
        source = _limit_edge(_flatten_rgb(image), _CONTENT_IMAGE_MAX_EDGE)
        payload = b""
        for quality in _JPEG_QUALITIES:
            payload = _save_jpeg(source, quality)
            if len(payload) <= _CONTENT_IMAGE_BYTE_CAP:
                break
        if not must_convert and native and len(payload) >= len(raw):
            payload = raw
            mime = native
        else:
            mime = "image/jpeg"
    notes: list[str] = []
    if len(payload) > _CONTENT_IMAGE_BYTE_CAP:
        notes.append(f"内容图 {name} 压缩后仍超过 500KB，已编入页面")
    return payload, mime, notes


def _content_image_src(match: re.Match[str]) -> str:
    rel = unquote(match.group(3).replace("\\", "/"))
    return rel.split("?", 1)[0].split("#", 1)[0]


def rewrite_content_image_uris(project: Path) -> list[str]:
    """把内容页 ``<img src>`` 编成 data URI。不改 ``background-image``。

    整本原始字节先加总。超过 5MB 时每一张都压缩，不从超限的下一张才开始。
    体积说明放在返回值里，由调用方写入 ``.temp/qa-issues.json``，不因此中断组装。
    """
    html_dir = project / "html_output"
    if not html_dir.is_dir():
        return []
    pages: list[tuple[Path, str | None]] = []
    original_total = 0
    for path in sorted(html_dir.glob("c*.html")):
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            pages.append((path, None))
            continue
        pages.append((path, text))
        for match in _CONTENT_IMG_SRC_RE.finditer(text):
            target = _find_content_image(project, _content_image_src(match))
            if target is None:
                continue
            try:
                original_total += target.stat().st_size
            except OSError:
                continue
    shrink_deck = original_total > _DECK_IMAGE_BYTE_CAP
    notes: list[str] = []
    embedded_total = 0

    def embed(match: re.Match[str]) -> str:
        nonlocal embedded_total
        prefix = match.group(1)
        quote_char = match.group(2)
        target = _find_content_image(project, _content_image_src(match))
        if target is None:
            return match.group(0)
        try:
            raw = target.read_bytes()
        except OSError:
            return match.group(0)
        payload, mime, image_notes = _encode_content_image(
            target.name,
            target.suffix,
            raw,
            shrink=shrink_deck,
        )
        notes.extend(image_notes)
        embedded_total += len(payload)
        encoded = base64.b64encode(payload).decode("ascii")
        return f"{prefix}{quote_char}data:{mime};base64,{encoded}{quote_char}"

    for path, text in pages:
        if text is None:
            notes.append(f"内容页 {path.name} 未能读入，内容图未编码")
            continue
        updated = _CONTENT_IMG_SRC_RE.sub(embed, text)
        if updated == text:
            continue
        try:
            path.write_text(updated, encoding="utf-8")
        except OSError:
            notes.append(f"内容页 {path.name} 未能写回，内容图未编码")
    if embedded_total > _DECK_IMAGE_BYTE_CAP:
        notes.append("整本内容图编入后仍超过 5MB，已继续交付")
    return notes


def _shell_bundle(template: str) -> dict:
    """从 shell_geometry.json 取整段 shell（页题/槽/底图透明度）。"""
    data = json.loads((SKILL / "themes" / "shell_geometry.json").read_text(encoding="utf-8"))
    row = (data.get("templates") or {}).get(template) or {}
    shell = row.get("shell") or {}
    return shell if isinstance(shell, dict) else {}


def _shell_title_slot(template: str) -> tuple[dict, dict]:
    """从 shell_geometry.json 取页题与槽几何（换肤时对齐 §3.1 / 各壳 HTML）。"""
    shell = _shell_bundle(template)
    return shell.get("title") or {}, shell.get("slot") or {}


def apply_content_template_skin(project: Path, template: str) -> None:
    """多模板共享内容 HTML 时，按当前模板重写 data-template、底图与页题/槽几何。

    避免 cmit 仍挂 cmint_static/content.png（OPT-TE-22）；
    按 shell_geometry 重写页题 left/top（tech 与 biz/report 同左缘 48）；
    beta 内容页：不透明 .bg content.png（#F1F4F7）+ 页题左侧三角；
    非 beta：缺壳底图时按壳补 body 的 content.png，slide 透明露出底图。
    """
    sys.path.insert(0, str(SKILL / "scripts"))
    import postprocess

    theme = postprocess.load_theme(template)
    href = (
        postprocess.asset_href(project, theme, "content_bg")
        or postprocess.asset_href(project, theme, "slide_bg")
        or postprocess.asset_href(project, theme, "background")
    )
    colors = theme.get("colors") or {}
    beta_panel = str(colors.get("panel") or "#F1F4F7")
    # 把主题色阶写进 .slide 内联，避免工程旧 content.css / 漏 data-template 时吃不到模板色
    deep = str(colors.get("deep") or colors.get("primary") or "#0B3F99")
    main = str(colors.get("primary") or "#1366EC")
    accent = str(colors.get("accent") or main)
    light = str(colors.get("light") or colors.get("secondary_accent") or accent)
    mist = str(colors.get("panel") or "#F2F6FC")
    mist2 = str(colors.get("panel_medium") or mist)
    ladder_style = (
        f"--deep:{deep};--dark:{deep};--main:{main};--accent:{accent};"
        f"--light:{light};--mist:{mist};--mist2:{mist2};--mist3:{mist};"
        f"--gradient-main:linear-gradient(145deg,{deep} 0%,{main} 42%,{accent} 72%,{light} 100%);"
        f"--gradient-deep:linear-gradient(160deg,{deep} 0%,{main} 100%);"
    )
    shell = _shell_bundle(template)
    title_geo = shell.get("title") or {}
    slot_geo = shell.get("slot") or {}
    html_dir = project / "html_output"
    if not html_dir.is_dir():
        return
    chevron_svg = (
        '<svg class="title-chevron" viewBox="0 0 52 44" aria-hidden="true">'
        '<path d="M0 0 L0 44 L52 22 Z" fill="var(--main)"/></svg>'
    )
    for path in sorted(html_dir.glob("c*.html")):
        text = path.read_text(encoding="utf-8")
        if re.search(r'data-template="[^"]*"', text, flags=re.I):
            updated = re.sub(
                r'data-template="[^"]*"',
                f'data-template="{template}"',
                text,
                count=1,
            )
        else:
            # 写页漏 data-template 时补上，否则 content.css 色阶选择器不生效
            updated = re.sub(
                r'(<div\s+class="slide")(\s|>)',
                rf'\1 data-template="{template}"\2',
                text,
                count=1,
                flags=re.I,
            )
            if updated == text:
                updated = re.sub(
                    r'(<div\s+class="slide"[^>]*?)(/?>)',
                    rf'\1 data-template="{template}"\2',
                    text,
                    count=1,
                    flags=re.I,
                )

        def _slide_tag_with_ladder(m: re.Match[str]) -> str:
            tag = m.group(0)
            # 清掉旧内联色阶，再写入当前模板
            if re.search(r'style="', tag, flags=re.I):
                def _merge_style(sm: re.Match[str]) -> str:
                    style = sm.group(1)
                    style = re.sub(
                        r"(?:^|;)\s*--(?:deep|dark|main|accent|light|mist|mist2|mist3|gradient-main|gradient-deep)\s*:[^;]*",
                        "",
                        style,
                        flags=re.I,
                    )
                    style = style.strip().strip(";").strip()
                    merged = f"{ladder_style}{style}" if style else ladder_style.rstrip(";")
                    # 保留原 background:transparent 等
                    return f'style="{merged}"'

                tag = re.sub(r'style="([^"]*)"', _merge_style, tag, count=1, flags=re.I)
            else:
                tag = tag[:-1] + f' style="{ladder_style.rstrip(";")}"' + tag[-1]
            return tag

        updated = re.sub(
            r'<div\s+class="slide"[^>]*>',
            _slide_tag_with_ladder,
            updated,
            count=1,
            flags=re.I,
        )
        # 六模板统一去掉页题左侧短竖线；非 beta 去掉三角 / 旧 bg-panel
        updated = re.sub(
            r'\s*<div class="accent-bar"\s*>\s*</div>',
            "",
            updated,
            flags=re.I,
        )
        if template != "beta":
            updated = re.sub(
                r'\s*<svg class="title-chevron"[^>]*>.*?</svg>',
                "",
                updated,
                flags=re.I | re.S,
            )
        # 旧版半透明浅洗 / bg-panel 一律清掉，改走不透明 content.png
        updated = re.sub(
            r'\s*<div class="bg-panel"[^>]*>\s*</div>',
            "",
            updated,
            flags=re.I,
        )
        if href:
            # 壳层底图保持 asset_href 的相对路径，不编成 data URI。
            updated = _BG_IMAGE_RE.sub(rf"\1{href}\3", updated, count=1)

        def _bg_div(match: re.Match[str]) -> str:
            if template == "beta":
                src = href or "../assets/beta/beta_static/content.png"
                return f'class="bg" style="background-image:url(\'{src}\')"'
            style = match.group(1)
            if re.search(r"opacity\s*:", style, flags=re.I):
                # 去掉误带的浅洗，避免内容底图发灰
                style = re.sub(r";?\s*opacity\s*:\s*[^;]+", "", style, count=1, flags=re.I)
            if href:
                if re.search(r"background-image\s*:", style, flags=re.I):
                    style = _BG_IMAGE_RE.sub(rf"\1{href}\3", style, count=1)
                else:
                    style = f"background-image:url('{href}');" + style
            return f'class="bg" style="{style}"'

        updated = re.sub(
            r'class="bg"\s+style="([^"]*)"',
            _bg_div,
            updated,
            count=1,
            flags=re.I,
        )
        if template == "beta":
            if 'class="bg"' not in updated:
                src = href or "../assets/beta/beta_static/content.png"
                updated = re.sub(
                    r'(<div class="slide"[^>]*>)',
                    rf'\1\n<div class="bg" style="background-image:url(\'{src}\')"></div>',
                    updated,
                    count=1,
                )
            # body / slide 同步 panel，与 content.png 同色兜底
            if re.search(r"<body\b[^>]*>", updated, flags=re.I):
                def _body_tag(m: re.Match[str]) -> str:
                    tag = m.group(0)
                    if re.search(r"style=", tag, flags=re.I):
                        if re.search(r"background\s*:", tag, flags=re.I):
                            tag = re.sub(
                                r"background\s*:\s*[^;\"']+",
                                f"background:{beta_panel}",
                                tag,
                                count=1,
                                flags=re.I,
                            )
                        else:
                            tag = re.sub(
                                r'style="',
                                f'style="background:{beta_panel};',
                                tag,
                                count=1,
                                flags=re.I,
                            )
                        return tag
                    return tag[:-1] + f' style="background:{beta_panel}">'

                updated = re.sub(r"<body\b[^>]*>", _body_tag, updated, count=1, flags=re.I)
            if re.search(r'<div class="slide"[^>]*style="', updated, flags=re.I):
                updated = re.sub(
                    r'(<div class="slide"[^>]*style=")([^"]*)(")',
                    lambda m: (
                        m.group(1)
                        + (
                            re.sub(
                                r"background\s*:\s*[^;]+",
                                f"background:{beta_panel}",
                                m.group(2),
                                count=1,
                                flags=re.I,
                            )
                            if re.search(r"background\s*:", m.group(2), flags=re.I)
                            else f"background:{beta_panel};" + m.group(2)
                        )
                        + m.group(3)
                    ),
                    updated,
                    count=1,
                    flags=re.I,
                )
            else:
                updated = re.sub(
                    r'(<div class="slide")(\s|>)',
                    rf'\1 style="background:{beta_panel}"\2',
                    updated,
                    count=1,
                )
            if "title-chevron" not in updated:
                if re.search(r'<div class="slide-header"\s*>', updated, flags=re.I):
                    updated = re.sub(
                        r'(<div class="slide-header"\s*>)',
                        rf"\1{chevron_svg}",
                        updated,
                        count=1,
                        flags=re.I,
                    )
                elif re.search(r'<p class="title"', updated, flags=re.I):
                    updated = re.sub(
                        r'(<p class="title")',
                        rf"{chevron_svg}\1",
                        updated,
                        count=1,
                        flags=re.I,
                    )
        else:
            # 有 content_bg 则挂图；否则用封面浅色 panel 实底（公众版不复用旧六模板底图）
            panel_fill = str(colors.get("panel") or colors.get("bg") or "#F4F8FF")
            body_bg = (
                f"#fff url('{href}') center / cover no-repeat" if href else panel_fill
            )
            if re.search(r"<body\b", updated, flags=re.I):
                updated = re.sub(
                    r'\s*<div class="bg"[^>]*>\s*</div>',
                    "",
                    updated,
                    flags=re.I,
                )

                def _non_beta_body(m: re.Match[str]) -> str:
                    # background 值常含 url('...')；勿用 [^;\"']+（会在单引号处截断拼坏）
                    tag = m.group(0)
                    if re.search(r'style="', tag, flags=re.I):
                        def _merge_body_style(sm: re.Match[str]) -> str:
                            style = sm.group(1)
                            style = re.sub(
                                r"background-image\s*:\s*[^;]+;?",
                                "",
                                style,
                                flags=re.I,
                            )
                            style = re.sub(
                                r"background\s*:\s*[^;]+;?",
                                "",
                                style,
                                flags=re.I,
                            )
                            style = style.strip().strip(";").strip()
                            merged = (
                                f"background:{body_bg};{style}"
                                if style
                                else f"background:{body_bg}"
                            )
                            return f'style="{merged}"'

                        return re.sub(
                            r'style="([^"]*)"',
                            _merge_body_style,
                            tag,
                            count=1,
                            flags=re.I,
                        )
                    return tag[:-1] + f' style="background:{body_bg}">'

                updated = re.sub(r"<body\b[^>]*>", _non_beta_body, updated, count=1, flags=re.I)
                if re.search(r'<div class="slide"[^>]*style="', updated, flags=re.I):
                    updated = re.sub(
                        r'(<div class="slide"[^>]*style=")([^"]*)(")',
                        lambda m: (
                            m.group(1)
                            + (
                                re.sub(
                                    r"background\s*:\s*[^;]+",
                                    "background:transparent",
                                    m.group(2),
                                    count=1,
                                    flags=re.I,
                                )
                                if re.search(r"background\s*:", m.group(2), flags=re.I)
                                else "background:transparent;" + m.group(2)
                            )
                            + m.group(3)
                        ),
                        updated,
                        count=1,
                        flags=re.I,
                    )
                else:
                    updated = re.sub(
                        r'(<div class="slide")(\s|>)',
                        r'\1 style="background:transparent"\2',
                        updated,
                        count=1,
                    )
            elif href and 'class="bg"' not in updated:
                # 有底图且无 body 的片段页：退化为 .bg
                updated = re.sub(
                    r'(<div class="slide"[^>]*>)',
                    rf'\1\n<div class="bg" style="background-image:url(\'{href}\')"></div>',
                    updated,
                    count=1,
                )
            elif not href and re.search(r'<div class="slide"[^>]*>', updated, flags=re.I):
                # 无 body 片段：slide 直接铺 panel
                if re.search(r'<div class="slide"[^>]*style="', updated, flags=re.I):
                    updated = re.sub(
                        r'(<div class="slide"[^>]*style=")([^"]*)(")',
                        lambda m: (
                            m.group(1)
                            + (
                                re.sub(
                                    r"background\s*:\s*[^;]+",
                                    f"background:{panel_fill}",
                                    m.group(2),
                                    count=1,
                                    flags=re.I,
                                )
                                if re.search(r"background\s*:", m.group(2), flags=re.I)
                                else f"background:{panel_fill};" + m.group(2)
                            )
                            + m.group(3)
                        ),
                        updated,
                        count=1,
                        flags=re.I,
                    )
                else:
                    updated = re.sub(
                        r'(<div class="slide")(\s|>)',
                        rf'\1 style="background:{panel_fill}"\2',
                        updated,
                        count=1,
                    )
        # 页题坐标/字号/颜色：权威为各模板壳（cmext 颜色也可由 CSS !important 兜底）
        if title_geo:
            left = title_geo.get("left")
            top = title_geo.get("top")
            size = title_geo.get("font_size")
            color = title_geo.get("color") or "var(--main)"

            def _title_style(style: str) -> str:
                if left is not None:
                    style = re.sub(
                        r"left\s*:\s*[^;]+",
                        f"left:{float(left):g}px",
                        style,
                        count=1,
                        flags=re.I,
                    )
                if top is not None:
                    style = re.sub(
                        r"top\s*:\s*[^;]+",
                        f"top:{float(top):g}px",
                        style,
                        count=1,
                        flags=re.I,
                    )
                if size is not None:
                    style = re.sub(
                        r"font-size\s*:\s*[^;]+",
                        f"font-size:{float(size):g}px",
                        style,
                        count=1,
                        flags=re.I,
                    )
                if re.search(r"color\s*:", style, flags=re.I):
                    style = re.sub(
                        r"color\s*:\s*[^;]+",
                        f"color:{color}",
                        style,
                        count=1,
                        flags=re.I,
                    )
                else:
                    style = f"color:{color};" + style
                return style

            # 历事故：官方壳在 class 与 style 之间有 data-baseline，紧邻式正则
            # 匹配不到已有 style → 误判“漏 style”再插一个，产生重复属性。
            # 先去重历史重复（贪心吞掉中间属性，保留首个 style），再按
            # “容忍中间属性”的正则统一改写。
            updated = re.sub(
                r'(<p class="title"[^>]*?style="[^"]*")[^>]*?\sstyle="[^"]*"',
                r"\1",
                updated,
                count=1,
                flags=re.I,
            )
            updated = re.sub(
                r'(<p class="title"[^>]*?)\s+style="([^"]*)"',
                lambda m: f'{m.group(1)} style="{_title_style(m.group(2))}"',
                updated,
                count=1,
                flags=re.I,
            )
            # 写页若漏掉 style，补齐壳几何，避免页题贴顶被 overflow 裁切
            if not re.search(r'<p class="title"[^>]*\sstyle="', updated, flags=re.I):
                parts: list[str] = []
                if left is not None:
                    parts.append(f"left:{float(left):g}px")
                if top is not None:
                    parts.append(f"top:{float(top):g}px")
                if size is not None:
                    parts.append(f"font-size:{float(size):g}px")
                parts.append("text-align:left")
                parts.append(f"color:{color}")
                style = ";".join(parts)
                updated = re.sub(
                    r'(class="title")(?!(?:[^>]*\s)style=)',
                    rf'\1 style="{style}"',
                    updated,
                    count=1,
                    flags=re.I,
                )
        # simple 槽顶 160；其余 132 — 换肤时改 #slot 内联 top/height
        if slot_geo.get("top") is not None or slot_geo.get("height") is not None:

            def _slot_tag(match: re.Match[str]) -> str:
                tag = match.group(0)
                if slot_geo.get("top") is not None:
                    top_v = float(slot_geo["top"])
                    if re.search(r"top\s*:", tag, flags=re.I):
                        tag = re.sub(
                            r"top\s*:\s*[^;\"\s]+",
                            f"top:{top_v:g}px",
                            tag,
                            count=1,
                            flags=re.I,
                        )
                    elif 'id="slot"' in tag:
                        tag = tag.replace(
                            'id="slot"',
                            f'id="slot" style="top:{top_v:g}px"',
                            1,
                        )
                if slot_geo.get("height") is not None:
                    h_v = float(slot_geo["height"])
                    if re.search(r"height\s*:", tag, flags=re.I):
                        tag = re.sub(
                            r"height\s*:\s*[^;\"\s]+",
                            f"height:{h_v:g}px",
                            tag,
                            count=1,
                            flags=re.I,
                        )
                return tag

            updated = re.sub(
                r'<div[^>]*id="slot"[^>]*>',
                _slot_tag,
                updated,
                count=1,
                flags=re.I,
            )
        if updated != text:
            path.write_text(updated, encoding="utf-8")
    image_notes = rewrite_content_image_uris(project)
    if image_notes:
        append_qa_issues(project, image_notes)


def assemble(project: Path, template: str) -> list[Path]:
    sys.path.insert(0, str(SKILL / "scripts"))
    import postprocess

    chrome = project / "chrome"
    chrome.mkdir(parents=True, exist_ok=True)
    css = chrome / "content.css"
    # 始终刷新壳 CSS，避免工程内旧 chrome/content.css 缺 OPT-TE-22 token
    shutil.copy(SKILL / "html" / "chrome" / "content.css", css)
    postprocess.ensure_deck_chrome(project, template)
    materialize_chrome_html(project)
    apply_content_template_skin(project, template)
    html_dir = project / "html_output"
    slides: list[Path] = []
    cover = html_dir / "s_cover.html"
    if cover.is_file():
        slides.append(cover)
    slides.extend(sorted(html_dir.glob("s_00*_toc.html")))
    count = len(content_pages(read_json(project / "outline.json")))
    for index in range(1, count + 1):
        for kind in ("a_lit_toc", "a_chapter"):
            chrome_html = html_dir / f"s_{index:02d}{kind}.html"
            if chrome_html.is_file() and chrome_html.stat().st_size > 0:
                slides.append(chrome_html)
        content = html_dir / f"c{index:02d}.html"
        if content.is_file() and content.stat().st_size > 0:
            slides.append(content)
    end = html_dir / "s_end.html"
    if end.is_file():
        slides.append(end)
    apply_deck_page_numbers(slides)
    (project / "slide_order.txt").write_text("\n".join(str(p) for p in slides), encoding="utf-8")
    return slides


class ConvertFailed(Exception):
    """html2pptx 两次都没有交出 PPTX。调用方改交已写好的 HTML。"""


_PPTX_NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "pr": "http://schemas.openxmlformats.org/package/2006/relationships",
    "ct": "http://schemas.openxmlformats.org/package/2006/content-types",
}
_SLIDE_REL_TYPE = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"
)


def _pptx_local(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1]
    return tag


def pptx_slide_text_fingerprints(pptx: Path) -> list[str]:
    """每页可见文字指纹（去空白后取前 120 字），供重复块检测。"""
    try:
        from pptx import Presentation
        from pptx.exc import PackageNotFoundError
    except ImportError as exc:  # pragma: no cover
        raise ConvertFailed(f"缺少 python-pptx，无法抽检页指纹：{exc}") from exc
    fingerprints: list[str] = []
    try:
        presentation = Presentation(str(pptx))
    except PackageNotFoundError:
        return []
    for slide in presentation.slides:
        chunks: list[str] = []
        for shape in slide.shapes:
            text = getattr(shape, "text", None)
            if not text:
                continue
            cleaned = " ".join(str(text).split())
            if cleaned:
                chunks.append(cleaned)
        fingerprints.append("|".join(chunks)[:120] if chunks else "")
    return fingerprints


def duplicate_slide_block_errors(fingerprints: list[str]) -> list[str]:
    """检测「整段页序列被重复粘贴」类坏合并（如 batch3×3）。

    规则：页数 ≥6 时，若存在长度 ≥3 的块在整本中完整重复 ≥2 次，则 ERROR。
    点亮目录等合法重复短文案不会触发（块长门槛 + 须整段再现）。
    """
    n = len(fingerprints)
    if n < 6:
        return []
    max_block = min(n // 2, 8)
    for block_len in range(max_block, 2, -1):
        seen: dict[tuple[str, ...], int] = {}
        for start in range(0, n - block_len + 1):
            block = tuple(fingerprints[start : start + block_len])
            if any(not item for item in block):
                continue
            seen[block] = seen.get(block, 0) + 1
        for block, count in seen.items():
            if count >= 2:
                sample = block[0][:40] if block[0] else "(空)"
                return [
                    f"PPTX 出现长度为 {block_len} 的重复页块 ×{count}"
                    f"（样例「{sample}…」）— 分批合并可能失败，禁止交付"
                ]
    return []


_MEDIA_CONTENT_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".emf": "image/x-emf",
    ".wmf": "image/x-wmf",
}


def _ensure_media_content_type(ctypes_root: ET.Element, ext: str) -> None:
    """合并批间媒体时补齐 [Content_Types] Default（缺 jpg 会导致 python-pptx KeyError）。"""
    ext = (ext or "").lower()
    if not ext.startswith("."):
        ext = f".{ext}" if ext else ""
    if not ext or ext not in _MEDIA_CONTENT_TYPES:
        return
    extension = ext.lstrip(".")
    for node in ctypes_root:
        if _pptx_local(node.tag) != "Default":
            continue
        if (node.get("Extension") or "").lower() == extension:
            return
    ET.SubElement(
        ctypes_root,
        f"{{{_PPTX_NS['ct']}}}Default",
        {"Extension": extension, "ContentType": _MEDIA_CONTENT_TYPES[ext]},
    )


def merge_pptx_zip(parts: list[Path], dest: Path) -> None:
    """按 ZIP 追加幻灯片合并多份 PPTX（通用；禁止 python-pptx relate_to）。

    html2pptx 全量偶发崩溃时分批转换，再用本函数合并。各批须来自同一引擎模板
    （共享 slideLayout / theme）。媒体与 slide 部件重编号，避免重名覆盖。
    """
    if not parts:
        raise ConvertFailed("没有可合并的 PPTX 分批")
    for part in parts:
        if not part.is_file() or part.stat().st_size == 0:
            raise ConvertFailed(f"分批 PPTX 无效：{part}")
    if len(parts) == 1:
        shutil.copyfile(parts[0], dest)
        return

    for prefix, uri in _PPTX_NS.items():
        ET.register_namespace(prefix if prefix != "pr" else "", uri)
    ET.register_namespace(
        "a", "http://schemas.openxmlformats.org/drawingml/2006/main"
    )

    with tempfile.TemporaryDirectory(prefix="pptx_merge_") as tmp:
        root = Path(tmp)
        base_dir = root / "base"
        base_dir.mkdir()
        with zipfile.ZipFile(parts[0]) as zf:
            zf.extractall(base_dir)

        pres_rels_path = base_dir / "ppt" / "_rels" / "presentation.xml.rels"
        pres_path = base_dir / "ppt" / "presentation.xml"
        ctypes_path = base_dir / "[Content_Types].xml"
        media_dir = base_dir / "ppt" / "media"
        slides_dir = base_dir / "ppt" / "slides"
        slides_rels_dir = slides_dir / "_rels"
        media_dir.mkdir(exist_ok=True)
        slides_dir.mkdir(exist_ok=True)
        slides_rels_dir.mkdir(exist_ok=True)

        pres_rels = ET.parse(pres_rels_path)
        pres_rels_root = pres_rels.getroot()
        ctypes = ET.parse(ctypes_path)
        ctypes_root = ctypes.getroot()
        pres = ET.parse(pres_path)
        pres_root = pres.getroot()
        sld_id_lst = pres_root.find("p:sldIdLst", _PPTX_NS)
        if sld_id_lst is None:
            raise ConvertFailed("presentation.xml 缺少 sldIdLst")

        def next_rid() -> int:
            ids = [
                int(node.get("Id", "rId0")[3:])
                for node in pres_rels_root
                if _pptx_local(node.tag) == "Relationship"
                and (node.get("Id") or "").startswith("rId")
            ]
            return (max(ids) if ids else 0) + 1

        def next_slide_num() -> int:
            nums = [
                int(m.group(1))
                for name in slides_dir.glob("slide*.xml")
                if (m := re.match(r"slide(\d+)\.xml$", name.name))
            ]
            return (max(nums) if nums else 0) + 1

        def next_media_num() -> int:
            nums: list[int] = []
            for name in media_dir.glob("image*"):
                match = re.match(r"image(\d+)\.", name.name)
                if match:
                    nums.append(int(match.group(1)))
            return (max(nums) if nums else 0) + 1

        def next_sld_id() -> int:
            ids = [int(node.get("id", "255")) for node in sld_id_lst]
            return (max(ids) if ids else 255) + 1

        slide_override = (
            "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
        )

        for part in parts[1:]:
            part_dir = root / f"part_{part.stem}"
            part_dir.mkdir()
            with zipfile.ZipFile(part) as zf:
                zf.extractall(part_dir)
            src_slides = sorted(
                (part_dir / "ppt" / "slides").glob("slide*.xml"),
                key=lambda path: int(re.search(r"(\d+)", path.stem).group(1)),
            )
            for src_slide in src_slides:
                new_num = next_slide_num()
                src_rels = (
                    part_dir
                    / "ppt"
                    / "slides"
                    / "_rels"
                    / f"{src_slide.stem}.xml.rels"
                )
                if src_rels.is_file():
                    rels_tree = ET.parse(src_rels)
                    rels_root = rels_tree.getroot()
                    for rel in list(rels_root):
                        if _pptx_local(rel.tag) != "Relationship":
                            continue
                        target = rel.get("Target") or ""
                        if "/media/" not in target.replace("\\", "/"):
                            continue
                        src_name = Path(target).name
                        src_media = part_dir / "ppt" / "media" / src_name
                        if not src_media.is_file():
                            continue
                        ext = src_media.suffix.lower()
                        new_name = f"image{next_media_num()}{ext}"
                        shutil.copyfile(src_media, media_dir / new_name)
                        rel.set("Target", f"../media/{new_name}")
                        _ensure_media_content_type(ctypes_root, ext)
                    rels_tree.write(
                        slides_rels_dir / f"slide{new_num}.xml.rels",
                        encoding="utf-8",
                        xml_declaration=True,
                    )
                shutil.copyfile(src_slide, slides_dir / f"slide{new_num}.xml")

                rid = f"rId{next_rid()}"
                ET.SubElement(
                    pres_rels_root,
                    f"{{{_PPTX_NS['pr']}}}Relationship",
                    {
                        "Id": rid,
                        "Type": _SLIDE_REL_TYPE,
                        "Target": f"slides/slide{new_num}.xml",
                    },
                )
                ET.SubElement(
                    sld_id_lst,
                    f"{{{_PPTX_NS['p']}}}sldId",
                    {
                        "id": str(next_sld_id()),
                        f"{{{_PPTX_NS['r']}}}id": rid,
                    },
                )
                ET.SubElement(
                    ctypes_root,
                    f"{{{_PPTX_NS['ct']}}}Override",
                    {
                        "PartName": f"/ppt/slides/slide{new_num}.xml",
                        "ContentType": slide_override,
                    },
                )

        # 合并后媒体扩展名可能多于首批（如首批无 jpg）
        for media in media_dir.glob("image*"):
            _ensure_media_content_type(ctypes_root, media.suffix.lower())

        pres_rels.write(pres_rels_path, encoding="utf-8", xml_declaration=True)
        pres.write(pres_path, encoding="utf-8", xml_declaration=True)
        ctypes.write(ctypes_path, encoding="utf-8", xml_declaration=True)

        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            dest.unlink()
        with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for path in base_dir.rglob("*"):
                if path.is_file():
                    zf.write(path, path.relative_to(base_dir).as_posix())


def _filename_bad(platform: str) -> re.Pattern[str]:
    """Windows 去掉 \\/:*?\"<>|。macOS 只去掉 : 和 /。Linux / 统信只去掉 /。"""
    if platform.startswith("win"):
        return re.compile(r'[\\/:*?"<>|\x00-\x1f]')
    if platform.startswith("darwin"):
        return re.compile(r"[:/\x00-\x1f]")
    return re.compile(r"[/\x00-\x1f]")


def delivery_task_name(project: Path, *, platform: str | None = None) -> str:
    """大纲标题去掉末尾「大纲」和当前系统的非法文件名字符。空标题用「演示文稿」。"""
    plat = platform or sys.platform
    title = ""
    outline_path = project / "outline.json"
    if outline_path.is_file():
        try:
            outline = read_json(outline_path)
        except (OSError, json.JSONDecodeError, SystemExit, ValueError):
            outline = {}
        raw = outline.get("title")
        if not str(raw or "").strip() and isinstance(outline.get("meta"), dict):
            raw = outline["meta"].get("title")
        title = str(raw or "")
    title = _filename_bad(plat).sub("", title).strip()
    if plat.startswith("win"):
        title = title.rstrip(" .")
    if title.endswith("大纲") and len(title) > 2:
        title = title[:-2].rstrip(" ." if plat.startswith("win") else " ")
    title = title[:80]
    return title or "演示文稿"


def delivery_pptx_path(
    project: Path,
    *,
    today: date | None = None,
    platform: str | None = None,
) -> Path:
    """交付路径：`{任务名称}_output/{任务名称}{MMDD}.pptx`。"""
    name = delivery_task_name(project, platform=platform)
    stamp = (today or date.today()).strftime("%m%d")
    folder = project / f"{name}_output"
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{name}{stamp}.pptx"


def place_pptx(project: Path, src: Path) -> Path:
    """复制到交付文件名。目标被占用时改写 ``_v2``、``_v3``…，其它错误不改名。"""
    final = delivery_pptx_path(project)
    if src.resolve() == final.resolve():
        return final
    try:
        shutil.copyfile(src, final)
    except PermissionError:
        for version in range(2, 20):
            alt = final.with_name(f"{final.stem}_v{version}{final.suffix}")
            try:
                shutil.copyfile(src, alt)
            except PermissionError:
                continue
            return alt
        raise
    return final


def _archive_delivery_report(project: Path, final: Path) -> None:
    """输出目录只留 PPTX。转换报告挪到 `.temp/`。"""
    report = Path(str(final) + ".report.json")
    if not report.is_file() or report.parent != final.parent:
        return
    archived = project / ".temp" / report.name
    archived.parent.mkdir(exist_ok=True)
    if archived.resolve() != report.resolve():
        shutil.move(str(report), str(archived))


def export_batched(
    project: Path,
    slides: list[Path],
    *,
    batch_size: int = 5,
    port: int = 9351,
    runner=None,
) -> Path:
    """分批 html2pptx 再 ZIP 合并；合并结果写到交付文件名。"""
    if batch_size < 1:
        raise ConvertFailed("batch_size 必须 ≥1")
    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    parts: list[Path] = []
    reports: list = []
    run = runner or subprocess.check_call
    for index in range(0, len(slides), batch_size):
        batch = slides[index : index + batch_size]
        batch_i = index // batch_size + 1
        out = dest_dir / f"batch{batch_i}.pptx"
        cmd = [
            sys.executable,
            str(SKILL / "scripts" / "html2pptx" / "html2pptx.py"),
            *[str(path) for path in batch],
            "-o",
            str(out),
            "--port",
            str(port + batch_i),
            "--shots",
            str(project / ".temp" / "shots"),
        ]
        reason = f"分批 {batch_i} 转换没有生成 PPTX"
        for _attempt in (1, 2):
            try:
                run(cmd)
            except (OSError, subprocess.CalledProcessError) as exc:
                reason = f"分批 {batch_i} 转换命令失败：{exc}"
                continue
            if out.is_file() and out.stat().st_size > 0:
                break
            reason = f"分批 {batch_i} 转换没有生成 PPTX"
        else:
            raise ConvertFailed(reason)
        report_path = Path(str(out) + ".report.json")
        if not report_path.is_file():
            raise ConvertFailed(f"分批 {batch_i} 缺少转换报告")
        loaded = json.loads(report_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, list):
            raise ConvertFailed(f"分批 {batch_i} 转换报告不是列表")
        reports.extend(loaded)
        parts.append(out)

    dest = delivery_pptx_path(project)
    merge_pptx_zip(parts, dest)
    (Path(str(dest) + ".report.json")).write_text(
        json.dumps(reports, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return dest


def export(project: Path, slides: list[Path], port: int, *, runner=None) -> Path:
    """转 PPT。命令失败或没有文件时再试 1 次，仍失败抛 ConvertFailed。禁止第三次。"""
    dest = delivery_pptx_path(project)
    cmd = [
        sys.executable,
        str(SKILL / "scripts" / "html2pptx" / "html2pptx.py"),
        *[str(p) for p in slides],
        "-o",
        str(dest),
        "--port",
        str(port),
        "--shots",
        str(project / ".temp" / "shots"),
    ]
    run = runner or subprocess.check_call
    reason = "转换没有生成 PPTX"
    for _attempt in (1, 2):
        try:
            run(cmd)
        except (OSError, subprocess.CalledProcessError) as exc:
            reason = f"转换命令失败：{exc}"
            continue
        if dest.is_file() and dest.stat().st_size > 0:
            return dest
        reason = "转换没有生成 PPTX"
    raise ConvertFailed(reason)


# page_motif → 快速档版式名（validate 与 prepare 共用）
PPTXGEN_MOTIF_MODE = {
    "statement": "陈述底条",
    "emphasize": "演进步骤",
    "compare": "对比栏",
    "process": "三重收益",
    "icon_grid": "痛点墙",
    "photo": "图文特写",
    "v_steps": "清单侧栏",
    "table_wide": "数据表格",
    "table": "数据表格",
    "kpi": "大号数字",
    "matrix": "矩阵网格",
    "system": "系统图",
    "architecture": "系统图",
}


def pptxgen_layout_mode(page: dict) -> str:
    """由 page_motif + 挂图数推导快速档版式（与 validate 同口径）。"""
    motif = str(page.get("page_motif") or page.get("page_type") or "").strip().lower()
    img_n = len(page.get("images") or []) + sum(
        1
        for sec in (page.get("sections") or [])
        if isinstance(sec, dict) and sec.get("img")
    )
    layout_mode = PPTXGEN_MOTIF_MODE.get(motif) or "对比栏"
    if motif == "photo" and img_n < 2:
        layout_mode = "左文右图" if img_n else "对比栏"
    if layout_mode == "图文特写" and img_n < 2:
        layout_mode = "左文右图" if img_n else "对比栏"
    return layout_mode


def prepare_pptxgen_outline(project: Path) -> list[str]:
    """导出前：plan→大纲挂图 + fail-open 材料挂 + F-96 错挂重挂 + motif 收敛。

    快速 PptxGen 不走 SVG 变体/desc 厚门；挂图对题与禁空槽在此收口。
    相邻同版式不在此静默轮换——写页 Agent 自觉换；校验仅 WARN；引擎可静默改版。
    """
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    import postprocess
    from pipeline_state import stamp_outline

    outline_path = project / "outline.json"
    data = read_json(outline_path)
    pages = postprocess.get_outline_pages(data)
    notes: list[str] = []
    option = "multi"
    try:
        from user_constraints import load_user_constraints

        option = str(
            (load_user_constraints(project) or {}).get("image_option") or "multi"
        ).strip().lower()
    except Exception:
        uc = project / "user_constraints.json"
        if uc.is_file():
            try:
                raw = json.loads(uc.read_text(encoding="utf-8-sig"))
                if isinstance(raw, dict):
                    option = str(raw.get("image_option") or "multi").strip().lower()
            except (OSError, ValueError, TypeError):
                pass
    for note in apply_image_plan_to_outline(project, pages):
        notes.append(note)
        print(f"HANG: {note}")
    for note in fail_open_hang_material_images(project, pages, option):
        notes.append(note)
        print(f"HANG: {note}")
    remount = getattr(postprocess, "_autofix_remount_mismatched_images", None)
    if remount is not None:
        remount(project, pages, notes)
    for page in pages:
        if not isinstance(page, dict):
            continue
        imgs = postprocess.page_hung_image_names(page)
        motif = str(page.get("page_motif") or "").strip().lower()
        if motif == "photo" and len(imgs) < 2:
            page["page_motif"] = "statement" if imgs else "compare"
            notes.append(
                f"motif photo→{page['page_motif']} (imgs={len(imgs)}; ban empty photoPair)"
            )
    data["pages"] = pages
    stamp_outline(data, "assemble_pptxgen")
    outline_path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    for note in notes:
        if note.startswith("P") or "image-plan" in note or "fail-open" in note:
            continue
        print(f"WARN: {note}", file=sys.stderr)
    return notes


def export_pptxgen(project: Path, template: str) -> Path:
    """快速档 PptxGenJS 全链路（含六壳）。不经 HTML→html2pptx。"""
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from pptxgen_fast_deck import export_fast_pptx

    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    return export_fast_pptx(project, template, dest_dir / "deck.pptx")


def write_index(project: Path, slides: list[Path]) -> Path:
    """浏览器直接打开的单页。内容图已在页内；壳层底图只在 HTML 交付时随页登记。"""
    frames: list[str] = []
    for index, slide in enumerate(slides, 1):
        rel = slide.relative_to(project).as_posix()
        frames.append(
            f'<iframe title="第{index}页" src="{rel}" '
            'style="width:1280px;height:720px;border:0;display:block"></iframe>'
        )
    dest = project / "index.html"
    dest.write_text(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>deck</title></head>'
        '<body style="margin:0;background:#111">'
        + "\n".join(frames)
        + "</body></html>",
        encoding="utf-8",
    )
    return dest


def sample_pages(slides: list[Path]) -> list[dict]:
    """抽检只看封面、第一张内容页、尾页。"""
    names = [slide.name for slide in slides]

    def first(pred) -> tuple[str, int]:
        for index, name in enumerate(names, 1):
            if pred(name):
                return name, index
        return "", 0

    cover, cover_index = first(lambda name: "cover" in name)
    content, content_index = first(lambda name: re.fullmatch(r"c\d+\.html", name) is not None)
    end, end_index = "", 0
    for index, name in enumerate(names, 1):
        if name.startswith("s_end"):
            end, end_index = name, index
    return [
        {"role": "封面", "file": cover, "index": cover_index},
        {"role": "内容页", "file": content, "index": content_index},
        {"role": "尾页", "file": end, "index": end_index},
    ]


def soffice_source(path: Path) -> tuple[str, bool]:
    """返回 (注入|随包|系统, 是否钉死 25.8.7)。"""
    injected = (os.environ.get("MOBILEWORK_SOFFICE_BIN") or "").strip()
    if injected:
        try:
            if Path(injected).resolve() == path.resolve():
                return "注入", False
        except OSError:
            pass
    from host_runtime import resource_roots

    try:
        resolved = path.resolve()
    except OSError:
        return "系统", False
    for root in resource_roots():
        sidecar = root / "sidecars" / "libreoffice"
        try:
            resolved.relative_to(sidecar.resolve())
            return "随包", True
        except (OSError, ValueError):
            continue
    return "系统", False


def write_spotcheck(project: Path, record: dict) -> None:
    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    (dest_dir / "spotcheck.json").write_text(
        json.dumps(record, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def run_spotcheck(project: Path, pptx: Path, slides: list[Path]) -> dict:
    """按第 1 节转一次 PDF。失败或没有 soffice 仍保留 PPTX，不标视觉通过。"""
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    import check_render_backend

    record = {
        "status": "未做",
        "visual_pass": False,
        "source": None,
        "version_pinned": False,
        "soffice": None,
        "pages": sample_pages(slides),
        "note": "没有 soffice，抽检未做，不标视觉通过",
    }
    found = [item for item in check_render_backend._candidates() if item.is_file()]
    if not found:
        write_spotcheck(project, record)
        return record
    soffice = found[0]
    source, pinned = soffice_source(soffice)
    record["source"] = source
    record["version_pinned"] = pinned
    record["soffice"] = str(soffice)
    # pptxgen 无 HTML 页序（slides=[]）时勿误报「缺封面」；仍可按 PPTX 转 PDF
    if slides and any(item["index"] == 0 for item in record["pages"]):
        record["note"] = "页序里缺封面、内容页或尾页，不标视觉通过"
        write_spotcheck(project, record)
        return record
    if not slides:
        record["pages"] = [
            {"role": "封面", "file": "", "index": 1},
            {"role": "内容页", "file": "", "index": 2},
            {"role": "尾页", "file": "", "index": 3},
        ]
    outdir = project / ".temp" / "spotcheck"
    profile = project / ".temp" / "lo-profile"
    outdir.mkdir(parents=True, exist_ok=True)
    profile.mkdir(parents=True, exist_ok=True)
    uri = "file:///" + quote(profile.resolve().as_posix().lstrip("/"), safe="/:")
    cmd = [
        str(soffice),
        f"-env:UserInstallation={uri}",
        "--headless",
        "--norestore",
        "--convert-to",
        "pdf",
        "--outdir",
        str(outdir),
        str(pptx),
    ]
    failed = "转换失败，不重试，不标视觉通过"
    try:
        result = subprocess.run(cmd, capture_output=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired):
        record["note"] = failed
        write_spotcheck(project, record)
        return record
    pdf = outdir / f"{pptx.stem}.pdf"
    if result.returncode != 0 or not pdf.is_file() or pdf.stat().st_size == 0:
        record["note"] = failed
        write_spotcheck(project, record)
        return record
    record["status"] = "已抽检"
    record["visual_pass"] = False
    if source == "系统":
        record["note"] = (
            f"系统安装，不是钉死的 {PINNED_LIBREOFFICE}。"
            "已转 PDF，抽到封面、一页内容页、尾页，供人核字体折行，不标视觉通过"
        )
    elif source == "注入":
        record["note"] = (
            f"使用注入路径，未对照 {PINNED_LIBREOFFICE}。"
            "已转 PDF，抽到封面、一页内容页、尾页，供人核字体折行，不标视觉通过"
        )
    else:
        record["note"] = (
            f"随包 {PINNED_LIBREOFFICE}。"
            "已转 PDF，抽到封面、一页内容页、尾页，供人核字体折行，不标视觉通过"
        )
    write_spotcheck(project, record)
    return record


def write_deliverables(
    project: Path,
    delivery: str,
    path: Path | list[Path],
    *,
    note: str = "",
    partial: dict[str, object] | None = None,
) -> None:
    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    paths = path if isinstance(path, list) else [path]
    payload: dict[str, object] = {
        "delivery": delivery,
        "files": [str(item.resolve()) for item in paths],
    }
    if note:
        payload["note"] = note
    if partial:
        payload.update(partial)
    (dest_dir / "deliverables.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    # 出片后钉死进度锚：禁 Soft 计页/挂图再 patch→assemble（磐舟实证 UI 假忙）
    try:
        from pipeline_state import write_next_step

        files = payload["files"]
        first = files[0] if isinstance(files, list) and files else ""
        next_line = (
            f"NEXT=TodoWrite 六条全部 completed → 回报 DELIVERABLE 绝对路径：{first}；"
            "成稿已在 .temp/deliverables.json；"
            "禁 Soft/计页/QA_OPEN/WARN 再 patch_outline / save_outline / assemble；"
            "禁为凑页或挂图纠结；任务结束"
        )
        if partial:
            missing = partial.get("missing_pages")
            detail = ",".join(str(x) for x in missing) if isinstance(missing, list) else ""
            next_line = (
                f"NEXT=TodoWrite 六条全部 completed → 回报 DELIVERABLE 绝对路径：{first}；"
                "这是分阶段草稿（deliverables.json 里 partial=true），"
                f"汇报必须写明缺页 {(detail or '见 missing_pages')} 与原因；"
                "禁再写新页 / 禁二次 assemble / 禁为 Soft 改页；任务结束"
            )
        write_next_step(
            project,
            "交付完成 · 禁止 Soft 返工",
            next_line,
            todos="Todo1–6 completed",
        )
    except Exception:
        pass


def deliverables_exist(project: Path) -> bool:
    """已有可打开成稿登记时，禁止 Soft 驱动二次 assemble。"""
    path = Path(project) / ".temp" / "deliverables.json"
    if not path.is_file() or path.stat().st_size < 8:
        return False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return False
    files = data.get("files") if isinstance(data, dict) else None
    if not isinstance(files, list) or not files:
        return False
    return any(Path(str(item)).is_file() for item in files)


def _project_file_for_asset_href(project: Path, href: str | None) -> Path | None:
    if not href:
        return None
    rel = href.replace("\\", "/")
    while rel.startswith("./"):
        rel = rel[2:]
    while rel.startswith("../"):
        rel = rel[3:]
    if not rel or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
        return None
    candidate = (project / rel).resolve()
    try:
        candidate.relative_to(project.resolve())
    except ValueError:
        return None
    if candidate.is_file():
        return candidate
    return None


def resolve_shell_background(project: Path, template: str) -> Path | None:
    """当前模板里 asset_href 能找到、且已在工程内的一张壳层底图。"""
    if not template:
        return None
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    import postprocess

    try:
        theme = postprocess.load_theme(template)
    except SystemExit:
        return None
    href = (
        postprocess.asset_href(project, theme, "content_bg")
        or postprocess.asset_href(project, theme, "slide_bg")
        or postprocess.asset_href(project, theme, "background")
    )
    return _project_file_for_asset_href(project, href)


def retarget_shell_background(
    project: Path,
    slides: list[Path],
    template: str,
) -> Path | None:
    """只在 HTML 交付时调用：拷贝 shell-bg.png，并改内容页第一处 background-image。

    封面、目录、点亮页、章节页、尾页的壳层图不改成这张内容底图。
    """
    source = resolve_shell_background(project, template)
    if source is None:
        return None
    dest = project / "shell-bg.png"
    try:
        if source.resolve() != dest.resolve():
            shutil.copyfile(source, dest)
    except OSError:
        return None
    if not dest.is_file():
        return None
    for page in slides:
        if not re.fullmatch(r"c\d+\.html", page.name, re.IGNORECASE):
            continue
        if not page.is_file():
            continue
        try:
            text = page.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        try:
            rel = Path(os.path.relpath(dest, page.parent)).as_posix()
        except ValueError:
            continue
        updated = _BG_IMAGE_RE.sub(
            lambda match, href=rel: f"{match.group(1)}{href}{match.group(3)}",
            text,
            count=1,
        )
        if updated == text:
            continue
        try:
            page.write_text(updated, encoding="utf-8")
        except OSError:
            continue
    return dest


def publish_html_delivery(
    project: Path,
    slides: list[Path],
    template: str,
    *,
    note: str = "",
    blocked: bool = False,
) -> Path:
    """登记 index.html；壳层底图找到时再登记同级 shell-bg.png。不登记内容图目录。

    ``blocked=True``（交付前硬闸未过）时只写 index、不登记交付件。
    """
    shell = retarget_shell_background(project, slides, template)
    dest = write_index(project, slides)
    files: list[Path] = [dest]
    if shell is None:
        missing = "壳层底图未附上"
        note = f"{note}；{missing}" if note else missing
    else:
        files.append(shell)
    if blocked:
        return dest
    partial_note, partial = partial_delivery_note(project)
    if partial_note:
        note = f"{note}；{partial_note}" if note else partial_note
    write_deliverables(project, "html", files, note=note, partial=partial)
    return dest


def write_qa_issues(project: Path, items: list[str], *, blocked: list[str] | None = None) -> Path:
    """未过检清单。``blocked`` 非空 = 交付前硬闸：有页真正坏了（内容出画布/被裁/溢出）。

    2026-10-29 实测：c06/c08 的 ``OUT_OF_CANVAS`` 与 ``TEXT_OVERFLOW 78px`` 只被记进
    本清单（``blocked_delivery`` 永远 False），于是带裁切的 PPTX 直接交付。现在这些
    项进 ``blocked_items``，未登记交付件、由调用方打 ERROR+ACT。
    """
    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    dest = dest_dir / "qa-issues.json"
    hard = [str(item) for item in (blocked or [])]
    payload = {
        "blocked_delivery": bool(hard),
        "blocked_items": hard,
        "note": "缺页记入本清单，仍导出已有页；但 blocked_items 非空 = 交付前硬闸未过，"
        "不登记交付件。空 design_note 为组装 Hard，不进本清单。坐标线索不足 2 处、"
        "笔记列数不符、形状量级不足为 Soft，可进本清单。转换失败再试 1 次，"
        "仍无 PPTX 则交付 HTML 并写明 PPT 未生成。",
        "items": items,
    }
    dest.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return dest


def append_qa_issues(project: Path, items: list[str]) -> None:
    if not items:
        return
    path = project / ".temp" / "qa-issues.json"
    current: list[str] = []
    hard: list[str] = []
    if path.is_file():
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(loaded, dict) and isinstance(loaded.get("items"), list):
            current = [str(item) for item in loaded["items"]]
            raw_hard = loaded.get("blocked_items")
            if isinstance(raw_hard, list):
                hard = [str(item) for item in raw_hard]
    current.extend(items)
    write_qa_issues(project, current, blocked=hard)


def deliver_html_fallback(
    project: Path,
    slides: list[Path],
    reason: str,
    template: str = "",
) -> Path:
    """PPT 没生成时登记已写好的页面。不再转第三次。"""
    note = f"PPT 未生成：{reason}"
    append_qa_issues(project, [note])
    return publish_html_delivery(project, slides, template, note=note)


def publish_pptx(project: Path, temp_pptx: Path, *, blocked: list[str] | None = None) -> Path:
    if not temp_pptx.is_file() or temp_pptx.stat().st_size == 0:
        raise ConvertFailed("转换没有生成 PPTX")
    report_path = Path(str(temp_pptx) + ".report.json")
    if not report_path.is_file():
        raise ConvertFailed("转换报告缺失，转换未完成")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    if not isinstance(report, list):
        raise ConvertFailed("转换报告不是列表，转换未完成")
    # 分批合并若误用 python-pptx relate_to，会交付「同一批页重复 N 次」——交付前 Hard 拦
    dupes = duplicate_slide_block_errors(pptx_slide_text_fingerprints(temp_pptx))
    if dupes:
        raise ConvertFailed(dupes[0])
    edge = fill_edge_errors(report)
    if edge:
        append_qa_issues(project, edge)
        for item in edge:
            print(f"QA_OPEN: {item}", file=sys.stderr)
    final = place_pptx(project, temp_pptx)
    _archive_delivery_report(project, final)
    if blocked:
        # 硬闸：文件落在输出目录供自检，但不登记交付件（不给"已交付"的错觉）
        return final
    # 缺页交付：文件名标 _draft + deliverables 记 partial，避免「半本也算成稿」
    note, partial = partial_delivery_note(project)
    if partial:
        final = mark_partial_pptx(final)
    write_deliverables(project, "pptx", final, note=note, partial=partial)
    return final


def delivery_hard_accepted(project: Path) -> bool:
    """交付前硬闸是否被显式放行：只认 ``AIPPT_ACCEPT_HARD_DELIVERY=1``。

    这对应「用户明确接受当前状态才可交未完成稿」。时间盒救援窗口**不**自动放行：
    救援只允许补页与修 P0，修不完就留内部文件并汇报，不把带裁切的稿当交付件。
    """
    _ = project
    raw = str(os.environ.get("AIPPT_ACCEPT_HARD_DELIVERY", "") or "").strip().lower()
    return raw in {"1", "true", "on", "yes"}


def print_delivery_hard_act(project: Path, blockers: list[str]) -> None:
    """硬闸未过的唯一出口提示：定点改这几页，再装一次。"""
    print(
        f"ERROR: 交付前体检仍有 {len(blockers)} 处硬伤（内容出画布/被裁/溢出）→"
        " 不登记交付件",
        file=sys.stderr,
    )
    print(
        "ACT=按上面的 P<页>/选择器定点改：python scripts/patch_page.py --project . --page <页> "
        "--path <选择器> --set '<样式>'（先机械自愈，仍报再改文案/加高容器，Hard≤3 轮）；"
        "改完必须重跑一次全量 assemble；"
        "确需交付未完成稿时，由用户明确接受后置 AIPPT_ACCEPT_HARD_DELIVERY=1 再装一次，"
        "并在交付说明写明 blocked_items",
        file=sys.stderr,
    )
    print(
        f"NOTE=明细见 {project / '.temp' / 'qa-issues.json'} 的 blocked_items；"
        "未登记的稿仍留在输出目录，仅供自检，不算交付",
        file=sys.stderr,
    )


def print_timebox_status(project: Path) -> None:
    """印时间盒相位；过 ``T_review`` 再钉 ``WRITE_NEW_PAGE=FORBIDDEN``。

    判据只有一处（`pipeline_state.timebox_write_allowed`），这里只负责外显。
    """
    try:
        from pipeline_state import timebox_phase, timebox_write_allowed

        phase = timebox_phase(project)
        allowed = timebox_write_allowed(project)
    except Exception:  # noqa: BLE001 — 判据缺失不挡体检
        return
    print(f"TIMEBOX={phase}")
    if allowed:
        return
    print("WRITE_NEW_PAGE=FORBIDDEN")
    print(
        "ACT=TIMEBOX_EXCEEDED：本条只做只读体检，新页不计入交付；"
        "下一工具必须全量 assemble（缺页写进交付说明），"
        "禁再写新页、禁 patch 新页、禁为 Soft 改已有页",
        file=sys.stderr,
    )


def delivery_coverage(project: Path) -> tuple[int, int]:
    """(已写内容页, outline 计划内容页)。读不出来时返回 (0, 0)。

    交付覆盖率门的唯一来源。历史事故：8 页里只有 1 页正文也照常登记
    ``deliverables.json``，用户拿到的成稿没有任何「这是未完成稿」的痕迹。
    """
    try:
        from pipeline_state import quality_html_coverage

        have, expected, _stems = quality_html_coverage(project)
        return have, expected
    except Exception:  # noqa: BLE001 — 判据缺失时按「齐」处理，不误标草稿
        return 0, 0


def partial_delivery_note(project: Path) -> tuple[str, dict[str, object]]:
    """缺页时的交付说明 + 结构化字段；齐了返回 ("", {})。"""
    have, expected = delivery_coverage(project)
    if expected <= 0 or have >= expected:
        return "", {}
    missing = [
        f"c{i:02d}"
        for i in range(1, expected + 1)
        if not (project / "html_output" / f"c{i:02d}.html").is_file()
        or (project / "html_output" / f"c{i:02d}.html").stat().st_size == 0
    ]
    note = (
        f"分阶段草稿：内容页 {have}/{expected} 已写"
        + (f"，缺 {','.join(missing)}" if missing else "")
        + "（时间盒内未写完；未完成页与原因须在汇报里写明）"
    )
    return note, {
        "partial": True,
        "pages_have": have,
        "pages_expected": expected,
        "missing_pages": missing,
    }


def mark_partial_pptx(final: Path) -> Path:
    """未写完的稿在文件名上标 ``_draft``——用户不看 JSON 也知道这不是最终版。"""
    if final.stem.endswith("_draft"):
        return final
    target = final.with_name(f"{final.stem}_draft{final.suffix}")
    for version in range(1, 20):
        candidate = (
            target
            if version == 1
            else target.with_name(f"{target.stem}_v{version}{target.suffix}")
        )
        if not candidate.exists():
            try:
                shutil.move(str(final), str(candidate))
            except OSError:
                return final
            return candidate
    return final


def reassemble_allowed() -> bool:
    """显式放行二次 assemble：只认 ``AIPPT_REASSEMBLE=1``（出片硬闸的唯一旁路）。"""
    raw = str(os.environ.get("AIPPT_REASSEMBLE", "") or "").strip().lower()
    return raw in {"1", "true", "on", "yes"}


def print_delivered(final: Path) -> None:
    """统一出片终端契约：印绝对路径 + 停止指令，封死 Soft 回改 / 二次 assemble。

    快速档（pptxgen / html2pptx）与质量档共用；上一版质量档只印 ``OK:`` 而无
    ``DELIVERABLE:``/``ACT=DELIVERED``，LLM 会把后置 ``SPOTCHECK``/``EMPTY_CHAPTER``
    的 WARN 当成「还需回改 HTML」，从而触发 Issue 1 的回改循环。
    """
    print(f"DELIVERABLE: {final}")
    print(
        "ACT=DELIVERED：立刻 TodoWrite 六条全 completed 并回报上方绝对路径；"
        "禁 Soft/计页/QA_OPEN/WARN 再 patch_outline / save_outline / 改 HTML / 二次 assemble；"
        "任务结束",
        file=sys.stderr,
    )
    print(
        "TODO_HINT=1–5 completed | 6 in_progress→completed after report | "
        "TodoWrite 六条全部 completed；交付已写入 .temp/deliverables.json"
    )


def stamp_fast(project: Path) -> None:
    """按 outline.style_recipe 改写内容页上已有的配方变量。"""
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from fast_recipe import stamp_html

    outline_path = project / "outline.json"
    if not outline_path.is_file():
        return
    outline = read_json(outline_path)
    recipe = outline.get("style_recipe")
    if recipe not in RECIPES:
        return
    for index, _page in enumerate(content_pages(outline), 1):
        path = project / "html_output" / f"c{index:02d}.html"
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        stamped = stamp_html(text, str(recipe))
        if stamped != text:
            path.write_text(stamped, encoding="utf-8")


def write_visual_shots(project: Path) -> dict:
    """登记转换浏览器已经写入的内容页截图。不再另开浏览器。"""
    dest_dir = project / ".temp" / "shots"
    outline = read_json(project / "outline.json")
    pages: list[dict] = []
    for index, _page in enumerate(content_pages(outline), 1):
        html_name = f"c{index:02d}.html"
        shot = dest_dir / f"c{index:02d}.png"
        item = {"page": index, "html": html_name, "shot": "", "status": "未截图"}
        if shot.is_file() and shot.stat().st_size > 0:
            item["shot"] = str(shot.resolve())
            item["status"] = "已截图"
        pages.append(item)
    if pages and all(item["status"] == "已截图" for item in pages):
        status = "已截图"
    elif any(item["status"] == "已截图" for item in pages):
        status = "部分截图"
    else:
        status = "未截图"
    record = {
        "canvas": "1280x720",
        "status": status,
        "note": "内容页截图由转换浏览器写入。疏密以槽内铺满检查为准。PDF 抽检只核对字体和折行。",
        "pages": pages,
    }
    (project / ".temp").mkdir(exist_ok=True)
    (project / ".temp" / "visual-check.json").write_text(
        json.dumps(record, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return record


AUDIT_REWRITE_RULES = frozenset({"OUT_OF_CANVAS", "TEXT_CLIPPED", "OCCLUDED", "OVERLAP"})
AUDIT_OVERFLOW_REWRITE_PX = 6


def audit_overflow_px(issue: dict) -> int | None:
    message = str(issue.get("message") or "")
    match = re.search(r"约\s*(\d+)\s*px", message)
    if match is None:
        return None
    return int(match.group(1))


def audit_issue_rewrites(issue: dict) -> bool:
    """SPEC §1.2.5：只有这几类 error 在写页时改 HTML。"""
    if str(issue.get("severity") or "") != "error":
        return False
    rule = str(issue.get("rule") or "")
    if rule in AUDIT_REWRITE_RULES:
        return True
    if rule != "TEXT_OVERFLOW":
        return False
    pixels = audit_overflow_px(issue)
    return pixels is not None and pixels > AUDIT_OVERFLOW_REWRITE_PX


def classify_audit_report(page: int, report: object) -> list[str]:
    """组装只点名规则。改页类与只记类都进清单，本函数不表示还要再改一轮。"""
    if not isinstance(report, dict):
        return [f"P{page} slide-audit 未跑：报告无法解析"]
    issues = report.get("issues")
    if not isinstance(issues, list):
        return [f"P{page} slide-audit 未跑：报告无法解析"]
    lines: list[str] = []
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        severity = str(issue.get("severity") or "")
        if severity not in {"error", "warning"}:
            continue
        rule = str(issue.get("rule") or "未知")
        message = str(issue.get("message") or "").strip()
        kind = "改页" if audit_issue_rewrites(issue) else "记录"
        detail = f"：{message}" if message else ""
        lines.append(f"P{page} slide-audit {kind} {rule}{detail}")
    return lines


def _audit_page(node: str, audit: Path, html: Path, report_path: Path) -> str | None:
    """跑一页 slide-audit 落到 report_path；成功返回 None。"""
    # 先删旧报告：崩溃时残留的同名报告会被当成本轮结果，误判成"已体检"
    try:
        report_path.unlink(missing_ok=True)
    except OSError:
        pass
    cmd = [
        node,
        str(audit),
        str(html),
        "--min-font",
        "18",
        "--no-out",
        "--json",
        str(report_path),
        "--quiet",
    ]
    try:
        proc = subprocess.run(
            cmd, capture_output=True, timeout=60, text=True, encoding="utf-8", errors="replace"
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return str(exc)
    if report_path.is_file():
        return None
    # 失败必须带证据：只回「没有报告」时，写页/交付都无从判断是浏览器缺失、
    # 页面脚本抛错还是引擎异常（实测 2026-10-29 有一页就是这么静默过去的）。
    noise = f"{proc.stderr or ''}\n{proc.stdout or ''}".strip()
    tail = [line.strip() for line in noise.splitlines() if line.strip()][-3:]
    detail = " | ".join(tail)[:300]
    return f"没有报告（exit={proc.returncode}{'：' + detail if detail else '，无输出'}）"


def _quality_pages_ready(project: Path) -> bool:
    """计划页已全部写完 → 写页期体检让位给组装，不再逐页挑刺。"""
    try:
        from pipeline_state import coverage_decision

        force, _empty, _have, _expected = coverage_decision(project, rescue=False)
        return force
    except Exception:
        return False


def audit_newest_page(project: Path) -> tuple[list[str], str]:
    """写页期只体检「刚写完那一页」，返回（改页类问题，未跑原因）。

    为什么只查一页：``--check-only`` 原先**完全不**跑 slide-audit，单页溢出要等
    全量 assemble 才暴露，那时只能整页重写（≈1–2k 输出 token）。这里按最新一份
    ``html_output/cNN.html`` 跑一次（约 1.3s，不写 HTML），让溢出在写页当轮就被
    ``patch_page.py`` 修掉。只报改页类（error 且 >6px），warning 不进清单。
    """
    node = shutil.which("node")
    audit = SKILL / "scripts" / "slide-audit" / "slide-audit.mjs"
    if not node:
        return [], "slide-audit 未跑：没有 node"
    if not audit.is_file():
        return [], f"slide-audit 未跑：缺少 {audit.name}"
    html_dir = project / "html_output"
    pages = sorted(html_dir.glob("c[0-9][0-9].html")) if html_dir.is_dir() else []
    if not pages:
        return [], ""
    html = pages[-1]
    dest = project / ".temp"
    dest.mkdir(exist_ok=True)
    report_path = dest / f"{html.stem}.audit.json"
    failure = _audit_page(node, audit, html, report_path)
    if failure:
        return [], f"{html.name} slide-audit 未跑：{failure}"
    try:
        payload = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [], f"{html.name} 报告无法解析：{exc}"
    issues = payload.get("issues") if isinstance(payload, dict) else None
    if not isinstance(issues, list):
        return [], f"{html.name} 报告无 issues"
    page = int(re.sub(r"\D+", "", html.stem) or "0")
    return [line for line in classify_audit_report(page, payload) if " 改页 " in line], ""


def audit_pages(project: Path) -> tuple[dict[int, Path], list[str]]:
    """逐页跑 slide-audit，返回 ``{页码: 报告路径}`` 与未跑项（全量只跑一遍）。"""
    items: list[str] = []
    node = shutil.which("node")
    audit = SKILL / "scripts" / "slide-audit" / "slide-audit.mjs"
    if not node:
        return {}, ["slide-audit 未跑：没有 node"]
    if not audit.is_file():
        return {}, [f"slide-audit 未跑：缺少 {audit.name}"]
    outline = read_json(project / "outline.json")
    dest_dir = project / ".temp"
    dest_dir.mkdir(exist_ok=True)
    reports: dict[int, Path] = {}
    for index, _page in enumerate(content_pages(outline), 1):
        html = project / "html_output" / f"c{index:02d}.html"
        if not html.is_file():
            items.append(f"P{index} slide-audit 未跑：缺少 {html.name}")
            continue
        report_path = dest_dir / f"c{index:02d}.audit.json"
        failure = _audit_page(node, audit, html, report_path)
        if failure:
            items.append(f"P{index} slide-audit 未跑：{failure}")
            continue
        reports[index] = report_path
    return reports, items


def classify_audit_files(reports: dict[int, Path]) -> list[str]:
    """把最终报告转成 QA 行（按页码升序）。"""
    items: list[str] = []
    for index in sorted(reports):
        try:
            payload = json.loads(Path(reports[index]).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            items.append(f"P{index} slide-audit 未跑：报告无法解析")
            continue
        items.extend(classify_audit_report(index, payload))
    return items


def audit_blockers(page: int, report: object) -> list[str]:
    """``error`` 且属于改页类 → 交付前硬闸项（页面真的坏了，不能静默交付）。"""
    if not isinstance(report, dict):
        return []
    issues = report.get("issues")
    if not isinstance(issues, list):
        return []
    out: list[str] = []
    for issue in issues:
        if not isinstance(issue, dict) or not audit_issue_rewrites(issue):
            continue
        rule = str(issue.get("rule") or "未知")
        message = str(issue.get("message") or "").strip()
        path = str(issue.get("path") or "").strip()
        detail = f"：{message}" if message else ""
        where = f"（{path[:80]}）" if path else ""
        out.append(f"P{page} {rule}{detail}{where}")
    return out


def run_quality_audit_autofix(
    project: Path, *, check_only: bool
) -> tuple[list[str], list[str]]:
    """质量档：audit 全量一次 → 槽内字号自愈 → 仅改动页复检 → 汇总 QA。

    自愈会改 HTML，因此 check-only 不执行（只体检不写盘）。返回
    ``(清单项, 硬闸项)``：清单项按规则名记录；硬闸项是自愈之后仍然坏着的
    ``OUT_OF_CANVAS`` / ``TEXT_CLIPPED`` / ``TEXT_OVERFLOW >6px``——它们会挡住
    交付件登记（见 ``write_qa_issues`` 的 ``blocked``）。不得把未跑写成通过。
    """
    if check_only:
        print(
            "NOTE=overflow_autofix 仅在全量组装执行"
            "（check-only 只做本页只读体检，不改 HTML）",
            file=sys.stderr,
        )
        return [], []
    reports, items = audit_pages(project)
    if not reports:
        return items, []
    try:
        from overflow_autofix import autofix_reports
    except ImportError as exc:
        items.append(f"overflow_autofix 未跑：导入失败 {exc}")
    else:
        try:
            items.extend(autofix_reports(project, reports))
        except (OSError, RuntimeError, ValueError, TypeError) as exc:
            items.append(f"overflow_autofix 未跑：{exc}")
    items.extend(classify_audit_files(reports))
    blockers: list[str] = []
    for index in sorted(reports):
        try:
            payload = json.loads(Path(reports[index]).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        blockers.extend(audit_blockers(index, payload))
    return items, blockers


def resolve_engine(mode: str, delivery: str, engine: str) -> str:
    """质量档强制 html2pptx；快速 pptx 默认 pptxgen，可显式退回 html2pptx。"""
    if mode == "quality" or delivery == "html":
        return "html2pptx"
    if engine in {"pptxgen", "html2pptx"}:
        return engine
    return "pptxgen"




def enforce_assemble_mode(project: Path, cli_mode: str) -> str | None:
    """CLI `--mode` 必须等于盘上 `user_constraints.mode`；否则打印 ERROR 返回 None。"""
    from user_constraints import disk_assemble_mode, load_user_constraints

    uc = load_user_constraints(project)
    if uc.get("_load_error"):
        print(
            f"ERROR: user_constraints.json 损坏: {uc['_load_error']}",
            file=sys.stderr,
        )
        print("ACT=先 step0_commit 重写约束后再 assemble", file=sys.stderr)
        return None
    disk = disk_assemble_mode(project)
    if disk is None:
        print(
            "ERROR: 缺 user_constraints.mode — 禁止手填 --mode 开跑（会发明快速档）",
            file=sys.stderr,
        )
        print(
            "ACT=先 step0_commit --delivery pptx|html --mode fast|quality 写入约束；"
            "本会话未选制作方式不得 assemble --mode fast",
            file=sys.stderr,
        )
        return None
    if cli_mode != disk:
        print(
            f"ERROR: --mode {cli_mode} 与 user_constraints.mode={disk} 不一致",
            file=sys.stderr,
        )
        print(
            f"ACT=只用盘上 mode={disk}；禁止擅自改成 {cli_mode}；"
            "质量开写中禁另开同主题快速档",
            file=sys.stderr,
        )
        return None
    return disk


def ensure_chrome_css_for_check(project: Path) -> None:
    """写页期体检前置：把技能自带 chrome/content.css 落到工程内。

    壳模板链 ``../chrome/content.css``，但该文件原先只在最终 ``assemble()``
    才拷贝——写页期 ``--check-only`` 的 slide-audit 以 ``file:///`` 渲染页面，
    css 404 会被浏览器静默降级，审计测到的是**无样式**几何（槽位/模板变量
    全部失效），单页体检因此失真。此处幂等落盘（缺了才拷），不覆盖工程内
    已有内容（全量 assemble 仍会强制刷新）。
    """
    css = project / "chrome" / "content.css"
    if css.is_file():
        return
    css.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(SKILL / "html" / "chrome" / "content.css", css)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--template", required=True)
    parser.add_argument("--mode", choices=("quality", "fast"), required=True)
    parser.add_argument("--delivery", choices=("pptx", "html"), default="pptx")
    parser.add_argument(
        "--engine",
        choices=("auto", "pptxgen", "html2pptx"),
        default="auto",
        help="快速 pptx 默认 pptxgen；传 html2pptx 走旧路径（评估期保留）",
    )
    parser.add_argument("--port", type=int, default=9330)
    parser.add_argument(
        "--batched",
        action="store_true",
        help="质量档 html2pptx 分批转换后 ZIP 合并（全量易崩时用；禁止 python-pptx relate_to）",
    )
    parser.add_argument("--batch-size", type=int, default=5)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args(argv)
    project = Path(args.project)
    pinned = enforce_assemble_mode(project, args.mode)
    if pinned is None:
        return 2
    args.mode = pinned
    # 写页期体检前置：content.css 未落盘会让 slide-audit 全程无样式渲染，
    # 单页体检失真（槽位/模板变量失效）。缺了才拷，全量 assemble 仍强制刷新。
    if args.check_only and args.mode == "quality":
        ensure_chrome_css_for_check(project)
    # 出片硬闸：已有可打开成稿即禁二次 assemble（Issue 1 回改循环根因）。
    # 旁路 AIPPT_REASSEMBLE=1；--check-only 是写页期体检，不受此闸。
    if not args.check_only and deliverables_exist(project) and not reassemble_allowed():
        print("OK: deliverables already exist")
        print(f"DELIVERABLE: {project / '.temp' / 'deliverables.json'}")
        print(
            "NEXT=report DELIVERABLE 绝对路径；禁 Soft/计页/QA 再改页或二次 assemble；"
            "确需重装置 AIPPT_REASSEMBLE=1 再跑",
            file=sys.stderr,
        )
        return 0
    if args.mode == "fast":
        stamp_fast(project)
    engine = resolve_engine(args.mode, args.delivery, args.engine)
    # 快速档：plan→outline / fail-open 挂图 +（pptxgen）错挂重挂，再校验/导出
    if args.mode == "fast" and args.delivery == "pptx":
        prepare_pptxgen_outline(project)
    errors = validate(
        project,
        args.mode,
        template=args.template,
        engine=engine,
    )
    qa = list(LAST_QA_ISSUES)
    if args.check_only and args.mode == "quality":
        # 时间盒判据外显：本页 Hard / 整本范围问题都要先看到「还接不接新页」。
        # 历史事故：时间盒只打 stderr 文案，写页路径无人读它，超 T_RESCUE 后仍写 11 页。
        print_timebox_status(project)
    if errors:
        if args.check_only:
            # P2-7：仅本页 Hard 升 FAIL_HARD；DECK_SCOPE / 缺后续页已在 qa
            page_hard = [
                e
                for e in errors
                if not str(e).startswith("DECK_SCOPE:")
                and "MISSING_LATER_PAGE" not in str(e)
            ]
            if args.mode == "quality":
                write_qa_issues(project, qa + list(errors))
            if page_hard:
                print("CHECK=FAIL_HARD", file=sys.stderr)
                for item in page_hard:
                    tag = "THIS_PAGE_HARD"
                    if str(item).startswith("LAYOUT_NAME:"):
                        tag = "LAYOUT_NAME"
                    print(f"ERROR: {tag}: {item}", file=sys.stderr)
                print(
                    "ACT=CHECK=FAIL_HARD：先跑一次 "
                    "python scripts/patch_page.py --project . --page <本页> "
                    "（机械自愈 + 复检 + --path/--set 定点改，禁整页重写）；"
                    "仍有 THIS_PAGE_HARD/LAYOUT_NAME 再考虑重写本页，Hard≤3轮；"
                    "MISSING_LATER_PAGE/DECK_SCOPE/Soft 禁止当成本页必改；"
                    "用尽留最佳页进下一页",
                    file=sys.stderr,
                )
                return 2
            # 仅有整本范围问题：记 QA，不挡本页前进
            qa.extend(str(e) for e in errors)
            errors = []
        elif args.mode == "quality":
            # 全量组装：可打开成稿优先——原 Hard 记入 QA_OPEN，不挡导出（与缺页仍导出同策）
            qa.extend(str(e) for e in errors)
            write_qa_issues(project, qa)
            print("CHECK=DELIVER_WITH_QA", file=sys.stderr)
            for item in errors:
                print(f"QA_OPEN: {item}", file=sys.stderr)
            print(
                "ACT=全量 assemble 不因铺满/页数/缺图/同骨架等停交付；"
                "已记 QA_OPEN；仅无页或转换失败才失败；禁再为 QA 开改页回合",
                file=sys.stderr,
            )
            errors = []
        else:
            for item in errors:
                print(f"ERROR: {item}", file=sys.stderr)
            return 2
    # 质量档：一次 audit → 槽内字号自愈 → 改动页复检（不动 720 壳；无 LLM）
    hard_block: list[str] = []
    if args.mode == "quality":
        audit_items, hard_block = run_quality_audit_autofix(
            project, check_only=args.check_only
        )
        qa.extend(audit_items)
    # 写页期本页体检（只读）：check-only 原来一条 audit 都不跑，单页溢出要等全量
    # assemble 才暴露；页数已够（timebox 钉锚）时不查，优先全量 assemble。
    page_hard: list[str] = []
    if args.check_only and args.mode == "quality" and not _quality_pages_ready(project):
        page_hard, page_audit_note = audit_newest_page(project)
        if page_audit_note:
            print(f"NOTE={page_audit_note}", file=sys.stderr)
        qa.extend(page_hard)
    empty_chapters: list[str] = []
    if args.mode == "quality" and not args.check_only:
        try:
            from pipeline_state import empty_outline_chapters

            empty_chapters = empty_outline_chapters(project)
        except Exception:
            empty_chapters = []
        qa.extend(empty_chapters)
    if args.mode == "quality" or qa:
        write_qa_issues(
            project, qa, blocked=[] if args.check_only else hard_block
        )
        if qa:
            print(f"QA_OPEN: {len(qa)} 见 {project / '.temp' / 'qa-issues.json'}")
            writing = (project / "_quality_pages_confirmed.txt").is_file()
            for item in qa:
                if "MISSING_LATER_PAGE" in str(item):
                    print(f"MISSING_LATER_PAGE: {item}", file=sys.stderr)
                elif str(item).startswith("DECK_SCOPE:"):
                    print(f"{item}", file=sys.stderr)
                    if writing or args.check_only:
                        print(
                            "NOTE=DECK_SCOPE 已记 QA_OPEN（不挡续页/assemble）；"
                            "写页期禁 save_outline/禁改本页 HTML",
                            file=sys.stderr,
                        )
                    else:
                        print(
                            "ACT=DECK_SCOPE：回改大纲合并内容页后再 save；"
                            "禁当成本页 HTML 必改",
                            file=sys.stderr,
                        )
    if args.check_only:
        if page_hard:
            print("CHECK=FAIL_HARD", file=sys.stderr)
            for item in page_hard:
                print(f"ERROR: THIS_PAGE_HARD: {item}", file=sys.stderr)
            print(
                "ACT=先跑 python scripts/patch_page.py --project . --page <本页>"
                "（机械自愈 + 复检 + --path/--set 定点改，禁整页重写）；"
                "仍报再改文案/布局，Hard≤3 轮",
                file=sys.stderr,
            )
            return 2
        if qa:
            print("CHECK=PASS_SOFT")
            print("OK: design check (Soft/MISSING_LATER_PAGE/DECK_SCOPE 已记入 QA_OPEN，不改页)")
        else:
            print("CHECK=PASS")
            print("OK: design check")
        # 计划页全部写完时由脚本直接钉锚全量 assemble，不靠再跑 pipeline_run
        force_now = False
        if args.mode == "quality":
            try:
                from pipeline_state import (
                    coverage_decision,
                    pin_quality_full_assemble_next,
                    timebox_rescue_active,
                )

                rescue = timebox_rescue_active(project)
                force_now, empty_chapters, have_html, expected_pages = coverage_decision(
                    project, rescue=rescue
                )
                if force_now:
                    next_line = pin_quality_full_assemble_next(
                        project,
                        template=str(args.template or "biz"),
                        have=have_html,
                        expected=expected_pages,
                    )
                    print("ACT=FULL_ASSEMBLE_NOW")
                    print(
                        "REASON=quality_html_complete_assemble_once"
                        if expected_pages > 0 and have_html >= expected_pages
                        else "REASON=quality_timebox_rescue_assemble_once"
                    )
                    print(f"HTML_HAVE={have_html} HTML_EXPECTED={expected_pages}")
                    print(next_line)
                    print(
                        "NOTE=Soft/DECK_SCOPE/MISSING_LATER 已记 QA，不挡交付；"
                        "下一工具必须全量 assemble（禁再 Edit 任意页）"
                    )
                    return 0
                if empty_chapters:
                    # 收尾只认「计划页全部写完」；空章只是让写手先补这一章
                    for item in empty_chapters:
                        print(item, file=sys.stderr)
                    print(
                        "ACT=WRITE_MISSING_CHAPTER：还有整章一页未写"
                        "（章节页后面直接跟尾页）；先补该章缺号页，"
                        "页齐后再 check-only",
                        file=sys.stderr,
                    )
                    print(f"HTML_HAVE={have_html} HTML_EXPECTED={expected_pages}")
                    return 0
            except Exception:
                force_now = False
        print(
            "ACT=CONTINUE_NEXT_PAGE：无 THIS_PAGE_HARD/ERROR:/CHECK=FAIL_HARD → "
            "立刻写下一内容页；"
            "见 ACT=FULL_ASSEMBLE_NOW → 下一工具必须全量 assemble；"
            "MISSING_LATER_PAGE/DECK_SCOPE/WARN/QA_OPEN/Soft/CHECK=PASS_SOFT "
            "不改页、不重跑、禁第4轮、禁 save_outline；"
            "写页期禁整读 source_map/source/outline.json；"
            "Hard 禁 Read/rg/Get-Content skills/**/ai-ppt-generation/scripts/*.py；"
            "禁跟旧 validate/patch 锚；一份工程只跟本工程 _next_step（并行用独立工程目录）"
        )
        return 0
    # PptxGenJS：不经 HTML 组装；壳层+版式由 node 入口直接画
    if engine == "pptxgen" and args.delivery == "pptx":
        temp_pptx = export_pptxgen(project, args.template)
        print("ENGINE: pptxgen")
        final = place_pptx(project, temp_pptx)
        # OPT-TE-16 / SPEC §1.2.5：快速导出后强制 detect_layout（必查清单）。
        # 先体检后登记交付：检出问题时不留下「已交付」的 deliverables.json（Issue 2）。
        layout = run_detect_layout(project, final)
        print(f"DETECT_LAYOUT: {layout.get('status')} {layout.get('note')}")
        if layout.get("fail"):
            print(
                "ERROR: detect_layout 检出布局问题（AIPPT_DETECT_LAYOUT_FAIL=1）"
                f" — 见 {project / '.temp' / 'detect_layout.json'}",
                file=sys.stderr,
            )
            return 2
        write_deliverables(project, "pptx", final)
        record = run_spotcheck(project, final, [])
        print(f"SPOTCHECK: {record['status']} {record['note']}")
        print("VISUAL: skipped (pptxgen)")
        print(f"OK: {final}")
        print_delivered(final)
        return 0
    slides = assemble(project, args.template)
    if not slides:
        print("ERROR: 没有可交付的页面", file=sys.stderr)
        return 2
    if empty_chapters:
        for item in empty_chapters:
            print(f"EMPTY_CHAPTER: {item}", file=sys.stderr)
    hard_accepted = False
    if hard_block:
        hard_accepted = delivery_hard_accepted(project)
        for item in hard_block:
            print(f"ERROR: DELIVERY_HARD: {item}", file=sys.stderr)
        if hard_accepted:
            print(
                "WARN=用户已明确接受未完成稿（AIPPT_ACCEPT_HARD_DELIVERY=1）："
                "照常导出，必须把 blocked_items 写进交付说明",
                file=sys.stderr,
            )
    if args.delivery == "html":
        blocked = bool(hard_block) and not hard_accepted
        dest = publish_html_delivery(project, slides, args.template, blocked=blocked)
        if blocked:
            print_delivery_hard_act(project, hard_block)
            return 2
        print(f"OK: {dest}")
        print_delivered(dest)
        return 0
    try:
        if args.batched:
            temp_pptx = export_batched(
                project,
                slides,
                batch_size=max(1, args.batch_size),
                port=args.port,
            )
            print("ENGINE: html2pptx (batched zip-merge)")
        else:
            temp_pptx = export(project, slides, args.port)
            print("ENGINE: html2pptx")
        if args.mode == "quality":
            final = publish_pptx(
                project, temp_pptx, blocked=hard_block if not hard_accepted else []
            )
        else:
            if not temp_pptx.is_file() or temp_pptx.stat().st_size == 0:
                raise ConvertFailed("转换没有生成 PPTX")
            dupes = duplicate_slide_block_errors(pptx_slide_text_fingerprints(temp_pptx))
            if dupes:
                raise ConvertFailed(dupes[0])
            final = place_pptx(project, temp_pptx)
            write_deliverables(project, "pptx", final)
    except ConvertFailed as exc:
        usable = [path for path in slides if path.is_file() and path.stat().st_size > 0]
        if not usable:
            print(f"ERROR: PPT 未生成：{exc}", file=sys.stderr)
            return 2
        dest = deliver_html_fallback(project, usable, str(exc), args.template)
        print(f"PPT 未生成：{exc}")
        print(f"OK: {dest}")
        print_delivered(dest)
        return 0
    record = run_spotcheck(project, final, slides)
    visual = write_visual_shots(project)
    print(f"SPOTCHECK: {record['status']} {record['note']}")
    print(f"VISUAL: {visual['status']}")
    print(f"OK: {final}")
    if hard_block and not hard_accepted:
        print_delivery_hard_act(project, hard_block)
        return 2
    if empty_chapters:
        print(
            "WARN=上面 EMPTY_CHAPTER 的章节只有章节页没有内容页："
            "交付说明必须写明，禁当成完整成书汇报",
            file=sys.stderr,
        )
    # 质量档 publish_pptx / 快速档 html2pptx 共用出片终端契约：DELIVERABLE 必须是
    # 最后一条可见指令，避免 LLM 被后置 SPOTCHECK/VISUAL/EMPTY_CHAPTER 的 WARN 拉回改页。
    print_delivered(final)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
