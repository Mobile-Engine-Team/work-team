"""OPT-TE-11：快速密度填充与组装字量门。"""

from __future__ import annotations

import unittest
from pathlib import Path
import sys

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))

from assemble_html_deck import fast_copy_density_errors  # noqa: E402
from fast_dense_fill import clip_phrase, fill_slot, pack_points, split_long  # noqa: E402


class TestFastDenseFill(unittest.TestCase):
    def test_clip_no_ellipsis(self) -> None:
        out = clip_phrase("多端入口：OA门户、移动办公手机端与桌面端均可进入，贴合日常办公动线。", 25)
        self.assertNotIn("…", out)
        self.assertNotIn("...", out)
        self.assertLessEqual(len(out), 25)
        self.assertGreaterEqual(len(out), 12)
        self.assertIn("多端入口", out)

    def test_split_long_keeps_coverage(self) -> None:
        parts = split_long("未验运维：后台运维与容量管理不在本次用户视角试用范围内。", 25)
        self.assertGreaterEqual(len(parts), 1)
        self.assertTrue(all(len(p) <= 25 for p in parts))
        self.assertTrue(any("未验运维" in p for p in parts))

    def test_pack_points_four(self) -> None:
        pts = pack_points(
            [
                "多端入口：OA门户、移动办公手机端与桌面端均可进入，贴合日常办公动线。",
                "知识库类型：个人、团队知识库均可管理文档，支撑上传解析与词条生成。",
                "核心能力：文档解析、词条自动生成、知识图谱、智能问答写作与智信一键导入。",
                "用户视角：结论基于当前可见功能与实际操作体验，而非后台能力清单。",
            ],
            want=4,
        )
        self.assertEqual(len(pts), 4)
        self.assertTrue(all(len(p) <= 25 for p in pts))

    def test_fill_multiline_and_lead(self) -> None:
        slot = (
            '<div data-lead="1">导语</div>'
            "<article><h3>标题</h3><ul><li>要点</li><li>要点</li></ul></article>"
            "<article style=\"background:var(--main)\"><h3>标题</h3>"
            "<ul><li>要点</li><li>要点</li></ul></article>"
        )
        filled = fill_slot(
            slot,
            [
                {
                    "section_title": "试用覆盖",
                    "points": [
                        "多端入口：OA门户、移动办公手机端与桌面端均可进入，贴合日常办公动线。",
                        "知识库类型：个人、团队知识库均可管理文档。",
                        "核心能力：文档解析、词条自动生成、知识图谱。",
                        "用户视角：结论基于当前可见功能与实际操作体验。",
                    ],
                },
                {
                    "section_title": "验证边界",
                    "points": [
                        "未验运维：后台运维与容量管理不在本次用户视角试用范围内。",
                        "未验并发：高并发与峰值吞吐未做压测。",
                    ],
                },
            ],
            lead="覆盖OA门户、移动办公手机端与桌面端；聚焦个人与团队知识库可见能力。",
        )
        self.assertNotIn("导语", filled)
        self.assertNotIn(">要点<", filled)
        self.assertIn("试用覆盖", filled)
        self.assertIn("验证边界", filled)
        self.assertGreaterEqual(filled.count("<li"), 6)
        self.assertIn("覆盖OA门户", filled)

    def test_point_prefix_no_infinite_replace(self) -> None:
        slot = (
            "<article><h3>标题</h3><ul><li>要点</li><li>要点</li></ul>"
            "<div>要点</div></article>"
        )
        filled = fill_slot(
            slot,
            [
                {
                    "section_title": "定位演进",
                    "points": [
                        "要点：先治理：词条可校准、可流转，解析过程可感知。",
                        "要点：再调用：一次解析、统一权限，多端多智能体复用。",
                    ],
                }
            ],
        )
        self.assertNotIn(">要点<", filled)
        self.assertIn("先治理", filled)

    def test_cells_as_points(self) -> None:
        slot = "<article><h3>标题</h3><ul><li>要点</li><li>要点</li></ul></article>"
        filled = fill_slot(
            slot,
            [
                {
                    "section_title": "短期",
                    "cells": ["人工治理、共享迁移", "知识可校准、可流转"],
                }
            ],
        )
        self.assertIn("人工治理", filled)
        self.assertIn("知识可校准", filled)

    def test_density_gate(self) -> None:
        sparse = "<article><p>短</p></article>"
        self.assertTrue(any("过少" in e for e in fast_copy_density_errors(sparse)))
        dense = (
            "<div>覆盖门户与移动办公两端入口验证边界与知识库管理结论</div>"
            + "".join(f"<li>要点内容条目{i:02d}足够长可计数汉字行</li>" for i in range(10))
            + "知识库管理文档解析词条生成智能问答写作与智信导入路径补充"
        )
        self.assertEqual(fast_copy_density_errors(dense), [])


if __name__ == "__main__":
    unittest.main()
