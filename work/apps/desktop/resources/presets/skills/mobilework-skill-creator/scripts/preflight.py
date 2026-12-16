"""只读报告依赖与文件 API 能力；不替代实际运行验收。"""
from __future__ import annotations
import importlib.util
import json
import platform
from pathlib import Path
import sqlite3
import sys

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).absolute().parents[1]))

from scripts.cli_support import SafeParser
from scripts.fs_types import SafetyError


def inspect_environment(root=None):
    from scripts import filesystem
    result = {"python": platform.python_version(), "platform": platform.system(),
              "pyyaml": importlib.util.find_spec("yaml") is not None,
              "sqlite_deserialize": hasattr(sqlite3.Connection, "deserialize"),
              "evidence": "read-only-preflight; runtime acceptance is separate"}
    try:
        result["capabilities"] = filesystem.platform_capabilities(root)
        capabilities = result["capabilities"]
        required = ["secure_file_api"]
        if capabilities.get("backend") == "posix":
            required.extend(("locks", "no_replace_rename"))
        elif capabilities.get("backend") == "windows":
            required.extend(("handle_operations", "private_acl", "process_lock"))
        missing = [key for key in required if not capabilities.get(key)]
        result["missing_file_capabilities"] = missing
        if root is not None:
            handle = filesystem.open_root(Path(root).absolute())
            filesystem.close(handle)
        result["status"] = "ready" if result["pyyaml"] and not missing else "blocked"
        result["sqlite_usage_capability"] = "available" if result["sqlite_deserialize"] else "blocked"
    except (SafetyError, OSError):
        result.update(status="blocked", error="unsupported-or-unavailable-filesystem")
    return result


def main():
    parser = SafeParser(description=__doc__)
    parser.add_argument("--root", type=Path)
    result = inspect_environment(parser.parse_args().root)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "ready" else 2


if __name__ == "__main__":
    raise SystemExit(main())
