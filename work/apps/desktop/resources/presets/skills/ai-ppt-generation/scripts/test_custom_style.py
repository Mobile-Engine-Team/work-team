#!/usr/bin/env python3
"""澄清「自定义」文字风格：色板解析 + 仅 custom 换肤注入。"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from custom_style import (
    apply_custom_css_vars,
    extract_hex_colors,
    recipe_hint_from_description,
    resolve_custom_palette,
)
from user_constraints import user_constraint_errors


class CustomStyleUnit(unittest.TestCase):
    def test_extract_hex_and_brand_priority(self) -> None:
        palette = resolve_custom_palette(
            {
                "style_description": "温润亲和，点缀 #AABBCC",
                "brand_colors": ["#1A5CFF"],
            }
        )
        self.assertEqual(palette["primary"], "#1A5CFF")
        self.assertEqual(palette["style_recipe_hint"], "Rounded")

    def test_description_hex_when_no_brand(self) -> None:
        palette = resolve_custom_palette(
            {"style_description": "科技蓝主色 #0070C0，极简硬朗"}
        )
        self.assertEqual(palette["primary"], "#0070C0")
        self.assertEqual(palette["style_recipe_hint"], "Sharp")

    def test_default_primary(self) -> None:
        palette = resolve_custom_palette({"style_description": "商务简约正式汇报"})
        self.assertEqual(palette["primary"], "#333333")
        self.assertEqual(palette["style_recipe_hint"], "Soft")

    def test_short_hex(self) -> None:
        self.assertEqual(extract_hex_colors("#abc"), ["#AABBCC"])

    def test_recipe_hints(self) -> None:
        self.assertEqual(recipe_hint_from_description("胶囊按钮感"), "Pill")

    def test_apply_css_vars(self) -> None:
        html = '<div class="slide" data-template="custom"><p class="title">T</p></div>'
        out = apply_custom_css_vars(
            html, {"primary": "#112233", "accent": "#445566", "light": "#778899"}
        )
        self.assertIn("--main:#112233", out)
        self.assertIn("--accent:#445566", out)


class CustomConstraintsGate(unittest.TestCase):
    def test_custom_requires_description(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "user_constraints.json").write_text(
                json.dumps({"mode": "fast", "template": "custom"}, ensure_ascii=False),
                encoding="utf-8",
            )
            errs = user_constraint_errors(root, {"title": "测", "pages": []}, template="custom")
            self.assertTrue(any("style_description" in e for e in errs))

    def test_custom_with_description_ok(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "user_constraints.json").write_text(
                json.dumps(
                    {
                        "mode": "fast",
                        "template": "custom",
                        "style_description": "深蓝克制 #1A5CFF",
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            errs = user_constraint_errors(
                root, {"title": "测", "pages": [{"title": "P1"}]}, template="custom"
            )
            self.assertFalse(any("style_description" in e for e in errs))

    def test_six_template_ignores_missing_description(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "user_constraints.json").write_text(
                json.dumps({"mode": "fast", "template": "cmit"}, ensure_ascii=False),
                encoding="utf-8",
            )
            errs = user_constraint_errors(
                root, {"title": "测", "pages": [{"title": "P1"}]}, template="cmit"
            )
            self.assertFalse(any("style_description" in e for e in errs))


class CustomSkinOnly(unittest.TestCase):
    def test_skin_injects_for_custom(self) -> None:
        import assemble_html_deck as assemble

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            html_dir = root / "html_output"
            html_dir.mkdir()
            (html_dir / "c01.html").write_text(
                '<div class="slide" data-template="cmit">'
                '<p class="title" style="left:48px;top:48px;font-size:37.33px;color:var(--main)">T</p>'
                '<div id="slot" style="top:132px;height:548px"></div></div>',
                encoding="utf-8",
            )
            (root / "user_constraints.json").write_text(
                json.dumps(
                    {
                        "template": "custom",
                        "style_description": "主色 #FF5500 商务",
                        "brand_colors": ["#FF5500"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            assemble.apply_content_template_skin(root, "custom")
            text = (html_dir / "c01.html").read_text(encoding="utf-8")
            self.assertIn('data-template="custom"', text)
            self.assertIn("--main:#FF5500", text)

    def test_cmit_skin_does_not_require_style_description(self) -> None:
        import assemble_html_deck as assemble

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            html_dir = root / "html_output"
            html_dir.mkdir()
            (html_dir / "c01.html").write_text(
                '<div class="slide" data-template="simple">'
                '<p class="title" style="left:48px;top:48px;font-size:37.33px;color:var(--main)">T</p>'
                '<div id="slot" style="top:160px;height:520px"></div></div>',
                encoding="utf-8",
            )
            (root / "user_constraints.json").write_text(
                json.dumps({"mode": "fast", "template": "cmit"}, ensure_ascii=False),
                encoding="utf-8",
            )
            assemble.apply_content_template_skin(root, "cmit")
            text = (html_dir / "c01.html").read_text(encoding="utf-8")
            self.assertIn('data-template="cmit"', text)
            # 六套换肤不因缺 style_description 注入 custom 变量
            self.assertNotIn("--main:#", text)

if __name__ == "__main__":
    unittest.main()
