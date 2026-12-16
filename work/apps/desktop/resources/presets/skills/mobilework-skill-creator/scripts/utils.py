"""技能评测读取接口。"""
from pathlib import Path
try:
    from .skill_metadata import read_skill_identity
except ImportError:
    from skill_metadata import read_skill_identity


def parse_skill_md(skill_path: Path) -> tuple[str, str, str]:
    name, description, _, content = read_skill_identity(skill_path)
    return name, description, content
