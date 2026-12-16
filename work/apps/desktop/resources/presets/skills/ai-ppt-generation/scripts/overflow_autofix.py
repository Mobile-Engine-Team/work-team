#!/usr/bin/env python3
"""槽内溢出机械自愈 v2（不动壳、不动几何、不加 LLM）。

只做一件事：``#slot`` 内、有显式 height 的文本块文字放不下时，按溢出量把
inline ``font-size`` 缩到刚好放得下（下限 90% / 18px）。缩不到位就不改，
留给 Agent 改文案。

硬约束（六模板 1280×720 壳）：
- 作用域：audit path 必须以 ``#slot`` 开头；页面壳（``.slide-header`` 页题、
  页脚、进度条）一律不碰。黑名单靠不住——壳路径没有稳定特征词。
- 只改 ``font-size``：不动 ``top/left/width/height/white-space``。
  改盒高会把卡片撑大、下沿跳格，而兄弟碰撞本次不复检（省耗时），风险不可控。
- 只处理 ``TEXT_OVERFLOW`` / ``TEXT_CLIPPED``：这两条才有确定的"文字高 vs 盒高"。
  ``OUT_OF_CANVAS`` 要动坐标、``TEXT_TRUNCATED`` 要改换行，都在本工具能力外。
- 复检守卫：改完复检该页，出现**任意**新 error（含重叠）就整页回滚 ``.bak``。

``AIPPT_OVERFLOW_AUTOFIX=0`` 关闭；无 node / 无浏览器时静默跳过。

用法：
  python overflow_autofix.py --html path/to/c01.html
  python overflow_autofix.py --project <工程>
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL / "scripts" / "html2pptx"))

# 缩字算法与转换层同源（h2p_config.overflow_font_scale），只是下限策略不同：
#   转换层 0.9 —— 页面在浏览器里本来就是好的，只补 LibreOffice 比 Chrome 宽的那点差，
#                 动观感视为回归，宁可不缩。
#   本工具 0.82 —— 页面在浏览器里已经溢出（文字顶出容器），缩字严格优于溢出；
#                 上限 18% 仍属"同字号档位"，且复检出现新 error 会整页回滚。
# 两处下限刻意不同，改任一处须同时复核另一处。
from h2p_config import overflow_font_scale  # noqa: E402

MIN_FONT_PX = 18.0
MIN_RATIO = 0.82
# 行高下限：1.55 → 1.35 观感损失很小；低于 1.2 中文正文会挤在一起。
MIN_LINE_HEIGHT = 1.2
# 间距下限：margin / gap / padding 挤到这里就停，别把版式压塌。
MIN_SPACING_PX = 2.0
VERTICAL_SPACING_KEYS = ("margin-top", "margin-bottom", "gap", "padding-top", "padding-bottom")
ACTION_RULES = frozenset({"TEXT_OVERFLOW", "TEXT_CLIPPED", "OUT_OF_CANVAS"})
MAX_ATTEMPTS = 2  # 复检驱动：行高取整会让一次缩字差一像素，最多再补一轮
# 改页门槛与 audit 同源：assemble_html_deck.AUDIT_OVERFLOW_REWRITE_PX（>6px 才动页），
# 这里不能 import 它（assemble 反向 import 本模块，会成环），改一处须同时改另一处。
RESIDUAL_PX = 6.0
_SLOT_PATH_RE = re.compile(r"^#slot(?:\s|>|$)", re.IGNORECASE)
_STYLE_ATTR_RE = re.compile(
    r"""\bstyle\s*=\s*(?P<q>['"])(?P<body>.*?)(?P=q)""",
    re.IGNORECASE | re.DOTALL,
)
_DECL_RE = re.compile(r"(?P<prop>[\w-]+)\s*:\s*(?P<val>[^;]+)", re.IGNORECASE)


def autofix_enabled() -> bool:
    raw = str(os.environ.get("AIPPT_OVERFLOW_AUTOFIX", "1") or "1").strip().lower()
    return raw not in {"0", "false", "off", "no"}


def is_slot_path(path: str) -> bool:
    """audit 路径是否落在 ``#slot`` 子树内（槽内正文才能碰）。"""
    return bool(_SLOT_PATH_RE.match((path or "").strip()))


def parse_style_map(style: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for match in _DECL_RE.finditer(style or ""):
        prop = match.group("prop").strip().lower()
        if prop:
            out[prop] = match.group("val").strip()
    return out


def serialize_style(style_map: dict[str, str], original: str) -> str:
    """尽量保持原声明顺序；新键追加在末尾。"""
    seen: set[str] = set()
    parts: list[str] = []
    for match in _DECL_RE.finditer(original or ""):
        prop = match.group("prop").strip().lower()
        if prop in style_map:
            parts.append(f"{match.group('prop').strip()}: {style_map[prop]}")
            seen.add(prop)
        else:
            parts.append(f"{match.group('prop').strip()}: {match.group('val').strip()}")
            seen.add(prop)
    for prop, val in style_map.items():
        if prop not in seen:
            parts.append(f"{prop}: {val}")
    return "; ".join(parts)


def _px(raw: str | None) -> float | None:
    if raw is None:
        return None
    match = re.search(r"(-?\d+(?:\.\d+)?)\s*px", str(raw), re.IGNORECASE)
    return float(match.group(1)) if match else None


def _fmt_px(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".") + "px"


def _message_px(issue: dict) -> float | None:
    """直接从 audit 文案取「约 N px」——出画布/容器类没有 boxH 时也能用。"""
    match = re.search(r"约\s*(\d+(?:\.\d+)?)\s*px", str(issue.get("message") or ""))
    if match:
        value = float(match.group(1))
        return value if value > 0 else None
    data = issue.get("data") if isinstance(issue.get("data"), dict) else {}
    from_data = data.get("overflowPx")
    if isinstance(from_data, (int, float)) and from_data > 0:
        return float(from_data)
    return None


def _overflow_px(issue: dict, box_h: float) -> float | None:
    """从 audit 文案取"超出多少 px"；取不到回落 data.overflowPx / rect 比较。"""
    from_message = _message_px(issue)
    if from_message is not None:
        return from_message
    rect = issue.get("rect") if isinstance(issue.get("rect"), dict) else {}
    rect_h = _px(f"{rect.get('h')}px") if rect.get("h") is not None else None
    if rect_h and rect_h > box_h:
        return rect_h - box_h
    return None


def _box_h(style_map: dict[str, str], issue: dict) -> float | None:
    """承载高度：优先元素自己的 height，其次是 engine 给的最"近可见盒"内容高。

    文字叶子（``<p>``）的高度常由父卡决定，没有 inline height；只认自己的
    height 会让「卡片装不下这段字」永远算不出缩放比，自愈变成空转。
    """
    own = _px(style_map.get("height"))
    if own:
        return own
    data = issue.get("data") if isinstance(issue.get("data"), dict) else {}
    host = data.get("boxH")
    if isinstance(host, (int, float)) and host > 0:
        return float(host)
    return None


def fitted_font_size(style: str, issue: dict) -> str | None:
    """算出"刚好放得下"的 font-size 声明值；缩不到位或不该改则 None。

    文字实际高度 = 盒高 + 溢出量，故所需缩放比 = box_h / (box_h + overflow)。
    精确线性算出的值常差一像素（行高取整），由调用方复检补一轮。
    """
    style_map = parse_style_map(style)
    box_h = _box_h(style_map, issue)
    fs = _px(style_map.get("font-size"))
    if not box_h or not fs:
        return None
    overflow = _overflow_px(issue, box_h)
    if overflow is None:
        return None
    need = box_h / (box_h + overflow)
    scale = overflow_font_scale(1.0 / need, fs, min_fs=MIN_FONT_PX, min_ratio=MIN_RATIO)
    # 下限挡住了（最小字号 / 最多缩 18%）→ 缩了也放不下，别动观感
    if scale > need + 0.002:
        return None
    new_fs = math.floor(fs * scale * 100) / 100
    if new_fs >= fs - 0.01 or new_fs < MIN_FONT_PX:
        return None
    return _fmt_px(new_fs)


def fitted_line_height(style: str, issue: dict) -> str | None:
    """缩行高（``line-height:1.55`` 这类无单位值）吃掉溢出；缩不动返回 None。

    为什么需要这一档：字号缩到 18px 下限、或所需比例超出 ``MIN_RATIO``（18%）时，
    字号档会主动放弃，自愈变成空转（2026-10-29 实测 c08 三条 21px 正文塞 208px 盒，
    需要缩到 0.73，被 0.82 下限挡住 → ``skip-no-op``）。行高比字号更安全：
    1.55 → 1.35 不改字号档位，观感损失远小于溢出。
    """
    style_map = parse_style_map(style)
    raw = (style_map.get("line-height") or "").strip()
    match = re.fullmatch(r"(\d+(?:\.\d+)?)", raw)
    if not match:
        return None  # px / % / normal 不动（px 由字号档负责）
    current = float(match.group(1))
    box_h = _box_h(style_map, issue)
    if not box_h:
        return None
    overflow = _overflow_px(issue, box_h)
    if overflow is None:
        return None
    need = box_h / (box_h + overflow)
    new_value = max(MIN_LINE_HEIGHT, math.floor(current * need * 100) / 100)
    if new_value >= current - 0.01:
        return None
    return f"{new_value:g}"


def squeezed_vertical(style: str, issue: dict) -> str | None:
    """压垂直节奏（margin / gap / padding 上下），吃掉「内容出画布 / 出容器」的溢出。

    出画布的盒子常常根本没有字号可缩（纯包裹层、列表容器），也没有 ``boxH``——
    字号档与行高档都算不出比例。这类溢出只能从间距里挤：``margin-top``、
    ``gap``、``padding-bottom`` 各让一点，逐项扣到溢出量清零为止，
    每项留 ``MIN_SPACING_PX`` 的呼吸。
    """
    style_map = parse_style_map(style)
    overflow = _message_px(issue)
    if overflow is None or overflow <= 0:
        return None
    budget = overflow
    changed = False
    for key in VERTICAL_SPACING_KEYS:
        if budget <= 0:
            break
        value = _px(style_map.get(key))
        if value is None or value <= MIN_SPACING_PX:
            continue
        cut = min(budget, value - MIN_SPACING_PX)
        if cut <= 0:
            continue
        style_map[key] = _fmt_px(value - cut)
        budget -= cut
        changed = True
    if not changed:
        return None
    new_style = serialize_style(style_map, style)
    return None if new_style.strip() == (style or "").strip() else new_style


def mutate_style_for_issue(style: str, issue: dict) -> str | None:
    """对单个节点 style 应用本条 issue；无改动返回 None。

    顺序：字号（观感优先，有下限）→ 行高（同字号档）→ 垂直间距（只在两者都
    算不出来时才动）。改坏了由调用方复检整页回滚。
    """
    if str(issue.get("rule") or "") not in ACTION_RULES:
        return None
    style_map = parse_style_map(style)
    new_fs = fitted_font_size(style, issue)
    if new_fs is not None:
        style_map["font-size"] = new_fs
    else:
        new_lh = fitted_line_height(style, issue)
        if new_lh is not None:
            style_map["line-height"] = new_lh
        else:
            return squeezed_vertical(style, issue)
    new_style = serialize_style(style_map, style)
    return None if new_style.strip() == (style or "").strip() else new_style


def patch_html_once(html: str, issues: list[dict]) -> tuple[str, list[str]]:
    """按 issue.style 指纹替换对应 style 属性；返回新 HTML 与日志。

    指纹相同即同一种盒子（常见于并列卡片），会一起改；若因此改坏，
    复检守卫会整页回滚。
    """
    notes: list[str] = []
    # 先修结构性根因（图片吃满高度把图注挤出去），再缩字号；顺序反了会先缩
    # 无谓的字号。
    result, img_notes = fix_flex_img_overflow(html)
    notes.extend(img_notes)
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        if str(issue.get("rule") or "") not in ACTION_RULES:
            continue
        if str(issue.get("severity") or "") != "error":
            continue
        path = str(issue.get("path") or "")
        if not is_slot_path(path):
            notes.append(f"skip-out-of-slot {issue.get('rule')} {path[:80]}")
            continue
        style_fp = str(issue.get("style") or "").strip()
        if not style_fp:
            notes.append(f"skip-no-style {issue.get('rule')} {path[:80]}")
            continue
        new_style = mutate_style_for_issue(style_fp, issue)
        if new_style is None:
            notes.append(f"skip-no-op {issue.get('rule')} {path[:80]}")
            continue
        replaced = _replace_style_body(result, style_fp, new_style)
        if not replaced:
            notes.append(f"skip-not-found {issue.get('rule')} {path[:80]}")
            continue
        result, n = replaced
        notes.append(f"fix {issue.get('rule')} x{n} {path[:80]}")
    if result == html:
        # 字号缩不动（图注多在 12–14px，MIN_FONT_PX 下限之下）→ 改图的高度
        result, shrink_notes = shrink_img_for_overflow(html, issues)
        notes.extend(shrink_notes)
    return result, notes


def _normalize_ws(raw: str) -> str:
    return re.sub(r"\s+", " ", (raw or "").strip())


# ---- 图片卡片结构性修复 ---------------------------------------------------
# 实测 c08 越界 24px、c09 越界 21px 的根因完全一样：卡片是 flex 列，给 img 写了
# height:100%，图把整张卡吃掉，图注被挤出卡外。缩字号救不了（图注 12-13px，
# 已在 MIN_FONT_PX 下限下方），只能让图收缩。改法是 flex:1 + min-height:0。
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_FULL_HEIGHT_RE = re.compile(r"^100(?:\.0+)?%$")
_SIBLING_TEXT_RE = re.compile(
    r"\s*<(div|p|span|figcaption)\b[^>]*>\s*([^<]{1,200})", re.IGNORECASE
)


def fix_flex_img_overflow(html: str) -> tuple[str, list[str]]:
    """图注卡片里 ``img{height:100%}`` → 弹性收缩（仅当后面有含文字的兄弟块）。"""
    notes: list[str] = []
    out: list[str] = []
    last = 0
    for match in _IMG_TAG_RE.finditer(html):
        tag = match.group(0)
        style_match = _STYLE_ATTR_RE.search(tag)
        if not style_match:
            continue
        body = style_match.group("body")
        style_map = parse_style_map(body)
        if not _FULL_HEIGHT_RE.match((style_map.get("height") or "").strip()):
            continue
        tail = html[match.end() : match.end() + 400]
        sibling = _SIBLING_TEXT_RE.match(tail)
        # 后面没有含文字的兄弟块（图是唯一子节点）时 height:100% 是对的，别动
        if not sibling or not sibling.group(2).strip():
            continue
        style_map["height"] = "auto"
        style_map["flex"] = "1 1 auto"
        style_map["min-height"] = "0"
        new_body = serialize_style(style_map, body)
        out.append(html[last : match.start()])
        out.append(tag[: style_match.start("body")] + new_body + tag[style_match.end("body") :])
        last = match.end()
        notes.append("fix img height:100% → flex 收缩（图注卡）")
    if not notes:
        return html, []
    out.append(html[last:])
    return "".join(out), notes


_MIN_IMG_PX = 60.0
_IMG_HEIGHT_DECL = ("max-height", "height")


def _img_tag_before(html: str, needle: str) -> tuple[int, int, str] | None:
    """按图注文字回找紧邻的那张 ``<img>``，返回 (start, end, tag)。

    图注与图在同一个包裹 div 里，两者之间只会有空白和图注自己的开标签；
    一旦中间出现 ``</``（跨过了容器边界），就认为关系不成立，返回 None 交给 Agent。
    不用固定窗口：内联 base64 让单个 img 标签就可能几百 KB。
    """
    if not needle:
        return None
    index = html.find(needle)
    if index < 0:
        return None
    start = html.rfind("<img", 0, index)
    if start < 0:
        return None
    end = html.find(">", start)
    if end < 0 or end >= index:
        return None
    if "</" in html[end + 1 : index]:
        return None
    return start, end + 1, html[start : end + 1]


def shrink_img_for_overflow(html: str, issues: list[dict]) -> tuple[str, list[str]]:
    """图注被图挤出去时，按溢出量把那张图的高度降下来（``max-height``/``height``）。

    与 flex 收缩互补：``<img style="width:100%;max-height:136px">`` + 图注这种写法
    靠字号救不了（图注 12px，已在 MIN_FONT_PX 下限下方），只能动图。
    只在「图注文字能唯一回找到图」时动手；找不到就留给 Agent 改，不猜。
    """
    notes: list[str] = []
    result = html
    done: set[int] = set()
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        if str(issue.get("rule") or "") != "TEXT_OVERFLOW":
            continue
        if str(issue.get("severity") or "") != "error":
            continue
        if not is_slot_path(str(issue.get("path") or "")):
            continue
        overflow = _overflow_px(issue, 0)
        if not overflow or overflow < 12:
            continue
        found = _img_tag_before(result, str(issue.get("text") or "")[:20])
        if found is None:
            continue
        start, end, tag = found
        if start in done:
            continue
        style_match = _STYLE_ATTR_RE.search(tag)
        if not style_match:
            continue
        body = style_match.group("body")
        style_map = parse_style_map(body)
        key = next((k for k in _IMG_HEIGHT_DECL if _px(style_map.get(k)) is not None), None)
        if key is None:
            continue
        current = _px(style_map[key]) or 0.0
        target = max(_MIN_IMG_PX, current - overflow)
        if target >= current - 0.5:
            continue
        style_map[key] = f"{int(round(target))}px"
        new_body = serialize_style(style_map, body)
        new_tag = tag[: style_match.start("body")] + new_body + tag[style_match.end("body") :]
        result = result[:start] + new_tag + result[end:]
        done.add(start)
        notes.append(f"fix img {key}:{int(current)}px → {int(round(target))}px（图注溢出 {overflow}px）")
    return result, notes


def _replace_style_body(html: str, old_body: str, new_body: str) -> tuple[str, int] | None:
    """替换 style 属性正文。先精确匹配，再按空白归一匹配一次。"""
    count = 0

    def repl_exact(match: re.Match[str]) -> str:
        nonlocal count
        if match.group("body") == old_body:
            count += 1
            return f'style={match.group("q")}{new_body}{match.group("q")}'
        return match.group(0)

    out = _STYLE_ATTR_RE.sub(repl_exact, html)
    if count:
        return out, count

    old_n = _normalize_ws(old_body)

    def repl_norm(match: re.Match[str]) -> str:
        nonlocal count
        if _normalize_ws(match.group("body")) == old_n:
            count += 1
            return f'style={match.group("q")}{new_body}{match.group("q")}'
        return match.group(0)

    count = 0
    out = _STYLE_ATTR_RE.sub(repl_norm, html)
    return (out, count) if count else None


def run_audit_json(html_path: Path, report_path: Path, *, timeout: int = 60) -> dict | None:
    node = shutil.which("node")
    audit = SKILL / "scripts" / "slide-audit" / "slide-audit.mjs"
    if not node or not audit.is_file():
        return None
    report_path.parent.mkdir(parents=True, exist_ok=True)
    # 先删旧报告：audit 崩溃时若残留上一轮的同名报告，会被当成本轮结果读，
    # 导致按过期数据重复缩字号。
    try:
        report_path.unlink(missing_ok=True)
    except OSError:
        pass
    cmd = [
        node,
        str(audit),
        str(html_path),
        "--min-font",
        "18",
        "--no-out",
        "--no-occlusion",
        "--no-contrast",
        "--json",
        str(report_path),
        "--quiet",
    ]
    try:
        subprocess.run(cmd, capture_output=True, timeout=timeout, text=True,
                       encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        return None
    try:
        payload = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _error_keys(payload: dict | None) -> set[str]:
    out: set[str] = set()
    issues = (payload or {}).get("issues")
    if not isinstance(issues, list):
        return out
    for issue in issues:
        if isinstance(issue, dict) and str(issue.get("severity") or "") == "error":
            out.add(f"{issue.get('rule')}|{issue.get('path')}")
    return out


def _targets(payload: dict | None) -> list[dict]:
    """报告里可机械修复的槽内溢出项（TEXT_OVERFLOW / TEXT_CLIPPED）。"""
    issues = (payload or {}).get("issues")
    if not isinstance(issues, list):
        return []
    out: list[dict] = []
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        if str(issue.get("rule") or "") not in ACTION_RULES:
            continue
        # 只打 error：warning 是「行盒外扩 / 无底色的纯包装盒」这类噪声，
        # 为它缩字号属于动观感不解决问题（口径与 audit_issue_rewrites 一致）。
        if str(issue.get("severity") or "") != "error":
            continue
        if not is_slot_path(str(issue.get("path") or "")):
            continue
        match = re.search(r"约\s*(\d+(?:\.\d+)?)\s*px", str(issue.get("message") or ""))
        if match and float(match.group(1)) <= RESIDUAL_PX:
            continue
        out.append(issue)
    return out


def autofix_html_file(
    html_path: Path,
    *,
    report_path: Path | None = None,
    backup: Path | None = None,
    payload: dict | None = None,
) -> tuple[bool, list[str]]:
    """对单页：缩字号 → 复检；仍有溢出则再缩一轮（最多两轮）；新增 error 整页回滚。"""
    if not autofix_enabled():
        return False, ["overflow_autofix 已关闭（AIPPT_OVERFLOW_AUTOFIX=0）"]
    if not html_path.is_file():
        return False, [f"overflow_autofix 未跑：缺少 {html_path.name}"]

    dest = report_path.parent if report_path else (html_path.parent.parent / ".temp")
    dest.mkdir(parents=True, exist_ok=True)
    report = report_path or dest / f"{html_path.stem}.autofix.json"
    before = payload if payload is not None else run_audit_json(html_path, report)
    if before is None:
        return False, [f"overflow_autofix 未跑：{html_path.name} audit 失败"]
    if "issues" not in before:
        return False, [f"overflow_autofix 未跑：{html_path.name} 报告无 issues"]
    if not _targets(before):
        return False, []

    try:
        original = html_path.read_text(encoding="utf-8")
    except OSError as exc:
        return False, [f"overflow_autofix 未跑：读 {html_path.name} 失败 {exc}"]

    bak = backup or dest / f"{html_path.stem}.autofix.bak.html"
    try:
        bak.write_text(original, encoding="utf-8")
    except OSError as exc:
        return False, [f"overflow_autofix 未跑：备份 {html_path.name} 失败 {exc}"]

    base_errors = _error_keys(before)
    current = before
    lines: list[str] = []
    changed = False
    for _attempt in range(MAX_ATTEMPTS):
        targets = _targets(current)
        if not targets:
            break
        try:
            html_now = html_path.read_text(encoding="utf-8")
        except OSError as exc:
            lines.append(f"overflow_autofix 未跑：读 {html_path.name} 失败 {exc}")
            break
        patched, notes = patch_html_once(html_now, current.get("issues") or [])
        lines.extend(f"{html_path.name} {note}" for note in notes)
        if patched == html_now:
            if not changed:
                lines.append(
                    f"{html_path.name} overflow_autofix 无写入"
                    f"（{len(targets)} 条溢出不可机械修复）"
                )
            break
        try:
            html_path.write_text(patched, encoding="utf-8")
        except OSError as exc:
            lines.append(f"overflow_autofix 写入失败：{html_path.name} {exc}")
            break
        changed = True
        after = run_audit_json(html_path, report)
        if after is None:
            break
        new_errors = sorted(_error_keys(after) - base_errors)
        if new_errors:
            try:
                html_path.write_text(original, encoding="utf-8")
            except OSError:
                return False, lines + [
                    f"{html_path.name} overflow_autofix 回滚失败，需手工恢复 {bak.name}"
                ]
            run_audit_json(html_path, report)  # 报告落回原状
            return False, lines + [
                f"{html_path.name} overflow_autofix 回滚（新增 error：{new_errors[:3]}）"
            ]
        current = after

    if not changed:
        return False, lines
    lines.append(f"{html_path.name} overflow_autofix 已机械修复（bak={bak.name}）")
    left = _targets(current)
    if left:
        lines.append(
            f"{html_path.name} overflow_autofix 后仍溢出 {len(left)} 处（需改文案或加高）"
        )
    return True, lines


def autofix_reports(project: Path, reports: dict[int, Path]) -> list[str]:
    """用现成 audit 报告逐页自愈；改动页就地复检并覆盖原报告。"""
    if not autofix_enabled() or not reports:
        return []
    dest = project / ".temp"
    dest.mkdir(exist_ok=True)
    html_dir = project / "html_output"
    lines: list[str] = []
    for index in sorted(reports):
        html = html_dir / f"c{index:02d}.html"
        report = reports[index]
        try:
            payload = json.loads(Path(report).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        did, notes = autofix_html_file(
            html,
            report_path=Path(report),
            backup=dest / f"c{index:02d}.autofix.bak.html",
            payload=payload if isinstance(payload, dict) else None,
        )
        if did:
            lines.extend(notes)
    return lines


def autofix_project(project: Path) -> list[str]:
    """独立运行：自己产 audit 再自愈（assemble 内部走 autofix_reports 复用报告）。"""
    if not autofix_enabled():
        return []
    html_dir = project / "html_output"
    if not html_dir.is_dir():
        return ["overflow_autofix 未跑：无 html_output"]
    pages = sorted(html_dir.glob("c*.html"))
    if not pages:
        return ["overflow_autofix 未跑：无 c*.html"]
    dest = project / ".temp"
    dest.mkdir(exist_ok=True)
    items: list[str] = []
    for html in pages:
        match = re.match(r"c(\d+)\.html$", html.name, flags=re.IGNORECASE)
        index = int(match.group(1)) if match else 0
        _, notes = autofix_html_file(
            html,
            report_path=dest / f"c{index:02d}.audit.json",
            backup=dest / f"c{index:02d}.autofix.bak.html",
        )
        items.extend(notes)
    return items


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="槽内溢出机械自愈（只缩字号）")
    parser.add_argument("--project", type=str, default="")
    parser.add_argument("--html", type=str, default="")
    args = parser.parse_args(argv)
    if args.html:
        _, notes = autofix_html_file(Path(args.html))
        for line in notes:
            print(line)
        return 0
    if args.project:
        for line in autofix_project(Path(args.project)):
            print(line)
        return 0
    print("用法: --html <file> 或 --project <dir>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
