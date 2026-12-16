"""template_fonts：跨 OS 字体刷写与 OOXML typeface 清洗。"""

from __future__ import annotations

import tempfile
import unittest
import zipfile
from pathlib import Path

from template_fonts import (
    build_font_family_css,
    extract_pptx_theme_fonts,
    find_font_source_pptx,
    os_font_stack,
    resolve_project_font_family,
    sanitize_typeface,
)


DML = "http://schemas.openxmlformats.org/drawingml/2006/main"


def _theme_xml(*, major_ea: str, minor_ea: str, major_latin: str = "Arial", minor_latin: str = "Arial") -> bytes:
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="{DML}" name="Test">
  <a:themeElements>
    <a:fontScheme name="Test">
      <a:majorFont>
        <a:latin typeface="{major_latin}"/>
        <a:ea typeface="{major_ea}"/>
        <a:cs typeface="{major_latin}"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="{minor_latin}"/>
        <a:ea typeface="{minor_ea}"/>
        <a:cs typeface="{minor_latin}"/>
      </a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>
""".encode("utf-8")


def _write_pptx(path: Path, *, major_ea: str, minor_ea: str) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("[Content_Types].xml", "<?xml version='1.0'?><Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'/>")
        zf.writestr("ppt/theme/theme1.xml", _theme_xml(major_ea=major_ea, minor_ea=minor_ea))


class SanitizeTests(unittest.TestCase):
    def test_strips_css_list_and_control_chars(self):
        self.assertEqual(
            sanitize_typeface("Microsoft YaHei, 微软雅黑, sans-serif", fallback="X"),
            "Microsoft YaHei",
        )
        self.assertEqual(
            sanitize_typeface("Bad\x00Font<>", fallback="Safe"),
            "BadFont",
        )
        self.assertEqual(sanitize_typeface("sans-serif", fallback="Safe"), "Safe")
        self.assertEqual(sanitize_typeface("", fallback="Safe"), "Safe")


class ExtractTests(unittest.TestCase):
    def test_extract_theme_fonts_from_pptx(self):
        with tempfile.TemporaryDirectory() as tmp:
            pptx = Path(tmp) / "font_template.pptx"
            _write_pptx(pptx, major_ea="PingFang SC", minor_ea="Hiragino Sans GB")
            extracted = extract_pptx_theme_fonts(pptx)
            self.assertIsNotNone(extracted)
            assert extracted is not None
            self.assertEqual(extracted.major_ea, "PingFang SC")
            self.assertEqual(extracted.minor_ea, "Hiragino Sans GB")

    def test_find_font_source_prefers_constraints_then_named_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            named = root / "user_template.pptx"
            other = root / "deck.pptx"
            _write_pptx(named, major_ea="Microsoft YaHei", minor_ea="Microsoft YaHei")
            _write_pptx(other, major_ea="SimSun", minor_ea="SimSun")
            self.assertEqual(find_font_source_pptx(root), named.resolve())
            (root / "user_constraints.json").write_text(
                '{"font_template": "deck.pptx"}', encoding="utf-8"
            )
            self.assertEqual(find_font_source_pptx(root), other.resolve())


class ResolveTests(unittest.TestCase):
    def test_os_stack_contains_platform_font(self):
        self.assertIn("PingFang SC", os_font_stack("darwin"))
        self.assertIn("Noto Sans CJK SC", os_font_stack("linux"))
        self.assertIn("Microsoft YaHei", os_font_stack("win"))

    def test_build_css_prefers_extracted_then_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            pptx = Path(tmp) / "font_template.pptx"
            _write_pptx(pptx, major_ea="PingFang SC", minor_ea="PingFang SC")
            extracted = extract_pptx_theme_fonts(pptx)
            css = build_font_family_css(
                extracted, "Microsoft YaHei, sans-serif", platform="darwin"
            )
            self.assertIn("PingFang SC", css)
            self.assertTrue(css.endswith("sans-serif"))

    def test_resolve_project_uses_template(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pptx = root / "font_template.pptx"
            _write_pptx(pptx, major_ea="Noto Sans SC", minor_ea="Noto Sans SC")
            css, src = resolve_project_font_family(
                root, "Microsoft YaHei, sans-serif", platform="linux"
            )
            self.assertEqual(src, pptx.resolve())
            self.assertIn("Noto Sans SC", css)


if __name__ == "__main__":
    unittest.main()
