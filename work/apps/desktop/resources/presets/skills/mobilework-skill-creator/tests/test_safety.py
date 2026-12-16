"""攻击性文件输入、敏感数据和安装边界的合成测试。"""
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from scripts import filesystem
from scripts import install_skill as install_module
from scripts.generate_openai_yaml import write_openai_yaml
from scripts.init_skill import init_skill
from scripts.install_skill import install_skill
from scripts.package_skill import package_skill
from scripts.quick_validate import validate_skill
from scripts.safety import SafetyError, atomic_write, checked_tree, read_bytes, safe_path, safe_root, scan_data, scan_file, scan_text, validate_svg, walk_files
from scripts.skill_metadata import SkillMetadataError, parse_mapping

DESCRIPTION = "校验输入材料的结构、内容与边界，生成附带验证依据的完整结果；用于整理材料和安全检查任务。"


class SafetyTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve())
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def skill(self, name="safe-skill"):
        return init_skill(name, self.root, DESCRIPTION, "安全检查")

    def test_rejects_traversal_and_absolute_paths(self):
        for relative in ("../escape", "/etc/hosts", "assets/../../escape", "C:\\outside", "assets//file", "assets/./file"):
            with self.subTest(relative=relative), self.assertRaises(SafetyError):
                safe_path(self.root, relative)

    def test_rejects_root_and_parent_symlinks(self):
        real = self.root / "real"
        real.mkdir()
        (self.root / "linked").symlink_to(real, target_is_directory=True)
        with self.assertRaises(SafetyError):
            safe_root(self.root / "linked")
        with self.assertRaises(SafetyError):
            atomic_write(self.root, "linked/result.txt", "test")
        self.assertFalse((real / "result.txt").exists())

    def test_rejects_file_symlink_without_modifying_target(self):
        outside = self.root / "outside.txt"
        outside.write_text("unchanged", encoding="utf-8")
        (self.root / "link.txt").symlink_to(outside)
        with self.assertRaises(SafetyError):
            atomic_write(self.root, "link.txt", "modified")
        with self.assertRaises(SafetyError):
            read_bytes(self.root, "link.txt")
        self.assertEqual(outside.read_text(encoding="utf-8"), "unchanged")

    @unittest.skipUnless(hasattr(os, "mkfifo"), "当前平台没有 POSIX FIFO；Windows 特殊路径验收单列")
    def test_rejects_special_files_without_blocking(self):
        os.mkfifo(self.root / "pipe.txt")
        with self.assertRaises(SafetyError):
            read_bytes(self.root, "pipe.txt")
        with self.assertRaises(SafetyError):
            walk_files(self.root)

    def test_rejects_hard_links(self):
        original = self.root / "original.txt"
        original.write_text("unchanged", encoding="utf-8")
        os.link(original, self.root / "linked.txt")
        for action in (lambda: read_bytes(self.root, "linked.txt"), lambda: atomic_write(self.root, "linked.txt", "other"), lambda: walk_files(self.root)):
            with self.assertRaises(SafetyError):
                action()
        self.assertEqual(original.read_text(encoding="utf-8"), "unchanged")

    def test_sensitive_filenames_are_rejected_before_read(self):
        for name in (".env", "auth.json", "credentials.json", "config.json", "secret.key"):
            (self.root / name).write_text("harmless", encoding="utf-8")
            with self.subTest(name=name), self.assertRaises(SafetyError):
                read_bytes(self.root, name)

    def test_scan_detects_secrets_without_echoing_values(self):
        sample = "sk-" + "A7" * 20
        for text in (sample, '{"api_key": "' + sample + '"}', "-----BEGIN " + "PRIVATE KEY-----"):
            with self.subTest(text_kind=len(text)), self.assertRaises(SafetyError) as caught:
                scan_text(text, "references/input.md")
            self.assertNotIn(sample, str(caught.exception))
        with self.assertRaises(SafetyError) as caught:
            scan_text("prefix " + "runtime-value", secrets=["runtime-value"])
        self.assertNotIn("runtime-value", str(caught.exception))

    def test_errors_redact_credential_shaped_filenames(self):
        sample = "sk-" + "F7" * 20
        relative = "assets/" + sample + ".txt"
        with self.assertRaises(SafetyError) as caught:
            safe_path(self.root, relative, must_exist=True)
        self.assertNotIn(sample, str(caught.exception))
        self.assertIn("redacted", str(caught.exception))
        with self.assertRaises(SafetyError) as caught:
            scan_text(sample, relative)
        self.assertNotIn(sample, str(caught.exception))

    def test_scan_rejects_url_userinfo_across_protocols(self):
        for scheme in ("https", "postgresql", "redis", "ssh", "custom+v1"):
            for userinfo in ("fixture-user:fixture-password", "fixture-user", "encoded%3Afixture"):
                value = scheme + "://" + userinfo + "@example.invalid/resource"
                with self.subTest(scheme=scheme, userinfo=userinfo), self.assertRaises(SafetyError) as caught:
                    scan_text(value, "references/input.md")
                self.assertIn("url-userinfo", str(caught.exception))
                self.assertNotIn(userinfo, str(caught.exception))
        scan_text("https://example.invalid/public-resource")

    def test_structured_unicode_escapes_are_scanned_after_decode(self):
        encoded = "sk" + "\\u002d" + "G6" * 20
        documents = {"record.json": '{"nested": [{"value": "' + encoded + '"}]}', "record.yaml": 'nested:\n  value: "' + encoded + '"\n', "record.yml": '"' + encoded + '": safe\n'}
        for relative, source in documents.items():
            (self.root / relative).write_text(source, encoding="utf-8")
            with self.subTest(relative=relative), self.assertRaises(SafetyError) as caught:
                read_bytes(self.root, relative)
            self.assertNotIn("G6" * 20, str(caught.exception))

    def test_structured_escaped_credential_keys_are_checked(self):
        key = "api" + "\\u005f" + "key"
        for suffix, source in ((".json", '{"' + key + '": "fixture-credential-value"}'), (".yaml", '"' + key + '": fixture-credential-value'), (".json", '{"' + key + '": 123456789}')):
            with self.subTest(suffix=suffix), self.assertRaises(SafetyError):
                scan_file(source.encode(), "references/example" + suffix)

    def test_yaml_block_credentials_are_scanned_as_key_value_pairs(self):
        credential = "fixture-" + "credential-value"
        for key in ("api" + "_key", "pass" + "word"):
            for marker in ("|", ">", "|-", ">-"):
                source = key + ": " + marker + "\n  " + credential + "\n"
                with self.subTest(key=key, marker=marker), self.assertRaises(SafetyError) as caught:
                    scan_file(source.encode(), "references/example.yaml")
                self.assertNotIn(credential, str(caught.exception))
                with self.assertRaises(SkillMetadataError):
                    parse_mapping(source, "metadata.yaml")

    def test_structured_strings_scan_decoded_newlines(self):
        source = '{"notes":"public note' + '\\n' + 'api_key=fixture-credential-value"}'
        with self.assertRaises(SafetyError):
            scan_file(source.encode(), "references/sample.json")

    def test_malformed_and_expanding_structures_fail_closed(self):
        for suffix, source in ((".json", '{"unfinished":'), (".json", '{"value":1,"value":2}'), (".json", '{"value": NaN}'), (".yaml", 'value: [unfinished'), (".yaml", 'one: &anchor [safe]\ntwo: *anchor'), (".yaml", 'value: one\nvalue: two'), (".json", '[' * 70 + '0' + ']' * 70)):
            with self.subTest(suffix=suffix, length=len(source)), self.assertRaises(SafetyError):
                scan_file(source.encode(), "references/example" + suffix)
        with mock.patch("scripts.safety.STRUCTURE_NODES", 6):
            with self.assertRaises(SafetyError):
                scan_file(b'[1,2,3,4,5,6]', "references/example.json")
            with self.assertRaises(SafetyError):
                scan_file(b'items: [1,2,3,4,5,6]', "references/example.yml")
        value = []
        value.append(value)
        with self.assertRaises(SafetyError):
            scan_data(value)

    def test_bounded_catalog_size_and_source_examples_remain_supported(self):
        # The repository's pinned model catalog contains over 300,000 nodes.
        scan_file(("[" + ",".join(["0"] * 320_000) + "]").encode(), "references/catalog.json")
        for suffix in (".py", ".html"):
            scan_file(b'{"unfinished":', "references/source-example" + suffix)

    def test_svg_decoded_text_and_attributes_are_scanned(self):
        encoded = "sk" + "&#45;" + "H9" * 20
        for body in ('<title>' + encoded + '</title>', '<g aria-label="' + encoded + '"/>', '<g/>' + encoded):
            raw = '<svg xmlns="http://www.w3.org/2000/svg">' + body + '</svg>'
            with self.subTest(length=len(body)), self.assertRaises(SafetyError) as caught:
                validate_svg(raw)
            self.assertNotIn("H9" * 20, str(caught.exception))
        raw = ('<svg>' + '<g>' * 70 + '</g>' * 70 + '</svg>').encode()
        with self.assertRaises(SafetyError):
            validate_svg(raw)
        with mock.patch("scripts.safety.STRUCTURE_NODES", 3):
            with self.assertRaises(SafetyError):
                validate_svg('<svg><g/><g/><g/></svg>')
        with self.assertRaises(SafetyError):
            validate_svg('<!DOCTYPE svg [<!ENTITY item "secret">]><svg/>'.encode("utf-16"))

    def test_svg_credentials_are_scanned_as_key_value_pairs(self):
        credential = "fixture-" + "credential-value"
        encoded = credential.replace("-", "&#45;")
        for body in ('<g password="' + encoded + '"/>', '<g xmlns:meta="urn:fixture" meta:password="' + encoded + '"/>', '<password>' + encoded + '</password>'):
            with self.subTest(length=len(body)), self.assertRaises(SafetyError) as caught:
                validate_svg("<svg>" + body + "</svg>")
            self.assertNotIn(credential, str(caught.exception))

    def test_checked_tree_rejects_encoded_tokens_in_reference_data(self):
        skill = self.skill()
        (skill / "references").mkdir()
        encoded = "sk" + "\\u002d" + "J2" * 20
        for suffix in ("json", "yaml", "yml"):
            path = skill / ("references/record." + suffix)
            path.write_text('{"value":"' + encoded + '"}', encoding="utf-8")
            with self.subTest(suffix=suffix), self.assertRaises(SafetyError):
                checked_tree(skill)
            self.assertIsNone(package_skill(skill, self.root))
            path.unlink()

    def test_placeholders_and_source_rules_are_not_credentials(self):
        for text in ('api_key: ${MW_PROVIDER_TOKEN}', 'api_key: "{env:MW_PROVIDER_TOKEN}"', 'api_key: YOUR_PROVIDER_TOKEN', 'api_key: "<provide-at-runtime>"'):
            scan_text(text)
        scan_text((Path(__file__).parent.parent / "scripts/safety.py").read_text(encoding="utf-8"))

    def test_text_and_tree_limits_fail_explicitly(self):
        atomic_write(self.root, "large.txt", "abcd")
        with self.assertRaises(SafetyError):
            read_bytes(self.root, "large.txt", 3)
        skill = self.skill()
        with self.assertRaises(SafetyError):
            checked_tree(skill, max_total=10)

    def test_package_refuses_configuration_and_linked_files(self):
        skill = self.skill()
        (skill / ".env").write_text("not-a-real-key", encoding="utf-8")
        self.assertIsNone(package_skill(skill, self.root))
        (skill / ".env").unlink()
        (skill / "assets/ref.txt").symlink_to(self.root / "outside")
        self.assertIsNone(package_skill(skill, self.root))

    def test_package_scans_source_and_test_files(self):
        skill = self.skill()
        (skill / "tests").mkdir()
        (skill / "tests/fixture.py").write_text("value = '" + "sk-" + "B4" * 20 + "'", encoding="utf-8")
        self.assertIsNone(package_skill(skill, self.root))

    def test_rejects_unknown_tree_paths_and_binary_disguises(self):
        skill = self.skill()
        (skill / "unexpected.txt").write_text("data", encoding="utf-8")
        self.assertFalse(validate_skill(skill)[0])
        (skill / "unexpected.txt").unlink()
        (skill / "assets/fake.png").write_bytes(b"\x00binary")
        self.assertFalse(validate_skill(skill)[0])

    def test_svg_disallows_active_and_external_content(self):
        for fragment in ('<script/>', '<rect onclick="x()"/>', '<image href="data:text/html,test"/>', '<rect fill="url(https://example.invalid/x)"/>', '<style/>', '<animate/>', '<rect style="color:red"/>'):
            with self.subTest(fragment=fragment), self.assertRaises(SafetyError):
                validate_svg('<svg xmlns="http://www.w3.org/2000/svg">' + fragment + '</svg>')
        with self.assertRaises(SafetyError):
            validate_svg('<!DOCTYPE svg [<!ENTITY x "text">]><svg/>')
        with self.assertRaises(SafetyError):
            validate_svg('<?xml-stylesheet href="https://example.invalid/style"?><svg/>')
        with self.assertRaises(SafetyError):
            validate_svg('<svg><rect fill="u\\72l(\\68ttps://example.invalid/x)"/></svg>')
        validate_svg('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#0958d9"/></svg>')

    def test_yaml_rejects_duplicates_aliases_and_non_scalar_keys(self):
        for source in ("name: one\nname: two", "one: &ref test\ntwo: *ref", "? [a, b]\n: value", "created: 2026-10-05", "value: .nan", "value: " + "[" * 30 + "0" + "]" * 30, "value: " + "1" * 6000):
            with self.subTest(length=len(source)), self.assertRaises(SkillMetadataError):
                parse_mapping(source, "fixture.yaml")
        label = "references/" + "sk-" + "L5" * 20 + ".yaml"
        with self.assertRaises(SkillMetadataError) as caught:
            parse_mapping("value: [", label)
        self.assertNotIn("L5" * 20, str(caught.exception))

    def test_malicious_icon_update_does_not_overwrite_metadata(self):
        skill = self.skill()
        metadata = skill / "agents/openai.yaml"
        before = metadata.read_bytes()
        with self.assertRaises(SkillMetadataError):
            write_openai_yaml(skill, {"icon_small": "../outside.svg"})
        self.assertEqual(metadata.read_bytes(), before)

    def test_metadata_parent_link_does_not_escape(self):
        skill = self.skill()
        metadata = skill / "agents/openai.yaml"
        metadata.unlink()
        (skill / "agents").rmdir()
        outside = self.root / "external"
        outside.mkdir()
        (skill / "agents").symlink_to(outside, target_is_directory=True)
        with self.assertRaises(SkillMetadataError):
            write_openai_yaml(skill)
        self.assertFalse((outside / "openai.yaml").exists())

    def test_atomic_write_keeps_old_file_on_replace_failure(self):
        atomic_write(self.root, "result.txt", "before")
        with mock.patch("scripts.safety.filesystem.rename", side_effect=OSError("injected")):
            with self.assertRaises(SafetyError):
                atomic_write(self.root, "result.txt", "after")
        self.assertEqual(read_bytes(self.root, "result.txt"), b"before")
        self.assertEqual([p.name for p in self.root.iterdir()], ["result.txt"])

    def test_atomic_write_detects_parent_replacement(self):
        output = self.root / "output"
        output.mkdir()
        (output / "existing.txt").write_bytes(b"unchanged")
        flush = filesystem.flush
        swapped = False
        def replace_parent(handle):
            nonlocal swapped
            flush(handle)
            if not swapped:
                swapped = True
                output.rename(self.root / "moved")
                output.mkdir()
        with mock.patch("scripts.safety.filesystem.flush", side_effect=replace_parent):
            with self.assertRaises(SafetyError):
                atomic_write(self.root, "output/result.txt", "protected")
        self.assertFalse((output / "result.txt").exists())
        self.assertTrue(swapped)
        moved = self.root / "moved"
        if moved.exists():
            # POSIX permits the attack; held directory identities detect it.
            self.assertEqual((moved / "existing.txt").read_bytes(), b"unchanged")
            self.assertEqual([path.name for path in moved.iterdir()], ["existing.txt"])
            self.assertEqual(list(output.iterdir()), [])
        else:
            # Windows may deny the rename while ancestor handles are held.
            self.assertEqual(os.name, "nt")
            self.assertEqual((output / "existing.txt").read_bytes(), b"unchanged")
            self.assertEqual([path.name for path in output.iterdir()], ["existing.txt"])

    def test_atomic_write_detects_leaf_replacement(self):
        (self.root / "result.txt").write_text("before", encoding="utf-8")
        (self.root / "outside.txt").write_text("protected", encoding="utf-8")
        flush = filesystem.flush
        swapped = False
        def replace_leaf(handle):
            nonlocal swapped
            flush(handle)
            if not swapped:
                swapped = True
                (self.root / "result.txt").unlink()
                (self.root / "result.txt").symlink_to(self.root / "outside.txt")
        with mock.patch("scripts.safety.filesystem.flush", side_effect=replace_leaf):
            with self.assertRaises(SafetyError):
                atomic_write(self.root, "result.txt", "modified")
        self.assertEqual((self.root / "outside.txt").read_text(encoding="utf-8"), "protected")

    def test_install_requires_root_and_explicit_update_and_keeps_backup(self):
        skill = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SafetyError):
                install_skill(skill)
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            first = install_skill(skill)
            self.assertEqual(first["status"], "pass")
            with self.assertRaises(SafetyError):
                install_skill(skill)
            source_doc = skill / "SKILL.md"
            source_doc.write_text(source_doc.read_text(encoding="utf-8") + "\n本次更新。\n", encoding="utf-8")
            second = install_skill(skill, update=True)
            self.assertEqual(second["status"], "pass")
            self.assertTrue(Path(second["backup"]).is_dir())
            self.assertNotIn("本次更新", (Path(second["backup"]) / "SKILL.md").read_text(encoding="utf-8"))
            self.assertIn("本次更新", (installation / "safe-skill/SKILL.md").read_text(encoding="utf-8"))

    def test_declared_license_files_are_scanned_installed_and_packaged(self):
        source = self.skill("licensed-skill")
        licenses = {
            "LICENSE.txt": b"Synthetic license fixture.\n",
            "LICENSE.zh-CN.txt": "合成许可证验收材料。\n".encode("utf-8"),
        }
        for name, data in licenses.items():
            (source / name).write_bytes(data)
        self.assertTrue(validate_skill(source)[0])
        snapshot = checked_tree(source)
        for name, data in licenses.items():
            self.assertEqual(snapshot[name], data)
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            result = install_skill(source)
        installed = Path(result["destination"])
        for name, data in licenses.items():
            self.assertEqual((installed / name).read_bytes(), data)
        self.assertEqual(checked_tree(installed), snapshot)
        archive_path = package_skill(installed, self.root)
        self.assertIsNotNone(archive_path)
        with zipfile.ZipFile(archive_path) as archive:
            for name, data in licenses.items():
                self.assertEqual(archive.read(installed.name + "/" + name), data)

    def test_license_sensitive_content_is_rejected_without_delivery(self):
        source = self.skill("unsafe-license")
        path = source / "LICENSE.txt"
        payload = ("sk" + "-" + "K3" * 20).encode("utf-8")
        path.write_bytes(payload)
        self.assertFalse(validate_skill(source)[0])
        self.assertIsNone(package_skill(source, self.root))
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            with self.assertRaises(SafetyError):
                install_skill(source)
        self.assertFalse((installation / source.name).exists())
        self.assertEqual(path.read_bytes(), payload)

    def test_update_preserves_old_license_and_legacy_layout_in_backup(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            old = installation / source.name
            for name in ("LICENSE.txt", "LICENSE.zh-CN.txt"):
                (old / name).write_text("Synthetic license fixture for an earlier version.\n", encoding="utf-8")
            (old / "legacy-support").mkdir()
            (old / "legacy-support/notes.txt").write_text("Previous layout is retained in the backup.", encoding="utf-8")
            (old / "__pycache__").mkdir()
            (old / "__pycache__/sample.pyc").write_bytes(b"\x00synthetic-cache")
            result = install_skill(source, update=True)
            backup = Path(result["backup"])
            for name in ("LICENSE.txt", "LICENSE.zh-CN.txt", "legacy-support/notes.txt", "__pycache__/sample.pyc"):
                self.assertTrue((backup / name).is_file())
            self.assertFalse((old / "LICENSE.txt").exists())
            self.assertTrue(validate_skill(old)[0])

    def test_update_still_rejects_private_configuration_in_old_tree(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            old = installation / source.name
            before = (old / "SKILL.md").read_bytes()
            (old / ".env").write_text("synthetic-fixture", encoding="utf-8")
            with self.assertRaises(SafetyError):
                install_skill(source, update=True)
            self.assertEqual((old / "SKILL.md").read_bytes(), before)
            self.assertTrue((old / ".env").exists())

    def test_install_rejects_stage_parent_swapped_for_external_symlink(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        outside = self.root / "external"
        outside.mkdir()
        external_skill = outside / source.name
        external_skill.mkdir()
        (external_skill / "marker.txt").write_text("external-directory-must-not-move", encoding="utf-8")
        validate = install_module.validate_skill

        def swap_after_stage_validation(path):
            result = validate(path)
            if path.parent.name.startswith(".mw-stage-"):
                path.parent.rename(installation / "stage-before-swap")
                path.parent.symlink_to(outside, target_is_directory=True)
            return result

        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}), mock.patch.object(install_module, "validate_skill", side_effect=swap_after_stage_validation):
            with self.assertRaises(SafetyError):
                install_skill(source)
        self.assertTrue(external_skill.is_dir())
        self.assertEqual((external_skill / "marker.txt").read_text(encoding="utf-8"), "external-directory-must-not-move")
        self.assertFalse((installation / source.name).exists())

    def test_update_rejects_backup_parent_swapped_for_external_symlink(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        outside = self.root / "external"
        outside.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            before = (installation / source.name / "SKILL.md").read_bytes()
            mkdir = install_module.safe_mkdir

            def swap_backup_parent(root, relative, **options):
                result = mkdir(root, relative, **options)
                if Path(root).name == ".mobilework-backups":
                    (outside / relative).mkdir()
                    Path(root).rename(installation / "backups-before-swap")
                    Path(root).symlink_to(outside, target_is_directory=True)
                return result

            with mock.patch.object(install_module, "safe_mkdir", side_effect=swap_backup_parent):
                with self.assertRaises(SafetyError):
                    install_skill(source, update=True)
            self.assertEqual((installation / source.name / "SKILL.md").read_bytes(), before)
        self.assertTrue(all(not any(version.iterdir()) for version in outside.iterdir()))

    def test_rollback_rejects_backup_parent_swapped_for_external_symlink(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        outside = self.root / "external"
        outside.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            before = (installation / source.name / "SKILL.md").read_bytes()
            rename = install_module._rename_directory
            calls = 0

            def fail_stage_and_swap_backup(root, src, dst, expected_source):
                nonlocal calls
                calls += 1
                if calls == 2:
                    backup_root = installation / ".mobilework-backups"
                    version = next(backup_root.iterdir()).name
                    external_skill = outside / version / source.name
                    external_skill.mkdir(parents=True)
                    (external_skill / "marker.txt").write_text("external-directory-must-not-move", encoding="utf-8")
                    backup_root.rename(installation / "backups-before-swap")
                    backup_root.symlink_to(outside, target_is_directory=True)
                    raise OSError("injected-stage-rename-failure")
                return rename(root, src, dst, expected_source)

            with mock.patch.object(install_module, "_rename_directory", side_effect=fail_stage_and_swap_backup):
                with self.assertRaises(SafetyError):
                    install_skill(source, update=True)
            moved = installation / "backups-before-swap"
            if moved.exists():
                self.assertFalse((installation / source.name).exists())
                preserved = next(moved.iterdir()) / source.name
            else:
                # If sharing rules blocked the attacker before the swap, the
                # ordinary rollback must have restored the original target.
                self.assertEqual(os.name, "nt")
                preserved = installation / source.name
            self.assertEqual((preserved / "SKILL.md").read_bytes(), before)
        external_skill = next(outside.iterdir()) / source.name
        self.assertEqual((external_skill / "marker.txt").read_text(encoding="utf-8"), "external-directory-must-not-move")

    def test_update_restores_backup_when_stage_rename_fails(self):
        source = self.skill()
        installation = self.root / "installed"
        installation.mkdir()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            before = (installation / source.name / "SKILL.md").read_bytes()
            rename = install_module._rename_directory
            calls = 0

            def fail_stage(root, src, dst, expected_source):
                nonlocal calls
                calls += 1
                if calls == 2:
                    raise OSError("injected-stage-rename-failure")
                return rename(root, src, dst, expected_source)

            with mock.patch.object(install_module, "_rename_directory", side_effect=fail_stage):
                with self.assertRaises(SafetyError):
                    install_skill(source, update=True)
            self.assertEqual((installation / source.name / "SKILL.md").read_bytes(), before)
            self.assertFalse(any(path.name.startswith(".mw-install-lock-") for path in installation.iterdir()))


if __name__ == "__main__":
    unittest.main()
