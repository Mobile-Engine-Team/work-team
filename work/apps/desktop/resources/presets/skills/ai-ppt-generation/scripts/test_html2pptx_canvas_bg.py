"""底图 → 原生 slide.background（与快速档 slim_chrome 同一做法）。"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

H2P = Path(__file__).resolve().parent / "html2pptx"
sys.path.insert(0, str(H2P))


def _load():
    path = H2P / "html2pptx.py"
    spec = importlib.util.spec_from_file_location("html2pptx_canvas_bg", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestCanvasBg(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load()

    def test_body_bg_wins_and_skips_overlay(self) -> None:
        page = {"w": 1280, "h": 720, "bodyBgImg": 'url("file:///x/content.png")'}
        overlay = {
            "kind": "box",
            "order": 0,
            "zIndex": "0",
            "rect": {"x": 0, "y": 0, "w": 1280, "h": 720},
            "box": {"bgImg": 'url("file:///x/content.png")', "opacity": 1, "bg": "rgba(0,0,0,0)"},
        }
        url, skip = self.mod.pick_canvas_bg(page, [overlay])
        self.assertEqual(url, "file:///x/content.png")
        self.assertIn(id(overlay), skip)

    def test_full_bleed_box_promoted_when_no_body(self) -> None:
        page = {"w": 1280, "h": 768, "bodyBgImg": "none"}
        overlay = {
            "kind": "box",
            "order": 0,
            "zIndex": "0",
            "rect": {"x": 0, "y": 0, "w": 1280, "h": 768},
            "box": {"bgImg": 'url("../../assets/cmint/content.png")', "opacity": 1, "bg": "rgba(0,0,0,0)"},
        }
        url, skip = self.mod.pick_canvas_bg(page, [overlay])
        self.assertTrue(url and "content.png" in url)
        self.assertIn(id(overlay), skip)

    def test_beta_semitransparent_not_promoted(self) -> None:
        page = {"w": 1280, "h": 720, "bodyBgImg": "none"}
        wash = {
            "kind": "box",
            "order": 0,
            "zIndex": "0",
            "rect": {"x": 0, "y": 0, "w": 1280, "h": 720},
            "box": {"bgImg": 'url("beta.png")', "opacity": 0.1, "bg": "rgba(0,0,0,0)"},
        }
        url, skip = self.mod.pick_canvas_bg(page, [wash])
        self.assertIsNone(url)
        self.assertEqual(skip, set())

    def test_strip_white_underlay(self) -> None:
        page = {"w": 1280, "h": 720}
        white = {
            "kind": "box",
            "order": 0,
            "zIndex": "0",
            "rect": {"x": 0, "y": 0, "w": 1280, "h": 720},
            "box": {"bg": "#FFFFFF", "bgImg": "none", "opacity": 1},
        }
        card = {
            "kind": "box",
            "order": 1,
            "zIndex": "1",
            "rect": {"x": 40, "y": 40, "w": 200, "h": 100},
            "box": {"bg": "#FFFFFF", "bgImg": "none", "opacity": 1},
            "paras": [[{"t": "x"}]],
        }
        out = self.mod.strip_canvas_white_underlay([white, card], page, set())
        self.assertEqual(len(out), 1)
        self.assertIs(out[0], card)


if __name__ == "__main__":
    unittest.main()
