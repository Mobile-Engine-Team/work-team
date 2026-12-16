"""把已经验证的文件快照写成可重复核验的技能归档。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafetyError, TREE_LIMIT, atomic_write, checked_tree, read_bytes, safe_root, validate_skill
    try:
        from .safety import SafetyError, TREE_LIMIT, atomic_write, checked_tree, read_bytes, safe_root
        from .quick_validate import validate_skill
    except ImportError:
        from safety import SafetyError, TREE_LIMIT, atomic_write, checked_tree, read_bytes, safe_root
        from quick_validate import validate_skill


if __name__ != "__main__":
    _load_runtime()

import argparse
import io
import zipfile
from pathlib import Path


def _package_skill_strict(skill_path, output_dir=None):
    root = safe_root(skill_path)
    output = safe_root(output_dir or Path.cwd())
    snapshot = checked_tree(root)
    valid, message = validate_skill(root)
    if not valid:
        raise SafetyError(message)
    if snapshot != checked_tree(root):
        raise SafetyError("concurrent-source-change")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for relative, data in snapshot.items():
            if relative.split("/", 1)[0] in {"tests", "evals"} and relative != "evals/evals.json":
                continue
            info = zipfile.ZipInfo(f"{root.name}/{relative}", date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100600 << 16
            archive.writestr(info, data)
    # Package bytes came exclusively from the validated in-memory snapshot.
    payload = buffer.getvalue()
    if len(payload) > TREE_LIMIT:
        raise SafetyError("archive-size-limit")
    atomic_write(output, root.name + ".skill", payload)
    if read_bytes(output, root.name + ".skill", TREE_LIMIT) != payload:
        raise SafetyError("archive-readback-mismatch")
    return output / (root.name + ".skill")


def package_skill(skill_path, output_dir=None):
    """Compatibility API: return None on a refused or failed package."""
    try:
        return _package_skill_strict(skill_path, output_dir)
    except (SafetyError, OSError):
        return None


def main() -> int:
    parser = SafeParser(description="打包 MobileWork 技能")
    parser.add_argument("skill_dir", type=Path)
    parser.add_argument("output_dir", nargs="?", type=Path)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        _package_skill_strict(args.skill_dir, args.output_dir)
        print("pass: 技能归档已生成")
        return 0
    except SafetyError as error:
        print(str(error))
        return 1
    except OSError:
        print("blocked: package-filesystem-error")
        return 1



if __name__ == "__main__":
    raise SystemExit(main())
