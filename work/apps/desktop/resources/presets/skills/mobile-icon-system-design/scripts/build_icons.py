# -*- coding: utf-8 -*-
"""一键构建图标系统：从模板库生成指定领域主题色全套图标 + 校验 + 生成预览页。

用法:
    python build_icons.py --domain cooking     # 按领域名取主题色
    python build_icons.py --color #15803D      # 直接指定主题色
    python build_icons.py --domain fitness --out D:/myapp/icons --name "健康App"

选项:
    --domain   领域名: cooking/fitness/baby/finance/education/general（也可自定义）
    --color    主题色（可选，优先于 --domain 之外的自动取色）
    --out      输出目录（默认: 当前工作空间/icon-system/icons）
    --name     App 名称（用于预览页标题，可选）
    --preview  仅重新生成预览页（不重新生成图标，需 --out 指向已生成的 icons 目录）

默认输出位置:
    final产物默认保存到「当前工作空间」下的 icon-system/（icons/ + preview.html）。
    工作空间解析优先级: 环境变量 MOBILEWORK_WORKSPACE / OPENCODE_WORKSPACE → 当前工作目录 cwd。
    在 MobileWork 会话中运行时，cwd 即当前工作空间，产物不会散落到技能目录或其他位置。

改完多个文件后（如新增定制图标），用 scripts/check_all.py 一条命令合并往返验证：
    python check_all.py <icon-system目录> [主题色]   # 校验 + 残留扫描 + 预览检查，见 SKILL.md Step 5
"""
import argparse
import os
import re
import shutil
import sys

SKILL_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES_DIR = os.path.join(SKILL_ROOT, "assets", "templates")
VALIDATE_SCRIPT = os.path.join(SKILL_ROOT, "scripts", "validate_svg.py")

# 工作空间解析优先级: 环境变量 → cwd（MobileWork 会话中 cwd 即当前工作空间）
WORKSPACE_ENV_VARS = ("MOBILEWORK_WORKSPACE", "OPENCODE_WORKSPACE")


def resolve_workspace():
    """返回当前工作空间根目录。

    final产物默认保存到当前工作空间下的 icon-system/。
    优先取环境变量 MOBILEWORK_WORKSPACE / OPENCODE_WORKSPACE（存在且为目录时），
    否则回退到进程当前工作目录（在 MobileWork 会话中即用户的工作空间）。
    """
    for var in WORKSPACE_ENV_VARS:
        v = os.environ.get(var, "").strip()
        if v and os.path.isdir(v):
            return os.path.abspath(v)
    return os.path.abspath(os.getcwd())


def default_icon_system_dir():
    """默认 icon-system 输出目录: <当前工作空间>/icon-system。"""
    return os.path.join(resolve_workspace(), "icon-system")

# 领域 → 主题色（与 references/domain-theme-color.md 保持一致）
DOMAIN_COLORS = {
    "cooking": "#EA580C",
    "fitness": "#15803D",
    "baby": "#D97706",
    "finance": "#1D4ED8",
    "education": "#6D28D9",
    "general": "#111827",
}
DOMAIN_NAMES = {
    "cooking": "烹饪",
    "fitness": "健身",
    "baby": "母婴",
    "finance": "金融",
    "education": "教育",
    "general": "通用",
}

SECTION_TITLES = {
    "navigation": "导航图标 nav-*",
    "actions": "操作图标 act-*",
    "status": "状态图标 status-*",
    "domain": "领域图标 domain-*",
}
SECTION_NOTES = {
    "navigation": "对称、静态、低动势",
    "actions": "允许非对称动势，暗示可执行",
    "status": "闭合环 + 确定符号，语义由图形传达",
    "domain": "领域专属图标，默认 6 个，按领域手绘",
}

PLACEHOLDER = "{{THEME_COLOR}}"


def normalize_hex(hex_str):
    """归一化 hex 颜色（3/4/6/8 位），返回大写 6 位或 None。"""
    m = re.fullmatch(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})", hex_str)
    if not m:
        return None
    v = m.group(1)
    if len(v) in (3, 4):
        v = "".join(c * 2 for c in v)
    return "#" + v[:6].upper()


# 手绘分类：领域图标不沉淀模板，由 LLM 每次运行按网格纪律手绘到 icons/domain/，
# 构建脚本不生成、模板对账不检查该目录（见 SKILL.md「领域图标不沉淀模板」）。
HAND_DRAWN_CATS = {"domain"}


