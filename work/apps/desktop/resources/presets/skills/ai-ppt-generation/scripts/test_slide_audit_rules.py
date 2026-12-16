#!/usr/bin/env python3
"""slide-audit 新规则的端到端回归（真实无头浏览器，约 3–5 秒）。

覆盖 2026-10-29 新增/修正的三条：
1. **容器口径 TEXT_OVERFLOW**：卡片里只有一张越界的图（没有文字）时，文字级检查
   看不到它，必须由「卡内内容并集 vs 卡片内容框」这条报出来（实测 c04/c08/c09 的
   图片卡溢出都属这一类）。
2. **CARD_UNDERFILL**：定高卡内容只占两成时要记 warning（只记不改页）。
3. **`.fig` 组件**：`img{height:100%}` + 图注会撑破卡；换成 `.fig` 后应当 0 error。

用真实 `html/chrome/content.css` 做样式源（不复制规则），保证测的是交付件里的 CSS。
缺 node 或浏览器时跳过（不静默通过）。
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
AUDIT = HERE / "slide-audit" / "slide-audit.mjs"
CHROME_CSS = SKILL / "html" / "chrome" / "content.css"
NODE = shutil.which("node")

SVG = (
    "data:image/svg+xml;base64,"
    "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2MDAiIGhlaWdodD0iNDAwIj48cmVjdCB3aWR0aD0iNjAwIiBoZWlnaHQ9IjQwMCIgZmlsbD0iI0RCRUFGRSIvPjwvc3ZnPg=="
)

PAGE = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<link rel="stylesheet" href="chrome/content.css">
<style>body{{margin:0}}</style></head>
<body><div class="slide" data-template="cmint" style="width:1280px;height:720px;position:relative;">
<div id="slot" style="position:absolute;left:48px;top:132px;width:1184px;height:548px;overflow:hidden;">
{body}
</div></div></body></html>
"""

# 纯图无文字：卡片 300px 高，图 420px 高 → 只有容器口径看得见
ONLY_IMG = """
<div style="position:absolute;left:0;top:0;width:520px;height:300px;background:#fff;border:1px solid #D9E8F7;padding:14px;box-sizing:border-box;">
  <img src="{svg}" style="width:100%;height:420px;">
</div>
"""

# 定高卡 400px，内容约 120px → 空白 >60%
UNDERFILL = """
<div style="position:absolute;left:0;top:0;width:560px;height:400px;background:#fff;border:1px solid #D9E8F7;padding:20px;box-sizing:border-box;">
  <div style="font-size:22px;font-weight:700;color:#003B75;">只有一行标题</div>
  <p style="margin-top:12px;font-size:18px;line-height:1.7;color:#333;">一句话说明。</p>
</div>
"""

# 图注被 height:100% 的图挤出卡片（复刻 c08）
CAPTION_BAD = """
<div style="position:absolute;left:600px;top:0;width:520px;height:300px;background:#fff;border:1px solid #D9E8F7;padding:14px;box-sizing:border-box;display:flex;flex-direction:column;">
  <img src="{svg}" style="width:100%;height:100%;object-fit:contain;">
  <div style="margin-top:8px;text-align:center;font-size:13px;color:#888;">图注：这条会被挤出去</div>
</div>
"""

# 同上，但用 .fig 组件（图让位给图注）
CAPTION_FIG = """
<div style="position:absolute;left:600px;top:0;width:520px;height:300px;background:#fff;border:1px solid #D9E8F7;padding:14px;box-sizing:border-box;">
  <div class="fig" style="height:100%;">
    <img src="{svg}" style="object-fit:contain;">
    <div class="cap" style="font-size:13px;color:#888;">图注：这条不会被挤出去</div>
  </div>
</div>
"""


