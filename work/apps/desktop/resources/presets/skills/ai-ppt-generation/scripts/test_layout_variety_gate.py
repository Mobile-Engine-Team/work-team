#!/usr/bin/env python3
"""版式单调门：相邻内容页同骨架在**大纲阶段**就拦住（质量档），整本版式数只提示。"""

from __future__ import annotations

import io
import unittest
from contextlib import redirect_stdout

import variant_util as vu
from save_outline import _precheck_outline


def page(title: str, variant: str, *, sections: int = 2, table: bool = False) -> dict:
    body = {
        "title": title,
        "chapter": 1,
        "variant": variant,
        "sections": [
            {"section_title": f"栏{i}", "points": [f"要点{i}甲", f"要点{i}乙"]}
            for i in range(1, sections + 1)
        ],
    }
    if table:
        body["table_headers"] = ["维度", "甲", "乙"]
        body["table_data"] = [["安装", "双击安装", "命令行安装"]]
    return body


def precheck(pages: list[dict], *, fast: bool = False) -> tuple[list[str], str]:
    data = {"title": "测试稿", "chapters": [{"title": "一"}], "pages": pages}
    buf = io.StringIO()
    with redirect_stdout(buf):
        errs = _precheck_outline(data, fast=fast)
    return errs, buf.getvalue()


class SkeletonHelpers(unittest.TestCase):
    def test_same_renderer_is_same_skeleton(self) -> None:
        # 三栏页-强调 / 三栏页-横幅 同出 layout_three_col_1：换名不算换版式
        self.assertEqual(vu.variant_skeleton("三栏页-强调"), vu.variant_skeleton("三栏页-横幅"))
        self.assertNotEqual(
            vu.variant_skeleton("二栏页-对比"), vu.variant_skeleton("二栏页-陈述")
        )

    def test_swap_candidates_are_other_skeletons(self) -> None:
        cands = vu.skeleton_swap_candidates("二栏页-对比")
        self.assertIn("二栏页-前后对比", cands)
        self.assertNotIn("二栏页-对比", cands)


class AdjacentSkeletonGate(unittest.TestCase):
    def test_adjacent_same_variant_blocks_outline(self) -> None:
        errs, _ = precheck([page("甲", "二栏页-对比"), page("乙", "二栏页-对比")])
        hits = [e for e in errs if "同骨架" in e]
        self.assertEqual(len(hits), 1, errs)
        self.assertIn("P2", hits[0])
        # 给的是骨架不同、2 栏兼容、无真表也能套的那一档
        self.assertIn("二栏页-前后对比", hits[0])

    def test_same_renderer_under_different_names_still_blocks(self) -> None:
        # 二栏页-强调 / 二栏页-论点 同出 layout_two_col_2 —— 换名不是换版式
        errs, _ = precheck([page("甲", "二栏页-强调"), page("乙", "二栏页-论点")])
        self.assertTrue(any("同骨架" in e for e in errs), errs)

    def test_alternating_skeletons_pass(self) -> None:
        errs, _ = precheck([page("甲", "二栏页-对比"), page("乙", "二栏页-前后对比")])
        self.assertFalse(any("同骨架" in e for e in errs), errs)

    def test_suggestion_respects_table_requirement(self) -> None:
        plain, _ = precheck([page("甲", "二栏页-对比"), page("乙", "二栏页-对比")])
        self.assertFalse(any("表格页-洞察" in e for e in plain), plain)
        with_table, _ = precheck(
            [page("甲", "二栏页-对比"), page("乙", "二栏页-对比", table=True)]
        )
        self.assertTrue(any("表格页-洞察" in e for e in with_table), with_table)

    def test_no_feasible_swap_only_warns(self) -> None:
        # 图表页-双栏 同族替代都要真表/图表数据 → 改不动，只 WARN（拦了只会空转）
        errs, out = precheck([page("甲", "图表页-双栏"), page("乙", "图表页-双栏")])
        self.assertFalse(any("同骨架" in e for e in errs), errs)
        self.assertIn("没有槽数/素材兼容", out)

    def test_fast_mode_leaves_adjacency_to_motif_gate(self) -> None:
        # 快速档版式由 page_motif 决定，variant 拦在这里没有意义（会被派生的覆盖）
        errs, _ = precheck(
            [page("甲", "二栏页-对比"), page("乙", "二栏页-对比")], fast=True
        )
        self.assertFalse(any("同骨架" in e for e in errs), errs)


class DeckVarietyWarn(unittest.TestCase):
    def test_low_variety_only_warns(self) -> None:
        variants = ["二栏页-对比", "二栏页-陈述"] * 6  # 12 页 / 2 种骨架
        errs, out = precheck([page(f"P{i}", v) for i, v in enumerate(variants)])
        self.assertIn("只用了 2 种版式", out)
        self.assertFalse(any("种版式" in e for e in errs), errs)

    def test_enough_variety_silent(self) -> None:
        variants = [
            "二栏页-对比",
            "二栏页-陈述",
            "三栏页-流程",
            "三栏页-指标",
            "四栏页-图标网格",
            "表格页",
            "二栏页-对比",
            "二栏页-陈述",
        ]
        _, out = precheck([page(f"P{i}", v, table=True) for i, v in enumerate(variants)])
        self.assertNotIn("种版式", out)


if __name__ == "__main__":
    unittest.main()
