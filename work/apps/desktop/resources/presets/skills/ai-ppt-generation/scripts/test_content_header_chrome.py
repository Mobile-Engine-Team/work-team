"""内容页顶壳：无白底；公众版三模板用 panel 实底（无旧六模板 content.png）。"""
from __future__ import annotations

import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]


class ContentHeaderChromeTests(unittest.TestCase):
    def test_slide_header_not_white(self) -> None:
        css = (SKILL / "html" / "chrome" / "content.css").read_text(encoding="utf-8")
        self.assertIn("background: transparent", css)
        self.assertNotRegex(css, r"\.slide-header\s*\{[^}]*background:\s*#fff")

    def test_wrap_title_to_px_multiline(self) -> None:
        import sys

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import postprocess

        lines = postprocess._wrap_title_to_px(
            "安装部署与使用方式及内网适配专项说明",
            64,
            200.0,
            bold=False,
            max_lines=3,
        )
        self.assertGreaterEqual(len(lines), 2)
        self.assertLessEqual(len(lines), 3)
        for line in lines:
            self.assertTrue(line)

    def test_chrome_latest_date_format(self) -> None:
        import sys
        from datetime import datetime

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import postprocess

        now = datetime.now()
        expected = f"{now.year}年{now.month}月{now.day}日"
        self.assertEqual(postprocess._chrome_latest_date(), expected)

    def test_cover_presenter_skips_placeholder(self) -> None:
        import sys

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import postprocess

        self.assertEqual(postprocess._cover_presenter({}, {}), "")
        self.assertEqual(postprocess._cover_presenter({"speaker": "汇报人"}, {}), "")
        self.assertEqual(
            postprocess._cover_presenter({}, {"presenter": "试用反馈"}),
            "试用反馈",
        )

    def test_skin_injects_tech_panel_when_no_content_bg(self) -> None:
        """无 content.png 时 tech 须铺 panel 实底。"""
        import sys
        import tempfile
        from pathlib import Path

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import assemble_html_deck as assemble

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            html = root / "html_output"
            html.mkdir()
            (html / "c01.html").write_text(
                "<!DOCTYPE html><html><body>"
                '<div class="slide" data-template="tech">'
                '<div class="slide-header">'
                '<p class="title" style="left:48px;top:48px;font-size:34.67px;color:var(--main)">'
                "报告</p></div>"
                '<div id="slot"></div></div></body></html>',
                encoding="utf-8",
            )
            assemble.apply_content_template_skin(root, "tech")
            text = (html / "c01.html").read_text(encoding="utf-8")
            self.assertIn("#F4F8FF", text)
            self.assertNotIn("content.png", text)
            self.assertIn("background:transparent", text)

    def test_skin_rewrites_tech_title_left(self) -> None:
        import sys
        import tempfile
        from pathlib import Path

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import assemble_html_deck as assemble

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            html = root / "html_output"
            html.mkdir()
            (html / "c01.html").write_text(
                '<div class="slide" data-template="cmext">'
                '<div class="bg" style="background-image:url(\'x.png\')"></div>'
                '<div class="slide-header"><div class="accent-bar"></div>'
                '<p class="title" style="left:68px;top:48px;font-size:40px;color:var(--main)">'
                "报告</p></div>"
                '<div id="slot"></div></div>',
                encoding="utf-8",
            )
            assemble.apply_content_template_skin(root, "tech")
            text = (html / "c01.html").read_text(encoding="utf-8")
            self.assertIn('data-template="tech"', text)
            self.assertIn("left:48px", text)
            self.assertNotIn("left:68px", text)
            self.assertNotIn("accent-bar", text)
            self.assertIn("font-size:34.67px", text)
            self.assertNotIn("left:140px", text)

    def test_skin_biz_panel_fill(self) -> None:
        """biz 内容页铺 panel 实底，页题 left:48。"""
        import sys
        import tempfile
        from pathlib import Path

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import assemble_html_deck as assemble

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            html = root / "html_output"
            html.mkdir()
            (html / "c01.html").write_text(
                "<body>"
                '<div class="slide" data-template="biz">'
                '<div class="slide-header">'
                '<p class="title" style="left:68px;top:48px;font-size:40px;color:var(--main)">'
                "报告</p></div>"
                '<div id="slot"></div></div></body>',
                encoding="utf-8",
            )
            assemble.apply_content_template_skin(root, "biz")
            text = (html / "c01.html").read_text(encoding="utf-8")
            self.assertIn('data-template="biz"', text)
            self.assertIn("#EEF4FF", text)
            self.assertNotIn("content.png", text)
            self.assertIn("left:48px", text)
            self.assertNotIn("left:68px", text)

    def test_public_cover_assets_present_no_legacy_content_bg(self) -> None:
        """封面/尾页资源须在；内容底图不再沿用旧六模板 content.png。"""
        for tid in ("biz", "report", "tech"):
            self.assertTrue((SKILL / "assets" / tid / "cover.png").is_file())
            self.assertFalse(
                (SKILL / "assets" / tid / "content.png").is_file(),
                msg=f"{tid} 不应再保留旧 content.png",
            )

    def test_public_templates_lit_toc_per_chapter_not_single_toc(self) -> None:
        """公众三模板：无总目录，有章节则每章一张点亮页。"""
        import json
        import sys
        import tempfile
        from pathlib import Path

        scripts = str(SKILL / "scripts")
        if scripts not in sys.path:
            sys.path.insert(0, scripts)
        import postprocess

        for tid in ("biz", "report", "tech"):
            feats = (postprocess.load_theme(tid).get("features") or {})
            self.assertFalse(feats.get("toc"), msg=f"{tid} 不应出总目录")
            self.assertTrue(feats.get("lit_toc"), msg=f"{tid} 应出点亮页")

        outline = {
            "title": "演示",
            "chapters": [
                {"title": "章一", "lead": "a"},
                {"title": "章二", "lead": "b"},
                {"title": "章三", "lead": "c"},
            ],
            "pages": [
                {"title": "p1", "chapter": 1},
                {"title": "p2", "chapter": 1},
                {"title": "p3", "chapter": 2},
                {"title": "p4", "chapter": 3},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "outline.json").write_text(
                json.dumps(outline, ensure_ascii=False), encoding="utf-8"
            )
            (root / "svg_output").mkdir()
            # 旧总目录残留应被清掉
            (root / "svg_output" / "00b_toc.svg").write_text("<svg/>", encoding="utf-8")
            postprocess.ensure_deck_chrome(root, "tech")
            lit = sorted((root / "svg_output").glob("*a_lit_toc.svg"))
            self.assertEqual([p.name for p in lit], ["01a_lit_toc.svg", "03a_lit_toc.svg", "04a_lit_toc.svg"])
            self.assertFalse(list((root / "svg_output").glob("00*_toc.svg")))
            cover = (root / "svg_output" / "00_cover.svg").read_text(encoding="utf-8")
            self.assertRegex(cover, r'font-size="16"')
            import re

            m = re.search(
                r'<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"[^/]*/>\s*'
                r'<text x="([\d.]+)" y="([\d.]+)"[^>]*font-size="16"[^>]*>([^<]+)</text>',
                cover,
            )
            self.assertIsNotNone(m, msg="封面日期胶囊+16px 文案")
            rx, ry, rw, rh, tx, ty, label = m.groups()
            rx, ry, rw, rh, tx, ty = map(float, (rx, ry, rw, rh, tx, ty))
            self.assertAlmostEqual(tx, rx + rw / 2, delta=1.0, msg="日期水平居中")
            # shell_html: top = y − 0.8×字号；居中时 top≈ry+(rh−16)/2
            html_top = ty - 0.8 * 16
            self.assertAlmostEqual(html_top, ry + (rh - 16) / 2, delta=1.5, msg="誊 HTML 后垂直居中")
            self.assertGreaterEqual(html_top, ry, msg="文案顶不低于胶囊顶")
            self.assertLessEqual(html_top + 16, ry + rh, msg="文案底不超出胶囊底")
            self.assertIn("年", label)
            # 胶囊宽须包住墨迹（左右至少各 24px）
            self.assertGreaterEqual(rw, 140.0)


if __name__ == "__main__":
    unittest.main()
