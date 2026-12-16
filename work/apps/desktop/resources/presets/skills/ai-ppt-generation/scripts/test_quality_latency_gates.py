"""P0-1/P0-2/P2-7：质量命名契约、计页钳制、check-only 分类。"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

import assemble_html_deck as assemble  # noqa: E402
import pipeline_state as ps  # noqa: E402
from user_constraints import is_page_budget_error, user_constraint_errors  # noqa: E402


def _outline(n_content: int) -> dict:
    pages = [{"title": f"内容{i}", "points": [f"要点{i}-a", f"要点{i}-b"]} for i in range(1, n_content + 1)]
    return {
        "title": "测试演示",
        "pages": pages,
        "chapters": [{"title": "章一", "page_start": 1}],
    }


class NamingHelpersTest(unittest.TestCase):
    def test_content_page_index_aliases(self) -> None:
        self.assertEqual(ps.content_page_index("1"), 1)
        self.assertEqual(ps.content_page_index("c01"), 1)
        self.assertEqual(ps.content_page_index("page_c02"), 2)
        self.assertEqual(ps.content_page_index("page_3"), 3)
        self.assertEqual(ps.layout_brief_name("c01"), "page_1.json")
        self.assertEqual(ps.html_content_name(1), "c01.html")
        self.assertEqual(ps.wrong_layout_brief_name(1), "page_c01.json")

    def test_mark_quality_uses_page_n_not_c(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"13-15","image_option":"none"}',
                encoding="utf-8",
            )
            line = ps.mark_quality_pages_confirmed(root, page="c01")
            self.assertIn("layout/page_1.json", line)
            self.assertIn("html_output/c01.html", line)
            self.assertIn("禁止 page_c01.json", line)
            self.assertNotIn("layout/page_c01.json", line)


class PageBudgetClampTest(unittest.TestCase):
    def test_budget_error_helper(self) -> None:
        self.assertTrue(is_page_budget_error("当前计页页=27"))
        self.assertFalse(is_page_budget_error("缺 px"))

    def test_oversized_outline_errors(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"13-15",'
                '"require_cover":true,"require_ending":true}',
                encoding="utf-8",
            )
            # 17 内容页 + 壳 → 远超 13–15
            errs = user_constraint_errors(root, _outline(17), template="simple")
            self.assertTrue(any("计页页" in e and "合并" in e for e in errs), errs)

    def test_fast_soft_page_skips_within_plus_minus_3(self) -> None:
        """精确 10 页、实计 13（±3 内）assemble Soft 不应再记计页 QA。"""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"fast","template":"cmint","page_preset":"custom",'
                '"target_content_pages":10,"presentation_preference":"agent",'
                '"image_option":"multi"}',
                encoding="utf-8",
            )
            # 10 内容 + 封面 + 一页目录 + 尾 = 13（pptxgen_fast）
            outline = _outline(10)
            outline["style_recipe"] = "Soft"
            (root / "outline.json").write_text(
                json.dumps(outline, ensure_ascii=False), encoding="utf-8"
            )
            errors = assemble.validate(
                root, "fast", template="cmint", engine="pptxgen"
            )
            qa = list(assemble.LAST_QA_ISSUES)
            self.assertFalse(any("计页页" in str(e) for e in errors), errors)
            self.assertFalse(any("计页页" in str(q) for q in qa), qa)

    def test_deliverables_exist_blocks_thrash(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.assertFalse(assemble.deliverables_exist(root))
            temp = root / ".temp"
            temp.mkdir()
            pptx = temp / "deck.pptx"
            pptx.write_bytes(b"PK\x03\x04fake")
            (temp / "deliverables.json").write_text(
                json.dumps({"delivery": "pptx", "files": [str(pptx)]}),
                encoding="utf-8",
            )
            self.assertTrue(assemble.deliverables_exist(root))


class ModePinAndEnsureSkipTest(unittest.TestCase):
    def test_assemble_refuses_invented_fast_without_constraints(self) -> None:
        """未 step0 / 缺 mode → 禁止手填 --mode fast（对标 pptx_cmint 插队）。"""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            import io
            from contextlib import redirect_stdout, redirect_stderr

            buf_out, buf_err = io.StringIO(), io.StringIO()
            with redirect_stdout(buf_out), redirect_stderr(buf_err):
                rc = assemble.main(
                    [
                        "--project",
                        str(root),
                        "--mode",
                        "fast",
                        "--delivery",
                        "pptx",
                        "--template",
                        "cmit",
                        "--check-only",
                    ]
                )
            text = buf_out.getvalue() + buf_err.getvalue()
            self.assertEqual(rc, 2)
            self.assertIn("缺 user_constraints.mode", text)
            self.assertIn("禁止手填 --mode", text)

    def test_assemble_refuses_cli_mode_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"cmint","page_preset":"13-15"}',
                encoding="utf-8",
            )
            import io
            from contextlib import redirect_stdout, redirect_stderr

            buf_out, buf_err = io.StringIO(), io.StringIO()
            with redirect_stdout(buf_out), redirect_stderr(buf_err):
                rc = assemble.main(
                    [
                        "--project",
                        str(root),
                        "--mode",
                        "fast",
                        "--delivery",
                        "pptx",
                        "--template",
                        "cmint",
                        "--check-only",
                    ]
                )
            text = buf_out.getvalue() + buf_err.getvalue()
            self.assertEqual(rc, 2)
            self.assertIn("不一致", text)
            self.assertIn("mode=quality", text)


class JobSerialAndContinueActTest(unittest.TestCase):
    def test_sibling_projects_may_run_in_parallel(self) -> None:
        """同一 MobileWork 工作区允许多份 AIPPT 并行（串行门已移除）。

        回归：曾按「任意兄弟工程 + 4 小时时间窗」判在飞，崩溃/放弃的工程会把
        别的任务挡满 4 小时，且 pid 从未校验（写进去的是短命 CLI 的 pid）。
        """
        with tempfile.TemporaryDirectory() as td:
            workspace = Path(td)
            ses_a = workspace / "2026-10-28-09-45-32" / "proj_a"
            ses_b = workspace / "2026-10-28-09-46-17" / "proj_b"
            ses_a.mkdir(parents=True)
            ses_b.mkdir(parents=True)
            (ses_a / "_aippt_active.lock").write_text("stale", encoding="utf-8")
            (ses_a / "_quality_pages_confirmed.txt").write_text("1", encoding="utf-8")
            self.assertFalse(hasattr(ps, "refuse_parallel_aippt_job"))
            self.assertFalse(hasattr(ps, "find_blocking_aippt_job"))

    def test_mark_quality_mentions_continue_and_ban_scripts(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"13-15","image_option":"none"}',
                encoding="utf-8",
            )
            line = ps.mark_quality_pages_confirmed(root, page="1")
            self.assertIn("CONTINUE_NEXT_PAGE", line)
            self.assertIn("scripts/*.py", line)
            self.assertFalse((root / "_aippt_active.lock").is_file(), "不再落串行锁")
            anchor = (root / "_next_step.txt").read_text(encoding="utf-8")
            self.assertIn("禁 Read/rg/Get-Content", anchor)
            self.assertIn("CONTINUE_NEXT_PAGE", anchor)

    def test_check_only_pass_soft_prints_continue(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"custom",'
                '"target_content_pages":2,"image_option":"none"}',
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                json.dumps(_outline(2), ensure_ascii=False), encoding="utf-8"
            )
            (root / "_quality_pages_confirmed.txt").write_text(
                "confirmed=1\n", encoding="utf-8"
            )
            (root / "layout").mkdir()
            (root / "html_output").mkdir()
            import io
            from contextlib import redirect_stdout, redirect_stderr

            soft_qa = [
                "DECK_SCOPE: 计页超档",
                "MISSING_LATER_PAGE: 缺少 page_2.json",
            ]

            def _soft_validate(*_a, **_k):
                assemble.LAST_QA_ISSUES = list(soft_qa)
                return []

            orig = assemble.validate
            assemble.validate = _soft_validate  # type: ignore[method-assign]
            buf_out, buf_err = io.StringIO(), io.StringIO()
            try:
                with redirect_stdout(buf_out), redirect_stderr(buf_err):
                    rc = assemble.main(
                        [
                            "--project",
                            str(root),
                            "--mode",
                            "quality",
                            "--delivery",
                            "pptx",
                            "--template",
                            "simple",
                            "--check-only",
                        ]
                    )
            finally:
                assemble.validate = orig  # type: ignore[method-assign]
            text = buf_out.getvalue() + buf_err.getvalue()
            self.assertEqual(rc, 0)
            self.assertIn("CHECK=PASS_SOFT", text)
            self.assertIn("ACT=CONTINUE_NEXT_PAGE", text)
            self.assertIn("禁 Read/rg", text)
            self.assertNotIn("回改大纲合并内容页后再 save", text)


class FullAssembleNowGateTest(unittest.TestCase):
    def test_check_only_pages_enough_pins_full_assemble(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"custom",'
                '"target_content_pages":2,"image_option":"none"}',
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                json.dumps(_outline(2), ensure_ascii=False), encoding="utf-8"
            )
            (root / "_quality_pages_confirmed.txt").write_text(
                "confirmed=1\n", encoding="utf-8"
            )
            (root / "layout").mkdir()
            html = root / "html_output"
            html.mkdir()
            for i in (1, 2):
                (html / f"c{i:02d}.html").write_text(
                    "<html><body><div id='slot'>x</div></body></html>",
                    encoding="utf-8",
                )
            # 开写期陈旧锚：应被 pin 覆盖
            (root / "_next_step.txt").write_text(
                "阶段=quality-html · 页=1\nNEXT=Write layout/page_1.json\n",
                encoding="utf-8",
            )

            def _soft_validate(*_a, **_k):
                assemble.LAST_QA_ISSUES = ["DECK_SCOPE: 计页超档"]
                return []

            orig = assemble.validate
            assemble.validate = _soft_validate  # type: ignore[method-assign]
            import io
            from contextlib import redirect_stdout, redirect_stderr

            buf_out, buf_err = io.StringIO(), io.StringIO()
            try:
                with redirect_stdout(buf_out), redirect_stderr(buf_err):
                    rc = assemble.main(
                        [
                            "--project",
                            str(root),
                            "--mode",
                            "quality",
                            "--delivery",
                            "pptx",
                            "--template",
                            "simple",
                            "--check-only",
                        ]
                    )
            finally:
                assemble.validate = orig  # type: ignore[method-assign]
            text = buf_out.getvalue() + buf_err.getvalue()
            self.assertEqual(rc, 0)
            self.assertIn("ACT=FULL_ASSEMBLE_NOW", text)
            self.assertIn("assemble_html_deck.py", text)
            self.assertNotIn("ACT=CONTINUE_NEXT_PAGE：无 THIS_PAGE_HARD", text)
            anchor = (root / "_next_step.txt").read_text(encoding="utf-8")
            self.assertIn("assemble_html_deck.py", anchor)
            self.assertIn("FULL_ASSEMBLE_NOW", anchor)
            self.assertNotIn("Write layout/page_1.json", anchor)

    def test_check_only_incomplete_still_continue(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"custom",'
                '"target_content_pages":3,"image_option":"none"}',
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                json.dumps(_outline(3), ensure_ascii=False), encoding="utf-8"
            )
            (root / "_quality_pages_confirmed.txt").write_text(
                "confirmed=1\n", encoding="utf-8"
            )
            (root / "html_output").mkdir()
            (root / "html_output" / "c01.html").write_text(
                "<html></html>", encoding="utf-8"
            )

            def _ok(*_a, **_k):
                assemble.LAST_QA_ISSUES = []
                return []

            orig = assemble.validate
            assemble.validate = _ok  # type: ignore[method-assign]
            import io
            from contextlib import redirect_stdout, redirect_stderr

            buf_out, buf_err = io.StringIO(), io.StringIO()
            try:
                with redirect_stdout(buf_out), redirect_stderr(buf_err):
                    rc = assemble.main(
                        [
                            "--project",
                            str(root),
                            "--mode",
                            "quality",
                            "--delivery",
                            "pptx",
                            "--template",
                            "simple",
                            "--check-only",
                        ]
                    )
            finally:
                assemble.validate = orig  # type: ignore[method-assign]
            text = buf_out.getvalue() + buf_err.getvalue()
            self.assertEqual(rc, 0)
            # 1/3 < 80% 且缺 >1 → 不得强制装（正文可提及 FULL_ASSEMBLE_NOW 作对照说明）
            self.assertIn("ACT=CONTINUE_NEXT_PAGE", text)
            self.assertNotIn("REASON=quality_html_complete_assemble_once", text)
            self.assertNotIn("REASON=quality_html_coverage_assemble_once", text)
            anchor = (root / "_next_step.txt").read_text(encoding="utf-8") if (
                root / "_next_step.txt"
            ).is_file() else ""
            self.assertNotIn("一次 assemble", anchor)

    def test_empty_html_page_is_not_written(self) -> None:
        """0 字节页不算写完：组装会跳过它，收尾门也不能据此判「写齐」。"""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "outline.json").write_text(
                json.dumps(_outline(2), ensure_ascii=False), encoding="utf-8"
            )
            html = root / "html_output"
            html.mkdir()
            (html / "c01.html").write_text(
                "<html><body><div id='slot'>x</div></body></html>", encoding="utf-8"
            )
            (html / "c02.html").write_text("", encoding="utf-8")

            have, expected, stems = ps.quality_html_coverage(root)
            self.assertEqual((have, expected, stems), (1, 2, {"c01"}))
            self.assertFalse(ps.should_force_quality_assemble(have, expected))
            self.assertTrue(ps.content_page_written(html, "c01.html"))
            self.assertFalse(ps.content_page_written(html, "c02.html"))
            self.assertEqual([p.name for p in assemble.written_content_pages(html)], ["c01.html"])

    def test_timebox_does_not_reset_t0(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            first = ps.ensure_timebox(root, now=1_700_000_000.0)
            second = ps.ensure_timebox(root, now=1_700_000_000.0 + 3600)
            self.assertEqual(first["T0"], second["T0"])
            self.assertEqual(ps.timebox_phase(root, now=1_700_000_000.0 + 100), "ok")
            self.assertEqual(
                ps.timebox_phase(root, now=1_700_000_000.0 + 31 * 60), "past_build"
            )
            self.assertEqual(
                ps.timebox_phase(root, now=1_700_000_000.0 + 41 * 60), "past_review"
            )
            self.assertEqual(
                ps.timebox_phase(root, now=1_700_000_000.0 + 51 * 60), "past_rescue"
            )

    def test_past_review_allows_rescue_assemble_even_with_few_pages(self) -> None:
        """2026-10-29 回归：过收敛点后允许带缺页打包一次，不许继续补页到 T0+6h。"""
        import pipeline_run as pr

        self.assertTrue(pr._should_force_quality_assemble(1, 13, rescue=True))
        self.assertTrue(pr._should_force_quality_assemble(9, 13, rescue=True))
        # 未到救援窗口时不因"写了一半"提前打包
        self.assertFalse(pr._should_force_quality_assemble(9, 13, rescue=False))
        # 一页都没写出来时不装（装了也只有空壳），继续写首屏
        self.assertFalse(pr._should_force_quality_assemble(0, 13, rescue=True))
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ps.ensure_timebox(root, now=1_700_000_000.0)
            self.assertFalse(ps.timebox_rescue_active(root, now=1_700_000_000.0 + 31 * 60))
            self.assertTrue(ps.timebox_rescue_active(root, now=1_700_000_000.0 + 41 * 60))
            self.assertTrue(ps.timebox_rescue_active(root, now=1_700_000_000.0 + 51 * 60))


class CheckOnlyClassifyTest(unittest.TestCase):
    def test_wrong_layout_name_is_hard(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"custom",'
                '"target_content_pages":3,"image_option":"none"}',
                encoding="utf-8",
            )
            outline = _outline(1)
            (root / "outline.json").write_text(
                json.dumps(outline, ensure_ascii=False), encoding="utf-8"
            )
            (root / "layout").mkdir()
            (root / "html_output").mkdir()
            # 误名 + 已有 HTML
            (root / "layout" / "page_c01.json").write_text(
                json.dumps(
                    {
                        "logic": "并列",
                        "layout_mode": "三列卡片",
                        "design_note": "左卡 y=160 高=400；中卡；右卡；底带 insight",
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (root / "html_output" / "c01.html").write_text(
                "<html><body><div id='slot'>x</div></body></html>",
                encoding="utf-8",
            )
            errors = assemble.validate(root, "quality", template="simple")
            self.assertTrue(
                any("LAYOUT_NAME" in e and "page_1.json" in e for e in errors),
                errors,
            )

    def test_missing_later_page_is_qa_not_error(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "user_constraints.json").write_text(
                '{"mode":"quality","template":"simple","page_preset":"custom",'
                '"target_content_pages":6,"image_option":"none"}',
                encoding="utf-8",
            )
            outline = _outline(2)
            (root / "outline.json").write_text(
                json.dumps(outline, ensure_ascii=False), encoding="utf-8"
            )
            (root / "layout").mkdir()
            (root / "html_output").mkdir()
            brief = {
                "logic": "并列",
                "layout_mode": "三列卡片",
                "design_note": "左卡 y=160 高=400；中卡；右卡；底带 insight；主色条",
            }
            (root / "layout" / "page_1.json").write_text(
                json.dumps(brief, ensure_ascii=False), encoding="utf-8"
            )
            # 故意不写 page_2 / c02 — 应进 QA，不进 errors（缺后续页）
            errors = assemble.validate(root, "quality", template="simple")
            self.assertFalse(
                any("MISSING_LATER_PAGE" in e for e in errors),
                errors,
            )
            qa = list(assemble.LAST_QA_ISSUES)
            self.assertTrue(
                any("MISSING_LATER_PAGE" in q and "page_2" in q for q in qa),
                qa,
            )


if __name__ == "__main__":
    unittest.main()
