#!/usr/bin/env python3
"""Deterministic host and output routing for MobileWork expert packages."""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


HOST_ENV = "MOBILEWORK_EXPERT_MANAGER_HOST"
MY_EXPERTS_ENV = "MOBILEWORK_MY_EXPERTS_DIR"
MOBILEWORK_HOST = "mobilework"
CREATION_TARGETS = ("my-experts", "workspace", "custom")
MOBILEWORK_CHANNELS = ("dev", "uat", "prod")
REPARSE_POINT_ATTRIBUTE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


class ExecutionContextError(ValueError):
    """Raised when host routing is incomplete, ambiguous, or unsafe."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class ExecutionContext:
    host_mode: str
    workspace_root: Path
    output_root: Path
    path_source: str
    target_mode: str
    mobilework_channel: str | None = None
    channel_source: str | None = None

    def as_dict(self) -> dict[str, object]:
        return {
            "version": 2,
            "ok": True,
            "hostMode": self.host_mode,
            "workspaceRoot": str(self.workspace_root),
            "outputRoot": str(self.output_root),
            "pathSource": self.path_source,
            "targetMode": self.target_mode,
            "mobileworkChannel": self.mobilework_channel,
            "channelSource": self.channel_source,
            "errors": [],
        }


def canonical_path(path: Path) -> Path:
    return path.expanduser().resolve(strict=False)


def is_within(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def _absolute_path(raw: str, *, code: str, field: str) -> Path:
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        raise ExecutionContextError(code, f"{field} must be an absolute path")
    return _lexical_absolute(candidate)


def _is_reparse_point(metadata: os.stat_result) -> bool:
    attributes = getattr(metadata, "st_file_attributes", 0)
    return bool(attributes & REPARSE_POINT_ATTRIBUTE)


def _lexical_absolute(path: Path) -> Path:
    return Path(os.path.abspath(os.fspath(path)))


def validate_custom_output_root(path: Path) -> Path:
    """Validate an existing user-selected parent without following links."""
    if not path.is_absolute():
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            "custom output parent must be an absolute path",
        )
    candidate = _lexical_absolute(path)
    if candidate.parent == candidate:
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            "custom output parent must not be a filesystem root",
        )

    try:
        metadata = os.lstat(candidate)
    except OSError as error:
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            f"custom output parent must be an existing directory: {error}",
        ) from error
    if stat.S_ISLNK(metadata.st_mode) or _is_reparse_point(metadata):
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            "custom output parent must not be a symlink or reparse point",
        )
    if not stat.S_ISDIR(metadata.st_mode):
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            "custom output parent must be a directory",
        )
    try:
        resolved = candidate.resolve(strict=True)
    except OSError as error:
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            f"custom output parent cannot be resolved safely: {error}",
        ) from error
    if resolved.parent == resolved:
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            "custom output parent must not resolve to a filesystem root",
        )
    return resolved


def _user_home(source: Mapping[str, str]) -> Path:
    home_keys = ("USERPROFILE", "HOME") if os.name == "nt" else ("HOME", "USERPROFILE")
    raw = next((source.get(key, "").strip() for key in home_keys if source.get(key, "").strip()), "")
    if raw:
        return _absolute_path(
            raw,
            code="CREATION_TARGET_PATH_INVALID",
            field="user home",
        )
    return _lexical_absolute(Path.home())


def validate_personal_output_root(path: Path, *, code: str) -> Path:
    """Reject links before resolving a personal-package publication root."""
    candidate = _lexical_absolute(path)
    if candidate.parent == candidate:
        raise ExecutionContextError(code, "personal experts root must not be a filesystem root")
    for ancestor in (candidate, *candidate.parents):
        try:
            metadata = os.lstat(ancestor)
        except FileNotFoundError:
            continue
        except OSError as error:
            raise ExecutionContextError(code, f"cannot inspect personal experts path: {error}") from error
        if stat.S_ISLNK(metadata.st_mode) or _is_reparse_point(metadata):
            raise ExecutionContextError(code, "personal experts path must not contain a symlink or reparse point")
        if not stat.S_ISDIR(metadata.st_mode):
            raise ExecutionContextError(code, "personal experts path must contain only directories")
    return canonical_path(candidate)


def _channel_from_env(source: Mapping[str, str]) -> tuple[str | None, str | None]:
    if source.get("MOBILEWORK_DEV_MODE", "").strip() == "1":
        return "dev", "MOBILEWORK_DEV_MODE"
    environment = source.get("MOBILEWORK_ENV_NAME", "").strip().lower()
    if environment in ("uat", "prod"):
        return environment, "MOBILEWORK_ENV_NAME"
    return None, None


def _channel_from_host_path(path: Path) -> str | None:
    parts = tuple(part.lower() for part in path.parts)
    if parts[-5:] == ("openwork-dev-data", "home", ".mobilework", "experts", "personal"):
        return "dev"
    if parts[-4:] == ("cmcc", ".mobilework_uat", "experts", "personal"):
        return "uat"
    if parts[-4:] == ("cmcc", ".mobilework", "experts", "personal"):
        return "prod"
    return None


def _is_dev_home(path: Path) -> bool:
    return tuple(part.lower() for part in path.parts[-2:]) == ("openwork-dev-data", "home")


def _personal_root(source: Mapping[str, str], channel: str) -> tuple[Path, str]:
    home = _user_home(source)
    if channel == "dev":
        override = source.get("MOBILEWORK_ELECTRON_USERDATA", "").strip()
        if override:
            user_data = _absolute_path(override, code="CREATION_TARGET_PATH_INVALID", field="MOBILEWORK_ELECTRON_USERDATA")
            runtime_home = user_data / "openwork-dev-data" / "home"
            path_source = "dev-userdata-override"
        elif _is_dev_home(home):
            runtime_home = home
            path_source = "dev-runtime-home"
        else:
            runtime_home = home / ".mobilework" / "electron-dev" / "openwork-dev-data" / "home"
            path_source = "dev-user-home"
        return runtime_home / ".mobilework" / "experts" / "personal", path_source

    if _is_dev_home(home):
        # The desktop redirects HOME and USERPROFILE together. Its skills pool
        # stays under the real system home, even for a custom dev userData root.
        skills_raw = source.get("MOBILEWORK_SKILLS_DIR", "").strip()
        if skills_raw:
            skills = _absolute_path(skills_raw, code="CREATION_TARGET_PATH_INVALID", field="MOBILEWORK_SKILLS_DIR")
            if skills.name != "skills" or skills.parent.name not in (".mobilework", ".mobilework_uat") or skills.parent.parent.name != "cmcc":
                raise ExecutionContextError("CREATION_TARGET_PATH_INVALID", "MOBILEWORK_SKILLS_DIR does not identify a system home")
            home = skills.parent.parent.parent
        elif tuple(part.lower() for part in home.parts[-4:]) == (".mobilework", "electron-dev", "openwork-dev-data", "home"):
            home = home.parents[3]
        else:
            raise ExecutionContextError("CREATION_TARGET_PATH_INVALID", "cannot determine system home from the redirected Dev home")
    data_dir = ".mobilework_uat" if channel == "uat" else ".mobilework"
    return home / "cmcc" / data_dir / "experts" / "personal", "user-home"


def resolve_execution_context(
    *,
    env: Mapping[str, str] | None = None,
    workspace_root: Path | None = None,
    requested_output_dir: Path | None = None,
    creation_target: str | None = None,
    mobilework_channel: str | None = None,
) -> ExecutionContext:
    source = os.environ if env is None else env
    workspace = canonical_path(workspace_root or Path.cwd())
    host = source.get(HOST_ENV, "").strip()
    managed_root = source.get(MY_EXPERTS_ENV, "").strip()
    target_mode = creation_target or "my-experts"

    if creation_target is not None and creation_target not in CREATION_TARGETS:
        raise ExecutionContextError(
            "CREATION_TARGET_PATH_INVALID",
            f"creation target must be one of: {', '.join(CREATION_TARGETS)}",
        )

    if bool(host) != bool(managed_root):
        raise ExecutionContextError(
            "HOST_CONTRACT_INCOMPLETE",
            f"{HOST_ENV} and {MY_EXPERTS_ENV} must be provided together",
        )

    if host:
        if host != MOBILEWORK_HOST:
            raise ExecutionContextError(
                "HOST_CONTRACT_INCOMPLETE",
                f"{HOST_ENV} must be exactly {MOBILEWORK_HOST}",
            )
        managed_output = validate_personal_output_root(
            _absolute_path(managed_root, code="HOST_CONTRACT_INCOMPLETE", field=MY_EXPERTS_ENV),
            code="HOST_CONTRACT_INCOMPLETE",
        )
        host_mode = MOBILEWORK_HOST
    else:
        managed_output = None
        host_mode = "workspace"

    channel = None
    channel_source = None

    if creation_target == "custom":
        if requested_output_dir is None:
            raise ExecutionContextError(
                "CREATION_TARGET_PATH_INVALID",
                "--creation-target custom requires --output-dir",
            )
        output = validate_custom_output_root(requested_output_dir)
        path_source = "user-selected-custom"
    elif creation_target == "workspace":
        output = workspace
        path_source = "user-selected-workspace"
    else:
        if mobilework_channel is not None and mobilework_channel not in MOBILEWORK_CHANNELS:
            raise ExecutionContextError("MOBILEWORK_CHANNEL_INVALID", "MobileWork channel must be dev, uat, or prod")
        if managed_output is not None:
            channel = _channel_from_host_path(managed_output)
            channel_source = "mobilework-main-process" if channel else None
            if channel is None and source.get("MOBILEWORK_DEV_MODE", "").strip() == "1":
                channel, channel_source = "dev", "MOBILEWORK_DEV_MODE"
            if mobilework_channel and channel and mobilework_channel != channel:
                raise ExecutionContextError("MOBILEWORK_CHANNEL_CONFLICT", "requested MobileWork channel conflicts with the host personal experts directory")
            output = managed_output
            path_source = "mobilework-main-process"
        else:
            if mobilework_channel is not None:
                channel, channel_source = mobilework_channel, "explicit-channel"
            else:
                channel, channel_source = _channel_from_env(source)
            if channel is None:
                raise ExecutionContextError("MOBILEWORK_CHANNEL_REQUIRED", "cannot determine MobileWork channel; specify --mobilework-channel dev|uat|prod")
            output, path_source = _personal_root(source, channel)
            output = validate_personal_output_root(output, code="CREATION_TARGET_PATH_INVALID")

    context = ExecutionContext(
        host_mode=host_mode,
        workspace_root=workspace,
        output_root=output,
        path_source=path_source,
        target_mode=target_mode,
        mobilework_channel=channel,
        channel_source=channel_source,
    )

    if requested_output_dir is not None and creation_target != "custom":
        requested = requested_output_dir.expanduser()
        if not requested.is_absolute():
            raise ExecutionContextError(
                "OUTPUT_ROOT_MISMATCH",
                "--output-dir must be an absolute path matching the resolved output root",
            )
        requested = canonical_path(requested)
        if requested != context.output_root:
            raise ExecutionContextError(
                "OUTPUT_ROOT_MISMATCH",
                f"requested output root {requested} does not match resolved root {context.output_root}",
            )
    return context


def validate_package_target(context: ExecutionContext, slug: str) -> Path:
    target = context.output_root / slug
    if target.is_symlink():
        raise ExecutionContextError(
            "TARGET_OUTSIDE_ROOT",
            f"package target must not be a symlink: {target}",
        )
    resolved = canonical_path(target)
    if resolved.parent != context.output_root:
        raise ExecutionContextError(
            "TARGET_OUTSIDE_ROOT",
            f"package target escapes resolved output root: {target}",
        )
    return target
