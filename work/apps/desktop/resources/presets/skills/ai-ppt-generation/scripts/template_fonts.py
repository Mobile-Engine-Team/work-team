"""跨 OS 字体合同：从用户上传的 PPTX 模板 theme 刷字体，并做 OOXML 安全清洗。

目标：
- 有模板 PPTX 时，优先采用其 ``a:fontScheme``（major/minor 的 latin/ea）；
- 无模板时，按宿主 OS 选用可读中文字体栈，而不是只写死微软雅黑；
- typeface 写入 DrawingML 前清洗，避免非法字体名导致打包后无法打开。
"""

from __future__ import annotations

import json
import platform as py_platform
import re
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

DML_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_TYPEFACE_MAX = 63
_CONTROL_OR_FORBIDDEN = re.compile(r"[\x00-\x1f<>&\"']")

# 工程内常见「用户模板」文件名（相对工程根）
_FONT_TEMPLATE_NAMES = (
    "font_template.pptx",
    "user_template.pptx",
    "style_template.pptx",
    "template.pptx",
)


@dataclass(frozen=True)
class ExtractedThemeFonts:
    """从 PPTX theme 抽到的 major/minor 字体（已清洗，可能仍为空）。"""

    major_latin: str
    major_ea: str
    minor_latin: str
    minor_ea: str
    source: str


def host_platform(name: str | None = None) -> str:
    """归一化平台名：win / darwin / linux。"""
    raw = (name or sys.platform or py_platform.system() or "").strip().lower()
    if raw.startswith("win"):
        return "win"
    if raw.startswith("darwin") or raw == "macos":
        return "darwin"
    return "linux"


def os_default_ea(platform: str | None = None) -> str:
    """宿主默认东亚字体。当前系统取本机已安装的候选，指定别的系统时用该系统默认名。"""
    plat = host_platform(platform)
    if platform is not None and plat != host_platform(None):
        if plat == "darwin":
            return "PingFang SC"
        if plat == "linux":
            return "Noto Sans CJK SC"
        return "Microsoft YaHei"
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from html2pptx.host_font import host_ea_font

    return host_ea_font(plat)


def os_default_latin(platform: str | None = None) -> str:
    plat = host_platform(platform)
    if plat == "darwin":
        return "Helvetica Neue"
    if plat == "linux":
        return "DejaVu Sans"
    return "Segoe UI"


def os_font_stack(platform: str | None = None) -> str:
    """无用户模板时的 CSS font-family 栈（含跨 OS 回退）。"""
    plat = host_platform(platform)
    ea = os_default_ea(plat)
    if plat == "darwin":
        return f'"{ea}", "Hiragino Sans GB", "Microsoft YaHei", "微软雅黑", sans-serif'
    if plat == "linux":
        return (
            f'"{ea}", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", '
            '"Source Han Sans CN", "WenQuanYi Micro Hei", "WenQuanYi Zen Hei", '
            '"Droid Sans Fallback", "Microsoft YaHei", "微软雅黑", sans-serif'
        )
    return f'"{ea}", "微软雅黑", "PingFang SC", sans-serif'


def sanitize_typeface(name: str | None, *, fallback: str) -> str:
    """清洗单个 DrawingML typeface，拒绝控制字符与 CSS 列表串。"""
    raw = (name or "").strip().strip("'\"")
    if not raw:
        return fallback
    # 误把整段 CSS 列表写进 typeface 时只取首段
    if "," in raw:
        raw = raw.split(",", 1)[0].strip().strip("'\"")
    raw = _CONTROL_OR_FORBIDDEN.sub("", raw).strip()
    if not raw or raw.lower() in {"sans-serif", "serif", "monospace", "system-ui"}:
        return fallback
    if len(raw) > _TYPEFACE_MAX:
        raw = raw[:_TYPEFACE_MAX].rstrip()
    return raw or fallback


def find_font_source_pptx(project: Path) -> Path | None:
    """定位用户字体模板 PPTX：约束文件 > 固定文件名 > 工程根其它 pptx。"""
    project = project.resolve()
    constraints = project / "user_constraints.json"
    if constraints.is_file():
        try:
            data = json.loads(constraints.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError):
            data = None
        if isinstance(data, dict):
            for key in ("font_template", "template_pptx", "style_template"):
                value = data.get(key)
                if isinstance(value, str) and value.strip():
                    candidate = (project / value.strip()).resolve()
                    try:
                        candidate.relative_to(project)
                    except ValueError:
                        continue
                    if candidate.is_file() and candidate.suffix.lower() == ".pptx":
                        return candidate

    for name in _FONT_TEMPLATE_NAMES:
        candidate = project / name
        if candidate.is_file():
            return candidate.resolve()

    # 工程根零散 pptx（排除 exports/ 产物）
    try:
        root_pptx = sorted(
            p
            for p in project.glob("*.pptx")
            if p.is_file() and p.name.lower() not in {"outline.pptx"}
        )
    except OSError:
        root_pptx = []
    if root_pptx:
        return root_pptx[0].resolve()
    return None