def generate_icons(theme_color, out_dir):
    """从模板库生成全套图标，返回生成的文件列表。

    空模板目录（如手绘分类 domain/）自动跳过，不生成空目录；
    领域图标由 LLM 单独手绘写入 icons/domain/。
    """
    os.makedirs(out_dir, exist_ok=True)
    generated = []
    for folder in sorted(os.listdir(TEMPLATES_DIR)):
        src_folder = os.path.join(TEMPLATES_DIR, folder)
        if not os.path.isdir(src_folder):
            continue
        src_svgs = [f for f in os.listdir(src_folder) if f.endswith(".svg")]
        if not src_svgs:
            # 空模板目录：不生成空输出目录（领域图标手绘，不沉淀模板）
            continue
        dst_folder = os.path.join(out_dir, folder)
        os.makedirs(dst_folder, exist_ok=True)
        for fname in src_svgs:
            with open(os.path.join(src_folder, fname), "r", encoding="utf-8") as f:
                content = f.read()
            content = content.replace(PLACEHOLDER, theme_color.upper())
            dst_path = os.path.join(dst_folder, fname)
            with open(dst_path, "w", encoding="utf-8", newline="") as f:
                f.write(content)
            generated.append(os.path.relpath(dst_path, out_dir))
    return generated


def run_validation(icons_dir, theme_color):
    """调用 validate_svg.py 校验，返回 (ok, output)。"""
    import subprocess
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    proc = subprocess.run(
        [sys.executable, VALIDATE_SCRIPT, icons_dir, theme_color],
        capture_output=True, text=True, encoding="utf-8", env=env,
    )
    return proc.returncode == 0, proc.stdout + proc.stderr


def build_preview(icons_dir, out_path, theme_color, domain_label, app_name, total):
    """生成直接着色预览页（内联全部 SVG，无切换按钮）。"""
    def read_svg(rel_path):
        with open(rel_path, "r", encoding="utf-8") as f:
            content = f.read()
        content = re.sub(r'\s*width="\d+(\.\d+)?"\s*', " ", content)
        content = re.sub(r'\s*height="\d+(\.\d+)?"\s*', " ", content)
        content = re.sub(r"<\?xml[^>]*\?>\s*", "", content)
        return content.strip()

    sections = []
    for folder in sorted(os.listdir(icons_dir)):
        folder_path = os.path.join(icons_dir, folder)
        if not os.path.isdir(folder_path):
            continue
        svgs = sorted(f for f in os.listdir(folder_path) if f.endswith(".svg"))
        if not svgs:
            continue
        title = SECTION_TITLES.get(folder, f"{folder} 图标")
        note = SECTION_NOTES.get(folder, "")
        cards = []
        for fname in svgs:
            name = fname[:-4]
            svg = read_svg(os.path.join(folder_path, fname))
            cards.append(
                f'    <div class="tile">\n      <span>{svg}</span>\n'
                f'      <div class="name">{name}</div>\n    </div>'
            )
        cards_joined = "\n      ".join(cards)
        sections.append(
            f'  <section>\n'
            f'    <div class="sec-head"><span class="sec-title">{title}</span>'
            f'<span class="sec-note">{note}</span></div>\n'
            f'    <div class="grid">\n'
            f'      {cards_joined}\n'
            f'    </div>\n  </section>'
        )

    title_text = f"{app_name} · {domain_label}主题" if app_name else f"{domain_label}主题图标"
    sections_joined = "\n\n  ".join(sections)
    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{title_text} · {theme_color}</title>