# 行盒噪声：auto 高度的标题 `p` 自带 8–10px 上下对称"越界"，渲染完全正常
# （复刻 s_cover / s_*_toc 章节页）。这类不许报 error，否则封面永远"有硬伤"。
TITLE_NOISE = """
<div style="position:absolute;left:0;top:0;width:1184px;height:548px;background:#fff;">
  <p style="position:absolute;left:0;top:40px;width:900px;font-size:64px;line-height:1.4;color:#003B75;">内网适配性（核心关注点）</p>
</div>
"""


def _audit(page_html: str) -> dict | None:
    tmp = Path(tempfile.mkdtemp(prefix="aippt-audit-"))
    (tmp / "chrome").mkdir()
    shutil.copy(CHROME_CSS, tmp / "chrome" / "content.css")
    html = tmp / "page.html"
    html.write_text(page_html, encoding="utf-8")
    report = tmp / "audit.json"
    proc = subprocess.run(
        [
            str(NODE),
            str(AUDIT),
            str(html),
            "--json",
            str(report),
            "--no-out",
            "--no-contrast",
            "--no-occlusion",
            "--quiet",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    if not report.is_file():
        print(f"[skip] audit 没产出报告：{proc.stderr.strip()[:200]}")
        shutil.rmtree(tmp, ignore_errors=True)
        return None
    payload = json.loads(report.read_text(encoding="utf-8"))
    shutil.rmtree(tmp, ignore_errors=True)
    return payload


def _rules(payload: dict, rule: str, severity: str | None = None) -> list[dict]:
    out = [i for i in payload.get("issues") or [] if i.get("rule") == rule]
    if severity:
        out = [i for i in out if i.get("severity") == severity]
    return out


@unittest.skipIf(NODE is None, "node 不在 PATH")
class SlideAuditRulesTest(unittest.TestCase):
    def test_container_overflow_catches_image_only_card(self) -> None:
        payload = _audit(PAGE.format(body=ONLY_IMG.format(svg=SVG)))
        if payload is None:
            self.skipTest("浏览器不可用")
        errors = _rules(payload, "TEXT_OVERFLOW", "error")
        self.assertTrue(errors, "纯图撑破卡片必须报 TEXT_OVERFLOW error（容器口径）")
        self.assertTrue(
            any("容器内容区" in str(i.get("message") or "") for i in errors),
            f"应由容器口径报出，实际：{[i.get('message') for i in errors]}",
        )

    def test_card_underfill_is_warning_only(self) -> None:
        payload = _audit(PAGE.format(body=UNDERFILL))
        if payload is None:
            self.skipTest("浏览器不可用")
        hits = _rules(payload, "CARD_UNDERFILL", "warning")
        self.assertTrue(hits, "半空卡应记 CARD_UNDERFILL warning")
        self.assertEqual(payload["stats"]["error"], 0, "半空卡不该产生 error")

    def test_caption_overflow_is_error_but_fig_component_passes(self) -> None:
        bad = _audit(PAGE.format(body=CAPTION_BAD.format(svg=SVG)))
        good = _audit(PAGE.format(body=CAPTION_FIG.format(svg=SVG)))
        if bad is None or good is None:
            self.skipTest("浏览器不可用")
        self.assertTrue(_rules(bad, "TEXT_OVERFLOW", "error"), "height:100% 图注卡应当报 error")
        self.assertEqual(
            good["stats"]["error"],
            0,
            f".fig 组件应压平溢出，实际："
            f"{[(i['rule'], i['message']) for i in good['issues'] if i['severity'] == 'error']}",
        )


    def test_auto_height_title_linebox_noise_is_not_an_error(self) -> None:
        """auto 高度大标题的上下对称若干像素 ≠ 溢出，不许进改页清单。"""
        payload = _audit(PAGE.format(body=TITLE_NOISE))
        if payload is None:
            self.skipTest("浏览器不可用")
        self.assertEqual(
            payload["stats"]["error"],
            0,
            f"大标题行盒噪声被当成溢出："
            f"{[(i['rule'], i['message']) for i in payload['issues'] if i['severity'] == 'error']}",
        )


if __name__ == "__main__":
    unittest.main()
