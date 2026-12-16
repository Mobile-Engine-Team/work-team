#!/usr/bin/env python3
"""Print the installed skill root — kills USERPROFILE + electron-dev path stacking.

Dev Electron remaps USERPROFILE/HOME to ``.../openwork-dev-data/home``. Agents that
then join ``$USERPROFILE\\.mobilework\\electron-dev\\openwork-dev-data\\home\\...``
double the prefix and miss ``scripts/pipeline_boot.py``.

This file lives under ``<skill>/scripts/``, so the root is always parent of this
directory — never derived by re-appending ``electron-dev\\...`` onto USERPROFILE.

  python scripts/skill_root.py
  → SKILL_ROOT=<abs>
     NEXT=python "<abs>/scripts/pipeline_boot.py" --src <SRC> --project <abs pptx_*> --template <id>
"""

from __future__ import annotations

import sys
from pathlib import Path


def skill_root() -> Path:
    return Path(__file__).resolve().parent.parent


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    root = skill_root()
    boot = root / "scripts" / "pipeline_boot.py"
    print(f"SKILL_ROOT={root}")
    if not boot.is_file():
        print(f"ERROR: missing {boot}", file=sys.stderr)
        return 1
    print(
        f'NEXT=python "{boot}" --src <SRC> --project <abs pptx_cmint> --template <template>'
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
