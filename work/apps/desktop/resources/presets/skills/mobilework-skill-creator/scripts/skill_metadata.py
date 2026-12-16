"""MobileWork 技能身份与展示元数据合同。"""
from __future__ import annotations

import hashlib
import html
import math
import re
from pathlib import Path
from typing import Any

import yaml

try:
    from .safety import SafetyError, _label, atomic_write, read_bytes, read_text, safe_path, safe_root, scan_data, scan_text, validate_svg
except ImportError:
    from safety import SafetyError, _label, atomic_write, read_bytes, read_text, safe_path, safe_root, scan_data, scan_text, validate_svg

INTERFACE_FIELDS = ("display_name", "short_description", "default_prompt", "icon_small", "icon_large", "brand_color")
OFFICIAL_INTERFACE_FIELDS = INTERFACE_FIELDS  # Existing callers use this interface constant.
INTERFACE_ALIASES = {"name", "desc", "displayprompt", "display_prompt"}
ALLOWED_FRONTMATTER_FIELDS = {"name", "description", "license", "allowed-tools", "metadata", "compatibility"}
SKILL_NAME_PATTERN = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
ICON_LIMITS = {"small": 512 * 1024, "large": 2 * 1024 * 1024}
ICON_CONTENT_TYPES = {".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
_COLORS = ("#0958D9", "#237804", "#874D00", "#722ED1", "#006D75", "#AD2102")


class SkillMetadataError(SafetyError):
    """显示可定位但不包含源数据的合同错误。"""


class _MappingLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        result = {}
        for key_node, value_node in node.value:
            key = self.construct_object(key_node, deep=deep)
            if not isinstance(key, str) or key in result:
                raise SkillMetadataError("YAML 映射键必须是唯一字符串")
            result[key] = self.construct_object(value_node, deep=deep)
        return result


def _plain_data(value, depth=0):
    if depth > 20:
        raise SkillMetadataError("YAML 数据层级超过限制")
    if isinstance(value, float) and not math.isfinite(value):
        raise SkillMetadataError("YAML 数值必须是有限值")
    if isinstance(value, str):
        scan_text(value, "metadata")
    if value is None or isinstance(value, (str, int, float, bool)):
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise SkillMetadataError("YAML 映射键必须是字符串")
            scan_text(key, "metadata")
            _plain_data(item, depth + 1)
        return
    if isinstance(value, list):
        for item in value:
            _plain_data(item, depth + 1)
        return
    raise SkillMetadataError("YAML 仅接受基础数据类型")


def parse_mapping(text: str, label: str) -> dict:
    label = _label(label)
    try:
        scan_text(text, label)
    except SafetyError as error:
        raise SkillMetadataError(str(error)) from None
    if len(text.encode("utf-8")) > 256 * 1024:
        raise SkillMetadataError(f"{label}: YAML 大小超过限制")
    try:
        depth = 0
        for index, token in enumerate(yaml.scan(text)):
            if isinstance(token, (yaml.tokens.AliasToken, yaml.tokens.AnchorToken)):
                raise SkillMetadataError(f"{label}: YAML 不接受锚点或别名")
            if isinstance(token, (yaml.tokens.BlockMappingStartToken, yaml.tokens.BlockSequenceStartToken, yaml.tokens.FlowMappingStartToken, yaml.tokens.FlowSequenceStartToken)):
                depth += 1
            if isinstance(token, (yaml.tokens.BlockEndToken, yaml.tokens.FlowMappingEndToken, yaml.tokens.FlowSequenceEndToken)):
                depth -= 1
            if index > 50000 or depth > 20:
                raise SkillMetadataError(f"{label}: YAML 复杂度超过限制")
        value = yaml.load(text, Loader=_MappingLoader)
    except SkillMetadataError:
        raise
    except (yaml.YAMLError, ValueError, RecursionError):
        raise SkillMetadataError(f"{label}: YAML 格式无效") from None
    if not isinstance(value, dict):
        raise SkillMetadataError(f"{label}: YAML 根节点必须是映射")
    try:
        scan_data(value, label)
    except SafetyError as error:
        raise SkillMetadataError(str(error)) from None
    _plain_data(value)
    return value


def require_text(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise SkillMetadataError(f"{field}: 必须是非空字符串")
    value = value.strip()
    if re.search(r"\b(?:TODO|TBD|placeholder)\b|待填写|待补充|占位符", value, re.I):
        raise SkillMetadataError(f"{field}: 存在待完成内容")
    scan_text(value, field)
    return value


def read_skill_document(skill_dir: Path) -> tuple[dict, str, str]:
    source = read_text(safe_root(skill_dir), "SKILL.md")
    lines = source.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        raise SkillMetadataError("SKILL.md: 缺少 frontmatter")
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise SkillMetadataError("SKILL.md: frontmatter 未闭合")
    return parse_mapping("".join(lines[1:end]), "SKILL.md frontmatter"), "".join(lines[end + 1:]), source


def read_skill_identity(skill_dir: Path) -> tuple[str, str, str, str]:
    front, body, source = read_skill_document(skill_dir)
    if set(front) - ALLOWED_FRONTMATTER_FIELDS:
        raise SkillMetadataError("SKILL.md frontmatter 包含不支持的字段")
    name = require_text(front.get("name"), "name")
    if len(name) > 64 or SKILL_NAME_PATTERN.fullmatch(name) is None:
        raise SkillMetadataError("name: 需要 1–64 字符的小写连字符标识")
    description = require_text(front.get("description"), "description")
    if len(description) > 1024 or any(c in description for c in "<>"):
        raise SkillMetadataError("description: 长度或字符不符合合同")
    if "metadata" in front and not isinstance(front["metadata"], dict):
        raise SkillMetadataError("metadata: 必须是映射")
    for field in ("license", "allowed-tools", "compatibility"):
        if field in front and not isinstance(front[field], str):
            raise SkillMetadataError(f"{field}: 必须是字符串")
    if len(front.get("compatibility", "")) > 500:
        raise SkillMetadataError("compatibility: 超过 500 字符")
    heading = next((line[2:].strip() for line in body.splitlines() if line.startswith("# ")), None)
    title = require_text(heading, "SKILL.md 一级标题")
    return name, description, title, source


def derive_short_description(description: str) -> str:
    description = require_text(description, "description")
    sentence = re.split(r"[。！？.!?]", description, maxsplit=1)[0].strip()
    candidate = sentence if 25 <= len(sentence) <= 64 else description[:64].rstrip(" ，。,.!?！？")
    if not 25 <= len(candidate) <= 64:
        raise SkillMetadataError("short_description: description 需提供 25–64 字符可用文案")
    return candidate


def derive_default_prompt(name: str, display_name: str) -> str:
    return f"请使用 ${name} 完成当前任务，依据“{display_name}”的流程验证并交付结果。"


def exact_skill_marker_present(prompt: str, name: str) -> bool:
    return bool(re.search(r"\$" + re.escape(name) + r"(?![A-Za-z0-9_-])", prompt))


def deterministic_brand_color(name: str) -> str:
    return _COLORS[int.from_bytes(hashlib.sha256(name.encode()).digest()[:4], "big") % len(_COLORS)]


def generated_icon_svg(name: str, display_name: str, color: str, size: int) -> str:
    # Geometry and label depend on the stable skill id, not mutable display text.
    digest = hashlib.sha256(name.encode()).digest()
    bars = "".join(f'<rect x="{24 + i * 22}" y="{26 + digest[i] % 20}" width="14" height="{50 - digest[i] % 20}" rx="7" fill="white"/>' for i in range(4))
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 128 128" role="img" aria-label="{html.escape(name, quote=True)}"><rect x="4" y="4" width="120" height="120" rx="28" fill="{color}"/>{bars}<path d="M26 94h76" stroke="white" stroke-width="8" stroke-linecap="round"/></svg>\n'


def content_matches(data: bytes, content_type: str) -> bool:
    if content_type == "image/svg+xml":
        try:
            validate_svg(data)
            return True
        except SafetyError:
            return False
    signatures = {"image/png": b"\x89PNG\r\n\x1a\n", "image/jpeg": b"\xff\xd8\xff"}
    if content_type in signatures:
        return data.startswith(signatures[content_type])
    return content_type == "image/webp" and len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"


def validate_icon_path(skill_dir: Path, raw_path: Any, variant: str) -> str:
    field = "icon_" + variant
    path = require_text(raw_path, field)
    try:
        candidate = safe_path(skill_dir, path, must_exist=True)
        if not path.removeprefix("./").startswith("assets/"):
            raise SafetyError("icons-must-be-assets")
        expected = ICON_CONTENT_TYPES.get(candidate.suffix.lower())
        data = read_bytes(skill_dir, path, ICON_LIMITS[variant])
        if not expected or not content_matches(data, expected):
            raise SafetyError("invalid-or-active-image")
    except (SafetyError, OSError, KeyError):
        raise SkillMetadataError(f"{field}: 路径、格式或内容不安全") from None
    return path


def ensure_generated_icons(skill_dir: Path, name: str, display_name: str, color: str) -> tuple[str, str]:
    for variant, size in (("small", 128), ("large", 512)):
        relative = f"assets/icon-{variant}.svg"
        candidate = safe_path(skill_dir, relative)
        if candidate.exists():
            validate_icon_path(skill_dir, relative, variant)
        else:
            atomic_write(skill_dir, relative, generated_icon_svg(name, display_name, color, size))
    return "./assets/icon-small.svg", "./assets/icon-large.svg"


def load_openai_snapshot(skill_dir: Path, required: bool = True) -> tuple[dict, bytes | None]:
    relative = "agents/openai.yaml"
    path = safe_path(skill_dir, relative)
    if not path.exists():
        if required:
            raise SkillMetadataError(
                "agents/openai.yaml: 缺少展示元数据；已授权创建或更新时，先运行 "
                "python -m scripts.generate_openai_yaml <skill-dir>，成功后重新运行 "
                "python -m scripts.quick_validate <skill-dir> 并继续交付；校验器不会自动写入。"
            )
        return {}, None
    original = read_bytes(skill_dir, relative)
    try:
        text = original.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise SkillMetadataError("agents/openai.yaml: text-encoding") from None
    document = parse_mapping(text, relative)
    for key in ("dependencies", "policy"):
        if key in document and not isinstance(document[key], dict):
            raise SkillMetadataError(f"{key}: 必须是映射")
    return document, original


def load_openai_document(skill_dir: Path, required: bool = True) -> dict:
    return load_openai_snapshot(skill_dir, required)[0]


def validate_interface(skill_dir: Path, interface: Any) -> dict[str, str]:
    if not isinstance(interface, dict):
        raise SkillMetadataError("interface: 必须是映射")
    if INTERFACE_ALIASES.intersection(interface):
        raise SkillMetadataError("interface: 不接受简写字段")
    if any(key not in interface for key in INTERFACE_FIELDS):
        raise SkillMetadataError("interface: 缺少必需展示字段")
    name, description, title, _ = read_skill_identity(skill_dir)
    checked = {key: require_text(interface[key], key) for key in INTERFACE_FIELDS}
    if checked["display_name"] != title:
        raise SkillMetadataError("display_name: 必须与一级标题一致")
    if not 25 <= len(checked["short_description"]) <= 64 or checked["short_description"] not in description:
        raise SkillMetadataError("short_description: 必须来自 description 的 25–64 字符片段")
    if not exact_skill_marker_present(checked["default_prompt"], name):
        raise SkillMetadataError("default_prompt: 缺少精确技能标记")
    if not re.fullmatch(r"#[a-fA-F0-9]{6}", checked["brand_color"]):
        raise SkillMetadataError("brand_color: 需要 #RRGGBB")
    for variant in ("small", "large"):
        validate_icon_path(skill_dir, checked["icon_" + variant], variant)
    return checked
