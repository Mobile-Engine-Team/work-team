#!/usr/bin/env python3
"""将描述优化结果、触发评估集或基准数据写为 MobileWork 离线页面。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global MAX_FILE, SafetyError, atomic_write, read_json, render_template, safe_root, scan_text
    from scripts.reporting import MAX_FILE, read_json, render_template
    from scripts.safety import SafetyError, atomic_write, safe_root, scan_text


if __name__ != "__main__":
    _load_runtime()


import argparse
import json
import sys
from pathlib import Path

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))



def generate_html(data: dict, auto_refresh: bool = False, skill_name: str = "") -> str:
    """auto_refresh 参数保留兼容；离线报告以本次输入为准确快照。"""
    if not isinstance(data, dict):
        raise SafetyError("report: expected-object")
    return render_template("assets/eval_review.html", {"mode": "history", "skill_name": skill_name or data.get("skill_name", ""), "data": data})


def generate_eval_review_html(items: list[dict], skill_name: str = "") -> str:
    if not isinstance(items, list) or any(not isinstance(row, dict) or not isinstance(row.get("query"), str) or not isinstance(row.get("should_trigger"), bool) for row in items):
        raise SafetyError("eval-review: invalid-query-list")
    return render_template("assets/eval_review.html", {"mode": "queries", "skill_name": skill_name, "items": items})


def generate_benchmark_html(data: dict, skill_name: str = "") -> str:
    if not isinstance(data, dict):
        raise SafetyError("benchmark: expected-object")
    return render_template("assets/benchmark.html", {"skill_name": skill_name or data.get("skill_name", ""), "benchmark": data})


def main() -> int:
    parser = SafeParser(description=__doc__)
    parser.add_argument("input", help="JSON 文件，或 - 从标准输入读取")
    parser.add_argument("-o", "--output", help="离线 HTML 路径；省略时输出到标准输出")
    parser.add_argument("--skill-name", default="")
    parser.add_argument("--kind", choices=("history", "queries", "benchmark"), default="history")
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        if args.input == "-":
            raw = sys.stdin.buffer.read(MAX_FILE + 1)
            if len(raw) > MAX_FILE:
                raise SafetyError("input: file-size-limit")
            text = raw.decode("utf-8")
            scan_text(text)
            data = json.loads(text)
        else:
            source = Path(args.input).absolute()
            data = read_json(safe_root(source.parent), source.name)
        method = {"history": generate_html, "queries": generate_eval_review_html, "benchmark": generate_benchmark_html}[args.kind]
        page = method(data, skill_name=args.skill_name)
        if args.output:
            output = Path(args.output).absolute()
            atomic_write(safe_root(output.parent), output.name, page.encode())
            print("报告已生成。")
        else:
            sys.stdout.write(page)
        return 0
    except (SafetyError, ValueError, UnicodeError, OSError):
        print("报告生成失败：输入不安全、格式错误或目标不可写。", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
