#!/usr/bin/env python3
"""skill_root path stacking guard."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
_ROOT = _SCRIPTS.parent


def test_skill_root_matches_package() -> None:
    from skill_root import skill_root

    assert skill_root() == _ROOT
    assert (skill_root() / "scripts" / "pipeline_boot.py").is_file()


def test_skill_root_cli_prints_abs() -> None:
    out = subprocess.check_output(
        [sys.executable, str(_SCRIPTS / "skill_root.py")],
        text=True,
        encoding="utf-8",
    )
    assert f"SKILL_ROOT={_ROOT}" in out.replace("\\", "/") or f"SKILL_ROOT={_ROOT}" in out
    assert "pipeline_boot.py" in out
    assert "electron-dev\\openwork-dev-data\\home\\.mobilework\\electron-dev" not in out


def test_remapped_userprofile_safe_join() -> None:
    """Document the only allowed USERPROFILE join (no electron-dev restack)."""
    fake_home = Path(
        r"C:\Users\ROG\.mobilework\electron-dev\openwork-dev-data\home"
    )
    safe = fake_home / ".mobilework" / "skills" / "ai-ppt-generation"
    bad = (
        fake_home
        / ".mobilework"
        / "electron-dev"
        / "openwork-dev-data"
        / "home"
        / ".mobilework"
        / "skills"
        / "ai-ppt-generation"
    )
    assert "electron-dev" not in safe.relative_to(fake_home).parts
    assert bad.as_posix().count("openwork-dev-data/home") == 2


if __name__ == "__main__":
    test_skill_root_matches_package()
    test_skill_root_cli_prints_abs()
    test_remapped_userprofile_safe_join()
    print("ok")
