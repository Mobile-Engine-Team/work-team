# -*- coding: utf-8 -*-
"""合并往返验证：一条命令同时完成「校验 + 残留扫描 + 预览检查」。

改完多个文件后（新增/定制图标、改模板、改预览），只跑这一条命令即可
确认全部合格，无需分步多次命令往返。

用法:
    python check_all.py                          # 默认检查 当前工作空间/icon-system
    python check_all.py <icon-system目录>         # 指定 icon-system 根目录（自动找 icons/ 与 preview.html）
    python check_all.py <icons目录>               # 直接指定 icons 目录（preview.html 取上级目录）
    python check_all.py <目录> <主题色>            # 指定主题色（不传则自动从图标推断）

默认目标:
    不传目录时默认检查「当前工作空间」下的 icon-system/（与 build_icons.py 默认输出一致）。
    工作空间解析优先级: 环境变量 MOBILEWORK_WORKSPACE / OPENCODE_WORKSPACE → 当前工作目录 cwd。

三段检查（合并往返，一条命令出全部结果）:
    [1/3] 校验:     复用 validate_svg.py 规则
                    XML 合法性 / viewBox=0 0 24 24 / stroke-width=2 /
                    linecap+linejoin=round / 全部 stroke/fill == 主题色
    [2/3] 残留扫描: 占位符 {{THEME_COLOR}} 残留（ERROR）
                    模板未生成：模板库有但输出目录缺（WARN，提示重跑 build_icons.py）
                    陈旧图标：输出目录有但模板库无（WARN，手写图标需确认）
                    分类目录集合不一致（WARN）
    [3/3] 预览检查: preview.html 存在、内联 <svg> 数量 == 图标总数、
                    预览图标名与磁盘文件一一对账、预览页无占位符残留

退出码: 0 = 全部通过（可交付）；1 = 存在问题（先修复再交付）。
"""
import os
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SKILL_ROOT = Path(__file__).resolve().parents[1]
TEMPLATES_DIR = SKILL_ROOT / "assets" / "templates"
PLACEHOLDER = "{{THEME_COLOR}}"

# 工作空间解析优先级: 环境变量 → cwd（MobileWork 会话中 cwd 即当前工作空间）
WORKSPACE_ENV_VARS = ("MOBILEWORK_WORKSPACE", "OPENCODE_WORKSPACE")


def resolve_workspace() -> str:
    """返回当前工作空间根目录（与 build_icons.py 的默认输出逻辑保持一致）。"""
    import os
    for var in WORKSPACE_ENV_VARS:
        v = os.environ.get(var, "").strip()
        if v and os.path.isdir(v):
            return os.path.abspath(v)
    return os.path.abspath(os.getcwd())

# 复用 validate_svg.py 的校验函数（同目录 import，不会触发其 main）
sys.path.insert(0, str(Path(__file__).resolve().parent))
import validate_svg  # noqa: E402

# 手绘分类：领域图标不沉淀模板，每次运行由 LLM 手绘到 icons/domain/，
# 该目录图标不参与模板↔输出对账（与 build_icons.py 约定一致）。
HAND_DRAWN_CATS = {"domain"}


def resolve_targets(target: str):
    """解析目标目录，返回 (icons_dir, 提示文字)。"""
    p = Path(target).resolve()
    if (p / "icons").is_dir():
        return p / "icons", f"{p}（icon-system 根目录）"
    return p, f"{p}（icons 目录）"


