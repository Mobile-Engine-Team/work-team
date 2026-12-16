"""MobileWork 创建、合并和归档的行为回归。"""
import tempfile
import os
import ctypes
import unittest
from types import SimpleNamespace
from unittest import mock
import zipfile
from pathlib import Path
import yaml
from scripts.generate_openai_yaml import write_openai_yaml
from scripts.init_skill import init_skill
from scripts.install_skill import install_skill
from scripts.package_skill import package_skill
from scripts.quick_validate import validate_skill
from scripts.skill_metadata import SkillMetadataError

DESCRIPTION = "检查任务材料的结构与完整性，整理形成可复查的交付结果；需要核验材料或生成清单时使用。"


class SkillCreatorTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve())
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def create(self, name="example-skill", title="材料核验"):
        return init_skill(name, self.root, DESCRIPTION, title)

    def metadata(self, skill):
        return yaml.safe_load((skill / "agents/openai.yaml").read_text(encoding="utf-8"))

    def save(self, skill, document):
        (skill / "agents/openai.yaml").write_text(yaml.safe_dump(document, allow_unicode=True), encoding="utf-8")

    def test_initializer_creates_complete_valid_metadata(self):
        skill = self.create("Example Skill")
        self.assertEqual(skill.name, "example-skill")
        self.assertEqual(validate_skill(skill)[0], True)
        fields = self.metadata(skill)["interface"]
        self.assertEqual(fields["display_name"], "材料核验")
        self.assertIn("$example-skill", fields["default_prompt"])
        self.assertTrue((skill / "assets/icon-small.svg").is_file())
        self.assertTrue((skill / "assets/icon-large.svg").is_file())

    @unittest.skipUnless(os.name == "nt", "需要 Windows 文件后端")
    def test_windows_10_and_11_x64_arm64_create_validate_install_and_package(self):
        from scripts import fs_windows

        installed_root = self.root / "installed"
        installed_root.mkdir()
        for architecture in (9, 12):
            def native_information(pointer):
                ctypes.cast(pointer, ctypes.POINTER(fs_windows._SystemInformation)).contents.architecture = architecture

            for build in (19045, 26100):
                version = SimpleNamespace(major=10, minor=0, build=build, product_type=1)
                with self.subTest(architecture=architecture, build=build), \
                        mock.patch.object(fs_windows, "_NativeSystemInformation", side_effect=native_information), \
                        mock.patch.object(fs_windows.sys, "getwindowsversion", return_value=version), \
                        mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installed_root)}):
                    skill = self.create(f"windows-{architecture}-{build}-skill")
                    self.assertTrue(validate_skill(skill)[0])
                    install_skill(skill)
                    installed = installed_root / skill.name
                    self.assertTrue(validate_skill(installed)[0])
                    for source in skill.rglob("*"):
                        if source.is_file():
                            self.assertEqual(source.read_bytes(), (installed / source.relative_to(skill)).read_bytes())
                    archive = package_skill(installed, self.root)
                    self.assertTrue(archive.is_file())

    def test_generated_icons_and_color_are_deterministic(self):
        first = self.create("stable-skill")
        other = self.root / "other"
        other.mkdir()
        second = init_skill("stable-skill", other, DESCRIPTION, "另一标题")
        for variant in ("small", "large"):
            self.assertEqual((first / f"assets/icon-{variant}.svg").read_bytes(), (second / f"assets/icon-{variant}.svg").read_bytes())
        self.assertEqual(self.metadata(first)["interface"]["brand_color"], self.metadata(second)["interface"]["brand_color"])

    def test_update_preserves_valid_icons_color_and_extensions(self):
        skill = self.create("merge-skill")
        current = self.metadata(skill)
        for variant in ("small", "large"):
            (skill / f"assets/custom-{variant}.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>', encoding="utf-8")
            current["interface"]["icon_" + variant] = f"./assets/custom-{variant}.svg"
        current["interface"].update(display_name="旧标题", brand_color="#123456", future_extension=True)
        current.update(dependencies={"tools": [{"type": "mcp", "value": "example"}]}, policy={"allow_implicit_invocation": False}, extension={"enabled": True})
        self.save(skill, current)
        write_openai_yaml(skill)
        updated = self.metadata(skill)
        self.assertEqual(updated["interface"]["display_name"], "材料核验")
        for key in ("icon_small", "icon_large", "brand_color", "future_extension"):
            self.assertEqual(current["interface"][key], updated["interface"][key])
        for key in ("dependencies", "policy", "extension"):
            self.assertEqual(current[key], updated[key])

    def test_malformed_existing_yaml_is_not_overwritten(self):
        skill = self.create("broken-yaml")
        path = skill / "agents/openai.yaml"
        invalid = "interface: [unfinished\n"
        path.write_text(invalid, encoding="utf-8")
        with self.assertRaises(SkillMetadataError):
            write_openai_yaml(skill)
        self.assertEqual(path.read_text(encoding="utf-8"), invalid)

    def test_validation_rejects_invalid_interface_fields_and_icon_escape(self):
        skill = self.create("invalid-fields")
        for key, value in (("short_description", "太短"), ("default_prompt", "没有技能标记"), ("brand_color", "red"), ("icon_small", "../escape.svg")):
            with self.subTest(field=key):
                valid = self.metadata(skill)
                modified = yaml.safe_load(yaml.safe_dump(valid))
                modified["interface"][key] = value
                self.save(skill, modified)
                result, message = validate_skill(skill)
                self.assertFalse(result)
                self.assertIn(key, message)
                self.save(skill, valid)

    def test_validation_rejects_interface_aliases_and_unknown_frontmatter(self):
        skill = self.create("strict-contract")
        doc = self.metadata(skill)
        doc["interface"]["displayprompt"] = "错误简写"
        self.save(skill, doc)
        self.assertIn("简写字段", validate_skill(skill)[1])
        doc["interface"].pop("displayprompt")
        self.save(skill, doc)
        path = skill / "SKILL.md"
        path.write_text(path.read_text(encoding="utf-8").replace("name:", "unsupported: true\nname:", 1), encoding="utf-8")
        self.assertIn("frontmatter 包含不支持的字段", validate_skill(skill)[1])

    def test_package_contains_metadata_and_icons(self):
        skill = self.create("packaged-skill")
        archive = package_skill(skill, self.root)
        self.assertIsNotNone(archive)
        with zipfile.ZipFile(archive) as package:
            names = package.namelist()
            for name in ("SKILL.md", "agents/openai.yaml", "assets/icon-small.svg", "assets/icon-large.svg"):
                self.assertIn("packaged-skill/" + name, names)

    def test_encoded_sensitive_metadata_is_never_delivered(self):
        skill = self.create("encoded-metadata")
        metadata = skill / "agents/openai.yaml"
        original = metadata.read_text(encoding="utf-8")
        encoded = "sk" + "\\u002d" + "K3" * 20
        metadata.write_text(original + '\nextension:\n  value: "' + encoded + '"\n', encoding="utf-8")
        self.assertFalse(validate_skill(skill)[0])
        self.assertIsNone(package_skill(skill, self.root))
        with self.assertRaises(SkillMetadataError):
            write_openai_yaml(skill)
        self.assertIn(encoded, metadata.read_text(encoding="utf-8"))
        metadata.write_text(original, encoding="utf-8")
        icon = skill / "assets/icon-small.svg"
        icon.write_text('<svg xmlns="http://www.w3.org/2000/svg"><title>sk' + '&#45;' + 'K3' * 20 + '</title></svg>', encoding="utf-8")
        self.assertFalse(validate_skill(skill)[0])
        self.assertIsNone(package_skill(skill, self.root))


if __name__ == "__main__":
    unittest.main()