<style>
  * {{ margin:0; padding:0; box-sizing:border-box; }}
  body {{
    font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    background:#FAFAF8; color:#111827;
    padding:48px 24px 80px; -webkit-font-smoothing:antialiased;
  }}
  .wrap {{ max-width:1080px; margin:0 auto; }}
  header {{ border-bottom:2px solid {theme_color}; padding-bottom:24px; margin-bottom:40px; }}
  .kicker {{ font-size:12px; letter-spacing:.22em; text-transform:uppercase; color:#6B7280; margin-bottom:10px; }}
  h1 {{ font-size:36px; font-weight:700; letter-spacing:-.02em; }}
  h1 em {{ font-style:normal; color:{theme_color}; }}
  .theme-chip {{
    display:inline-block; margin-top:14px; padding:6px 14px; border-radius:999px;
    background:{theme_color}; color:#FFFFFF; font-size:13px; font-weight:600;
  }}
  section {{ margin-bottom:52px; }}
  .sec-head {{ display:flex; align-items:baseline; gap:16px; margin-bottom:24px; }}
  .sec-title {{ font-size:20px; font-weight:700; }}
  .sec-note {{ font-size:13px; color:#6B7280; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(132px,1fr)); gap:16px; }}
  .tile {{
    background:#FFFFFF; border:1px solid #E5E7EB; border-radius:14px;
    padding:22px 12px 16px; text-align:center; transition:box-shadow .18s ease,transform .18s ease;
  }}
  .tile:hover {{ box-shadow:0 8px 28px rgba(0,0,0,.08); transform:translateY(-2px); }}
  .tile svg {{ width:32px; height:32px; display:inline-block; }}
  .tile .name {{ margin-top:14px; font-size:13px; font-weight:600; color:#111827; }}
  .demo-note {{ margin-top:36px; padding:20px 24px; border:1px dashed {theme_color}; border-radius:14px; font-size:13px; line-height:1.9; color:#6B7280; background:#FFFFFF; }}
  .demo-note code {{ font-family:ui-monospace,Consolas,monospace; font-size:12px; background:#F3F4F6; padding:2px 6px; border-radius:6px; color:{theme_color}; }}
  footer {{ border-top:1px solid #E5E7EB; padding-top:24px; color:#6B7280; font-size:13px; }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="kicker">Mobile Icon System · 移动端图标系统</div>
    <h1>{title_text}</h1>
    <div class="theme-chip">主题色 {theme_color}</div>
  </header>

  {sections_joined}

  <div class="demo-note">
    <b>说明：</b>图标按领域主题色 <code>{theme_color}</code> 直接着色，无主题切换、无 CSS 变量层。
    SVG 文件即最终形态（<code>stroke="{theme_color}"</code>），共 {total} 个图标，直接交付即可使用。
  </div>

  <footer>Mobile Icon System — {total} 个图标 · 网格 24×24 / 描边 2px / 主题色 {theme_color}</footer>
</div>
</body>
</html>
"""
    with open(out_path, "w", encoding="utf-8", newline="") as f:
        f.write(html)
    return html.count("<svg ")


def main():
    parser = argparse.ArgumentParser(description="一键构建领域主题色图标系统")
    parser.add_argument("--domain", help="领域名: " + "/".join(DOMAIN_COLORS.keys()))
    parser.add_argument("--color", help="主题色（直接指定，如 #15803D）")
    parser.add_argument("--out", help="图标输出目录（默认: ./icon-system/icons）")
    parser.add_argument("--name", default="", help="App 名称（预览页标题用）")
    parser.add_argument("--preview", action="store_true", help="仅重新生成预览页")
    args = parser.parse_args()

    # 解析主题色
    if args.preview:
        icons_dir = args.out or os.path.join(default_icon_system_dir(), "icons")
        theme_color = None
        for folder in sorted(os.listdir(icons_dir)):
            fp = os.path.join(icons_dir, folder)
            if os.path.isdir(fp):
                for f in os.listdir(fp):
                    if f.endswith(".svg"):
                        with open(os.path.join(fp, f), "r", encoding="utf-8") as fh:
                            m = re.search(r'(?:stroke|fill)="(#[0-9A-Fa-f]{3,8})"', fh.read())
                        if m:
                            theme_color = normalize_hex(m.group(1))
                        break
                if theme_color:
                    break
        if not theme_color:
            sys.exit("错误: 无法从图标目录推断主题色，请用 --color 指定")
        domain_label = "当前"
        total = len([f for _, _, fs in os.walk(icons_dir) for f in fs if f.endswith(".svg")])
        build_preview(icons_dir, os.path.join(os.path.dirname(icons_dir), "preview.html"),
                      theme_color, domain_label, args.name, total)
        print(f"预览页已生成: {os.path.join(os.path.dirname(icons_dir), 'preview.html')}（{total} 个图标, 主题色 {theme_color}）")
        return

    # 生成模式
    if not args.color:
        if not args.domain:
            sys.exit("错误: 需要 --domain 或 --color")
        key = args.domain.lower().strip()
        if key not in DOMAIN_COLORS:
            sys.exit(f"错误: 未知领域 '{key}'，可用: {', '.join(DOMAIN_COLORS)}；或直接用 --color 指定色值")
        theme_color = DOMAIN_COLORS[key]
        domain_label = DOMAIN_NAMES[key]
    else:
        theme_color = normalize_hex(args.color.strip())
        if not theme_color:
            sys.exit(f"错误: 非法色值 '{args.color}'，应为 #rgb/#rrggbb 格式")
        domain_label = "自定义"

    out_dir = os.path.abspath(args.out or os.path.join(default_icon_system_dir(), "icons"))
    print(f"[1/3] 从模板库生成图标 → {out_dir} (主题色 {theme_color}) ...")
    generated = generate_icons(theme_color, out_dir)
    print(f"      生成 {len(generated)} 个 SVG")
    print(f"      提示: 领域图标不沉淀模板，默认手绘 6 个到 {os.path.join(out_dir, 'domain')}/（见 SKILL.md 4.4）")

    print(f"[2/3] 校验主题色一致性 ...")
    ok, output = run_validation(out_dir, theme_color)
    print(output.strip())
    if not ok:
        sys.exit("校验失败，请检查输出。")

    preview_path = os.path.join(os.path.dirname(out_dir), "preview.html")
    print(f"[3/3] 生成预览页 → {preview_path} ...")
    n = build_preview(out_dir, preview_path, theme_color, domain_label, args.name, len(generated))
    print(f"      内联 {n} 个 SVG")

    print(f"\n完成: {domain_label}主题 ({theme_color}) {len(generated)} 个图标")
    print(f"  图标目录: {out_dir}")
    print(f"  预览页:   {preview_path}")


if __name__ == "__main__":
    main()
