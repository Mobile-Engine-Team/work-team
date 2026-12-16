"""parse_all --images-only 不覆盖 read_document 已写入的正文。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class TestParseImagesOnly(unittest.TestCase):
    def test_images_only_keeps_engine_text(self) -> None:
        script = Path(__file__).with_name("parse_all.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "proj"
            project.mkdir()
            (project / "source.txt").write_text("FROM_ENGINE", encoding="utf-8")
            (project / "input.txt").write_text("FROM_ENGINE", encoding="utf-8")
            src = root / "note.txt"
            src.write_text("技能解析出的正文，不应覆盖引擎结果。", encoding="utf-8")
            env = os.environ.copy()
            env["PYTHONIOENCODING"] = "utf-8"
            env["PYTHONUTF8"] = "1"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--images-only",
                    "--input",
                    str(src),
                    "--output",
                    str(project),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(
                (project / "source.txt").read_text(encoding="utf-8"),
                "FROM_ENGINE",
            )
            self.assertEqual(
                (project / "input.txt").read_text(encoding="utf-8"),
                "FROM_ENGINE",
            )
            payload = json.loads(proc.stdout)
            self.assertTrue(payload["images_only"])
            self.assertGreater(payload["text_length"], 0)


if __name__ == "__main__":
    unittest.main()
