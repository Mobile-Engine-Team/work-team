#!/usr/bin/env python3
"""
SVG 图标批量校验器 - mobile-icon-system-design 技能配套脚本

校验规则：
1. XML 合法性（必须能解析）
2. 视图规范（viewBox 必须为 0 0 24 24）
3. 描边规范（描边图标 stroke-width 必须为 2）
4. 主题色一致性（所有描边/填充色值必须等于指定主题色 —— 图标按领域主题色直接着色）

用法:
    python validate_svg.py <icons目录> <主题色>
    python validate_svg.py <icons 目录绝对路径> #EA580C
"""

import sys
import re
import xml.etree.ElementTree as ET
from pathlib import Path

EXPECTED_VIEWBOX = "0 0 24 24"

# 颜色值模式：#hex（3/4/6/8 位）
HEX_COLOR = re.compile(
    r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$"
)
ALLOWED_NON_COLOR = {"none", ""}


def normalize_hex(value: str) -> str:
    """统一 #hex 格式：小写、3 位展开为 6 位。"""
    v = value.strip().lower()
    if not v.startswith("#") or not HEX_COLOR.match(v):
        return v
    body = v[1:]
    if len(body) in (3, 4):
        body = "".join(ch * 2 for ch in body)
    if len(body) == 8:
        body = body[:6]  # 忽略 alpha
    return "#" + body


def validate_svg(path: Path, theme_color: str) -> list[str]:
    """校验单个 SVG，返回问题列表（空列表 = 通过）"""
    issues = []
    try:
        tree = ET.parse(str(path))
        root = tree.getroot()
    except ET.ParseError as e:
        return [f"XML 解析失败: {e}"]

    ns = {"svg": "http://www.w3.org/2000/svg"}
    root_tag = root.tag.rsplit("}", 1)[-1]
    if root_tag != "svg":
        return [f"根元素不是 <svg>，而是 <{root_tag}>"]

    # viewBox 校验
    vb = root.get("viewBox")
    if vb != EXPECTED_VIEWBOX:
        issues.append(f"viewBox 应为 '{EXPECTED_VIEWBOX}'，实际为 '{vb}'")

    # 元素统计
    svg_elems = list(root.iter())
    has_path = any(e.tag.rsplit("}", 1)[-1] == "path" for e in svg_elems)
    has_circle = any(e.tag.rsplit("}", 1)[-1] == "circle" for e in svg_elems)
    has_shape = has_path or has_circle
    if not has_shape:
        issues.append("未找到任何 <path> 或 <circle> 元素")

    # 描边宽度：非实心图标必须 stroke-width=2
    sw = root.get("stroke-width")
    fill = root.get("fill")
    is_filled = fill is not None and fill.strip().lower() != "none" and sw is None
    if not is_filled and sw != "2":
        issues.append(f"描边图标 stroke-width 应为 '2'，实际为 '{sw}'")

    # 实心图标应无 stroke 参数
    if is_filled and root.get("stroke") is not None:
        issues.append("实心图标（fill=主题色 且无 stroke-width）不应带 stroke 属性")

    # 主题色一致性（核心）：
    #   所有 stroke/fill 的值要么是 none/空，要么必须等于指定主题色
    #   校验范围含所有子元素，防漏网
    for elem in svg_elems:
        for attr in ("stroke", "fill"):
            val = elem.get(attr)
            if val is None:
                continue
            stripped = val.strip()
            if stripped == "" or stripped.lower() in ALLOWED_NON_COLOR:
                continue
            if not HEX_COLOR.match(stripped):
                issues.append(
                    f"{attr}={val} 不是合法颜色值（应为 #hex 或 none）"
                )
            elif normalize_hex(stripped) != normalize_hex(theme_color):
                issues.append(
                    f"{attr}={val} 与主题色 {theme_color} 不一致"
                    f"（整套图标必须统一为领域主题色）"
                )

    # 线帽线连接
    cap = root.get("stroke-linecap")
    join = root.get("stroke-linejoin")
    if not is_filled:
        if cap != "round":
            issues.append(f"描边图标 stroke-linecap 应为 'round'，实际为 '{cap}'")
        if join != "round":
            issues.append(f"描边图标 stroke-linejoin 应为 'round'，实际为 '{join}'")

    return issues


def main():
    if len(sys.argv) not in (2, 3):
        print("用法: python validate_svg.py <icons目录> [主题色如 #EA580C]")
        sys.exit(1)

    icons_dir = Path(sys.argv[1])
    theme_color = sys.argv[2] if len(sys.argv) == 3 else "#EA580C"
    if not HEX_COLOR.match(theme_color.strip()):
        print(f"错误: 主题色格式应为 #hex，实际为 '{theme_color}'")
        sys.exit(1)

    if not icons_dir.is_dir():
        print(f"错误: 目录不存在 {icons_dir}")
        sys.exit(1)

    files = sorted(icons_dir.rglob("*.svg"))
    if not files:
        print(f"未找到 SVG 文件: {icons_dir}")
        sys.exit(1)

    total_fail = 0
    print(f"校验 {len(files)} 个 SVG 文件（主题色 {theme_color}）...\n")
    for f in files:
        issues = validate_svg(f, theme_color)
        rel = f.relative_to(icons_dir)
        if issues:
            total_fail += 1
            print(f"[FAIL] {rel}")
            for i in issues:
                print(f"       - {i}")
        else:
            print(f"[ OK ] {rel}")

    print(f"\n结果: {len(files) - total_fail}/{len(files)} 通过, {total_fail} 失败")
    sys.exit(1 if total_fail else 0)


if __name__ == "__main__":
    main()
