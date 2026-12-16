"""壳层 SVG 誊成 HTML：文字是文本框，图形不再包在整页 SVG 里。"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


def _load():
    path = Path(__file__).with_name("shell_html.py")
    spec = importlib.util.spec_from_file_location("shell_html", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


SVG = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
  <g id="bg">
    <rect width="1280" height="720" fill="#FFFFFF"/>
    <image href="../assets/cover.png" x="0" y="0" width="1280" height="720"/>
  </g>
  <g id="decor">
    <polygon points="0,420 1280,280 1280,720 0,720" fill="#8AABC8"/>
    <circle cx="216" cy="400" r="24" fill="none" stroke="#0070C0" stroke-width="1.33"/>
  </g>
  <g id="content">
    <text x="640" y="200" text-anchor="middle" font-size="40" font-weight="700" fill="#0070C0">标题</text>
    <rect x="345" y="205" width="706" height="109" rx="54" fill="#FFFFFF"/>
  </g>
</svg>
"""


class TestShellHtml(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load()

    def test_text_is_paragraph_not_svg_text(self) -> None:
        page = self.mod.svg_to_shell_html(SVG)
        self.assertIn(">标题</p>", page)
        self.assertNotIn("<text", page)
        self.assertIn("<body", page)

    def test_full_bleed_cover_goes_to_body_background(self) -> None:
        """整页底图挂 body，不贴 <img>，不留白底夹层。"""
        page = self.mod.svg_to_shell_html(SVG)
        self.assertNotIn("<img ", page)
        self.assertIn("url('../assets/cover.png')", page)
        self.assertIn("border-radius:54.00px", page)
        # 内容区白卡仍保留；整页白垫底已去掉
        self.assertIn("background:#FFFFFF", page)
        self.assertNotIn("<!--canvas-bg:", page)

    def test_polygon_and_circle_stay_inline_svg(self) -> None:
        page = self.mod.svg_to_shell_html(SVG)
        self.assertEqual(page.count("<svg "), 2)
        self.assertIn("<polygon ", page)
        self.assertIn("<circle ", page)

    def test_comment_and_role_survive(self) -> None:
        page = self.mod.svg_to_shell_html(
            '<svg data-pptx-page-role="toc" viewBox="0 0 1280 720">'
            '<g id="content"><!-- layout_kind:beta_toc -->'
            '<text x="40" y="66" font-size="30">目录</text></g></svg>'
        )
        self.assertIn('data-pptx-page-role="toc"', page)
        self.assertIn("<!-- layout_kind:beta_toc -->", page)
        self.assertIn(">目录</p>", page)

    def test_middle_anchor_shifts_left(self) -> None:
        page = self.mod.svg_to_shell_html(SVG)
        # 基线 200、字号 40 → top = 200 - 0.8*40 = 168
        self.assertIn("top:168.00px", page)
        self.assertIn("left:", page)
        self.assertNotIn("transform:", page)


if __name__ == "__main__":
    unittest.main()
