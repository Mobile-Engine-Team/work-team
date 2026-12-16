#!/usr/bin/env python3
"""MobileWork 运行产物审阅器：离线 HTML 或只监听本机的反馈服务。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafetyError, atomic_write, find_runs, generate_review_html, load_previous_iteration, make_review_server, read_feedback, read_json, safe_root
    from scripts.reporting import find_runs, generate_review_html, load_previous_iteration, make_review_server, read_feedback, read_json
    from scripts.safety import SafetyError, atomic_write, safe_root


if __name__ != "__main__":
    _load_runtime()


import argparse
import sys
import webbrowser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


# 保留调用方已使用的函数入口。
def generate_html(*args, **kwargs):
    return generate_review_html(*args, **kwargs)


def main() -> int:
    parser = SafeParser(description=__doc__)
    parser.add_argument("workspace", type=Path)
    parser.add_argument("--skill-name", "-n")
    parser.add_argument("--benchmark", type=Path)
    parser.add_argument("--previous-workspace", type=Path)
    parser.add_argument("--static", type=Path, metavar="OUTPUT")
    parser.add_argument("--port", "-p", type=int, default=0, help="本机端口；默认自动分配")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        root = safe_root(args.workspace)
        name = args.skill_name or root.name
        runs = find_runs(root)
        previous = load_previous_iteration(args.previous_workspace) if args.previous_workspace else None
        benchmark = None
        if args.benchmark:
            source = args.benchmark.absolute()
            benchmark = read_json(safe_root(source.parent), source.name)
            if not isinstance(benchmark, dict):
                raise SafetyError("benchmark: expected-object")
        if args.static:
            output = args.static.absolute()
            page = generate_review_html(runs, name, previous, benchmark, feedback=read_feedback(root))
            atomic_write(safe_root(output.parent), output.name, page.encode())
            print("离线审阅页已生成；反馈需在页面中导出。")
            return 0
        if not 0 <= args.port <= 65535:
            raise SafetyError("server: invalid-port")
        server = make_review_server(root, runs, name, previous, benchmark, port=args.port)
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"审阅服务：{url}", flush=True)
        print("反馈保存到工作空间 feedback.json。按 Ctrl+C 关闭服务。", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0
    except (SafetyError, ValueError, OSError):
        print("审阅页生成失败：输入不安全、格式错误、端口占用或目标不可写。", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
