"""K03：html2pptx SVG path 分词回归单测（不依赖浏览器 / LO）。

回归背景：弧命令 A/a 的 large-arc、sweep 标志位是单个 0/1 字符，可与前后
数字连写（"a4 4 0 018 0" = flag 0、flag 1、x 8）。旧的纯正则分词把连写
标志并入相邻数值，参数错位后解析中断，弧与其后子路径全部丢失，描边图
标在 PPTX 中"消失"。本组用例锁定修复后的行为。"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


def _load():
    path = Path(__file__).with_name("html2pptx") / "html2pptx.py"
    sys.path.insert(0, str(path.parent))  # h2p_config / host_font 等同目录模块
    try:
        spec = importlib.util.spec_from_file_location("html2pptx", path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    finally:
        sys.path.pop(0)
    return mod


class TestTokPathArcFlags(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load()

    def _subs(self, d: str):
        return self.mod.sample_path(d, 1.0, 1.0, 0.0, 0.0)

    def test_fused_flags_keep_arc_and_later_subpaths(self) -> None:
        # 连写标志 "005"：弧与第二个子路径都必须保留（旧实现整段丢失）
        subs = self._subs("M6 8l-2.5 5a2.9 2.9 0 005 0zM18 8l-2.5 5a2.9 2.9 0 005 0z")
        self.assertEqual(len(subs), 2)
        for pts, closed in subs:
            self.assertTrue(closed)
            self.assertGreater(len(pts), 10)  # 弧被采样为多段，不是两点直线

    def test_fused_flags_variant_018(self) -> None:
        # "018" = flag 0、flag 1、x 8：锁形图标拱梁
        subs = self._subs("M8 11V8a4 4 0 018 0v3")
        self.assertEqual(len(subs), 1)
        pts, _ = subs[0]
        self.assertGreater(len(pts), 10)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        self.assertAlmostEqual(min(xs), 8.0, places=4)
        self.assertAlmostEqual(max(xs), 16.0, places=4)
        self.assertAlmostEqual(min(ys), 4.0, places=4)   # 拱顶
        self.assertAlmostEqual(max(ys), 11.0, places=4)  # 落回 v3 终点

    def test_multiple_arcs_one_path(self) -> None:
        # 云朵图标：一条 path 三个弧，均连写标志
        subs = self._subs("M7 18h10a4 4 0 00.8-7.9A6 6 0 006.2 12 3.5 3.5 0 007 18z")
        self.assertEqual(len(subs), 1)
        pts, closed = subs[0]
        self.assertTrue(closed)
        self.assertGreater(len(pts), 40)

    def test_spaced_flags_same_as_fused(self) -> None:
        fused = self._subs("M6 8l-2.5 5a2.9 2.9 0 005 0z")
        spaced = self._subs("M6 8 l-2.5 5 a2.9 2.9 0 0 0 5 0 z")
        self.assertEqual(len(fused), len(spaced))
        for (p1, c1), (p2, c2) in zip(fused, spaced):
            self.assertEqual(c1, c2)
            self.assertEqual(len(p1), len(p2))
            for (x1, y1), (x2, y2) in zip(p1, p2):
                self.assertAlmostEqual(x1, x2, places=4)
                self.assertAlmostEqual(y1, y2, places=4)

    def test_non_arc_paths_unchanged(self) -> None:
        # 既有行为不回归：直线子路径仍是两点，三次曲线仍采样闭合
        subs = self._subs("M9 9h6M9 13h6M9 17h4")
        self.assertEqual([(len(p), c) for p, c in subs], [(2, False)] * 3)
        subs = self._subs("M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z")
        self.assertEqual(len(subs), 1)
        pts, closed = subs[0]
        self.assertTrue(closed)
        self.assertGreater(len(pts), 20)


class TestFreeformNonZeroExtents(unittest.TestCase):
    """PowerPoint 丢弃坐标空间宽/高为 0 的 custGeom（LO 能渲染）：完全垂直或
    水平的 freeform 必须被挪出非零范围，非退化路径不得被改动。"""

    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load()

    def _xml(self, pts):
        from pptx import Presentation
        prs = Presentation()
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        shp = self.mod._freeform(slide, pts, False)
        from lxml import etree
        return etree.tostring(shp._element, encoding="unicode")

    def test_vertical_segment_gets_nonzero_path_width(self) -> None:
        xml = self._xml([(100.0, 100.0), (100.0, 200.0)])
        self.assertNotIn('w="0"', xml)

    def test_horizontal_segment_gets_nonzero_path_height(self) -> None:
        xml = self._xml([(100.0, 100.0), (300.0, 100.0)])
        self.assertNotIn('h="0"', xml)

    def test_normal_path_not_nudged(self) -> None:
        xml = self._xml([(0.0, 0.0), (10.0, 7.0)])
        self.assertNotIn('w="0"', xml)
        self.assertNotIn('h="0"', xml)
        # 未退化时末点保持原坐标（10px、7px 按 EMU 换算）
        emu = self.mod.EMU_PX
        self.assertIn('x="%d"' % int(round(10 * emu)), xml)
        self.assertIn('y="%d"' % int(round(7 * emu)), xml)


if __name__ == "__main__":
    unittest.main()
