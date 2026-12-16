"""PPTX 东亚字体只写当前系统一个已安装的名字。

客户端没有随包中文字体。按系统在固定候选里取本机已安装的第一个，
检测不到就写该系统的默认名。不写 CSS 列表，不写方正，不内嵌字体文件。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

_CANDIDATES = {
    "win": ("Microsoft YaHei", "微软雅黑", "DengXian", "SimHei", "SimSun"),
    "darwin": ("PingFang SC", "Hiragino Sans GB", "STHeiti", "Songti SC"),
    "linux": (
        "Noto Sans CJK SC",
        "Noto Sans SC",
        "Source Han Sans SC",
        "Source Han Sans CN",
        "WenQuanYi Micro Hei",
        "WenQuanYi Zen Hei",
        "Droid Sans Fallback",
    ),
}

# 页面 CSS 回退栈。Windows / macOS 常用字在前；Linux 候选与 _CANDIDATES["linux"] 同序，
# 接在 Noto 之后、sans-serif 之前，避免只装了文泉驿或思源时浏览器落到 sans-serif。
CSS_FONT_STACK = (
    '"Microsoft YaHei", "微软雅黑", "PingFang SC", "Hiragino Sans GB", '
    '"STHeiti", "Songti SC", "Noto Sans CJK SC", "Noto Sans SC", '
    '"Source Han Sans SC", "Source Han Sans CN", '
    '"WenQuanYi Micro Hei", "WenQuanYi Zen Hei", "Droid Sans Fallback", '
    '"DengXian", "SimHei", "SimSun", sans-serif'
)

_FILE_PROBES = {
    "darwin": (
        ("/System/Library/Fonts/PingFang.ttc", "PingFang SC"),
        ("/System/Library/Fonts/Hiragino Sans GB.ttc", "Hiragino Sans GB"),
        ("/System/Library/Fonts/STHeiti Medium.ttc", "STHeiti"),
        ("/System/Library/Fonts/Supplemental/Songti.ttc", "Songti SC"),
    ),
    "linux": (
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "Noto Sans CJK SC"),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.otf", "Noto Sans CJK SC"),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", "Noto Sans CJK SC"),
        ("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "Noto Sans CJK SC"),
        ("/usr/share/fonts/opentype/source-han-sans/SourceHanSansSC-Regular.otf", "Source Han Sans SC"),
        ("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", "WenQuanYi Micro Hei"),
        ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "WenQuanYi Zen Hei"),
    ),
}


def host_platform(name: str | None = None) -> str:
    raw = (name or sys.platform or "").strip().lower()
    if raw.startswith("win"):
        return "win"
    if raw.startswith("darwin") or raw == "macos":
        return "darwin"
    return "linux"


def _windows_fonts() -> set[str]:
    found: set[str] = set()
    try:
        import winreg
    except ImportError:
        return found
    import re

    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            key = winreg.OpenKey(root, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")
        except OSError:
            continue
        with key:
            index = 0
            while True:
                try:
                    name, _, _ = winreg.EnumValue(key, index)
                except OSError:
                    break
                index += 1
                family = re.sub(
                    r"\s*\((TrueType|OpenType|PostScript|Bitmap|TrueTypeK)[^)]*\)$",
                    "",
                    name,
                    flags=re.I,
                )
                for one in family.split(" & "):
                    one = one.strip()
                    if one:
                        found.add(one)
    return found


def _fc_list_fonts() -> set[str]:
    found: set[str] = set()
    try:
        result = subprocess.run(
            ["fc-list", ":", "family"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return found
    for line in result.stdout.splitlines():
        family = line.split(":", 1)[0]
        for one in family.split(","):
            name = one.strip()
            if name:
                found.add(name)
    return found


def _file_probe_fonts(platform: str) -> set[str]:
    found: set[str] = set()
    for raw, name in _FILE_PROBES.get(platform, ()):
        if Path(raw).is_file():
            found.add(name)
    return found


def installed_font_names(platform: str | None = None) -> set[str]:
    plat = host_platform(platform)
    if plat == "win":
        return _windows_fonts()
    if plat == "darwin":
        return _file_probe_fonts("darwin")
    return _fc_list_fonts() | _file_probe_fonts("linux")


def host_ea_font(
    platform: str | None = None,
    installed: set[str] | None = None,
) -> str:
    plat = host_platform(platform)
    names = _CANDIDATES[plat]
    found = installed if installed is not None else installed_font_names(plat)
    if found:
        lower = {item.lower() for item in found}
        if "微软雅黑" in lower or "microsoft yahei ui" in lower:
            lower.add("microsoft yahei")
        for name in names:
            if name.lower() in lower:
                return name
    return names[0]
