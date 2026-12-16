"""在明确的 MOBILEWORK_SKILLS_DIR 内安装技能，并保留可恢复旧版本。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafetyError, TREE_LIMIT, atomic_write, checked_tree, directory_identity, read_bytes, remove_empty_directory, rename_directory, resource_lock, safe_mkdir, safe_path, safe_root, validate_skill, walk_files
    try:
        from .safety import SafetyError, TREE_LIMIT, atomic_write, checked_tree, directory_identity, rename_directory, remove_empty_directory, resource_lock, read_bytes, safe_mkdir, safe_path, safe_root, walk_files
        from .quick_validate import validate_skill
    except ImportError:
        from safety import SafetyError, TREE_LIMIT, atomic_write, checked_tree, directory_identity, rename_directory, remove_empty_directory, resource_lock, read_bytes, safe_mkdir, safe_path, safe_root, walk_files
        from quick_validate import validate_skill


if __name__ != "__main__":
    _load_runtime()

import argparse
import hashlib
import json
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path


def _hashes(contents: dict[str, bytes]) -> dict[str, str]:
    return {relative: hashlib.sha256(data).hexdigest() for relative, data in contents.items()}


def _directory_identity(root: Path) -> tuple[int, int]:
    return directory_identity(root)


def _rename_directory(root: Path, source: str, destination: str, expected_source: tuple[int, int]) -> None:
    rename_directory(root, source, destination, expected_source)


def _previous_snapshot(root: Path) -> dict[str, str]:
    # A pre-existing skill can legitimately use an older layout or include its
    # own license files. Preserve the entire directory on update, but reject
    # unsafe files before reading it; do not apply the new source allowlist.
    snapshot = {}
    total = 0
    for relative in walk_files(root, include_ignored=True):
        data = read_bytes(root, relative)
        total += len(data)
        if total > TREE_LIMIT:
            raise SafetyError("blocked: previous-tree-size-limit")
        snapshot[relative] = hashlib.sha256(data).hexdigest()
    return snapshot


def install_skill(source: str | Path, *, update: bool = False) -> dict:
    configured = os.environ.get("MOBILEWORK_SKILLS_DIR")
    if not configured:
        raise SafetyError("blocked: MOBILEWORK_SKILLS_DIR-required")
    root = safe_root(configured)
    source = safe_root(source)
    if source == root or root in source.parents:
        raise SafetyError("blocked: source-must-be-outside-install-root")
    snapshot = checked_tree(source)
    valid, message = validate_skill(source)
    if not valid:
        raise SafetyError(message)
    if snapshot != checked_tree(source):
        raise SafetyError("blocked: concurrent-source-change")
    destination = safe_path(root, source.name)
    # Metadata updates and initialization use the same stable sibling lock.
    # It exists for the full lifetime, including stage preparation failures.
    with resource_lock(destination):
        legacy = safe_path(root, ".mw-install-lock-" + source.name)
        if legacy.exists():
            raise SafetyError("blocked: legacy-install-lock-present")
        return _install_locked(root, source, snapshot, update=update)


def _install_locked(root: Path, source: Path, snapshot: dict[str, bytes], *, update: bool) -> dict:
    destination = safe_path(root, source.name)
    exists = destination.exists()
    if exists and not update:
        raise SafetyError("blocked: existing-skill-requires-update")
    previous_identity = _directory_identity(destination) if exists else None
    previous = _previous_snapshot(destination) if exists else None
    token = secrets.token_hex(8)
    stage_name = ".mw-stage-" + token
    backup_relative = None
    replaced = False
    try:
        staged_parent = safe_mkdir(root, stage_name, exist_ok=False)
        staged = safe_mkdir(staged_parent, source.name, exist_ok=False)
        staged_identity = _directory_identity(staged)
        for relative, data in snapshot.items():
            atomic_write(staged, relative, data, expected=None)
        if checked_tree(staged) != snapshot:
            raise SafetyError("blocked: stage-readback-mismatch")
        valid, message = validate_skill(staged)
        if not valid:
            raise SafetyError(message)
        if exists:
            if _previous_snapshot(destination) != previous:
                raise SafetyError("blocked: concurrent-destination-change")
            backup_parent = safe_mkdir(root, ".mobilework-backups")
            version = source.name + "-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + token
            safe_mkdir(backup_parent, version, exist_ok=False)
            backup_relative = f".mobilework-backups/{version}/{source.name}"
            _rename_directory(root, source.name, backup_relative, previous_identity)
        else:
            # Abort if another writer created the target while staging.
            if safe_path(root, source.name).exists():
                raise SafetyError("blocked: concurrent-destination-change")
        try:
            _rename_directory(root, f"{stage_name}/{source.name}", source.name, staged_identity)
            replaced = True
        except (OSError, SafetyError):
            if backup_relative:
                try:
                    _rename_directory(root, backup_relative, source.name, previous_identity)
                except (OSError, SafetyError):
                    raise SafetyError("blocked: install-rollback-failed; backup-retained") from None
            raise SafetyError("blocked: install-rename-failed") from None
        recovery = ("backup-retained; target-installed-unverified; backup=" + backup_relative
                    if backup_relative else "no-previous-version; target-installed-unverified")
        try:
            installed = checked_tree(destination)
        except (OSError, SafetyError):
            raise SafetyError("blocked: install-readback-failed; " + recovery) from None
        if installed != snapshot:
            raise SafetyError("blocked: install-readback-mismatch; " + recovery)
        return {"status": "pass", "skill": source.name, "destination": str(destination), "backup": str(root / backup_relative) if backup_relative else None, "files": _hashes(snapshot)}
    finally:
        # Never recursively delete a failed stage: it remains available for
        # diagnosis, and this avoids following concurrently introduced links.
        if replaced:
            try:
                remove_empty_directory(root, stage_name)
            except (OSError, SafetyError):
                pass


def main() -> int:
    parser = SafeParser(description="安装 MobileWork 技能")
    parser.add_argument("skill_dir", type=Path)
    parser.add_argument("--update", action="store_true", help="明确替换现有同名技能，并保留备份")
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        result = install_skill(args.skill_dir, update=args.update)
    except SafetyError as exc:
        print(str(exc))
        return 1
    except OSError:
        print("blocked: install-filesystem-error")
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
