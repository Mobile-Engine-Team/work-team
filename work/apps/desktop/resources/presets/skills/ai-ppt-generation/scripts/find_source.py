#!/usr/bin/env python3
"""Locate the user attachment — weak-model path-hunting killer (0921).

  python scripts/find_source.py

One command mechanically checks the inbox spots the platform uses and
prints SOURCE=<abs path>; the model copies it into pipeline_boot --src.
Replaces the Resolve-Path / Test-Path / Get-ChildItem probing loops weak
models burn 3-5 minutes on (0921 live case: 4 min of $src flailing while
the file sat in <workspace>/.mobilework/inbox/<ses>/).

Priority: cwd inbox → ancestors' inbox → (last resort) sibling
workspaces' inbox, newest-first, capped at 5. Bounded scan only — never
walks the disk recursively outside .mobilework/inbox.
"""

from __future__ import annotations

import sys
from pathlib import Path

from skill_root import skill_root

_EXTS = {
    ".docx", ".doc", ".pdf", ".pptx", ".xlsx", ".xls",
    ".html", ".htm", ".png", ".jpg", ".jpeg", ".txt", ".md",
}


def _emit_source(src: Path) -> None:
    root = skill_root()
    boot = root / "scripts" / "pipeline_boot.py"
    print(f"SKILL_ROOT={root}")
    print(f"SOURCE={src}")
    print(f'NEXT=python "{boot}" --src "{src}" --project <abs pptx_cmint> --template <template>')


def _inbox_files(base: Path) -> list[Path]:
    inbox = base / ".mobilework" / "inbox"
    if not inbox.is_dir():
        return []
    try:
        return [
            p for p in inbox.rglob("*")
            if p.is_file() and p.suffix.lower() in _EXTS
        ]
    except OSError:
        return []


def _siblings_inbox_files(base: Path) -> list[Path]:
    out: list[Path] = []
    try:
        dirs = [d for d in base.iterdir() if d.is_dir()]
    except OSError:
        return out
    for d in dirs:
        out += _inbox_files(d)
    return out


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001 — old python: rely on PYTHONIOENCODING
        pass
    cwd = Path.cwd().resolve()

    # 1) own inbox (the normal case)
    hits = _inbox_files(cwd)
    if hits:
        hits.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        _emit_source(hits[0])
        return 0

    # 2) ancestors' inbox (engine bash cwd may differ from session dir)
    #    + default workspace root (cwd outside the tree)
    import os
    home = Path(os.getenv("USERPROFILE") or os.getenv("HOME") or str(Path.home()))
    workspace_root = Path(os.getenv("MOBILEWORK_WORKSPACE_STORAGE_ROOT") or home / "cmcc" / "MobileWork")
    bases = [*list(cwd.parents)[:3], workspace_root]
    seen_anc: set[Path] = set()
    for anc in bases:
        if anc in seen_anc or not anc.is_dir():
            continue
        seen_anc.add(anc)
        hits = _inbox_files(anc)
        if hits:
            hits.sort(key=lambda p: p.stat().st_mtime, reverse=True)
            _emit_source(hits[0])
            return 0

    # 3) last resort: sibling workspaces, newest 5 only
    cand: list[Path] = []
    for anc in [cwd, *list(cwd.parents)[:2], workspace_root]:
        if anc.is_dir():
            cand += _siblings_inbox_files(anc)
    cand = sorted(set(cand), key=lambda p: p.stat().st_mtime, reverse=True)
    if not cand:
        print(
            "SOURCE=（未找到附件）— 请用户重发附件或给出绝对路径；"
            "禁止 Test-Path / Resolve-Path / Get-ChildItem 连环试探"
        )
        return 1
    for p in cand[:5]:
        print(f"CANDIDATE {p}")
    print(f"SOURCE={cand[0]}（多候选按 mtime 新→旧；若与任务主题不符，从上面 CANDIDATE 换一个）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
