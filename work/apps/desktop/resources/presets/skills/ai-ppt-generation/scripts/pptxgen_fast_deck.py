"""OPT-TE-05：快速档 PptxGenJS 导出入口（Python 包装 node）。

壳几何：themes/shell_geometry.json（由 build_shell_geometry.py 从 themes+shells 抽出）。
内容槽：outline + layout/page_N.json 的 layout_mode → scripts/pptxgen/layouts.mjs。

评估通过前保留 html2pptx 路径；本入口由 assemble_html_deck --engine pptxgen 调用。
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
PPTXGEN_DIR = Path(__file__).resolve().parent / "pptxgen"
ENTRY = PPTXGEN_DIR / "pptxgen_fast_deck.mjs"


def host_font() -> str:
    scripts = Path(__file__).resolve().parent
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    from html2pptx.host_font import host_ea_font

    return host_ea_font()


def ensure_deps() -> None:
    mod = PPTXGEN_DIR / "node_modules" / "pptxgenjs"
    if mod.is_dir():
        return
    npm = shutil.which("npm")
    if not npm:
        raise SystemExit("ERROR: 缺少 npm，无法安装 pptxgenjs")
    subprocess.check_call([npm, "install", "--omit=dev"], cwd=str(PPTXGEN_DIR))


def export_fast_pptx(project: Path, template: str, dest: Path, font: str | None = None) -> Path:
    if not ENTRY.is_file():
        raise SystemExit(f"ERROR: 缺少 {ENTRY}")
    ensure_deps()
    node = shutil.which("node")
    if not node:
        raise SystemExit("ERROR: 缺少 node，无法运行 PptxGenJS")
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        node,
        str(ENTRY),
        "--project",
        str(project),
        "--template",
        template,
        "--out",
        str(dest),
        "--font",
        font or host_font(),
    ]
    subprocess.check_call(cmd, cwd=str(PPTXGEN_DIR))
    if not dest.is_file() or dest.stat().st_size == 0:
        raise SystemExit(f"ERROR: PptxGenJS 未写出 {dest}")
    return dest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--template", required=True)
    parser.add_argument("--out", default="")
    parser.add_argument("--font", default="")
    args = parser.parse_args()
    project = Path(args.project)
    dest = Path(args.out) if args.out else project / ".temp" / "deck.pptx"
    export_fast_pptx(project, args.template, dest, args.font or None)
    print(f"OK: {dest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
