#!/usr/bin/env python3
"""slide-audit TEXT_OVERFLOW 四边溢出量的回归单测（不启浏览器）。

背景（2026-10-29）：旧实现按 ``tb.x - box.x`` / ``tb.y - box.y`` 判溢出，
把「居中/右对齐文字离内容框左/上边的距离」当成溢出量。实测后果：

- c08 的 ``15个``（380.7px 宽块内居中的 81.75px 文字）报 148px，真实越界 5.5px；
- c12 的右对齐标签报 255px，真实越界约 1px；
- 表格 ``td`` 垂直居中时按 ``tb.y - box.y`` 报 14px，真实越界 0。

真破版（c04 图注越出卡片 80.8px）反被这些百像素级假报淹没，写页时为假报白改整页。
本测试把 ``engine.js`` 放到 node 的 stub 环境里求值，只调纯几何函数，锚定四边语义。
"""

from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "slide-audit" / "engine.js"
NODE = shutil.which("node")
TOL = 1.5

HARNESS = """
const fs = require('fs');
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
globalThis.window = globalThis;
globalThis.document = {
  createElement: () => ({ style: {}, appendChild() {} }),
  querySelectorAll: () => [],
  querySelector: () => null,
  getElementById: () => null,
  documentElement: { appendChild() {} },
};
(0, eval)(fs.readFileSync(process.argv[1], 'utf8'));
const geom = globalThis.__SLIDE_AUDIT_GEOM__;
if (!geom) {
  console.error('engine.js 没有导出 __SLIDE_AUDIT_GEOM__');
  process.exit(2);
}
process.stdout.write(JSON.stringify(cases.map((c) => geom.overflowSides(c.box, c.text, c.tol))));
"""


def _box(x, y, w, h):
    return {"x": x, "y": y, "w": w, "h": h, "right": x + w, "bottom": y + h}


@unittest.skipIf(NODE is None, "node 不在 PATH")
class OverflowSidesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.cases = {
            # c08 实测：块 68..448.7 × 170.2..216.2，文字 217.5..299.2 × 162.2..223.2
            "centered": {
                "box": _box(68, 170.2, 380.7, 46),
                "text": _box(217.5, 162.2, 81.8, 61),
                "tol": TOL,
            },
            # c12 实测：flex 右对齐标签贴着内容框右缘
            "right_aligned": {
                "box": _box(1040, 460, 169, 22),
                "text": _box(1125, 465.8, 84, 19),
                "tol": TOL,
            },
            # c04 图注：真越界 132px（文字底 708 vs 内容框底 576）
            "true_bottom": {
                "box": _box(780, 480, 434, 96),
                "text": _box(780, 600, 168, 108),
                "tol": TOL,
            },
            # 负 margin 把文字顶到内容框左上之外
            "true_top_left": {
                "box": _box(100, 100, 200, 40),
                "text": _box(80, 90, 240, 40),
                "tol": TOL,
            },
            # 刚好等于容差不算溢出
            "at_tolerance": {
                "box": _box(0, 0, 100, 100),
                "text": _box(0, 0, 100 + TOL, 100),
                "tol": TOL,
            },
        }
        proc = subprocess.run(
            [NODE, "-e", HARNESS, str(ENGINE)],
            input=json.dumps(list(cls.cases.values())),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        if proc.returncode != 0:
            raise AssertionError(f"engine.js 求值失败：{proc.stderr.strip()[:400]}")
        cls.result = dict(zip(cls.cases, json.loads(proc.stdout)))

    def test_centered_text_is_not_overflow(self) -> None:
        """旧实现报 148px；横向必须是 0，纵向只留行盒外扩（≤7px）。"""
        over = self.result["centered"]
        self.assertLessEqual(over["left"], 0, f"左侧被误判：{over}")
        self.assertLessEqual(over["right"], 0, f"右侧被误判：{over}")
        self.assertLess(max(over.values()), 10, f"居中留白被当成溢出：{over}")

    def test_right_aligned_text_is_not_overflow(self) -> None:
        """旧实现报 255px；右对齐文字贴右缘只应剩 1–2px 行盒残差。"""
        over = self.result["right_aligned"]
        self.assertLessEqual(over["right"], 0, f"右侧被误判：{over}")
        self.assertLess(max(over.values()), 3, f"右对齐留白被当成溢出：{over}")

    def test_true_bottom_overflow_keeps_magnitude(self) -> None:
        over = self.result["true_bottom"]
        self.assertAlmostEqual(over["bottom"], 132 - TOL, places=1)
        self.assertLessEqual(max(over["left"], over["top"], over["right"]), 0)

    def test_top_left_overflow_is_positive(self) -> None:
        over = self.result["true_top_left"]
        self.assertAlmostEqual(over["left"], 20 - TOL, places=1)
        self.assertAlmostEqual(over["top"], 10 - TOL, places=1)

    def test_exact_tolerance_is_not_overflow(self) -> None:
        over = self.result["at_tolerance"]
        self.assertEqual(over["right"], 0.0)


if __name__ == "__main__":
    unittest.main()