def _read_typeface(parent: ET.Element | None, tag: str) -> str:
    if parent is None:
        return ""
    elem = parent.find(f"{{{DML_NS}}}{tag}")
    if elem is None:
        return ""
    return (elem.get("typeface") or "").strip()


def extract_pptx_theme_fonts(pptx_path: Path) -> ExtractedThemeFonts | None:
    """从 PPTX 的 ppt/theme/theme*.xml 读取 fontScheme。"""
    try:
        with zipfile.ZipFile(pptx_path, "r") as package:
            theme_names = sorted(
                name
                for name in package.namelist()
                if name.startswith("ppt/theme/theme") and name.endswith(".xml")
            )
            if not theme_names:
                return None
            raw = package.read(theme_names[0])
    except (OSError, zipfile.BadZipFile, KeyError):
        return None

    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return None

    scheme = root.find(f".//{{{DML_NS}}}fontScheme")
    if scheme is None:
        return None
    major = scheme.find(f"{{{DML_NS}}}majorFont")
    minor = scheme.find(f"{{{DML_NS}}}minorFont")
    fb_latin = os_default_latin()
    fb_ea = os_default_ea()
    major_latin = sanitize_typeface(_read_typeface(major, "latin"), fallback=fb_latin)
    major_ea = sanitize_typeface(_read_typeface(major, "ea") or major_latin, fallback=fb_ea)
    minor_latin = sanitize_typeface(_read_typeface(minor, "latin"), fallback=major_latin)
    minor_ea = sanitize_typeface(
        _read_typeface(minor, "ea") or minor_latin or major_ea,
        fallback=fb_ea,
    )
    return ExtractedThemeFonts(
        major_latin=major_latin,
        major_ea=major_ea,
        minor_latin=minor_latin,
        minor_ea=minor_ea,
        source=str(pptx_path),
    )


def _quote_css_face(face: str) -> str:
    if not face:
        return ""
    if re.search(r"[\s,\"']", face):
        escaped = face.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'
    return face


def build_font_family_css(
    extracted: ExtractedThemeFonts | None,
    theme_font_family: str,
    *,
    platform: str | None = None,
) -> str:
    """合成 CSS font-family：模板字体优先，再叠 OS / 雅黑回退。六个模板同一条路径。"""
    plat = host_platform(platform)
    ea_default = os_default_ea(plat)
    latin_default = os_default_latin(plat)
    faces: list[str] = []

    def _add(face: str) -> None:
        clean = sanitize_typeface(face, fallback="")
        if clean and clean not in faces:
            faces.append(clean)

    if extracted is not None:
        for face in (
            extracted.minor_ea,
            extracted.major_ea,
            extracted.minor_latin,
            extracted.major_latin,
        ):
            _add(face)
    else:
        # 主题默认栈拆开后取前几项
        for part in (theme_font_family or "").split(","):
            _add(part.strip().strip("'\""))

    _add(ea_default)
    _add(latin_default)
    _add("Microsoft YaHei")
    _add("微软雅黑")
    if not faces:
        return os_font_stack(plat)
    quoted = [_quote_css_face(f) for f in faces]
    return ", ".join([*quoted, "sans-serif"])


def resolve_project_font_family(
    project: Path,
    theme_font_family: str,
    *,
    platform: str | None = None,
) -> tuple[str, Path | None]:
    """返回 (font_family_css, 模板路径或 None)。"""
    source = find_font_source_pptx(project)
    extracted = extract_pptx_theme_fonts(source) if source is not None else None
    if source is not None and extracted is None:
        # 模板损坏/无 theme：退回 OS 栈，避免把坏字体写进产物
        return os_font_stack(platform), source
    css = build_font_family_css(extracted, theme_font_family, platform=platform)
    return css, source


def brush_svg_font_family(project: Path, font_family: str) -> int:
    """把 svg_output 内 font-family 刷成统一合同。返回替换次数。"""
    svg_dir = project / "svg_output"
    if not svg_dir.is_dir():
        return 0
    scripts_dir = Path(__file__).resolve().parent
    vendor = scripts_dir / "vendor"
    if str(vendor) not in sys.path:
        sys.path.insert(0, str(vendor))
    from update_spec import replace_font_family_in_svgs

    changed = replace_font_family_in_svgs(svg_dir, font_family, dry_run=False)
    return sum(count for _, count in changed)


def sync_project_fonts(
    project: Path,
    theme_font_family: str,
    *,
    platform: str | None = None,
    brush_svgs: bool = True,
) -> dict[str, Any]:
    """解析字体合同并可选刷 SVG。供 convert / 单测调用。"""
    css, source = resolve_project_font_family(
        project, theme_font_family, platform=platform
    )
    brushed = brush_svg_font_family(project, css) if brush_svgs else 0
    return {
        "font_family": css,
        "source": str(source) if source else None,
        "svg_replacements": brushed,
    }
