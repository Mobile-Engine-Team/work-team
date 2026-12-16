#!/usr/bin/env python3
"""K02 regression: user_constraints page budget and interstitial skip."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from user_constraints import (
    LIT_TOC_RESERVE,
    compact_chrome,
    count_budget_pages,
    has_page_budget,
    load_user_constraints,
    user_constraint_errors,
    wants_no_interstitial,
)


class UserConstraintsTests(unittest.TestCase):
    def _proj(self, payload: dict | None) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        if payload is not None:
            (root / "user_constraints.json").write_text(
                json.dumps(payload, ensure_ascii=False), encoding="utf-8"
            )
        return root

    def test_target_pages_mismatch_errors(self) -> None:
        """4 内容 + 封面 + 尾页 = 6。精确目标 4 时应报当前计页页。"""
        proj = self._proj(
            {"target_content_pages": 4, "require_cover": True, "require_ending": True}
        )
        outline = {
            "title": "季度汇报",
            "pages": [
                {"title": f"P{i}", "sections": [{"section_title": "a", "points": ["x"]}]}
                for i in range(4)
            ],
        }
        errs = user_constraint_errors(proj, outline)
        self.assertTrue(any("当前计页页=6" in e for e in errs))

    def test_target_pages_match_ok(self) -> None:
        """2 内容 + 封面 + 尾页 = 4，精确目标 4 通过。"""
        proj = self._proj(
            {"target_content_pages": 4, "require_cover": True, "require_ending": True}
        )
        outline = {
            "title": "季度汇报",
            "pages": [
                {"title": "P1", "sections": [{"section_title": "a", "points": ["x"]}]},
                {"title": "P2", "sections": [{"section_title": "b", "points": ["y"]}]},
            ],
        }
        self.assertEqual(
            count_budget_pages(outline, load_user_constraints(proj), project=proj),
            4,
        )
        self.assertEqual(user_constraint_errors(proj, outline), [])

    def test_require_cover_needs_title(self) -> None:
        proj = self._proj({"require_cover": True})
        errs = user_constraint_errors(proj, {"title": "未命名演示", "pages": []})
        self.assertTrue(any("require_cover" in e for e in errs))

    def test_page_budget_implies_no_interstitial(self) -> None:
        """页数档单独不跳点亮，也不把 compact_chrome 打开。"""
        proj = self._proj({"target_content_pages": 6, "page_preset": "13-15"})
        self.assertEqual(LIT_TOC_RESERVE, 0)
        self.assertTrue(has_page_budget(proj))
        self.assertFalse(wants_no_interstitial(proj))
        self.assertFalse(compact_chrome(proj))
        self.assertEqual(load_user_constraints(proj)["target_content_pages"], 6)

    def test_page_preset_13_15_counts_lit_toc(self) -> None:
        """10 内容 + 2 章点亮 + 封面 + 尾页 = 14，落在 13–15。显式跳过则少计 2 张点亮。"""
        outline = {
            "title": "季度汇报",
            "chapters": [{"title": "甲"}, {"title": "乙"}],
            "pages": [
                {"title": f"P{i}", "chapter": 1 if i < 5 else 2} for i in range(10)
            ],
        }
        proj = self._proj(
            {"page_preset": "13-15", "require_cover": True, "require_ending": True}
        )
        self.assertFalse(wants_no_interstitial(proj))
        self.assertFalse(compact_chrome(proj))
        constraints = load_user_constraints(proj)
        self.assertEqual(
            count_budget_pages(outline, constraints, project=proj, template="cmit"),
            14,
        )
        self.assertEqual(user_constraint_errors(proj, outline, template="cmit"), [])

        skipped = self._proj(
            {
                "page_preset": "13-15",
                "require_cover": True,
                "require_ending": True,
                "no_interstitial": True,
            }
        )
        self.assertTrue(wants_no_interstitial(skipped))
        self.assertTrue(compact_chrome(skipped))
        self.assertEqual(
            count_budget_pages(
                outline,
                load_user_constraints(skipped),
                project=skipped,
                template="cmit",
            ),
            12,
        )
        self.assertTrue(
            any("计页页" in item for item in user_constraint_errors(skipped, outline, template="cmit"))
        )

    def test_pptxgen_fast_budget_is_cover_toc_content_end(self) -> None:
        """10 内容 + 一页目录 + 封面 + 尾页 = 13。不把两章点亮算进去。"""
        outline = {
            "title": "季度汇报",
            "chapters": [{"title": "甲"}, {"title": "乙"}],
            "pages": [
                {"title": f"P{i}", "chapter": 1 if i < 5 else 2} for i in range(10)
            ],
        }
        proj = self._proj(
            {"page_preset": "13-15", "require_cover": True, "require_ending": True}
        )
        constraints = load_user_constraints(proj)
        self.assertEqual(
            count_budget_pages(
                outline,
                constraints,
                project=proj,
                template="cmit",
                pptxgen_fast=True,
            ),
            13,
        )
        self.assertEqual(
            user_constraint_errors(proj, outline, template="cmit", pptxgen_fast=True),
            [],
        )

    def test_chosen_image_option_skips_hang_floor(self) -> None:
        from pipeline_tail import _fix_hangs
        from postprocess import _autofix_hang_more_user_images

        proj = self._proj({"image_option": "lite"})
        page = {"title": "空页", "page_type": "content"}
        data = {"pages": [page]}
        self.assertEqual(_fix_hangs(proj, data), 0)
        notes: list[str] = []
        _autofix_hang_more_user_images(proj, data["pages"], notes)
        self.assertNotIn("images", page)
        self.assertEqual(notes, [])

    def test_no_file_means_pass(self) -> None:
        proj = self._proj(None)
        self.assertFalse(wants_no_interstitial(proj))
        self.assertEqual(user_constraint_errors(proj, {"title": "x", "pages": []}), [])


if __name__ == "__main__":
    unittest.main()
