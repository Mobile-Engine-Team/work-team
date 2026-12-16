"""DrawingML 字体只写宿主一个名字，不写 CSS 栈，不写方正。"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestHostFont(unittest.TestCase):
    def test_one_face_not_fangzheng(self) -> None:
        mod = _load(
            "host_font",
            Path(__file__).with_name("html2pptx") / "host_font.py",
        )
        face = mod.host_ea_font()
        self.assertNotIn(",", face)
        self.assertNotIn("方正", face)
        if sys.platform == "win32":
            self.assertEqual(face, "Microsoft YaHei")
        elif sys.platform == "darwin":
            self.assertEqual(face, "PingFang SC")
        else:
            self.assertIn(
                face,
                (
                    "Noto Sans CJK SC",
                    "Noto Sans SC",
                    "Source Han Sans SC",
                    "Source Han Sans CN",
                    "WenQuanYi Micro Hei",
                    "WenQuanYi Zen Hei",
                    "Droid Sans Fallback",
                ),
            )

    def test_picks_installed_candidate(self) -> None:
        mod = _load(
            "host_font_pick",
            Path(__file__).with_name("html2pptx") / "host_font.py",
        )
        self.assertEqual(
            mod.host_ea_font("linux", {"WenQuanYi Micro Hei"}),
            "WenQuanYi Micro Hei",
        )
        self.assertEqual(mod.host_ea_font("linux", set()), "Noto Sans CJK SC")
        self.assertEqual(mod.host_ea_font("darwin", {"Hiragino Sans GB"}), "Hiragino Sans GB")

    def test_css_stack_keeps_linux_faces_after_noto(self) -> None:
        mod = _load(
            "host_font_css",
            Path(__file__).with_name("html2pptx") / "host_font.py",
        )
        stack = mod.CSS_FONT_STACK
        for earlier, later in zip(mod._CANDIDATES["linux"], mod._CANDIDATES["linux"][1:]):
            self.assertLess(stack.index(earlier), stack.index(later))
        self.assertLess(stack.index("Noto Sans CJK SC"), stack.index("sans-serif"))
        skill = Path(__file__).resolve().parents[1]
        css = (skill / "html" / "chrome" / "content.css").read_text(encoding="utf-8")
        self.assertIn(stack, css)
        self.assertIn("WenQuanYi Micro Hei", css)
        self.assertIn("Source Han Sans SC", css)
        mode = (skill / "html" / "modes" / "h-flow.html").read_text(encoding="utf-8")
        self.assertIn("WenQuanYi Micro Hei", mode)
        self.assertLess(mode.index("Noto Sans CJK SC"), mode.index("WenQuanYi Micro Hei"))


if __name__ == "__main__":
    unittest.main()
