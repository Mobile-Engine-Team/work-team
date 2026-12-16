"""P0-3/P0-4：时间盒写入窗 + 缺页交付标注。

回归目标（2026-10-30 trae_vs_openclaw 事故）：
1. 过了 T_review 仍能写新页 —— 时间盒只有 stderr 文案，没有可复用判据。
2. 13 页计划只写了 1 页也照常登记 `deliverables.json` 成稿，用户看不出是半本。
"""
from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

import assemble_html_deck as assemble  # noqa: E402
import patch_page  # noqa: E402
import pipeline_state as ps  # noqa: E402


def _write_timebox(root: Path, *, t0: float) -> None:
    box = {
        "T0": t0,
        "T_build": t0 + 1800,
        "T_review": t0 + 2400,
        "T_rescue": t0 + 3000,
    }
    lines = ["# timebox"]
    for key, value in box.items():
        lines.append(f"{key.upper()}_EPOCH={value:.3f}")
    (root / ".temp").mkdir(parents=True, exist_ok=True)
    (root / ".temp" / "timebox.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _write_outline(root: Path, n_content: int) -> None:
    pages = [
        {"title": f"内容{index}", "points": ["a", "b"]}
        for index in range(1, n_content + 1)
    ]
    (root / "outline.json").write_text(
        json.dumps({"title": "测试", "pages": pages, "chapters": []}, ensure_ascii=False),
        encoding="utf-8",
    )


def _write_pages(root: Path, count: int) -> None:
    html_dir = root / "html_output"
    html_dir.mkdir(exist_ok=True)
    for index in range(1, count + 1):
        (html_dir / f"c{index:02d}.html").write_text("<!doctype html><html></html>", encoding="utf-8")


class TimeboxWriteWindowTest(unittest.TestCase):
    def test_check_only_prints_forbidden_past_review(self) -> None:
        import contextlib
        import io

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_timebox(root, t0=time.time() - 3100)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                assemble.print_timebox_status(root)
            self.assertIn("TIMEBOX=past_rescue", out.getvalue())
            self.assertIn("WRITE_NEW_PAGE=FORBIDDEN", out.getvalue())
            self.assertIn("ACT=TIMEBOX_EXCEEDED", err.getvalue())

    def test_check_only_stays_quiet_in_window(self) -> None:
        import contextlib
        import io

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_timebox(root, t0=time.time() - 600)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                assemble.print_timebox_status(root)
            self.assertIn("TIMEBOX=ok", out.getvalue())
            self.assertNotIn("WRITE_NEW_PAGE", out.getvalue())
            self.assertEqual(err.getvalue(), "")

    def test_write_allowed_before_review_only(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            now = time.time()
            _write_timebox(root, t0=now - 600)  # 10 分钟：ok
            self.assertEqual(ps.timebox_phase(root), "ok")
            self.assertTrue(ps.timebox_write_allowed(root))
            self.assertFalse(ps.timebox_rescue_active(root))

            _write_timebox(root, t0=now - 1900)  # past_build：还该继续写
            self.assertEqual(ps.timebox_phase(root), "past_build")
            self.assertTrue(ps.timebox_write_allowed(root))
            self.assertFalse(ps.timebox_rescue_active(root))

            _write_timebox(root, t0=now - 2500)  # past_review：停写
            self.assertEqual(ps.timebox_phase(root), "past_review")
            self.assertFalse(ps.timebox_write_allowed(root))
            self.assertTrue(ps.timebox_rescue_active(root))

            _write_timebox(root, t0=now - 3100)  # past_rescue：停写 + 打包
            self.assertEqual(ps.timebox_phase(root), "past_rescue")
            self.assertFalse(ps.timebox_write_allowed(root))
            self.assertTrue(ps.timebox_rescue_active(root))


class PartialDeliveryTest(unittest.TestCase):
    def test_missing_pages_listed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_outline(root, 3)
            _write_pages(root, 2)
            note, partial = assemble.partial_delivery_note(root)
            self.assertIn("2/3", note)
            self.assertIn("c03", note)
            self.assertIs(partial.get("partial"), True)
            self.assertEqual(partial.get("pages_expected"), 3)
            self.assertEqual(partial.get("missing_pages"), ["c03"])

    def test_complete_outline_is_not_partial(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_outline(root, 2)
            _write_pages(root, 2)
            note, partial = assemble.partial_delivery_note(root)
            self.assertEqual(note, "")
            self.assertEqual(partial, {})

    def test_write_deliverables_records_partial_and_warns_next_step(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_outline(root, 3)
            _write_pages(root, 1)
            note, partial = assemble.partial_delivery_note(root)
            target = root / "deck.pptx"
            target.write_bytes(b"x")
            assemble.write_deliverables(root, "pptx", target, note=note, partial=partial)
            payload = json.loads((root / ".temp" / "deliverables.json").read_text(encoding="utf-8"))
            self.assertIs(payload.get("partial"), True)
            self.assertEqual(payload.get("missing_pages"), ["c02", "c03"])
            self.assertIn("1/3", str(payload.get("note")))
            next_step = (root / "_next_step.txt").read_text(encoding="utf-8")
            self.assertIn("分阶段草稿", next_step)
            self.assertIn("c02", next_step)

    def test_mark_partial_pptx_renames_without_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            final = root / "任务1029.pptx"
            final.write_bytes(b"x")
            renamed = assemble.mark_partial_pptx(final)
            self.assertEqual(renamed.name, "任务1029_draft.pptx")
            self.assertTrue(renamed.is_file())
            self.assertFalse(final.is_file())
            # 再跑一次同一份（再次覆盖生成）→ 不覆盖已有 _draft
            final.write_bytes(b"y")
            again = assemble.mark_partial_pptx(final)
            self.assertEqual(again.name, "任务1029_draft_v2.pptx")


class PatchPageSignatureTest(unittest.TestCase):
    def test_resolve_project_page_form(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_pages(root, 1)
            args = patch_page.argparse.Namespace(
                page="", page_name="c01", project=str(root)
            )
            self.assertEqual(patch_page._resolve_page(args), root / "html_output" / "c01.html")
            args_html = patch_page.argparse.Namespace(
                page="", page_name="c01.html", project=str(root)
            )
            self.assertEqual(
                patch_page._resolve_page(args_html), root / "html_output" / "c01.html"
            )

    def test_resolve_positional_form(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_pages(root, 1)
            args = patch_page.argparse.Namespace(
                page=str(root / "html_output" / "c01.html"), page_name="", project=""
            )
            self.assertEqual(
                patch_page._resolve_page(args), root / "html_output" / "c01.html"
            )

    def test_missing_page_exits_non_zero(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_pages(root, 1)
            self.assertEqual(
                patch_page.main(
                    ["--project", str(root), "--page", "c09", "--no-autofix"]
                ),
                2,
            )


if __name__ == "__main__":
    unittest.main()
