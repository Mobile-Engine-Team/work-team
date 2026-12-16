"""核验技能布局、文件安全和展示元数据。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafetyError, SkillMetadataError, checked_tree, load_openai_document, read_skill_identity, safe_root, validate_interface
    try:
        from .safety import SafetyError, checked_tree, safe_root
        from .skill_metadata import SkillMetadataError, load_openai_document, read_skill_identity, validate_interface
    except ImportError:
        from safety import SafetyError, checked_tree, safe_root
        from skill_metadata import SkillMetadataError, load_openai_document, read_skill_identity, validate_interface


if __name__ != "__main__":
    _load_runtime()

import argparse
from pathlib import Path


def validate_skill(skill_path: str | Path) -> tuple[bool, str]:
    try:
        root = safe_root(skill_path)
        checked_tree(root)
        name, _, _, _ = read_skill_identity(root)
        if root.name != name:
            raise SkillMetadataError("name: 技能目录名与标识不一致")
        document = load_openai_document(root)
        validate_interface(root, document.get("interface"))
    except SafetyError as exc:
        return False, str(exc)
    except OSError:
        return False, "blocked: 文件系统检查失败"
    return True, "pass: 技能文件和展示元数据符合合同"


def main() -> int:
    parser = SafeParser(description="验证 MobileWork 技能")
    parser.add_argument("skill_dir", type=Path)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    valid, message = validate_skill(args.skill_dir)
    print(message)
    return 0 if valid else 1


if __name__ == "__main__":
    raise SystemExit(main())
