"""find_source.py 的默认工作区兜底：优先用宿主注入的存储根，缺省落在 ~/cmcc/MobileWork。"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("find_source.py")


class TestFindSource(unittest.TestCase):
    def _run(self, cwd: Path, env_overrides: dict[str, str]) -> str:
        env = {k: v for k, v in os.environ.items() if k != "MOBILEWORK_WORKSPACE_STORAGE_ROOT"}
        env.update(env_overrides)
        result = subprocess.run(
            [sys.executable, str(SCRIPT)], cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    @staticmethod
    def _attachment(workspace: Path) -> Path:
        attachment = workspace / ".mobilework" / "inbox" / "session-1" / "brief.pdf"
        attachment.parent.mkdir(parents=True)
        attachment.write_bytes(b"pdf")
        return attachment

    def test_injected_storage_root_wins(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            cwd = root / "a" / "b" / "c" / "d" / "e"
            cwd.mkdir(parents=True)
            attachment = self._attachment(root / "storage")
            home = root / "home"
            home.mkdir()
            output = self._run(cwd, {"HOME": str(home), "USERPROFILE": str(home), "MOBILEWORK_WORKSPACE_STORAGE_ROOT": str(root / "storage")})
            self.assertIn(attachment.name, output)

    def test_default_workspace_is_under_cmcc(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            cwd = root / "a" / "b" / "c" / "d" / "e"
            cwd.mkdir(parents=True)
            home = root / "home"
            attachment = self._attachment(home / "cmcc" / "MobileWork")
            output = self._run(cwd, {"HOME": str(home), "USERPROFILE": str(home)})
            self.assertIn(attachment.name, output)


if __name__ == "__main__":
    unittest.main()
