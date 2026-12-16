"""展示元数据缺失的 CLI 恢复流程及真实错误边界。"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[1]
DESCRIPTION = "检查任务材料的结构与完整性，整理形成可复查的交付结果；需要核验材料或生成清单时使用。"


class MetadataCompletionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve())
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def invoke(self, module, *arguments, environment=None):
        return subprocess.run(
            [sys.executable, "-X", "utf8", "-B", "-m", "scripts." + module, *map(str, arguments)],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", **(environment or {})),
            timeout=30,
        )

    def files(self, skill):
        return {path.relative_to(skill).as_posix(): path.read_bytes() for path in skill.rglob("*") if path.is_file()}

    def create_draft(self):
        skill = self.root / "manual-skill"
        skill.mkdir()
        (skill / "SKILL.md").write_text(
            f"---\nname: manual-skill\ndescription: {DESCRIPTION}\n---\n\n# 材料核验\n\n核对输入并提供可复查结果。\n",
            encoding="utf-8",
        )
        return skill

    def test_missing_metadata_is_read_only_then_generation_continues_to_install(self):
        skill = self.create_draft()
        original = self.files(skill)
        missing = self.invoke("quick_validate", skill)
        self.assertEqual(missing.returncode, 1, missing.stdout + missing.stderr)
        self.assertIn("缺少展示元数据", missing.stdout)
        self.assertIn("scripts.generate_openai_yaml <skill-dir>", missing.stdout)
        self.assertIn("scripts.quick_validate <skill-dir>", missing.stdout)
        self.assertEqual(self.files(skill), original)
        self.assertEqual(sorted(path.name for path in skill.iterdir()), ["SKILL.md"])

        generated = self.invoke("generate_openai_yaml", skill)
        self.assertEqual(generated.returncode, 0, generated.stdout + generated.stderr)
        validated = self.invoke("quick_validate", skill)
        self.assertEqual(validated.returncode, 0, validated.stdout + validated.stderr)
        self.assertEqual((skill / "SKILL.md").read_bytes(), original["SKILL.md"])
        metadata = yaml.safe_load((skill / "agents/openai.yaml").read_text(encoding="utf-8"))
        self.assertEqual(metadata["interface"]["display_name"], "材料核验")
        for variant in ("small", "large"):
            self.assertTrue((skill / metadata["interface"]["icon_" + variant]).is_file())

        installed_root = self.root / "installed"
        installed_root.mkdir()
        installed = self.invoke("install_skill", skill, environment={"MOBILEWORK_SKILLS_DIR": str(installed_root)})
        self.assertEqual(installed.returncode, 0, installed.stdout + installed.stderr)
        destination = installed_root / skill.name
        self.assertEqual(self.files(destination), self.files(skill))
        readback = self.invoke("quick_validate", destination)
        self.assertEqual(readback.returncode, 0, readback.stdout + readback.stderr)

    def test_damaged_metadata_does_not_offer_missing_file_repair_or_overwrite(self):
        skill = self.create_draft()
        (skill / "agents").mkdir()
        (skill / "agents/openai.yaml").write_text("interface: [unfinished\n", encoding="utf-8")
        original = self.files(skill)
        invalid = self.invoke("quick_validate", skill)
        self.assertEqual(invalid.returncode, 1, invalid.stdout + invalid.stderr)
        self.assertNotIn("scripts.generate_openai_yaml", invalid.stdout)
        generated = self.invoke("generate_openai_yaml", skill)
        self.assertEqual(generated.returncode, 1, generated.stdout + generated.stderr)
        self.assertEqual(self.files(skill), original)
        self.assertFalse((skill / "assets").exists())

    def test_initializer_success_already_has_complete_metadata(self):
        initialized = self.invoke(
            "init_skill", "initialized-skill", "--path", self.root,
            "--description", DESCRIPTION, "--display-name", "完整初始化",
        )
        self.assertEqual(initialized.returncode, 0, initialized.stdout + initialized.stderr)
        skill = self.root / "initialized-skill"
        self.assertTrue((skill / "agents/openai.yaml").is_file())
        validated = self.invoke("quick_validate", skill)
        self.assertEqual(validated.returncode, 0, validated.stdout + validated.stderr)
        self.assertEqual(len(list(self.root.glob(".mw-init-stage-*"))), 0)


if __name__ == "__main__":
    unittest.main()
