#!/usr/bin/env python3
"""无 part 机制：--auto-parts / --lint-parts / --append-pages 须拒绝。"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
_SAVE = _SCRIPTS / "save_outline.py"


class NoPartMechanismTests(unittest.TestCase):
    def _run(self, *extra: str) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as td:
            cmd = [
                sys.executable,
                str(_SAVE),
                "--project",
                td,
                *extra,
            ]
            return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")

    def test_refuse_auto_parts(self) -> None:
        r = self._run("--auto-parts")
        self.assertEqual(r.returncode, 2)
        self.assertIn("已废止", r.stderr)
        self.assertIn("--from", r.stderr)
        self.assertIn("--replace-ok", r.stderr)
        self.assertNotRegex(r.stderr, r"NEXT=.+--auto-parts\b")

    def test_refuse_lint_parts(self) -> None:
        r = self._run("--lint-parts")
        self.assertEqual(r.returncode, 2)
        self.assertIn("已废止", r.stderr)
        self.assertIn("--replace-ok", r.stderr)

    def test_refuse_append_pages(self) -> None:
        r = self._run("--append-pages", "--from", str(_SAVE))  # --from required by mutex; still refuse append
        self.assertEqual(r.returncode, 2)
        self.assertIn("已废止", r.stderr)
        self.assertIn("--replace-ok", r.stderr)


if __name__ == "__main__":
    unittest.main()
