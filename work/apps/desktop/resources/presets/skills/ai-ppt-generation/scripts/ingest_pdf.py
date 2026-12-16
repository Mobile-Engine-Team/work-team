#!/usr/bin/env python3
"""Backward-compatible PDF ingest → delegates to ingest_source.py """
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from ingest_source import ingest_pdf  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="Ingest PDF (wrapper)")
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--pdf", type=Path, required=True)
    ap.add_argument("--min-side", type=int, default=120)
    args = ap.parse_args()
    project = args.project.resolve()
    project.mkdir(parents=True, exist_ok=True)
    (project / "images").mkdir(exist_ok=True)
    ingest_pdf(project, args.pdf.resolve(), min_side=args.min_side)
    print(f"OK: ingested PDF → {project}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
