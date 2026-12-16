"""assemble resolve_engine：快速默认 pptxgen，质量强制 html2pptx。"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


def load():
    path = Path(__file__).with_name("assemble_html_deck.py")
    spec = importlib.util.spec_from_file_location("assemble_html_deck", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestResolveEngine(unittest.TestCase):
    def test_fast_auto_is_pptxgen(self) -> None:
        mod = load()
        self.assertEqual(mod.resolve_engine("fast", "pptx", "auto"), "pptxgen")

    def test_fast_can_keep_html2pptx(self) -> None:
        mod = load()
        self.assertEqual(mod.resolve_engine("fast", "pptx", "html2pptx"), "html2pptx")

    def test_quality_always_html2pptx(self) -> None:
        mod = load()
        self.assertEqual(mod.resolve_engine("quality", "pptx", "pptxgen"), "html2pptx")
        self.assertEqual(mod.resolve_engine("quality", "pptx", "auto"), "html2pptx")

    def test_html_delivery_always_quality_path(self) -> None:
        """网页演示固定质量写页组装（html2pptx），出 HTML 即止。"""
        mod = load()
        self.assertEqual(mod.resolve_engine("fast", "html", "auto"), "html2pptx")
        self.assertEqual(mod.resolve_engine("fast", "html", "pptxgen"), "html2pptx")
        self.assertEqual(mod.resolve_engine("quality", "html", "auto"), "html2pptx")
        self.assertEqual(mod.resolve_engine("quality", "html", "pptxgen"), "html2pptx")


class TestAssembleGates(unittest.TestCase):
    def _proj(self, layout_mode: str, fallback: str = "") -> Path:
        import json
        import shutil

        root = Path(__file__).with_name("_tmp_gates")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        self.addCleanup(lambda: shutil.rmtree(root, ignore_errors=True))
        (root / "outline.json").write_text(
            json.dumps({"style_recipe": "Soft", "pages": [{"title": "甲"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "layout").mkdir()
        (root / "html_output").mkdir()
        (root / "layout" / "page_1.json").write_text(
            json.dumps(
                {
                    "logic": "并列",
                    "layout_mode": layout_mode,
                    "content_type": "文本",
                    "design_note": "",
                    "fallback": fallback,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        slot = (
            '<div data-recipe="Soft" style="--card-r:13px;--tag-r:6px;--frame-r:10px;'
            '--pad:22px;--gap:24px;--block:54px">'
            '<article style="background:#F0F5FF;box-shadow:0 8px 20px #000">'
            "<b>01</b><p>已填</p></article>"
            '<article style="background:var(--main);box-shadow:0 8px 20px #000">'
            "<b>02</b><p>已填</p></article></div>"
        )
        (root / "html_output" / "c01.html").write_text(
            f'<div class="slide" data-mode="fast"><div id="slot">{slot}</div></div>',
            encoding="utf-8",
        )
        return root

    def test_pptxgen_skips_brief_layout_gate(self) -> None:
        """pptxgen 只看 outline.page_motif，不拦 brief 里未映射的 layout_mode。"""
        mod = load()
        root = self._proj("环形循环")
        errs = mod.validate(root, "fast", engine="pptxgen")
        self.assertFalse(any("尚未映射" in item for item in errs))

    def test_html2pptx_allows_unmapped_layout_name(self) -> None:
        mod = load()
        root = self._proj("环形循环")
        errs = mod.validate(root, "fast", engine="html2pptx")
        self.assertFalse(any("尚未映射" in item for item in errs))

    def test_quality_rejects_fallback_fast(self) -> None:
        mod = load()
        root = self._proj("文本要点", fallback="fast")
        (root / "html_output" / "c01.html").write_text(
            '<div id="slot"><svg></svg><p style="font-size:18px">字</p></div>',
            encoding="utf-8",
        )
        (root / "outline.json").write_text('{"pages":[{"title":"甲"}]}', encoding="utf-8")
        errs = mod.validate(root, "quality", engine="html2pptx")
        self.assertFalse(any("禁止 fallback=fast" in item for item in errs))
        self.assertTrue(any("禁止 fallback=fast" in item for item in mod.LAST_QA_ISSUES))


if __name__ == "__main__":
    unittest.main()
