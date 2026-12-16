#!/usr/bin/env python3
"""Publish complete, statically validated source packages to My Experts.

This is a local source-package transaction, not a workspace/runtime projection.
The shared v2 lock coordinates MobileWork writers. Directory identities and
repeated snapshots detect ordinary drift; they are not a Windows dirfd security
boundary against a hostile process concurrently replacing path ancestors.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Mapping

import cli_contract
import create_expert
import execution_context
import package_snapshot
import posix_noreplace
import safe_input


OPERATION = "install-my-expert"
# 独立 Python Skill 的退役名单与宿主 retired-experts.mjs 同步；Skill 不依赖 Electron 模块。
HIDDEN_LEGACY_SLUGS = frozenset(
    {"cmjt-record-replay", "sop-recorder-skill-generator", "windows-sop-recorder-skill-generator"}
)
REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


def _failure(code: str, message: str, **kwargs: Any) -> cli_contract.CliContractError:
    return cli_contract.CliContractError(message, code=code, phase="personal-install", **kwargs)


def _absolute(path: Path) -> Path:
    return Path(os.path.abspath(os.fspath(path.expanduser())))


def _directory_identity(path: Path) -> tuple[int, int, int, int]:
    info = path.lstat()
    attributes = int(getattr(info, "st_file_attributes", 0))
    if not stat.S_ISDIR(info.st_mode) or attributes & REPARSE or stat.S_ISLNK(info.st_mode):
        raise _failure("PERSONAL_UNSAFE_DIRECTORY", "directory must not be a link, reparse point, or special entry")
    return info.st_dev, info.st_ino, info.st_mode, attributes & REPARSE


def _guard_path(path: Path, *, leaf_file: bool = False) -> Path:
    """Reject already-present unsafe ancestors without resolving them first."""
    absolute = _absolute(path)
    parts = list(reversed(absolute.parents)) + ([] if leaf_file else [absolute])
    for component in parts:
        try:
            _directory_identity(component)
        except FileNotFoundError:
            continue
    return absolute


def _assert_identity(path: Path, expected: tuple[int, int, int, int]) -> None:
    _guard_path(path)
    if _directory_identity(path) != expected:
        raise _failure("PERSONAL_DIRECTORY_DRIFT", "directory identity changed during the transaction")


def snapshot_package(path: Path, *, publish_input: bool = True) -> safe_input.InputSnapshot:
    """Reuse the bounded, immutable reader while dropping distribution caches."""
    _guard_path(path)
    defaults = safe_input.default_exclusions()
    snapshot = safe_input.inspect(
        path,
        exclusions=safe_input.InputExclusions(
            root_directory_names=defaults.root_directory_names | {".git"},
            directory_names=defaults.directory_names | ({"__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"} if publish_input else {"__pycache__"}),
            file_names=defaults.file_names | {".DS_Store"},
            file_suffixes=defaults.file_suffixes | ({".pyc", ".pyo"} if publish_input else {".pyc"}),
        ),
    )
    if snapshot.kind != "directory":
        raise _failure("PERSONAL_PACKAGE_NOT_DIRECTORY", "package input must be a directory")
    return snapshot


def file_hashes(snapshot: safe_input.InputSnapshot) -> dict[str, str]:
    return {item.relative_path: item.sha256 for item in snapshot.files}


def package_revision(snapshot: safe_input.InputSnapshot) -> str:
    """Match MobileWork's UTF-8 byte-sorted path/length/content revision."""
    digest = hashlib.sha256()
    for item in sorted(snapshot.files, key=lambda entry: entry.relative_path.encode("utf-8")):
        digest.update(item.relative_path.encode("utf-8"))
        digest.update(b"\0")
        digest.update(str(item.size).encode("ascii"))
        digest.update(b"\0")
        digest.update(item.content)
        digest.update(b"\0")
    return digest.hexdigest()


def _manifest_identity(snapshot: safe_input.InputSnapshot) -> tuple[str, str, str]:
    try:
        manifest = package_snapshot.load_json(snapshot, "expert.json")
        slug = manifest.get("slug")
        if not isinstance(slug, str) or not create_expert.NAME_RE.fullmatch(slug):
            raise ValueError("expert.json slug must be lowercase kebab-case")
        kind, primary_id = create_expert.package_identity(manifest)
        if not create_expert.NAME_RE.fullmatch(primary_id):
            raise ValueError("primary Agent ID must be lowercase kebab-case")
        return slug, kind, primary_id
    except (ValueError, SystemExit) as error:
        raise _failure("PERSONAL_MANIFEST_INVALID", str(error)) from error