def infer_theme_color(icons_dir: Path):
    """从 icons 目录任一 svg 推断主题色，找不到返回 None。"""
    for f in sorted(icons_dir.rglob("*.svg")):
        try:
            m = re.search(r'(?:stroke|fill)="(#[0-9A-Fa-f]{3,8})"',
                          f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if m:
            return validate_svg.normalize_hex(m.group(1))
    return None


def section(title):
    print(f"\n===== {title} =====")


def run_validation(icons_dir: Path, theme_color: str):
    """[1/3] 校验全部 SVG，返回失败文件数。"""
    section("1/3 SVG 校验（validate_svg 规则）")
    files = sorted(icons_dir.rglob("*.svg"))
    if not files:
        print(f"未找到 SVG 文件: {icons_dir}")
        return 1
    fails = 0
    for f in files:
        issues = validate_svg.validate_svg(f, theme_color)
        rel = f.relative_to(icons_dir)
        if issues:
            fails += 1
            print(f"[FAIL] {rel}")
            for i in issues:
                print(f"       - {i}")
        else:
            print(f"[ OK ] {rel}")
    print(f"校验结果: {len(files) - fails}/{len(files)} 通过, {fails} 失败")
    return fails


def run_scan(icons_dir: Path):
    """[2/3] 残留扫描，返回 (info 数, warn 数, error 数)。"""
    section("2/3 残留扫描（模板 ↔ 输出 ↔ 占位符）")
    infos, warnings, errors = [], [], []

    # a) 占位符残留：输出 svg 仍含 {{THEME_COLOR}} = 手动复制模板未替换（ERROR）
    for f in sorted(icons_dir.rglob("*.svg")):
        try:
            content = f.read_text(encoding="utf-8")
        except Exception as e:
            errors.append(f"无法读取 {f}: {e}")
            continue
        if PLACEHOLDER in content:
            errors.append(
                f"占位符残留: {f.relative_to(icons_dir)} 仍含 {PLACEHOLDER}"
                f"（模板未替换，请重跑 build_icons.py）"
            )

    # b/c) 模板 ↔ 输出 按分类目录对账
    def svg_names(d):
        names = {}
        if d.is_dir():
            for folder in sorted(d.iterdir()):
                if folder.is_dir():
                    got = {p.name for p in folder.glob("*.svg")}
                    if got:
                        names[folder.name] = got
        return names

    template_sets = svg_names(TEMPLATES_DIR)
    out_sets = svg_names(icons_dir)

    # 手绘分类（domain）不参与模板↔输出对账：领域图标由 LLM 手绘，无模板
    for cat in sorted(set(template_sets) | set(out_sets)):
        if cat in HAND_DRAWN_CATS:
            if out_sets.get(cat):
                infos.append(
                    f"手绘分类 '{cat}': {len(out_sets[cat])} 个手绘图标"
                    f"（不沉淀模板，按 SKILL.md 规则属正常）"
                )
            continue
        tpl = template_sets.get(cat, set())
        out = out_sets.get(cat, set())
        # 模板未生成：提示级别（领域图标按需生成、部分生成属正常；全量生成后应消失）
        for name in sorted(tpl - out):
            infos.append(
                f"模板未生成: {cat}/{name} 在模板库但不在输出目录"
                f"（新增模板后请重跑 build_icons.py；领域图标可按需生成）"
            )
        # 陈旧图标：输出有但模板无——需人工确认是否手写定制
        for name in sorted(out - tpl):
            warnings.append(
                f"陈旧图标: {cat}/{name} 在输出目录但不在模板库"
                f"（若为手写定制图标请保留并在模板库归档，否则清理）"
            )
    # 目录名本身不一致（手绘分类豁免：domain 无模板属正常）
    dir_mismatch = sorted((set(template_sets) ^ set(out_sets)) - HAND_DRAWN_CATS)
    for cat in dir_mismatch:
        where = "模板库有、输出无" if cat in template_sets else "输出有、模板库无"
        warnings.append(f"分类目录不一致: '{cat}'（{where}）")

    for i in infos:
        print(f"[INFO] {i}")
    for w in warnings:
        print(f"[WARN] {w}")
    for e in errors:
        print(f"[ERROR] {e}")
    if not infos and not warnings and not errors:
        print("[ OK ] 无占位符残留，模板与输出完全一致")
    print(f"残留扫描: {len(infos)} 个提示, {len(warnings)} 个警告, {len(errors)} 个错误")
    return len(infos), len(warnings), len(errors)


def run_preview(icons_dir: Path, total_icons: int):
    """[3/3] 预览检查，返回问题列表。"""
    section("3/3 预览检查（preview.html 对账）")
    issues = []
    preview = icons_dir.parent / "preview.html"
    if not preview.is_file():
        return [f"预览页缺失: {preview}（请运行 build_icons.py 生成）"]
    html = preview.read_text(encoding="utf-8")

    if PLACEHOLDER in html:
        issues.append(f"预览页含占位符残留 {PLACEHOLDER}")

    inline = len(re.findall(r"<svg[\s>]", html))
    if inline != total_icons:
        issues.append(f"预览内联 SVG 数量 {inline} != 图标总数 {total_icons}")

    names_in_preview = set(re.findall(r'<div class="name">([^<]+)</div>', html))
    names_on_disk = {p.name[:-4] for p in icons_dir.rglob("*.svg")}
    missed = sorted(names_on_disk - names_in_preview)
    extra = sorted(names_in_preview - names_on_disk)
    if missed:
        issues.append(f"预览缺少图标（磁盘有但预览无）: {', '.join(missed)}")
    if extra:
        issues.append(f"预览多出图标（预览有但磁盘无）: {', '.join(extra)}")

    for i in issues:
        print(f"[FAIL] {i}")
    if not issues:
        print(f"[ OK ] 预览页存在，内联 {inline} 个 SVG，与磁盘 {total_icons} 个图标完全对账")
    return issues


def main():
    args = [a for a in sys.argv[1:] if a]
    theme_color = None
    target = os.path.join(resolve_workspace(), "icon-system")

    # 解析: 可选位置参数 目录 / 主题色
    rest = list(args)
    if rest and re.fullmatch(r"#[0-9a-fA-F]{3,8}", rest[-1]):
        theme_color = rest.pop().strip()
    if rest:
        target = rest.pop(0)
    if rest:
        print(f"忽略多余参数: {rest}")
    if theme_color:
        theme_color = validate_svg.normalize_hex(theme_color)

    icons_dir, target_note = resolve_targets(target)
    if not icons_dir.is_dir():
        sys.exit(f"错误: 图标目录不存在 {icons_dir}（参数应为 icon-system 根目录或 icons 目录）")

    # 主题色推断
    if not theme_color:
        theme_color = infer_theme_color(icons_dir)
        if not theme_color:
            sys.exit("错误: 无法从图标目录推断主题色，请作为第二参数传入，如 #EA580C")
        print(f"目标: {target_note} · 自动推断主题色 {theme_color}")
    else:
        print(f"目标: {target_note} · 指定主题色 {theme_color}")

    total_icons = len(list(icons_dir.rglob("*.svg")))
    print(f"图标总数: {total_icons} 个")

    # 三段合并往返
    fail_count = run_validation(icons_dir, theme_color)
    info_count, warn_count, err_count = run_scan(icons_dir)
    preview_issues = run_preview(icons_dir, total_icons)

    total_problems = fail_count + err_count + len(preview_issues)
    section("汇总")
    verdict = "PASS（可交付）" if total_problems == 0 else f"FAIL（共 {total_problems} 个问题，先修复再交付）"
    print(f"校验: {'PASS' if fail_count == 0 else f'FAIL ({fail_count})'} · "
          f"残留: {'PASS' if err_count == 0 else f'FAIL ({err_count})'} · "
          f"预览: {'PASS' if not preview_issues else f'FAIL ({len(preview_issues)})'}"
          f"（另 {warn_count} 个警告、{info_count} 个提示）")
    print(f"结论: {verdict}")
    sys.exit(1 if total_problems else 0)


if __name__ == "__main__":
    main()
