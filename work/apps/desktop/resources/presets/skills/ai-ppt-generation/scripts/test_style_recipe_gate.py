#!/usr/bin/env python3
"""style_recipe 发布期硬门 / RECIPES 单一来源 / 错误信息可执行性。

背景：快速档大纲曾把模板 id "report" 写进 style_recipe——save_outline 放行、
assemble_html_deck 快速失败，模型定位+修复耗掉一个回合。修复后：发布期同口径
拦截 + 报错带现场值与修法。
"""

from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


def load(name: str):
    path = Path(__file__).with_name(name)
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_outline(**extra) -> dict:
    data = {
        "title": "股价波动分析",
        "style_recipe": "Soft",
        "chapters": [{"title": "章一"}],
        "pages": [
            {
                "title": "页甲",
                "type": "content",
                "variant": "三栏页-1",
                "chapter": 1,
                "sections": [
                    {"section_title": "短题甲", "points": ["不超过二十五字的一句说明"]},
                    {"section_title": "短题乙", "points": ["另一句不超过二十五字的说明"]},
                ],
            },
            {
                "title": "页乙",
                "type": "content",
                "variant": "二栏页-1",
                "chapter": 1,
                "sections": [
                    {"section_title": "短题丙", "points": ["不超过二十五字的一句说明"]},
                    {"section_title": "短题丁", "points": ["另一句不超过二十五字的说明"]},
                ],
            },
        ],
    }
    data.update(extra)
    return data


class StyleRecipeGateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.so = load("save_outline.py")

    def test_fast_valid_recipe_passes(self) -> None:
        self.assertEqual(self.so._precheck_outline(make_outline(), fast=True), [])

    def test_fast_template_id_rejected_with_actionable_error(self) -> None:
        errs = self.so._precheck_outline(make_outline(style_recipe="report"), fast=True)
        self.assertTrue(errs)
        joined = "\n".join(errs)
        # 报错必须带现场值与修法，模型一读即可改
        self.assertIn("'report'", joined)
        self.assertIn("模板 id", joined)
        self.assertIn("save_outline", joined)

    def test_fast_invalid_value_rejected(self) -> None:
        errs = self.so._precheck_outline(make_outline(style_recipe="Rounded Soft"), fast=True)
        self.assertTrue(errs)
        self.assertIn("Rounded Soft", "\n".join(errs))

    def test_fast_missing_recipe_rejected(self) -> None:
        data = make_outline()
        del data["style_recipe"]
        errs = self.so._precheck_outline(data, fast=True)
        self.assertTrue(errs)
        self.assertIn("缺失", "\n".join(errs))

    def test_quality_outline_with_note_text_not_blocked(self) -> None:
        """质量档大纲允许带 style_recipe 文本作配色备注，绝不能误杀。"""
        errs = self.so._precheck_outline(make_outline(style_recipe="report"), fast=False)
        # 只有 style_recipe 相关错误不得出现；其余门（若有）与此无关
        self.assertFalse([e for e in errs if "style_recipe" in e])


class RecipesSingleSourceTests(unittest.TestCase):
    def test_assemble_recipes_match_fast_recipe(self) -> None:
        fr = load("fast_recipe.py")
        ad = load("assemble_html_deck.py")
        self.assertEqual(set(fr.RECIPES), set(ad.RECIPES))

    def test_four_values(self) -> None:
        fr = load("fast_recipe.py")
        self.assertEqual(set(fr.RECIPES), {"Sharp", "Soft", "Rounded", "Pill"})


if __name__ == "__main__":
    unittest.main()