def _rename_absent(source: Path, destination: Path) -> None:
    """Use the existing no-replace primitive; never replace a concurrent target."""
    _guard_path(source.parent)
    _guard_path(destination.parent)
    if os.name == "nt":
        os.rename(source, destination)  # Windows rename fails when destination exists.
        return
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    source_fd = os.open(source.parent, flags)
    try:
        target_fd = os.open(destination.parent, flags)
        try:
            posix_noreplace.rename(source_fd, source.name, target_fd, destination.name)
        finally:
            os.close(target_fd)
    finally:
        os.close(source_fd)


def _readback(path: Path, expected: safe_input.InputSnapshot) -> safe_input.InputSnapshot:
    actual = snapshot_package(path, publish_input=False)
    if file_hashes(actual) != file_hashes(expected) or actual.directories != expected.directories:
        raise _failure("PERSONAL_READBACK_MISMATCH", "published package files or hashes differ from the validated snapshot")
    return actual


def _git_identity(package_dir: Path) -> tuple[int, int, int, int] | None:
    git_dir = package_dir / ".git"
    if not os.path.lexists(git_dir):
        return None
    try:
        return _directory_identity(git_dir)
    except cli_contract.CliContractError as error:
        raise _failure("PERSONAL_GIT_LAYOUT_UNSUPPORTED", "existing .git must be a real directory; linked/worktree Git metadata requires a separate reviewed update") from error


def _check_reader_arguments(
    reader_module: Path | None,
    node: Path | None,
    *,
    source: Path,
    personal_root: Path,
) -> tuple[Path, bytes, Path] | None:
    if (reader_module is None) != (node is None):
        raise cli_contract.CliArgumentError("--reader-module and --node must be supplied together")
    if reader_module is None or node is None:
        return None
    if not reader_module.is_absolute() or not node.is_absolute():
        raise cli_contract.CliArgumentError("trusted reader and Node executable paths must be absolute")
    reader = _guard_path(reader_module, leaf_file=True)
    executable = node.resolve(strict=True)
    for candidate in (reader.resolve(strict=True), executable):
        if any(execution_context.is_within(candidate, root.resolve()) for root in (source, personal_root)):
            raise cli_contract.CliArgumentError("trusted reader and Node executable must be outside the input package and personal experts root")
    if reader.name != "my-experts.mjs" or not executable.is_file():
        raise cli_contract.CliArgumentError("provide the trusted product my-experts.mjs and an explicit Node executable")
    captured = safe_input.inspect(reader)
    code = captured.read_bytes()
    text = code.decode("utf-8")
    # This supports the current standalone host reader. Trust must come from the
    # caller's installed product/source verification, not from this shape check.
    imports = re.findall(r"\bfrom\s*[\"']([^\"']+)[\"']", text)
    if (
        not imports
        or any(not value.startswith("node:") for value in imports)
        or re.search(r"\bimport\s*\(|\bimport\.meta|\bimport\s*[\"']", text)
        or "export async function readMyExpertsManifest(" not in text
        or "export async function inspectMyExpertPackage(" not in text
    ):
        raise cli_contract.CliArgumentError("reader must be the explicitly trusted, standalone MobileWork host reader using only node: imports")
    return reader, code, executable


