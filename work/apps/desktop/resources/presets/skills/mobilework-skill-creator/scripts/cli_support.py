"""Safe, standard-library-only argument parsing and dependency diagnostics."""
from __future__ import annotations
import argparse
import importlib.util
import json
import sys

LEGACY_OPTIONS = {"--model", "--credential-env", "--mobilework-repo", "--opencode-bin", "--rg-bin", "--base-url", "--runtime-dir", "--num-workers", "--timeout"}


def diagnostic(rule, message):
    print(json.dumps({"status": "blocked", "error": rule, "message": message}, ensure_ascii=False))


class SafeParser(argparse.ArgumentParser):
    def error(self, message):
        diagnostic("invalid-arguments", "参数无效；请查看 --help。")
        raise SystemExit(2)


def reject_legacy_options(argv=None):
    if any(arg.split("=", 1)[0] in LEGACY_OPTIONS for arg in (sys.argv[1:] if argv is None else argv)):
        diagnostic("legacy-runtime-options-removed", "模型执行由宿主原生 task 完成；离线脚本不接受模型、认证或运行器参数。")
        raise SystemExit(2)


def guard_bootstrap():
    """Called after parsing, so help and syntax errors need no optional modules."""
    if importlib.util.find_spec("yaml") is None:
        diagnostic("missing-dependency-pyyaml", "当前 Python 缺少 PyYAML；请在宿主或独立虚拟环境安装后重试。")
        raise SystemExit(2)
    try:
        import yaml
    except (ImportError, OSError):
        diagnostic("unavailable-dependency-pyyaml", "当前 Python 无法加载 PyYAML。")
        raise SystemExit(2)
