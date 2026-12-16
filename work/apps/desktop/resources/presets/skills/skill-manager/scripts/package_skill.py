#!/usr/bin/env python3
"""
技能打包器——把技能文件夹打包为可分发的 .skill 文件

用法：
    python utils/package_skill.py <path/to/skill-folder> [output-directory]

示例：
    python utils/package_skill.py skills/public/my-skill
    python utils/package_skill.py skills/public/my-skill ./dist
"""

import fnmatch
import sys
import zipfile
from pathlib import Path
from scripts.quick_validate import validate_skill

# 打包技能时排除的模式。
EXCLUDE_DIRS = {"__pycache__", "node_modules"}
EXCLUDE_GLOBS = {"*.pyc"}
EXCLUDE_FILES = {".DS_Store"}
# 仅在技能根目录排除的目录（更深层同名目录不排除）。
ROOT_EXCLUDE_DIRS = {"evals"}


def should_exclude(rel_path: Path) -> bool:
    """检查打包时是否应排除某路径。"""
    parts = rel_path.parts
    if any(part in EXCLUDE_DIRS for part in parts):
        return True
    # rel_path 相对于 skill_path.parent，因此 parts[0] 是技能目录名，
    # parts[1]（如果存在）是第一级子目录。
    if len(parts) > 1 and parts[1] in ROOT_EXCLUDE_DIRS:
        return True
    name = rel_path.name
    if name in EXCLUDE_FILES:
        return True
    return any(fnmatch.fnmatch(name, pat) for pat in EXCLUDE_GLOBS)


def package_skill(skill_path, output_dir=None):
    """
    把技能文件夹打包为 .skill 文件。

    参数：
        skill_path：技能文件夹的路径
        output_dir：.skill 文件的可选输出目录（默认为当前目录）

    返回：
        已创建 .skill 文件的路径；发生错误时返回 None
    """
    skill_path = Path(skill_path).resolve()

    # 验证技能目录是否存在
    if not skill_path.exists():
        print(f"❌ 错误：未找到技能目录： {skill_path}")
        return None

    if not skill_path.is_dir():
        print(f"❌ 错误：路径不是目录：{skill_path}")
        return None

    # 验证 SKILL.md 是否存在
    skill_md = skill_path / "SKILL.md"
    if not skill_md.exists():
        print(f"❌ 错误：未在以下位置找到 SKILL.md： {skill_path}")
        return None

    # 打包前运行验证
    print("🔍 正在验证技能……")
    valid, message = validate_skill(skill_path)
    if not valid:
        print(f"❌ 验证失败： {message}")
        print("   请先修复验证错误再打包。")
        return None
    print(f"✅ {message}\n")

    # 确定输出位置
    skill_name = skill_path.name
    if output_dir:
        output_path = Path(output_dir).resolve()
        output_path.mkdir(parents=True, exist_ok=True)
    else:
        output_path = Path.cwd()

    skill_filename = output_path / f"{skill_name}.skill"

    # 创建 .skill 文件（ZIP 格式）
    try:
        with zipfile.ZipFile(skill_filename, 'w', zipfile.ZIP_DEFLATED) as zipf:
            # 遍历技能目录，同时排除构建产物
            for file_path in skill_path.rglob('*'):
                if not file_path.is_file():
                    continue
                arcname = file_path.relative_to(skill_path.parent)
                if should_exclude(arcname):
                    print(f"  已跳过： {arcname}")
                    continue
                zipf.write(file_path, arcname)
                print(f"  已添加： {arcname}")

        print(f"\n✅ 技能已成功打包到： {skill_filename}")
        return skill_filename

    except Exception as e:
        print(f"❌ 创建 .skill 文件时出错： {e}")
        return None


def main():
    if len(sys.argv) < 2:
        print("用法： python utils/package_skill.py <path/to/skill-folder> [output-directory]")
        print("\n示例：")
        print("  python utils/package_skill.py skills/public/my-skill")
        print("  python utils/package_skill.py skills/public/my-skill ./dist")
        sys.exit(1)

    skill_path = sys.argv[1]
    output_dir = sys.argv[2] if len(sys.argv) > 2 else None

    print(f"📦 正在打包技能： {skill_path}")
    if output_dir:
        print(f"   输出目录： {output_dir}")
    print()

    result = package_skill(skill_path, output_dir)

    if result:
        sys.exit(0)
    else:
        sys.exit(1)


if __name__ == "__main__":
    main()
