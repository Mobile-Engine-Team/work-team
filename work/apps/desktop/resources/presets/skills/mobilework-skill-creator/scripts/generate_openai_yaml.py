"""从技能身份生成展示元数据，并保留合法的扩展配置。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global INTERFACE_ALIASES, INTERFACE_FIELDS, SafetyError, SkillMetadataError, atomic_write, derive_default_prompt, derive_short_description, deterministic_brand_color, ensure_generated_icons, exact_skill_marker_present, load_openai_snapshot, read_skill_identity, resource_lock, safe_path, safe_root, scan_text, validate_icon_path, validate_interface, yaml
    import yaml
    try:
        from .safety import SafetyError, atomic_write, resource_lock, safe_path, safe_root, scan_text
        from .skill_metadata import INTERFACE_FIELDS, INTERFACE_ALIASES, SkillMetadataError, derive_short_description, derive_default_prompt, deterministic_brand_color, exact_skill_marker_present, load_openai_snapshot, read_skill_identity, validate_icon_path, validate_interface, ensure_generated_icons
    except ImportError:
        from safety import SafetyError, atomic_write, resource_lock, safe_path, safe_root, scan_text
        from skill_metadata import INTERFACE_FIELDS, INTERFACE_ALIASES, SkillMetadataError, derive_short_description, derive_default_prompt, deterministic_brand_color, exact_skill_marker_present, load_openai_snapshot, read_skill_identity, validate_icon_path, validate_interface, ensure_generated_icons


if __name__ != "__main__":
    _load_runtime()

import argparse
import re
from pathlib import Path


def parse_interface_overrides(items: list[str]) -> dict[str, str]:
    result = {}
    for item in items:
        key, sep, value = item.partition("=")
        if not sep or key not in INTERFACE_FIELDS:
            raise SkillMetadataError("--interface: 需要已支持的 key=value 字段")
        result[key] = value.strip()
    return result


def _prepare_interface(name: str, description: str, title: str, old: dict, overrides: dict[str, str] | None = None) -> dict:
    """Check intrinsic fields before any files are created or changed."""
    if not isinstance(old, dict) or INTERFACE_ALIASES.intersection(old):
        raise SkillMetadataError("interface: 非法映射或简写字段")
    changes = overrides or {}
    if not isinstance(changes, dict) or set(changes) - set(INTERFACE_FIELDS) or any(not isinstance(v, str) for v in changes.values()):
        raise SkillMetadataError("--interface: 字段或类型无效")
    fresh = dict(old)
    fresh.update({"display_name": title, "short_description": derive_short_description(description), "default_prompt": derive_default_prompt(name, title), "brand_color": old.get("brand_color", deterministic_brand_color(name))})
    fresh.update(changes)
    if fresh["display_name"] != title:
        raise SkillMetadataError("display_name: 必须与一级标题一致")
    if not 25 <= len(fresh["short_description"]) <= 64 or fresh["short_description"] not in description:
        raise SkillMetadataError("short_description: 不符合 description 合同")
    if not exact_skill_marker_present(fresh["default_prompt"], name):
        raise SkillMetadataError("default_prompt: 缺少精确技能标记")
    if not isinstance(fresh["brand_color"], str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", fresh["brand_color"]):
        raise SkillMetadataError("brand_color: 需要 #RRGGBB")
    scan_text(yaml.safe_dump(fresh, allow_unicode=True), "agents/openai.yaml")
    return fresh


def _write_openai_yaml_unlocked(skill_dir: Path, overrides: dict[str, str] | None = None) -> Path:
    """Only called with the skill resource lock, or for a private init stage."""
    try:
        root = safe_root(skill_dir)
        current, original = load_openai_snapshot(root, required=False)
        old = current.get("interface", {})
        name, description, title, _ = read_skill_identity(root)
        fresh = _prepare_interface(name, description, title, old, overrides)
        color = fresh["brand_color"]
        # Check all existing/custom paths before writing even one generated asset.
        missing = []
        for variant in ("small", "large"):
            key = "icon_" + variant
            if key in fresh:
                validate_icon_path(root, fresh[key], variant)
            else:
                safe_path(root, f"assets/icon-{variant}.svg")
                missing.append(variant)
        safe_path(root, "agents/openai.yaml")
        next_document = dict(current, interface=fresh)
        scan_text(yaml.safe_dump(next_document, allow_unicode=True), "agents/openai.yaml")
        if missing:
            icons = ensure_generated_icons(root, name, title, color)
            for variant in missing:
                fresh["icon_" + variant] = icons[0 if variant == "small" else 1]
        validate_interface(root, fresh)
        rendered = yaml.safe_dump(next_document, allow_unicode=True, sort_keys=False, width=1000)
        atomic_write(root, "agents/openai.yaml", rendered, expected=original)
        return root / "agents" / "openai.yaml"
    except SafetyError as exc:
        if isinstance(exc, SkillMetadataError):
            raise
        raise SkillMetadataError(str(exc)) from None


def write_openai_yaml(skill_dir: Path, overrides: dict[str, str] | None = None) -> Path:
    try:
        root = safe_root(skill_dir)
        with resource_lock(root):
            return _write_openai_yaml_unlocked(root, overrides)
    except SafetyError as exc:
        if isinstance(exc, SkillMetadataError):
            raise
        raise SkillMetadataError(str(exc)) from None


def main() -> int:
    parser = SafeParser(description="更新 MobileWork 展示元数据")
    parser.add_argument("skill_dir", type=Path)
    parser.add_argument("--interface", action="append", default=[])
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        write_openai_yaml(args.skill_dir, parse_interface_overrides(args.interface))
    except SafetyError as exc:
        print(f"blocked: {exc}")
        return 1
    except OSError:
        print("blocked: 展示元数据更新失败，请检查路径与字段合同")
        return 1
    print("pass: 展示元数据已更新")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
