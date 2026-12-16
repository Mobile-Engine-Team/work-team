#!/usr/bin/env python3
"""无 part 硬路由 / cheat / img_cheat / ACT。"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pipeline_run as pr
import pipeline_state as ps


class OutlineWriteGateTests(unittest.TestCase):
    def test_write_outline_cheat(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            p = ps.write_outline_cheat(root)
            self.assertTrue(p.is_file())
            t = p.read_text(encoding="utf-8")
            self.assertIn("section_title", t)
            self.assertIn("禁 Read", t)
            self.assertIn("outline.json", t)
            self.assertIn("自动派生", t)
            self.assertIn("page_motif", t)
            # style_recipe 枚举约束必须在 cheat 正文：只给示例值 "Soft"
            # 不足以拦住把模板 id（如 "report"）写进本字段的手滑
            self.assertIn("Sharp|Soft|Rounded|Pill", t)
            self.assertIn("禁止写进 style_recipe", t)

    def test_write_img_cheat(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "img_desc.json").write_text(
                json.dumps(
                    {
                        "a.png": {"desc": "题注甲" * 5, "desc_source": "doc"},
                        "b.png": {"desc": "", "desc_source": "filename"},
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (root / "source_map.txt").write_text(
                "P02 L1-L2\n  [image_file] a.png | 题注甲\n",
                encoding="utf-8",
            )
            p = ps.write_img_cheat(root)
            self.assertTrue(p.is_file())
            t = p.read_text(encoding="utf-8")
            self.assertIn("a.png", t)
            self.assertIn("题注甲", t)
            self.assertIn("P02", t)
            self.assertIn("0 part 禁 Read img_desc.json", t)

    def test_annotate_image_marker(self) -> None:
        m = ps.annotate_image_marker(
            "[image_file] a.png",
            {"a.png": "助手撰写智能服务举措并展示效果"},
        )
        self.assertTrue(m.startswith("[image_file] a.png | "))
        self.assertLessEqual(len(m.split(" | ", 1)[1]), 48)
        # idempotent if already annotated
        self.assertEqual(ps.annotate_image_marker(m, {"a.png": "x"}), m)

    def test_source_map_act(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            smap = root / "source_map.txt"
            smap.write_text("P01 L1-L2\n  hello\n", encoding="utf-8")
            ps.append_source_map_write_act(root)
            t = smap.read_text(encoding="utf-8")
            self.assertIn("ACT=读完本文件后下一工具调用必须是 Write", t)
            self.assertIn("禁止纯推理", t)
            self.assertIn("img_desc.json", t)
            # idempotent
            ps.append_source_map_write_act(root)
            self.assertEqual(t.count("ACT="), 1)

    def test_zero_part_next_forbids_img_desc(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            line = ps.zero_part_next_line(root)
            self.assertIn("下一工具必须是 Write", line)
            self.assertIn("outline.json", line)
            self.assertIn("自动派生", line)
            self.assertIn("save_outline", line)

    def test_stall_default_90(self) -> None:
        with patch.dict("os.environ", {}, clear=False):
            # clear override if any
            import os

            os.environ.pop("AIPPT_OUTLINE_STALL_SEC", None)
            self.assertEqual(ps.outline_stall_seconds(), 90)

    def test_expected_parts_uses_four(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            lines = [f"P{i:02d} L{i}xx" for i in range(1, 14)]
            (root / "source_map.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
            with patch.dict("os.environ", {"AIPPT_PAGES_PER_PART": "4"}):
                self.assertEqual(pr._expected_parts(root), 4)  # 13/4 → 4

    def test_stall_refresh(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ps.write_outline_cheat(root)
            ready = root / ps._READY_AT_NAME
            from datetime import datetime, timedelta, timezone

            ready.write_text(
                (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat(),
                encoding="utf-8",
            )
            with patch.dict("os.environ", {"AIPPT_OUTLINE_STALL_SEC": "60"}):
                next_line, stalled = ps.refresh_zero_part_anchor(root)
            self.assertTrue(stalled)
            self.assertIn("outline.json", next_line)
            self.assertTrue((root / "_next_step.txt").is_file())
            self.assertIn("停滞", (root / "_next_step.txt").read_text(encoding="utf-8"))

    def test_quality_confirmed_forces_write_next(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            line = ps.mark_quality_pages_confirmed(root, page="1")
            self.assertIn("design_note", line)
            self.assertIn("image-plan", line)
            self.assertIn("立刻 Write layout/page_1.json", line)
            self.assertIn("禁止 page_c01.json", line)
            self.assertNotIn("layout/page_c01.json", line)
            self.assertIn("html_output/c01.html", line)
            self.assertIn("FULL_ASSEMBLE_NOW", line)
            self.assertIn("禁 save_outline", line)
            anchor = (root / "_next_step.txt").read_text(encoding="utf-8")
            self.assertIn("quality-html", anchor)
            self.assertIn("默认开写", anchor)
            self.assertIn("NEXT=", anchor)
            marker = (root / "_quality_pages_confirmed.txt").read_text(encoding="utf-8")
            self.assertIn("confirmed=1", marker)
            self.assertIn("auto=1", marker)

    def test_assemble_only_when_pages_complete(self) -> None:
        """收尾只认「计划页全部写完」：不设覆盖率/缺≤1 的提前收尾档。"""
        self.assertTrue(pr._should_force_quality_assemble(18, 18))
        self.assertTrue(pr._should_force_quality_assemble(15, 15))
        self.assertFalse(pr._should_force_quality_assemble(17, 18))
        self.assertFalse(pr._should_force_quality_assemble(14, 15))
        self.assertFalse(pr._should_force_quality_assemble(8, 10))
        self.assertFalse(pr._should_force_quality_assemble(3, 15))
        self.assertFalse(pr._should_force_quality_assemble(0, 15))
        # 救援窗口（过 T_review）才允许带缺页打包
        self.assertTrue(pr._should_force_quality_assemble(8, 15, rescue=True))
        self.assertFalse(pr._should_force_quality_assemble(0, 15, rescue=True))
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"tech","delivery":"html"}',
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                json.dumps(
                    {"pages": [{"title": f"P{i}", "points": ["a"]} for i in range(10)]},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (root / "_quality_pages_confirmed.txt").write_text(
                "confirmed=1\nauto=1\npage=c01\n", encoding="utf-8"
            )
            html = root / "html_output"
            html.mkdir()
            for i in range(1, 9):
                (html / f"c{i:02d}.html").write_text("<html></html>", encoding="utf-8")
            have, expected, _ = pr._quality_html_coverage(root)
            self.assertEqual(have, 8)
            self.assertEqual(expected, 10)
            force, _empty, _h, _e = ps.coverage_decision(root, rescue=False)
            self.assertFalse(force, "8/10 不许收尾")
            (html / "c09.html").write_text("<html></html>", encoding="utf-8")
            (html / "c10.html").write_text("<html></html>", encoding="utf-8")
            force, _empty, _h, _e = ps.coverage_decision(root, rescue=False)
            self.assertTrue(force, "10/10 必须收尾")

    def test_empty_chapter_is_reported_but_not_a_gate(self) -> None:
        """空章只负责说清「还差哪一章」，收尾判据是页是否写完。"""
        pages = [
            {"title": "P1", "chapter": 1},
            {"title": "P2", "chapter": 1},
            {"title": "P3", "chapter": 1},
            {"title": "P4", "chapter": 2},
            {"title": "P5", "chapter": 2},
            {"title": "P6", "chapter": 3},
            {"title": "P7", "chapter": 3},
            {"title": "P8", "chapter": 3},
            {"title": "P9", "chapter": 4},
            {"title": "P10", "chapter": 4},
        ]
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "outline.json").write_text(
                json.dumps(
                    {
                        "chapters": [
                            {"title": "安装与部署"},
                            {"title": "使用方式"},
                            {"title": "脚本效果"},
                            {"title": "选型结论"},
                        ],
                        "pages": pages,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            html = root / "html_output"
            html.mkdir()
            for i in range(1, 9):
                (html / f"c{i:02d}.html").write_text("<html></html>", encoding="utf-8")
            force, empty, have, expected = ps.coverage_decision(root, rescue=False)
            self.assertFalse(force, "8/10 不许收尾")
            self.assertEqual((have, expected), (8, 10))
            self.assertEqual(len(empty), 1)
            self.assertIn("第4章", empty[0])
            self.assertIn("选型结论", empty[0])
            self.assertIn("0/2 页", empty[0])
            # 救援窗口可以带缺页打包，空章清单仍然要报出来
            force, empty, _have, _expected = ps.coverage_decision(root, rescue=True)
            self.assertTrue(force)
            self.assertEqual(len(empty), 1)

    def test_thin_outline_does_not_force_assemble(self) -> None:
        """只写了 1/3 页不打包：没有"覆盖率过半"这一档。"""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "outline.json").write_text(
                json.dumps(
                    {
                        "chapters": [{"title": "甲"}, {"title": "乙"}, {"title": "丙"}],
                        "pages": [
                            {"title": f"P{i}", "chapter": 1 if i <= 5 else (2 if i <= 10 else 3)}
                            for i in range(1, 16)
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            html = root / "html_output"
            html.mkdir()
            for i in range(1, 6):
                (html / f"c{i:02d}.html").write_text("<html></html>", encoding="utf-8")
            force, _empty, have, expected = ps.coverage_decision(root, rescue=False)
            self.assertFalse(force)
            self.assertEqual((have, expected), (5, 15))

    def test_save_outline_blocks_rewrite_during_quality_write(self) -> None:
        import subprocess
        import sys

        scripts = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple"}',
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                '{"pages":[{"title":"A","points":["x"]}]}',
                encoding="utf-8",
            )
            (root / "_quality_pages_confirmed.txt").write_text(
                "confirmed=1\n", encoding="utf-8"
            )
            (root / "html_output").mkdir()
            (root / "html_output" / "c01.html").write_text("<p>x</p>", encoding="utf-8")
            src = root / "outline_new.json"
            src.write_text(
                '{"pages":[{"title":"B","points":["y"]}]}',
                encoding="utf-8",
            )
            proc = subprocess.run(
                [
                    sys.executable,
                    str(scripts / "save_outline.py"),
                    "--project",
                    str(root),
                    "--from",
                    str(src),
                    "--replace-ok",
                ],
                cwd=str(scripts),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertEqual(proc.returncode, 2)
            blob = f"{proc.stdout or ''}{proc.stderr or ''}"
            self.assertIn("禁止 save_outline --replace-ok 倒退", blob)
            self.assertIn("pipeline_run", blob)
            self.assertIn("unlock-outline-rewrite", blob)

    def test_purge_stale_legacy_progress(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "validate_last.txt").write_text("ERROR: old\n", encoding="utf-8")
            (root / "_next_step.txt").write_text(
                "阶段=步骤4 validate 未过\n"
                "NEXT=按 validate_last.txt Write _patch_all.json → patch_outline\n",
                encoding="utf-8",
            )
            moved = ps.purge_stale_legacy_progress(root)
            self.assertIn("validate_last.txt", moved)
            self.assertIn("_next_step.txt", moved)
            self.assertFalse((root / "validate_last.txt").is_file())
            self.assertFalse((root / "_next_step.txt").is_file())
            trash = list((root / "_trash").glob("*"))
            self.assertGreaterEqual(len(trash), 2)

    def test_pipeline_tail_refuses_quality_and_full(self) -> None:
        import os as _os
        import subprocess
        import sys

        scripts = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "outline.json").write_text(
                '{"pages":[{"title":"A","points":["x"]}]}',
                encoding="utf-8",
            )
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"cmint"}',
                encoding="utf-8",
            )
            env = {**_os.environ, "PYTHONIOENCODING": "utf-8"}
            proc = subprocess.run(
                [
                    sys.executable,
                    str(scripts / "pipeline_tail.py"),
                    "--project",
                    str(root),
                ],
                cwd=str(scripts),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
            )
            self.assertEqual(proc.returncode, 2)
            blob = f"{proc.stdout or ''}{proc.stderr or ''}"
            self.assertIn("REFUSE", blob)
            self.assertIn("pipeline_run", blob)

            (root / "user_constraints.json").write_text(
                '{"mode":"fast","template":"cmint","target_content_pages":10}',
                encoding="utf-8",
            )
            proc2 = subprocess.run(
                [
                    sys.executable,
                    str(scripts / "pipeline_tail.py"),
                    "--project",
                    str(root),
                ],
                cwd=str(scripts),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
            )
            self.assertEqual(proc2.returncode, 2)
            blob2 = f"{proc2.stdout or ''}{proc2.stderr or ''}"
            self.assertIn("assemble_html_deck", blob2)


if __name__ == "__main__":
    unittest.main()

