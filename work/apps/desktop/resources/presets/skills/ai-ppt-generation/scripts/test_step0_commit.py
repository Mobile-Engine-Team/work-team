#!/usr/bin/env python3
"""step0_commit：网页固定 quality；排版必须 mode。"""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import step0_commit as sc
from user_constraints import (
    is_html_delivery,
    load_user_constraints,
    user_constraint_errors,
)


class BuildConstraintsTests(unittest.TestCase):
    def test_html_forces_quality_silent(self) -> None:
        p = sc.build_constraints(delivery="html", template="biz")
        self.assertEqual(p["delivery"], "html")
        self.assertEqual(p["mode"], "quality")
        self.assertEqual(p["template"], "biz")
        self.assertEqual(p["page_preset"], "13-15")
        self.assertEqual(p["presentation_preference"], "balanced")
        self.assertEqual(p["image_option"], "lite")

    def test_html_rejects_fast(self) -> None:
        with self.assertRaises(ValueError) as ctx:
            sc.build_constraints(delivery="html", template="report", mode="fast")
        self.assertIn("禁止 mode=fast", str(ctx.exception))

    def test_html_alias_webpage(self) -> None:
        p = sc.build_constraints(delivery="网页演示", template="tech")
        self.assertEqual(p["delivery"], "html")
        self.assertEqual(p["mode"], "quality")

    def test_pptx_requires_mode(self) -> None:
        with self.assertRaises(ValueError) as ctx:
            sc.build_constraints(delivery="pptx", template="biz")
        self.assertIn("必须 --mode", str(ctx.exception))

    def test_pptx_fast_silent(self) -> None:
        p = sc.build_constraints(delivery="pptx", template="tech", mode="快速模式")
        self.assertNotIn("delivery", p)
        self.assertEqual(p["mode"], "fast")
        self.assertEqual(p["target_content_pages"], 10)
        self.assertEqual(p["image_option"], "multi")

    def test_pptx_quality_silent(self) -> None:
        p = sc.build_constraints(delivery="排版", template="biz", mode="quality")
        self.assertEqual(p["mode"], "quality")
        self.assertEqual(p["page_preset"], "13-15")
        self.assertEqual(p["image_option"], "lite")


class WriteAndGateTests(unittest.TestCase):
    def test_cli_html_writes_and_load_ok(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rc = sc.main(
                ["--project", str(root), "--delivery", "html", "--template", "biz"]
            )
            self.assertEqual(rc, 0)
            raw = json.loads(
                (root / "user_constraints.json").read_text(encoding="utf-8")
            )
            self.assertEqual(raw["delivery"], "html")
            self.assertEqual(raw["mode"], "quality")
            loaded = load_user_constraints(root)
            self.assertTrue(is_html_delivery(loaded))
            self.assertEqual(loaded["mode"], "quality")
            # 空大纲会触页数预算门；此处只断言 html+fast 硬闸未误伤
            self.assertFalse(
                any("禁止 mode=fast" in e for e in user_constraint_errors(
                    root, {"title": "演示", "pages": []}
                ))
            )

    def test_cli_html_fast_exits_2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rc = sc.main(
                [
                    "--project",
                    tmp,
                    "--delivery",
                    "html",
                    "--template",
                    "biz",
                    "--mode",
                    "fast",
                ]
            )
            self.assertEqual(rc, 2)
            self.assertFalse((Path(tmp) / "user_constraints.json").is_file())

    def test_html_fast_on_disk_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "user_constraints.json").write_text(
                json.dumps(
                    {"delivery": "html", "mode": "fast", "template": "biz"},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            errs = user_constraint_errors(root, {"title": "演示", "pages": []})
            self.assertTrue(any("delivery=html 禁止 mode=fast" in e for e in errs))

    def test_html_missing_mode_normalizes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "user_constraints.json").write_text(
                json.dumps({"delivery": "html", "template": "report"}, ensure_ascii=False),
                encoding="utf-8",
            )
            loaded = load_user_constraints(root)
            self.assertEqual(loaded["mode"], "quality")
            self.assertEqual(loaded["page_preset"], "13-15")
            self.assertEqual(loaded["image_option"], "lite")


if __name__ == "__main__":
    unittest.main()
