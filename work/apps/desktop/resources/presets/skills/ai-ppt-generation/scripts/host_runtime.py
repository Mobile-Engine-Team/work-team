"""复用客户端已有的浏览器和 LibreOffice 入口。

顺序与桌面 `resolveSofficeBin()` 一致：`MOBILEWORK_SOFFICE_BIN`、随包
`sidecars/libreoffice/`、首启解压的 `<componentsRoot>/libreoffice/`、PATH、
各系统默认安装路径。找不到不安装软件。

「随包」在哪里由 `resource_roots()` / `components_roots()` 决定，不用固定
`parents[N]`：dev 布局是 `resources/sidecars`，运行时技能被拷到
`~/.mobilework/skills/`，随包组件实际在 `~/.mobilework/components/`。

浏览器的候选路径、PATH 命令名与无头启动参数只写在 ``host_browser.json``：
``slide-audit/slide-audit.mjs`` 读同一份，两侧不各写一套（Windows / macOS /
各类国产 Linux 发行版的差异都在那份清单里）。
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

_SKILL_SCRIPTS = Path(__file__).resolve().parent
_BROWSER_SPEC = Path(__file__).with_name("host_browser.json")
_browser_spec_cache: dict[str, object] | None = None


def _ancestor_with_sidecars(start: Path, max_up: int = 8) -> Path | None:
    """从 ``start`` 往上找第一个含 ``sidecars/`` 的目录。

    dev 布局是 ``<repo>/apps/desktop/resources/presets/skills/<skill>/scripts``，
    ``parents[4]`` 恰好是 ``resources``；但运行时技能被拷到
    ``<home>/.mobilework/skills/<skill>/scripts``，同一偏移会指到用户主目录，
    随包 ``sidecars/libreoffice`` 永远找不到（2026-10-30 实证：dev 靠系统装的
    LibreOffice 蒙混过关，干净机器上直接判成"没有渲染后端"）。
    """
    current = start
    for _ in range(max_up):
        if (current / "sidecars").is_dir():
            return current
        if current.parent == current:
            return None
        current = current.parent
    return None


def components_roots() -> list[Path]:
    """首启解压出来的随包组件目录（LibreOffice 在这里，不在 skills 里）。

    与桌面 ``runtime.mjs`` 的 ``componentsRoot`` 同口径：env 优先，缺省即
    ``<home>/cmcc/.mobilework/components``；UAT 用的是 ``~/cmcc/.mobilework_uat``。
    """
    roots: list[Path] = []
    for name in ("MOBILEWORK_COMPONENTS_ROOT", "MOBILEWORK_COMPONENTS_ROOT"):
        raw = (os.environ.get(name) or "").strip()
        if raw:
            roots.append(Path(os.path.expandvars(raw)))
    home = Path.home()
    roots.append(home / "cmcc" / ".mobilework" / "components")
    roots.append(home / "cmcc" / ".mobilework_uat" / "components")
    seen: set[str] = set()
    out: list[Path] = []
    for root in roots:
        key = str(root)
        if key in seen:
            continue
        seen.add(key)
        out.append(root)
    return out


def resource_roots() -> list[Path]:
    """随包资源根：env 覆盖 → 上溯找 ``sidecars``。

    两者都落空就返回空表（＝没有随包 LibreOffice），不再回落到固定 ``parents[N]``：
    运行时技能在 ``~/.mobilework/skills/``，那个偏移会指到用户主目录甚至 ``C:\\Users``，
    让"随包优先"的候选表里混进无关路径。
    """
    roots: list[Path] = []
    for name in ("MOBILEWORK_RESOURCES_DIR", "MOBILEWORK_RESOURCES_DIR"):
        raw = (os.environ.get(name) or "").strip()
        if raw:
            roots.append(Path(os.path.expandvars(raw)))
    found = _ancestor_with_sidecars(_SKILL_SCRIPTS)
    if found is not None:
        roots.append(found)
    seen: set[str] = set()
    out: list[Path] = []
    for root in roots:
        key = str(root)
        if key in seen:
            continue
        seen.add(key)
        out.append(root)
    return out


def _push(found: list[Path], seen: set[str], candidate: Path | None) -> None:
    if candidate is None:
        return
    key = str(candidate)
    if not key or key in seen:
        return
    seen.add(key)
    if candidate.is_file():
        found.append(candidate)


def soffice_candidates() -> list[Path]:
    found: list[Path] = []
    seen: set[str] = set()
    env_bin = (os.environ.get("MOBILEWORK_SOFFICE_BIN") or "").strip()
    if env_bin:
        _push(found, seen, Path(env_bin))

    if sys.platform == "darwin":
        sidecar_rel = Path("libreoffice") / "LibreOffice.app" / "Contents" / "MacOS" / "soffice"
    elif sys.platform == "win32":
        sidecar_rel = Path("libreoffice") / "program" / "soffice.exe"
    else:
        sidecar_rel = Path("libreoffice") / "program" / "soffice"
    for root in resource_roots():
        _push(found, seen, root / "sidecars" / sidecar_rel)
    # 运行时 LibreOffice 不在 skills 旁边，而在首启解压的 components 目录下
    # （``<componentsRoot>/libreoffice/program/soffice``）。
    for root in components_roots():
        _push(found, seen, root / sidecar_rel)
    if sys.platform == "win32":
        for root in resource_roots():
            _push(
                found,
                seen,
                root / "sidecars" / "libreoffice" / "program" / "soffice.com",
            )

    names = ("soffice.exe", "soffice.com") if sys.platform == "win32" else ("soffice", "libreoffice")
    for name in names:
        which = shutil.which(name)
        if which:
            _push(found, seen, Path(which))

    if sys.platform == "darwin":
        defaults = [Path("/Applications/LibreOffice.app/Contents/MacOS/soffice")]
    elif sys.platform == "win32":
        defaults = []
        for key in ("PROGRAMFILES", "PROGRAMFILES(X86)"):
            root = os.environ.get(key)
            if not root:
                continue
            defaults.append(Path(root) / "LibreOffice" / "program" / "soffice.com")
            defaults.append(Path(root) / "LibreOffice" / "program" / "soffice.exe")
        defaults.append(Path(r"C:\Program Files\LibreOffice\program\soffice.exe"))
        defaults.append(Path(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"))
    else:
        defaults = [
            Path("/usr/bin/soffice"),
            Path("/usr/bin/libreoffice"),
            Path("/usr/lib/libreoffice/program/soffice"),
        ]
    for item in defaults:
        _push(found, seen, item)
    return found


def find_soffice() -> Path | None:
    found = soffice_candidates()
    if found:
        return found[0]
    return None


def _platform_family(platform: str | None = None) -> str:
    raw = (platform or sys.platform or "").strip().lower()
    if raw.startswith("win"):
        return "win32"
    if raw.startswith("darwin"):
        return "darwin"
    return "linux"


def browser_spec() -> dict[str, object]:
    """``host_browser.json`` 的只读副本；缺失/损坏时退化成空表（不装软件）。"""
    global _browser_spec_cache
    if _browser_spec_cache is None:
        try:
            loaded = json.loads(_BROWSER_SPEC.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            loaded = {}
        _browser_spec_cache = loaded if isinstance(loaded, dict) else {}
    return _browser_spec_cache


def browser_candidates(platform: str | None = None) -> list[Path]:
    """候选浏览器，按优先级：环境变量 → 平台默认路径 → PATH 上的命令名。"""
    spec = browser_spec()
    family = _platform_family(platform)
    raw_paths = spec.get("paths")
    table = raw_paths if isinstance(raw_paths, dict) else {}
    listed = table.get(family)
    commands = spec.get("commands")
    env_names = spec.get("env")

    ordered: list[Path] = []
    for name in env_names if isinstance(env_names, list) else ["CHROME_PATH"]:
        value = (os.environ.get(str(name)) or "").strip()
        if value:
            ordered.append(Path(os.path.expandvars(value)))
    for raw in listed if isinstance(listed, list) else []:
        ordered.append(Path(os.path.expandvars(str(raw))))
    for name in commands if isinstance(commands, list) else []:
        which = shutil.which(str(name))
        if which:
            ordered.append(Path(which))

    found: list[Path] = []
    seen: set[str] = set()
    for item in ordered:
        _push(found, seen, item)
    return found


def find_browser(platform: str | None = None) -> Path | None:
    found = browser_candidates(platform)
    return found[0] if found else None


def headless_sandbox_flags(platform: str | None = None) -> list[str]:
    """无头启动必须补的沙箱开关：仅非 Windows 加。

    统信 / 麒麟等发行版的默认内核关掉了非特权 user namespace、镜像常以 root
    运行、``/dev/shm`` 也很小；缺这两个开关时 Chromium 起不来，表现为
    ``CDP not reachable``，与「没装浏览器」同一个可见结果。Windows 沙箱本身
    正常且没有 ``/dev/shm``，不加（保持已验证行为）。
    """
    if _platform_family(platform) == "win32":
        return []
    flags = browser_spec().get("sandbox_flags_non_windows")
    return [str(item) for item in flags] if isinstance(flags, list) else []