def verify_discovery(
    personal_root: Path,
    slug: str,
    kind: str,
    revision: str,
    reader: tuple[Path, bytes, Path] | None,
) -> dict[str, Any]:
    """Execute only the explicitly supplied host reader, never package code."""
    if reader is None:
        return {"status": "not-tested", "reason": "trusted-product-reader-not-supplied"}
    module, code, node = reader
    expected_dir = personal_root / slug
    request = {"root": str(personal_root), "slug": slug, "kind": kind, "revision": revision, "packageDir": str(expected_dir)}
    program = (
        "import path from 'node:path';\nconst expected = " + json.dumps(request) + ";\n"
        + "const moduleUrl = " + json.dumps("data:text/javascript;base64," + base64.b64encode(code).decode("ascii")) + ";\n"
        + """
process.env.MOBILEWORK_MY_EXPERTS_DIR = expected.root;
try {
  const api = await import(moduleUrl);
  const manifest = await api.readMyExpertsManifest();
  const experts = manifest.experts.filter(item => item.id === expected.slug);
  const teams = manifest.teams.filter(item => item.slug === expected.slug);
  const matches = expected.kind === 'expert' ? experts : teams;
  const item = matches[0];
  const inspection = await api.inspectMyExpertPackage(expected.slug);
  const samePath = value => typeof value === 'string' && path.resolve(value) === path.resolve(expected.packageDir);
  const passed = matches.length === 1 && experts.length + teams.length === 1 &&
    item.source === 'my-experts' && samePath(item.packageDir) && item.packageRevision === expected.revision &&
    inspection.ok === true && inspection.slug === expected.slug && inspection.kind === expected.kind &&
    samePath(inspection.packageDir) && inspection.revision === expected.revision;
  console.log(JSON.stringify({status: passed ? 'passed' : 'failed', reason: passed ? 'product-list-and-inspect-match' : 'product-list-or-inspect-mismatch',
    slug: expected.slug, kind: expected.kind, matchCount: matches.length,
    packageDir: item?.packageDir ?? null, revision: item?.packageRevision ?? null, inspectionOk: inspection.ok === true}));
  process.exitCode = passed ? 0 : 1;
} catch {
  console.log(JSON.stringify({status: 'failed', reason: 'product-reader-rejected-root'}));
  process.exitCode = 1;
}
"""
    )
    # Drop NODE_OPTIONS/NODE_PATH and credentials inherited by the manager. The
    # reader only needs OS runtime/temp variables plus the explicit personal root.
    child_env = {key: value for key, value in os.environ.items() if key.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
    child_env[execution_context.MY_EXPERTS_ENV] = str(personal_root)
    evidence: dict[str, Any] = {"readerModule": str(module), "readerSha256": hashlib.sha256(code).hexdigest(), "packageCodeExecuted": False}
    try:
        completed = subprocess.run(
            [str(node), "--input-type=module", "-"], input=program,
            text=True, encoding="utf-8", capture_output=True,
            cwd=str(module.parent), env=child_env, timeout=30, check=False,
        )
        payload = json.loads(completed.stdout)
        if not isinstance(payload, dict) or payload.get("status") not in {"passed", "failed"}:
            raise ValueError("unexpected reader result")
        if completed.returncode != 0:
            payload["status"] = "failed"
        evidence.update(payload)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        evidence.update(status="failed", reason="product-reader-execution-failed")
    return evidence


def _publish_locked(
    snapshot: safe_input.InputSnapshot,
    root: Path,
    identity: tuple[str, str, str],
    *,
    force: bool,
    expected_revision: str | None,
) -> dict[str, Any]:
    slug, kind, primary_id = identity
    target = root / slug
    root_id = _directory_identity(root)
    previous = snapshot_package(target, publish_input=False) if os.path.lexists(target) else None
    previous_revision = package_revision(previous) if previous is not None else None
    previous_id = _directory_identity(target) if previous is not None else None
    git_id = _git_identity(target) if previous is not None else None
    revision = package_revision(snapshot)
    data: dict[str, Any] = {
        "packageDir": str(target), "revision": revision, "previousRevision": previous_revision,
        "files": file_hashes(snapshot), "readback": "not-tested", "gitHistory": "preserved" if git_id else "absent",
        "backupDir": None, "backupReadback": "not-tested",
        "transaction": {"protocol": "package-lock-v2-sibling-rename", "platform": os.name, "adversarialPathRaceProtection": "not-verified"},
    }
    if expected_revision is not None and expected_revision != previous_revision:
        raise _failure("PERSONAL_REVISION_CONFLICT", "current target revision does not match --expected-revision", data={"installation": {**data, "status": "not-installed"}})
    if previous is not None:
        if _manifest_identity(previous) != (slug, kind, primary_id):
            raise _failure("PERSONAL_IDENTITY_CONFLICT", "existing package slug, type, or primary Agent ID differs")
        if file_hashes(previous) == file_hashes(snapshot) and previous.directories == snapshot.directories:
            _assert_identity(target, previous_id)
            _readback(target, snapshot)
            return {**data, "status": "unchanged", "readback": "passed"}
        if not force or expected_revision is None:
            raise _failure("PERSONAL_UPDATE_REQUIRES_REVISION", "updating an existing package requires --force and its current --expected-revision", data={"installation": {**data, "status": "not-installed"}})
    staging_root = Path(tempfile.mkdtemp(prefix=f".{slug}.staging-", dir=root))
    staging_id = _directory_identity(staging_root)
    staged = staging_root / slug
    backup = root / f".{slug}.backup-{uuid.uuid4().hex}"
    failed = root / f".{slug}.failed-{uuid.uuid4().hex}"
    backup_moved = installed = git_moved = False
    installed_id: tuple[int, int, int, int] | None = None
    try:
        snapshot.materialize(staged)
        _readback(staged, snapshot)
        _assert_identity(root, root_id)
        if previous is not None:
            _assert_identity(target, previous_id)
            _readback(target, previous)
            if _git_identity(target) != git_id:
                raise _failure("PERSONAL_GIT_DRIFT", "Git history directory changed before replacement")
            _rename_absent(target, backup)
            backup_moved = True
            _assert_identity(backup, previous_id)
            _readback(backup, previous)
        _rename_absent(staged, target)
        installed = True
        installed_id = _directory_identity(target)
        if git_id is not None:
            _assert_identity(backup / ".git", git_id)
            _rename_absent(backup / ".git", target / ".git")
            git_moved = True
            _assert_identity(target / ".git", git_id)
        _assert_identity(root, root_id)
        _assert_identity(target, installed_id)
        _readback(target, snapshot)
        if backup_moved:
            _assert_identity(backup, previous_id)
            previous_readback = _readback(backup, previous)
            if os.path.lexists(backup / ".git"):
                raise _failure("PERSONAL_GIT_BACKUP_CONFLICT", "unexpected Git metadata appeared in the retained source backup")
            # A successful update keeps the complete previous source package.
            # Existing Git history remains live at the target, never duplicated
            # or deleted with a backup. The hidden sibling is not a list card.
            data.update(
                backupDir=str(backup), backupReadback="passed",
                backupRevision=package_revision(previous_readback),
                backupGitHistory="at-target" if git_id else "absent",
                gitHistoryDir=str(target / ".git") if git_id else None,
            )
    except BaseException as error:
        recovery: list[str] = []
        rollback_verified = False
        try:
            _assert_identity(root, root_id)
            if installed:
                _assert_identity(target, installed_id)
                if git_moved:
                    _assert_identity(target / ".git", git_id)
                    _rename_absent(target / ".git", backup / ".git")
                # Keep the failed new bytes for diagnosis; never recursively
                # delete a directory whose contents may have changed externally.
                _rename_absent(target, failed)
                recovery.append(str(failed))
            if backup_moved:
                _assert_identity(backup, previous_id)
                _rename_absent(backup, target)
                _readback(target, previous)
                if _git_identity(target) != git_id:
                    raise _failure("PERSONAL_GIT_ROLLBACK_MISMATCH", "restored Git history identity differs")
            rollback_verified = not os.path.lexists(target) if previous is None else file_hashes(snapshot_package(target, publish_input=False)) == file_hashes(previous)
        except BaseException:
            recovery.extend(str(path) for path in (backup, target) if os.path.lexists(path))
        data.update(status="not-installed", rollbackVerified=rollback_verified, recoveryPaths=list(dict.fromkeys(recovery)))
        raise _failure("PERSONAL_INSTALL_ROLLED_BACK" if rollback_verified else "PERSONAL_RECOVERY_REQUIRED", "personal installation failed; inspect the reported rollback and recovery evidence", attempted=True, data={"installation": data}) from error
    finally:
        # This private stage is created by this transaction and never contains
        # user Git history. Guard its identity before ordinary cleanup.
        if os.path.lexists(staging_root):
            try:
                _assert_identity(staging_root, staging_id)
                shutil.rmtree(staging_root)
            except (OSError, cli_contract.CliFailure):
                data.setdefault("recoveryPaths", []).append(str(staging_root))
    return {**data, "status": "updated" if previous is not None else "installed", "readback": "passed"}


def install_personal_package(
    package_dir: Path,
    *,
    mobilework_channel: str | None = None,
    force: bool = False,
    expected_revision: str | None = None,
    reader_module: Path | None = None,
    node: Path | None = None,
    env: Mapping[str, str] | None = None,
    workspace_root: Path | None = None,
) -> cli_contract.CliResult:
    """Validate, publish the immutable complete package, and verify discovery."""
    if expected_revision is not None and (not re.fullmatch(r"[0-9a-f]{64}", expected_revision) or not force):
        raise cli_contract.CliArgumentError("--expected-revision requires --force and a lowercase SHA-256 revision")
    context = execution_context.resolve_execution_context(
        env=env, workspace_root=workspace_root, creation_target="my-experts",
        mobilework_channel=mobilework_channel,
    )
    source = _guard_path(package_dir)
    snapshot = snapshot_package(source)
    identity = _manifest_identity(snapshot)
    slug, kind, _primary_id = identity
    if slug in HIDDEN_LEGACY_SLUGS:
        raise _failure("PERSONAL_SLUG_HIDDEN_BY_PRODUCT", "this legacy slug is filtered out by MobileWork My Experts; migrate it before installation")
    root = _guard_path(context.output_root)
    target = execution_context.validate_package_target(context, slug)
    source_resolved = source.resolve()
    if source_resolved != target and (
        execution_context.is_within(source_resolved, target)
        or execution_context.is_within(target, source_resolved)
        or execution_context.is_within(root, source_resolved)
    ):
        raise _failure("PERSONAL_INPUT_TARGET_OVERLAP", "package input and destination must not contain one another")
    if target != source_resolved and execution_context.is_within(Path.cwd().resolve(), target):
        raise _failure("PERSONAL_TARGET_IS_CWD", "run the update from outside the installed package directory")
    reader = _check_reader_arguments(reader_module, node, source=source, personal_root=root)
    validation = package_snapshot.validate_snapshot(snapshot)
    if not validation.ok:
        return cli_contract.CliResult(
            operation=OPERATION, ok=False, status="invalid", evidence_level="invalid",
            gates=validation.gates, runtime=validation.runtime, execution=validation.execution,
            provenance=validation.provenance, findings=[item.as_dict() for item in validation.findings],
            data={"installation": {"status": "not-installed"}, "context": context.as_dict()},
            exit_code=cli_contract.ExitCode.CONTRACT_OR_SAFETY_FAILURE,
        )
    root.mkdir(parents=True, exist_ok=True)
    _guard_path(root)
    try:
        with create_expert.package_lock(root, slug):
            installed = _publish_locked(snapshot, root, identity, force=force, expected_revision=expected_revision)
            discovery = verify_discovery(root, slug, kind, installed["revision"], reader)
    except SystemExit as error:
        raise _failure("PERSONAL_PACKAGE_LOCK_FAILED", str(error)) from error
    passed = discovery["status"] != "failed"
    findings = [item.as_dict() for item in validation.findings]
    if not passed:
        findings.append({"code": "PERSONAL_DISCOVERY_FAILED", "severity": "error", "phase": "discovery", "message": "package installation succeeded but the trusted product reader did not confirm discovery"})
    if installed.get("recoveryPaths"):
        findings.append({"code": "PERSONAL_STAGE_RETAINED", "severity": "warning", "phase": "personal-install", "message": "installation passed; a private stage could not be cleaned and was retained"})
    gates = dict(validation.gates)
    gates["install"] = "passed"
    return cli_contract.CliResult(
        operation=OPERATION, ok=passed,
        status=f"installed-discovery-{discovery['status']}", evidence_level="installable",
        gates=gates, runtime={"status": "not-tested", "reason": "source-package-install-does-not-run-expert"},
        execution={"policy": "snapshot-personal-source-publish", "attempted": True, "packageCodeExecuted": False, "networkUsed": False},
        provenance=validation.provenance, findings=findings,
        data={"context": context.as_dict(), "installation": installed,
              "visibility": {"static": {"status": "passed", "reason": "validated-complete-package-and-readback"}, "discovery": discovery,
                             "ui": {"status": "not-tested", "reason": "live-ui-not-observed"}}},
        exit_code=cli_contract.ExitCode.SUCCESS if passed else cli_contract.ExitCode.CONTRACT_OR_SAFETY_FAILURE,
    )
