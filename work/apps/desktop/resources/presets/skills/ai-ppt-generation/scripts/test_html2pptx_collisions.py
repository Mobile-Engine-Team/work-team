"""K05：html2pptx 文字跨压实心块边缘检测的回归单测（不依赖浏览器 / LO）。

回归背景：质量档槽内全部绝对定位，文字行高按「预算行数」排布。描述实
际折行比预算多一行时，多出的行会压到下方的胶囊、图标座（PPT 与 LO 一
致可见）。detect_text_collisions 在转换期按浏览器实测矩形报出这类相
交：文字完整落在底块内（2px 裕量）是刻意的（序号、胶囊、色带上的
字），svg / custGeom 包围盒保守不参与，近白底块与白底不可辨不参与，
命中线是「相交 ≥15% 文字面积且 ≥8px²」。本组用例锁定这套判定。"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


def _load():
    path = Path(__file__).with_name("html2pptx") / "html2pptx.py"
    sys.path.insert(0, str(path.parent))
    try:
        spec = importlib.util.spec_from_file_location("html2pptx", path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    finally:
        sys.path.pop(0)
    return mod


def _text(x, y, w, h, kind="text", line_only=True):
    item = {"kind": kind, "rect": {"x": x, "y": y, "w": w, "h": h}, "path": "body/p"}
    if kind == "text" and line_only:
        item["lineOnly"] = True
    return item


def _fill(x, y, w, h, bg="rgb(232, 240, 254)", paras=True):
    return {
        "kind": "box",
        "rect": {"x": x, "y": y, "w": w, "h": h},
        "path": "body/div",
        "paras": [[{"t": "标签", "st": {}}]] if paras else None,
        "box": {"bg": bg, "bgImg": "none", "bt": [0, "none", "rgb(0,0,0)"],
                "br_": [0, "none", "rgb(0,0,0)"], "bb": [0, "none", "rgb(0,0,0)"],
                "bl": [0, "none", "rgb(0,0,0)"], "shadow": None},
    }


class TestDetectTextCollisions(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load()
        cls.mod.TEXT_MODE[0] = "line"

    def _hits(self, els):
        return self.mod.detect_text_collisions(els)

    def test_text_fully_inside_fill_is_intended(self) -> None:
        # 序号压在徽章圆里：文字被底块完整包住（含 2px 裕量），不报
        badge = _fill(87, 108, 27, 27, bg="rgb(0, 112, 192)")
        num = _text(92, 108, 23, 27)
        self.assertEqual(self._hits([badge, num]), [])

    def test_wrapped_line_crossing_pill_edge_is_flagged(self) -> None:
        # 回归本体：描述折出第三行，跨压下方胶囊边缘（约 80% 文字面积）
        pill = _fill(45, 224, 75, 24)
        line3 = _text(45, 220, 53, 20)
        hits = self._hits([pill, line3])
        self.assertEqual(len(hits), 1)
        self.assertGreater(hits[0][2], 0.5)

    def test_near_white_fill_is_ignored(self) -> None:
        # 白卡 / 近白底块与白底不可辨，跨边不算遮挡
        card = _fill(30, 435, 900, 36, bg="rgb(255, 255, 255)")
        line = _text(135, 420, 60, 30)
        self.assertEqual(self._hits([card, line]), [])

    def test_transparent_fill_is_ignored(self) -> None:
        ghost = _fill(45, 224, 75, 24, bg="rgba(232, 240, 254, 0)")
        line = _text(45, 220, 53, 20)
        self.assertEqual(self._hits([ghost, line]), [])

    def test_svg_items_are_ignored(self) -> None:
        # 细弧 custGeom 的包围盒保守（远大于墨迹），不参与判定
        svg_item = {"kind": "svg", "rect": {"x": 390, "y": 164, "w": 90, "h": 90},
                    "path": "body/svg", "shapes": []}
        label = _text(398, 230, 116, 28)
        self.assertEqual(self._hits([svg_item, label]), [])

    def test_small_graze_below_threshold(self) -> None:
        # 相交不足文字面积 15%（盒松弛蹭边）不报
        pill = _fill(186, 210, 75, 24)
        title = _text(108, 208, 82, 23)  # 相交约 4pt 宽
        self.assertEqual(self._hits([pill, title]), [])

    def test_unstyled_box_with_paras_counts_as_text(self) -> None:
        # 与 build_slide 重分类一致：无样式带字 box 是文字，可被撞
        pill = _fill(45, 224, 75, 24)
        plain = {"kind": "box", "rect": {"x": 45, "y": 220, "w": 53, "h": 20},
                 "path": "body/p", "paras": [[{"t": "停用。", "st": {}}]],
                 "box": {"bg": "rgba(0, 0, 0, 0)", "bgImg": "none",
                         "bt": [0, "none", "rgb(0,0,0)"], "br_": [0, "none", "rgb(0,0,0)"],
                         "bb": [0, "none", "rgb(0,0,0)"], "bl": [0, "none", "rgb(0,0,0)"],
                         "shadow": None}}
        hits = self._hits([pill, plain])
        self.assertEqual(len(hits), 1)

    def test_flow_only_items_skipped_in_line_mode(self) -> None:
        pill = _fill(45, 224, 75, 24)
        flow_text = {"kind": "text", "flowOnly": True, "path": "body/p",
                     "rect": {"x": 45, "y": 220, "w": 53, "h": 20}}
        self.assertEqual(self._hits([pill, flow_text]), [])


if __name__ == "__main__":
    unittest.main()
