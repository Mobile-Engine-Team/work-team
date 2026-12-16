"""创建具有稳定标识和完整展示信息的 MobileWork 技能。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafetyError, SkillMetadataError, _prepare_interface, _write_openai_yaml_unlocked, atomic_write, derive_short_description, directory_identity, parse_interface_overrides, remove_empty_directory, rename_directory, require_text, resource_lock, safe_mkdir, safe_path, safe_root, scan_text, validate_skill, yaml
    import yaml
    try:
        from .safety import SafetyError, atomic_write, directory_identity, rename_directory, remove_empty_directory, resource_lock, safe_path, safe_root, safe_mkdir, scan_text
        from .generate_openai_yaml import _prepare_interface, _write_openai_yaml_unlocked, parse_interface_overrides
        from .quick_validate import validate_skill
        from .skill_metadata import SkillMetadataError, derive_short_description, require_text
    except ImportError:
        from safety import SafetyError, atomic_write, directory_identity, rename_directory, remove_empty_directory, resource_lock, safe_path, safe_root, safe_mkdir, scan_text
        from generate_openai_yaml import _prepare_interface, _write_openai_yaml_unlocked, parse_interface_overrides
        from quick_validate import validate_skill
        from skill_metadata import SkillMetadataError, derive_short_description, require_text


if __name__ != "__main__":
    _load_runtime()

import argparse
import re
import secrets
from pathlib import Path


def normalize_skill_name(value: str) -> str:
    return re.sub("[^a-z0-9]+", "-", value.strip().lower()).strip("-")


def parse_resources(value: str) -> list[str]:
    result = sorted({part.strip() for part in value.split(",") if part.strip()})
    if set(result) - {"assets", "references", "scripts"}:
        raise SkillMetadataError("resources: 不支持的资源目录")
    return result


def init_skill(requested_name: str, parent: Path, description: str, display_name: str | None = None, resources: list[str] | None = None, interface_overrides: dict[str, str] | None = None) -> Path:
    name = normalize_skill_name(requested_name)
    if not name or len(name) > 64:
        raise SkillMetadataError("name: 规范化标识需为 1–64 字符")
    title = require_text(display_name or name.replace("-", " ").title(), "display_name")
    if "\n" in title or "\r" in title:
        raise SkillMetadataError("display_name: 不接受换行")
    description = require_text(description, "description")
    derive_short_description(description)
    if len(description) > 1024 or any(c in description for c in "<>"):
        raise SkillMetadataError("description: 长度或字符无效")
    choices = parse_resources(",".join(resources or []))
    fields = _prepare_interface(name, description, title, {}, interface_overrides)
    # A new skill cannot already contain caller-supplied assets. Accept custom
    # icons through the update API after those assets have been created.
    for variant in ("small", "large"):
        if "icon_" + variant in fields:
            raise SkillMetadataError(f"icon_{variant}: 请在技能创建后添加自定义图标并更新")
    front = yaml.safe_dump({"name": name, "description": description}, allow_unicode=True, sort_keys=False)
    body = f"---\n{front}---\n\n# {title}\n\n{description}\n\n## 执行步骤\n\n1. 核对任务输入和预期交付物。\n2. 在授权范围内处理必要材料。\n3. 检查结果，记录实际验证及未完成事项。\n\n## 交付\n\n返回结果及可复查的验证依据。\n"
    scan_text(body, "SKILL.md")
    parent = safe_root(parent)
    target = safe_path(parent, name)
    with resource_lock(target):
        if safe_path(parent, name).exists():
            raise SafetyError("blocked: target-already-exists")
        stage_name = ".mw-init-stage-" + secrets.token_hex(8)
        committed = False
        try:
            staged_parent = safe_mkdir(parent, stage_name, exist_ok=False)
            staged = safe_mkdir(staged_parent, name, exist_ok=False)
            staged_identity = directory_identity(staged)
            for resource in choices:
                safe_mkdir(staged, resource)
            atomic_write(staged, "SKILL.md", body, expected=None)
            _write_openai_yaml_unlocked(staged, interface_overrides)
            valid, message = validate_skill(staged)
            if not valid:
                raise SkillMetadataError(message)
            rename_directory(parent, f"{stage_name}/{name}", name, staged_identity)
            committed = True
        finally:
            # Failed private stages are retained for diagnosis. They never
            # occupy the final name; no recursive deletion crosses a boundary.
            if committed:
                try:
                    remove_empty_directory(parent, stage_name)
                except (OSError, SafetyError):
                    pass
    return target


def main() -> int:
    parser = SafeParser(description="初始化 MobileWork 技能")
    parser.add_argument("skill_name")
    parser.add_argument("--path", required=True, type=Path)
    parser.add_argument("--description", required=True)
    parser.add_argument("--display-name")
    parser.add_argument("--resources", default="scripts,references,assets")
    parser.add_argument("--interface", action="append", default=[])
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        init_skill(args.skill_name, args.path, args.description, args.display_name, parse_resources(args.resources), parse_interface_overrides(args.interface))
    except SafetyError as exc:
        print(f"blocked: {exc}")
        return 1
    except OSError:
        print("blocked: 技能创建失败，请检查目录与输入合同")
        return 1
    print("pass: 技能与展示元数据已创建")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
