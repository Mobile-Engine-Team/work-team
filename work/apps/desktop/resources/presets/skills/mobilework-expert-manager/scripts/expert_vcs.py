#!/usr/bin/env python3
"""Constrained local Git and SemVer lifecycle for trusted expert source directories."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import manager_contract
import package_contract
import validate_expert


SEMVER_RE = re.compile(r"^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
SAFE_CONFIG = (
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "core.pager=cat",
    "-c", "commit.gpgSign=false",
    "-c", "tag.gpgSign=false",
    "-c", "core.attributesFile=/dev/null",
    "-c", "core.quotePath=false",
)


class ExpertVcsError(ValueError):
    pass


class ExpertVcsRecoveryRequired(ExpertVcsError):
    """A changed or unverified release state must remain available for review."""

    def __init__(self, message: str, **evidence: Any):
        super().__init__(message)
        self.result = {
            "ok": False, "status": "release-recovery-required",
            "code": "RELEASE_RECOVERY_REQUIRED", "retryable": False,
            "message": message, **evidence,
        }


@dataclass(frozen=True)
class VersionProposal:
    tag: str
    version: str
    bump: str
    reason: str
    baseline_tag: str
    version_pending: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "tag": self.tag,
            "version": self.version,
            "bump": self.bump,
            "reason": self.reason,
            "baselineTag": self.baseline_tag,
            "versionPending": self.version_pending,
        }


def _env() -> dict[str, str]:
    environment = dict(os.environ)
    # 仓库位置只能由可信源目录决定，不能继承宿主 Git 进程的外部写入目标。
    for key in (
        "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
    ):
        environment.pop(key, None)
    environment.update({
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_ASKPASS": "",
        "GIT_PAGER": "cat",
        "LC_ALL": "C",
    })
    return environment


def _run(root: Path, arguments: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    command = ["git", *SAFE_CONFIG, "-C", str(root), *arguments]
    try:
        result = subprocess.run(
            command, text=True, capture_output=True, check=False, env=_env()
        )
    except FileNotFoundError as exc:
        raise ExpertVcsError("Git is required for expert version control") from exc
    except OSError as exc:
        raise ExpertVcsError(f"Git could not be started: {exc}") from exc
    if check and result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise ExpertVcsError(f"Git command failed ({arguments[0]}): {detail}")
    return result


def repository_root(root: Path) -> Path | None:
    result = _run(root, ["rev-parse", "--show-toplevel"], check=False)
    if result.returncode != 0:
        return None
    return Path(result.stdout.strip()).resolve()


def _source_repository_root(root: Path) -> Path | None:
    actual = repository_root(root)
    if actual != root and os.path.lexists(root / ".git"):
        raise ExpertVcsError(f"expert repository root mismatch or invalid Git metadata: {actual}")
    return actual


def initialize_repository(root: Path) -> dict[str, Any]:
    root = root.expanduser().resolve()
    if not (root / "expert.json").is_file():
        raise ExpertVcsError("trusted expert source must contain expert.json")
    actual = _source_repository_root(root)
    if actual == root:
        return {"initialized": False, "repositoryRoot": str(root), "versionPending": True}
    _run(root, ["init", "--quiet"])
    actual = repository_root(root)
    if actual != root:
        raise ExpertVcsError(f"Git init did not create an exact expert repository root: {actual}")
    return {"initialized": True, "repositoryRoot": str(root), "versionPending": True}


def require_git() -> None:
    if shutil.which("git") is None:
        raise ExpertVcsError("Git is required for expert version control; expert creation and modification do not require Git")


def finalize_trusted_source_change(
    root: Path, *, previous_revision: str | None,
) -> dict[str, Any]:
    """Call after live validation, while the trusted caller still owns its package lock."""
    import create_expert

    revision = create_expert.calculate_package_revision(root)
    if revision == previous_revision:
        return {"changed": False, "status": "unchanged"}
    if shutil.which("git") is None:
        return {"changed": True, "status": "git-unavailable"}
    try:
        return {"changed": True, **initialize_repository(root)}
    except ExpertVcsError as error:
        raise ExpertVcsError(
            "SOURCE_UPDATED_VCS_PENDING: source modification succeeded but local Git "
            f"initialization did not complete: {error}"
        ) from error


def _manifest(root: Path) -> dict[str, Any]:
    try:
        value = json.loads((root / "expert.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ExpertVcsError(f"cannot read expert.json: {exc}") from exc
    if not isinstance(value, dict):
        raise ExpertVcsError("expert.json must be an object")
    return value


def _tags(root: Path) -> list[str]:
    result = _run(root, ["tag", "--merged", "HEAD", "--list", "v[0-9]*"], check=False)
    if result.returncode != 0:
        return []
    tags = [line.strip() for line in result.stdout.splitlines() if SEMVER_RE.fullmatch(line.strip())]
    return sorted(tags, key=lambda item: tuple(int(part) for part in item[1:].split(".")))


def last_release_tag(root: Path) -> str:
    tags = _tags(root)
    return tags[-1] if tags else ""


def _tag_manifest(root: Path, tag: str) -> dict[str, Any] | None:
    result = _run(root, ["show", f"{tag}:expert.json"], check=False)
    if result.returncode != 0:
        return None
    try:
        value = json.loads(result.stdout)
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def _role_ids(manifest: dict[str, Any]) -> set[str]:
    roles = []
    if isinstance(manifest.get("agent"), dict):
        roles.append(manifest["agent"])
    if isinstance(manifest.get("primary_agent"), dict):
        roles.append(manifest["primary_agent"])
    if isinstance(manifest.get("subagents"), list):
        roles.extend(item for item in manifest["subagents"] if isinstance(item, dict))
    return {str(item["id"]) for item in roles if isinstance(item.get("id"), str)}


def _named_set(manifest: dict[str, Any], key: str) -> set[str]:
    values = manifest.get(key, [])
    if not isinstance(values, list):
        return set()
    result: set[str] = set()
    for item in values:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            result.add(item["name"])
    return result


def classify_change(previous: dict[str, Any] | None, current: dict[str, Any]) -> tuple[str, str]:
    if previous is None:
        return "major", "first complete expert release"
    if previous.get("slug") != current.get("slug") or previous.get("type") != current.get("type"):
        return "major", "package identity changed"
    if not _role_ids(previous).issubset(_role_ids(current)):
        return "major", "a role was removed or renamed"
    old_workflows = _named_set(previous, "workflows")
    new_workflows = _named_set(current, "workflows")
    if not old_workflows.issubset(new_workflows):
        return "major", "a workflow was removed or renamed"
    old_runtime = previous.get("runtime_extensions", {})
    new_runtime = current.get("runtime_extensions", {})
    old_commands = _named_set(old_runtime if isinstance(old_runtime, dict) else {}, "commands")
    new_commands = _named_set(new_runtime if isinstance(new_runtime, dict) else {}, "commands")
    if not old_commands.issubset(new_commands):
        return "major", "a command was removed or renamed"
    if _role_ids(previous) != _role_ids(current) or old_workflows != new_workflows or old_commands != new_commands:
        return "minor", "compatible roles, workflows, or commands were added"
    structural_keys = (
        "skills",
        "common_skills",
        "mcp_servers",
        "runtime_extensions",
        "package_resources",
    )
    if any(previous.get(key) != current.get(key) for key in structural_keys):
        return "minor", "capability or owned resource contract changed; user review is required"
    previous_roles = {role.get("id"): role for role in _roles(previous)}
    ownership_keys = (
        "autonomy",
        "permission",
        "custom_tools",
        "mcp",
        "skills",
        "references",
        "instructions",
    )
    if any(
        any(
            role.get(key) != previous_roles.get(role.get("id"), {}).get(key)
            for key in ownership_keys
        )
        for role in _roles(current)
    ):
        return "minor", "role permission or capability ownership changed; user review is required"
    return "patch", "compatible content or derived-file correction"


def _roles(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for key in ("agent", "primary_agent"):
        value = manifest.get(key)
        if isinstance(value, dict):
            result.append(value)
    values = manifest.get("subagents", [])
    if isinstance(values, list):
        result.extend(item for item in values if isinstance(item, dict))
    return result


def _bump(tag: str, level: str) -> str:
    if not tag:
        return "1.0.0"
    match = SEMVER_RE.fullmatch(tag)
    if match is None:
        raise ExpertVcsError(f"invalid release tag {tag}")
    major, minor, patch = (int(value) for value in match.groups())
    if level == "major":
        major, minor, patch = major + 1, 0, 0
    elif level == "minor":
        minor, patch = minor + 1, 0
    else:
        patch += 1
    return f"{major}.{minor}.{patch}"


def _validate_unversioned_source(root: Path) -> None:
    validation = validate_expert.validate_package(root)
    if not validation.ok:
        raise ExpertVcsError("unversioned expert source failed validation: " + "; ".join(validation.errors[:5]))


def propose_version(root: Path) -> VersionProposal:
    require_git()
    root = root.expanduser().resolve()
    actual = _source_repository_root(root)
    if actual != root:
        _validate_unversioned_source(root)
    tag = last_release_tag(root) if actual == root else ""
    current = _manifest(root)
    previous = _tag_manifest(root, tag) if tag else None
    level, reason = classify_change(previous, current)
    version = _bump(tag, level)
    return VersionProposal(f"v{version}", version, level, reason, tag, True)


def _identity(root: Path) -> tuple[str, str]:
    values: list[str] = []
    for key in ("user.name", "user.email"):
        local = _run(root, ["config", "--local", "--get", key], check=False)
        if local.returncode == 0 and local.stdout.strip():
            values.append(local.stdout.strip())
            continue
        global_value = _run(root, ["config", "--global", "--get", key], check=False)
        if global_value.returncode != 0 or not global_value.stdout.strip():
            raise ExpertVcsError(f"Git identity {key} is missing; configure it explicitly before release")
        values.append(global_value.stdout.strip())
    return values[0], values[1]


def _status(root: Path) -> list[tuple[str, str]]:
    output = _run(root, ["status", "--porcelain=v1", "--untracked-files=all"]).stdout
    result: list[tuple[str, str]] = []
    for line in output.splitlines():
        if len(line) >= 4:
            path = line[3:].split(" -> ")[-1]
            result.append((line[:2], path))
    return result


def _owned_paths(root: Path, manifest: dict[str, Any]) -> set[str]:
    declared = package_contract.declared_package_files(manifest)
    tracked = _run(root, ["ls-files"], check=False)
    for path in tracked.stdout.splitlines():
        relative = Path(path)
        if path and ".git" not in relative.parts and package_contract.is_allowed_package_path(relative):
            declared.add(path)
    return declared


def _normalize_release_version(value: str) -> tuple[str, str]:
    match = SEMVER_RE.fullmatch(value.strip())
    if match is None:
        raise ExpertVcsError("release version must be SemVer X.Y.Z or vX.Y.Z")
    version = ".".join(match.groups())
    return version, f"v{version}"


def _require_attached_branch(root: Path) -> None:
    branch = _run(root, ["symbolic-ref", "--quiet", "HEAD"], check=False)
    if branch.returncode != 0 or not branch.stdout.strip().startswith("refs/heads/"):
        raise ExpertVcsError("detached HEAD is not allowed for an expert release")


def _reject_repository_attributes(root: Path) -> None:
    unsafe = [root / ".gitattributes", root / ".git" / "info" / "attributes"]
    present = [str(path.relative_to(root)) for path in unsafe if path.exists()]
    if present:
        raise ExpertVcsError(
            "repository attributes or filters are not allowed during release: "
            + ", ".join(present)
        )


def _reject_hidden_index_flags(root: Path) -> None:
    entries = _run(root, ["ls-files", "-v", "-z"]).stdout.split("\0")
    hidden = [entry[2:] for entry in entries if entry and (entry[0].islower() or entry[0] == "S")]
    if hidden:
        raise ExpertVcsError(
            "Git hidden index flags (assume-unchanged or skip-worktree) block release: "
            + ", ".join(hidden)
        )


def _commit_manifest(root: Path, commit: str) -> tuple[dict[str, Any], str]:
    command = ["git", *SAFE_CONFIG, "-C", str(root), "show", f"{commit}:expert.json"]
    result = subprocess.run(command, capture_output=True, check=False, env=_env())
    if result.returncode != 0:
        raise ExpertVcsError("cannot read expert.json from the release commit")
    try:
        manifest = json.loads(result.stdout.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ExpertVcsError("release commit has an invalid expert.json") from error
    if not isinstance(manifest, dict):
        raise ExpertVcsError("release commit expert.json must be an object")
    return manifest, hashlib.sha256(result.stdout).hexdigest()


def _require_working_manifest_hash(root: Path, expected_hash: str, commit: str) -> None:
    try:
        actual = hashlib.sha256((root / "expert.json").read_bytes()).hexdigest()
    except OSError as error:
        raise ExpertVcsRecoveryRequired(
            "cannot read the current expert.json for release verification", commit=commit,
        ) from error
    if actual != expected_hash:
        raise ExpertVcsRecoveryRequired(
            "working expert.json bytes do not match the release commit", commit=commit,
        )


def _verify_release_readback(
    root: Path, *, tag: str, version: str, commit: str, expected_manifest_hash: str,
) -> dict[str, Any]:
    reference = f"refs/tags/{tag}"
    if _run(root, ["cat-file", "-t", reference]).stdout.strip() != "tag":
        raise ExpertVcsError("release tag must be annotated")
    tag_commit = _run(root, ["rev-list", "-n", "1", reference]).stdout.strip()
    if tag_commit != commit:
        raise ExpertVcsError("release tag does not point to the release commit")
    manifest, actual_hash = _commit_manifest(root, commit)
    if manifest.get("version") != version or manifest.get("slug") != root.name:
        raise ExpertVcsError("release commit identity does not match the requested release")
    if actual_hash != expected_manifest_hash:
        raise ExpertVcsError("release commit manifest hash changed")
    annotation = _run(root, ["for-each-ref", "--format=%(contents)", reference]).stdout
    for field, value in (
        ("slug", root.name), ("version", version),
        ("expertJsonSha256", actual_hash), ("evidenceLevel", "valid"),
    ):
        matches = [line for line in annotation.splitlines() if line.startswith(f"{field}:")]
        if matches != [f"{field}: {value}"]:
            raise ExpertVcsError(f"annotated tag does not contain the verified {field}")
    _require_working_manifest_hash(root, actual_hash, commit)
    _reject_hidden_index_flags(root)
    return {"tagCommit": tag_commit, "manifestVersion": version, "expertJsonSha256": actual_hash}


def _head(root: Path) -> str | None:
    result = _run(root, ["rev-parse", "--verify", "--quiet", "HEAD"], check=False)
    if result.returncode == 0:
        return result.stdout.strip()
    if result.returncode == 1:
        return None
    raise ExpertVcsError("cannot verify Git HEAD: " + (result.stderr or result.stdout).strip())


def _branch(root: Path) -> str:
    _require_attached_branch(root)
    return _run(root, ["symbolic-ref", "--quiet", "HEAD"]).stdout.strip()


def _index_state(root: Path) -> str:
    return _run(root, ["ls-files", "--stage", "-z"]).stdout


def _check_staged_scope(root: Path, before: str, current: str, paths: list[str]) -> None:
    def entries(value: str) -> dict[str, str]:
        return {record.partition("\t")[2]: record.partition("\t")[0]
                for record in value.split("\0") if record}

    old, new = entries(before), entries(current)
    selected = set(paths)
    if any(old.get(path) != new.get(path) for path in old.keys() | new.keys() if path not in selected):
        raise ExpertVcsError("Git index changed outside the release paths during add")
    if _run(root, ["diff-files", "--quiet", "--", *paths], check=False).returncode != 0:
        raise ExpertVcsError("staged release paths do not match the validated working files")


def _source_revision(root: Path) -> str:
    import create_expert
    return create_expert.calculate_package_revision(root)


@dataclass(frozen=True)
class ReleaseGuard:
    branch: str
    head: str | None
    index: str
    revision: str


def _guard(root: Path) -> ReleaseGuard:
    _reject_hidden_index_flags(root)
    return ReleaseGuard(_branch(root), _head(root), _index_state(root), _source_revision(root))


def _check_guard(root: Path, expected: ReleaseGuard) -> None:
    if _guard(root) != expected:
        raise ExpertVcsError("release branch, HEAD, index, or source changed concurrently")


def _package_lock(root: Path):
    import create_expert
    if not package_contract.NAME_RE.fullmatch(root.name):
        raise ExpertVcsError("expert source directory must use its package slug")
    return create_expert.package_lock(root.parent, root.name)


def _rollback_before_commit(
    root: Path, *, before: ReleaseGuard, candidate_revision: str,
    original: bytes, staged_index: str | None, paths: list[str], error: BaseException,
) -> None:
    expected = ReleaseGuard(
        before.branch, before.head,
        staged_index if staged_index is not None else before.index, candidate_revision,
    )
    try:
        _check_guard(root, expected)
        if staged_index is not None and staged_index != before.index:
            if before.head is not None:
                _run(root, ["restore", "--staged", "--", *paths])
            else:
                _run(root, ["rm", "--cached", "-r", "--ignore-unmatch", "--", *paths])
        # Never clear the whole index: a changed checkpoint belongs to recovery.
        _check_guard(root, ReleaseGuard(before.branch, before.head, before.index, candidate_revision))
        (root / "expert.json").write_bytes(original)
        _check_guard(root, before)
    except (Exception, SystemExit) as recovery_error:
        raise ExpertVcsRecoveryRequired(
            "release failed; automatic rollback could not be verified; preserve the source and index",
            originalError=str(error), recoveryError=str(recovery_error),
            expectedCommit=before.head, observedCommit=None,
        ) from error


def _matches_release_commit(
    root: Path, commit: str | None, *, before: ReleaseGuard, tree: str | None,
    staged_index: str | None, candidate_revision: str, tag: str,
) -> bool:
    if commit is None or tree is None or staged_index is None or commit == before.head:
        return False
    parents = _run(root, ["show", "-s", "--format=%P", commit]).stdout.strip().split()
    if parents != ([before.head] if before.head is not None else []):
        return False
    if _run(root, ["rev-parse", f"{commit}^{{tree}}"]).stdout.strip() != tree:
        return False
    if _run(root, ["show", "-s", "--format=%s", commit]).stdout.strip() != f"chore(release): {tag}":
        return False
    return _guard(root) == ReleaseGuard(before.branch, commit, staged_index, candidate_revision)


def _finish_tag(
    root: Path, *, version: str, tag: str, commit: str, resumed: bool,
) -> dict[str, Any]:
    position = (_branch(root), _head(root))
    if position[1] != commit or _status(root):
        raise ExpertVcsRecoveryRequired(
            "release commit exists but the branch, index, or working tree no longer matches it",
            commit=commit, version=version, tag=tag,
        )
    manifest, manifest_hash = _commit_manifest(root, commit)
    if manifest.get("version") != version or manifest.get("slug") != root.name:
        raise ExpertVcsError("release commit identity does not match the requested release")
    _require_working_manifest_hash(root, manifest_hash, commit)
    _reject_hidden_index_flags(root)
    exists = _run(root, ["rev-parse", "--verify", f"refs/tags/{tag}"], check=False).returncode == 0
    if not exists:
        annotation = (
            f"slug: {root.name}\nversion: {version}\nexpertJsonSha256: {manifest_hash}\n"
            f"contractVersion: {manager_contract.load_policy()['contractVersion']}\n"
            "evidenceLevel: valid"
        )
        if (_branch(root), _head(root)) != position or _status(root):
            raise ExpertVcsRecoveryRequired("release state changed before creating its tag", commit=commit)
        _require_working_manifest_hash(root, manifest_hash, commit)
        _reject_hidden_index_flags(root)
        try:
            result = _run(root, ["tag", "-a", tag, commit, "-m", annotation], check=False)
            failure = (result.stderr or result.stdout).strip() if result.returncode != 0 else None
        except Exception as error:
            failure = str(error)
        if failure is not None:
            return {
                "ok": False, "status": "release-incomplete", "version": version,
                "tag": tag, "commit": commit, "retryable": True,
                "message": failure,
                "recovery": {"action": "resume-tag", "expectedCommit": commit, "version": version},
            }
    try:
        readback = _verify_release_readback(
            root, tag=tag, version=version, commit=commit, expected_manifest_hash=manifest_hash,
        )
        if (_branch(root), _head(root)) != position or _status(root):
            raise ExpertVcsError("release state changed during tag readback")
    except ExpertVcsError as error:
        return {
            "ok": False, "status": "release-incomplete", "version": version,
            "tag": tag, "commit": commit, "retryable": False, "message": str(error),
        }
    return {
        "ok": True, "status": "released", "version": version, "tag": tag,
        "commit": commit, **readback, "workingTree": _status(root), "resumed": resumed,
    }


def resume_release(root: Path, version_value: str, expected_commit: str) -> dict[str, Any]:
    require_git()
    root = root.expanduser().resolve()
    if not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", expected_commit):
        raise ExpertVcsError("--expected-commit must be a full lowercase commit SHA")
    version, tag = _normalize_release_version(version_value)
    with _package_lock(root):
        if repository_root(root) != root:
            raise ExpertVcsError("expert source is not an exact local Git repository")
        _require_attached_branch(root)
        _reject_repository_attributes(root)
        _identity(root)
        if _head(root) != expected_commit:
            raise ExpertVcsError("release resume requires HEAD to equal --expected-commit")
        if _status(root):
            raise ExpertVcsError("release resume requires a clean index and working tree")
        validation = validate_expert.validate_package(root)
        if not validation.ok:
            raise ExpertVcsError("release resume package failed validation: " + "; ".join(validation.errors[:5]))
        return _finish_tag(root, version=version, tag=tag, commit=expected_commit, resumed=True)


def _release_locked(root: Path, version_value: str) -> dict[str, Any]:
    if repository_root(root) != root:
        raise ExpertVcsError("expert source is not an exact local Git repository")
    version, tag = _normalize_release_version(version_value)
    _require_attached_branch(root)
    _reject_repository_attributes(root)
    _identity(root)
    status = _status(root)
    if any(code == " A" for code, _path in status):
        raise ExpertVcsError("Git index contains intent-to-add entries; release is blocked")
    if any(code[0] not in {" ", "?"} for code, _path in status):
        raise ExpertVcsError("Git index contains pre-staged changes; release is blocked")
    if _run(root, ["rev-parse", "--verify", f"refs/tags/{tag}"], check=False).returncode == 0:
        raise ExpertVcsError(f"release tag already exists: {tag}")
    original = (root / "expert.json").read_bytes()
    manifest = json.loads(original.decode("utf-8"))
    owned = _owned_paths(root, manifest)
    unknown = sorted(path for code, path in status if code == "??" and path not in owned)
    if unknown:
        raise ExpertVcsError("unowned untracked files block release: " + ", ".join(unknown))
    before = _guard(root)
    if not status and before.head is not None and manifest.get("version") == version:
        raise ExpertVcsError(
            f"release commit already exists; use --resume --expected-commit {before.head} "
            f"--version {version} --confirm"
        )
    _check_guard(root, before)
    if (root / "expert.json").read_bytes() != original:
        raise ExpertVcsError("expert.json changed while preparing the release")
    manifest["version"] = version
    candidate = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    candidate_revision = before.revision
    staged_index = None
    tree = None
    stage: list[str] = []
    try:
        (root / "expert.json").write_bytes(candidate)
        candidate_revision = _source_revision(root)
        validation = validate_expert.validate_package(root)
        if not validation.ok:
            raise ExpertVcsError("release manifest failed validation: " + "; ".join(validation.errors[:5]))
        owned = _owned_paths(root, manifest)
        deleted_owned = {path for code, path in status if code.strip() == "D" and path in owned}
        stage = sorted(path for path in owned if path != ".git" and ((root / path).exists() or path in deleted_owned))
        if not stage:
            raise ExpertVcsError("release has no package-owned changes to commit")
        _check_guard(root, ReleaseGuard(before.branch, before.head, before.index, candidate_revision))
        _run(root, ["add", "--", *stage])
        observed_index = _index_state(root)
        _check_staged_scope(root, before.index, observed_index, stage)
        staged_index = observed_index
        tree = _run(root, ["write-tree"]).stdout.strip()
        _check_guard(root, ReleaseGuard(before.branch, before.head, staged_index, candidate_revision))
        _run(root, ["commit", "--no-verify", "-m", f"chore(release): {tag}"])
    except (Exception, SystemExit) as error:
        observed = None
        try:
            observed = _head(root)
            if observed != before.head:
                if _matches_release_commit(
                    root, observed, before=before, tree=tree,
                    staged_index=staged_index, candidate_revision=candidate_revision, tag=tag,
                ):
                    result = _finish_tag(root, version=version, tag=tag, commit=observed, resumed=False)
                    if not result.get("ok"):
                        result["originalError"] = str(error)
                    return result
                raise ExpertVcsRecoveryRequired(
                    "release failed and HEAD changed; preserve the source and index",
                    originalError=str(error), expectedCommit=before.head, observedCommit=observed,
                ) from error
            _rollback_before_commit(
                root, before=before, candidate_revision=candidate_revision, original=original,
                staged_index=staged_index, paths=stage, error=error,
            )
        except ExpertVcsRecoveryRequired as recovery_error:
            recovery_error.result.setdefault("originalError", str(error))
            recovery_error.result.setdefault("recoveryError", str(recovery_error))
            raise
        except (Exception, SystemExit) as recovery_error:
            raise ExpertVcsRecoveryRequired(
                "release failed and recovery verification failed; preserve the source and index",
                originalError=str(error), recoveryError=str(recovery_error),
                expectedCommit=before.head, observedCommit=observed,
            ) from error
        raise ExpertVcsError(str(error)) from error
    commit = None
    try:
        commit = _head(root)
        if not _matches_release_commit(
            root, commit, before=before, tree=tree,
            staged_index=staged_index, candidate_revision=candidate_revision, tag=tag,
        ):
            raise ExpertVcsRecoveryRequired(
                "release commit could not be matched to the validated source; preserve the repository",
                expectedCommit=before.head, observedCommit=commit,
            )
        return _finish_tag(root, version=version, tag=tag, commit=commit, resumed=False)
    except ExpertVcsRecoveryRequired:
        raise
    except (Exception, SystemExit) as recovery_error:
        raise ExpertVcsRecoveryRequired(
            "release commit completed but verification failed; preserve the repository",
            recoveryError=str(recovery_error), expectedCommit=before.head, observedCommit=commit,
        ) from recovery_error


def release(root: Path, version_value: str) -> dict[str, Any]:
    require_git()
    root = root.expanduser().resolve()
    _normalize_release_version(version_value)
    with _package_lock(root):
        if _source_repository_root(root) != root:
            _validate_unversioned_source(root)
            initialize_repository(root)
        return _release_locked(root, version_value)
