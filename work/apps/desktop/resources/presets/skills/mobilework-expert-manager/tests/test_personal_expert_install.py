from __future__ import annotations

import copy
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest.mock import patch


SKILL = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import cli_contract
import create_expert
import execution_context
import install_my_expert
import personal_expert_install as personal
import safe_input


class PersonalExpertInstallTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="personal-expert-")
        self.root = Path(self.temp.name)
        self.personal_root = self.root / "personal"
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        self.env = {
            "MOBILEWORK_EXPERT_MANAGER_HOST": "mobilework",
            "MOBILEWORK_MY_EXPERTS_DIR": str(self.personal_root),
        }

    def tearDown(self) -> None:
        self.temp.cleanup()

    def make_package(self, *, team: bool = False, suffix: str = "source", changed: bool = False, version: str | None = None) -> Path:
        slug = "personal-team" if team else "personal-expert"
        manifest = {
            "slug": slug, "type": "team" if team else "expert",
            "name": "Personal team" if team else "Personal expert",
            "description": "Verify complete source package installation and discovery.",
            "common_skills": [{"purpose": "delivery"}],
        }
        if version is not None:
            manifest["version"] = version
        role = {"id": "personal-lead", "mode": "all", "autonomy": "bounded",
                "name": manifest["name"], "description": "Prepare and validate the requested deliverable.",
                "skills": [{"purpose": "execution"}]}
        if changed:
            role["description"] += " Include the new acceptance notes."
        if team:
            manifest["primary_agent"] = role
            member = copy.deepcopy(role)
            member.update(id="personal-member", mode="subagent", name="Personal member")
            manifest["subagents"] = [member]
        else:
            manifest["agent"] = role
        source = self.root / (suffix + "-manifest")
        source.mkdir()
        raw = source / "expert.json"
        raw.write_text(json.dumps(manifest), encoding="utf-8")
        normalized = create_expert.normalize_manifest(manifest, manifest_dir=source)
        create_expert.prepare_avatar_assets(normalized, source)
        output = self.root / suffix
        output.mkdir()
        return create_expert.write_project(normalized, output, force=False)

    def install(self, package: Path, **kwargs):
        result = personal.install_personal_package(package, env=self.env, workspace_root=self.workspace, **kwargs)
        if kwargs.get("reader_module") is not None:
            self.assert_reader_hash(result.data["visibility"]["discovery"])
        return result

    def assert_reader_hash(self, evidence) -> None:
        expected = os.environ.get("MOBILEWORK_TEST_MY_EXPERTS_READER_SHA256")
        if expected:
            self.assertEqual(evidence["readerSha256"], expected)

    def trusted_reader(self) -> tuple[Path, Path]:
        module = os.environ.get("MOBILEWORK_TEST_MY_EXPERTS_READER")
        node = os.environ.get("MOBILEWORK_TEST_NODE")
        if not module or not node:
            self.skipTest("explicit trusted product reader/Node not configured; product discovery remains not-tested")
        expected = os.environ.get("MOBILEWORK_TEST_MY_EXPERTS_READER_SHA256")
        if expected:
            self.assertEqual(hashlib.sha256(Path(module).read_bytes()).hexdigest(), expected)
        return Path(module), Path(node)

    def test_full_package_install_readback_and_truthful_not_tested(self) -> None:
        source = self.make_package()
        (source / ".git").mkdir()
        (source / ".git" / "HEAD").write_text("source-only history", encoding="utf-8")
        (source / "__pycache__").mkdir()
        (source / "__pycache__" / "ignored.pyc").write_bytes(b"cache")
        result = self.install(source)
        payload = result.as_dict()
        installed = payload["data"]["installation"]
        destination = Path(installed["packageDir"])
        self.assertTrue(payload["ok"], payload["findings"])
        self.assertEqual(payload["gates"]["install"], "passed")
        self.assertEqual(payload["runtime"]["status"], "not-tested")
        self.assertEqual(payload["data"]["visibility"]["discovery"]["status"], "not-tested")
        self.assertEqual(payload["data"]["visibility"]["ui"]["status"], "not-tested")
        self.assertEqual(installed["status"], "installed")
        self.assertEqual(installed["readback"], "passed")
        self.assertTrue((destination / "expert.json").is_file())
        self.assertTrue((destination / "opencode.json").is_file())
        self.assertTrue((destination / ".opencode" / "agents" / "personal-lead.md").is_file())
        self.assertFalse((destination / ".git").exists())
        self.assertFalse((destination / "__pycache__").exists())
        self.assertFalse((self.workspace / ".opencode").exists())
        self.assertEqual(installed["files"], personal.file_hashes(personal.snapshot_package(destination)))
        self.assertEqual(installed["revision"], create_expert.calculate_package_revision(destination))

    def test_identical_install_and_in_place_verify_are_noop(self) -> None:
        source = self.make_package()
        first = self.install(source)
        destination = Path(first.data["installation"]["packageDir"])
        before = (destination.stat().st_ino, (destination / "expert.json").stat().st_mtime_ns)
        for package in (source, destination):
            result = self.install(package)
            self.assertEqual(result.data["installation"]["status"], "unchanged")
            self.assertEqual(result.data["installation"]["revision"], first.data["installation"]["revision"])
        self.assertEqual(before, (destination.stat().st_ino, (destination / "expert.json").stat().st_mtime_ns))

    def test_update_requires_force_and_matching_revision_and_preserves_git(self) -> None:
        source = self.make_package(version="1.0.0")
        first = self.install(source)
        old = first.data["installation"]["revision"]
        destination = Path(first.data["installation"]["packageDir"])
        (destination / ".git").mkdir()
        (destination / ".git" / "HEAD").write_text("preserved existing history", encoding="utf-8")
        git_inode = (destination / ".git").stat().st_ino
        changed = self.make_package(suffix="changed", changed=True, version="1.1.0")
        for kwargs, code in (({}, "PERSONAL_UPDATE_REQUIRES_REVISION"),
                             ({"force": True}, "PERSONAL_UPDATE_REQUIRES_REVISION"),
                             ({"force": True, "expected_revision": "0" * 64}, "PERSONAL_REVISION_CONFLICT")):
            with self.assertRaises(cli_contract.CliContractError) as caught:
                self.install(changed, **kwargs)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(create_expert.calculate_package_revision(destination), old)
        updated = self.install(changed, force=True, expected_revision=old)
        self.assertEqual(updated.data["installation"]["status"], "updated")
        self.assertNotEqual(updated.data["installation"]["revision"], old)
        self.assertEqual(updated.data["installation"]["gitHistory"], "preserved")
        self.assertEqual((destination / ".git").stat().st_ino, git_inode)
        self.assertEqual((destination / ".git" / "HEAD").read_text(encoding="utf-8"), "preserved existing history")
        backup = Path(updated.data["installation"]["backupDir"])
        self.assertEqual(updated.data["installation"]["backupReadback"], "passed")
        self.assertEqual(updated.data["installation"]["backupRevision"], old)
        self.assertEqual(updated.data["installation"]["backupGitHistory"], "at-target")
        self.assertEqual(updated.data["installation"]["gitHistoryDir"], str(destination / ".git"))
        self.assertEqual(personal.file_hashes(personal.snapshot_package(backup)), first.data["installation"]["files"])
        self.assertEqual(json.loads((backup / "expert.json").read_text(encoding="utf-8"))["version"], "1.0.0")
        self.assertFalse((backup / ".git").exists())
        self.assertNotIn("recoveryPaths", updated.data["installation"])
        self.assertFalse(any(item.get("code") in {"PERSONAL_BACKUP_RETAINED", "PERSONAL_STAGE_RETAINED"} for item in updated.findings))
        # The retained complete source is a usable install input. Restore only
        # its bytes while keeping the live repository history at the target.
        restored = self.install(backup, force=True, expected_revision=updated.data["installation"]["revision"])
        self.assertEqual(restored.data["installation"]["revision"], old)
        self.assertEqual(restored.data["installation"]["files"], first.data["installation"]["files"])
        self.assertEqual((destination / ".git").stat().st_ino, git_inode)
        self.assertEqual((destination / ".git" / "HEAD").read_text(encoding="utf-8"), "preserved existing history")
        self.assertTrue(backup.is_dir())

    def test_update_without_git_retains_a_restorable_complete_previous_version(self) -> None:
        source = self.make_package(version="1.0.0")
        first = self.install(source)
        self.assertIsNone(first.data["installation"]["backupDir"])
        changed = self.make_package(suffix="changed", changed=True, version="2.0.0")
        updated = self.install(changed, force=True, expected_revision=first.data["installation"]["revision"])
        installed = updated.data["installation"]
        backup = Path(installed["backupDir"])
        self.assertEqual(backup.parent, self.personal_root)
        self.assertTrue(backup.name.startswith(".personal-expert.backup-"))
        self.assertEqual(installed["backupReadback"], "passed")
        self.assertEqual(installed["backupRevision"], first.data["installation"]["revision"])
        self.assertEqual(installed["backupGitHistory"], "absent")
        self.assertIsNone(installed["gitHistoryDir"])
        self.assertNotIn("recoveryPaths", installed)
        self.assertEqual(personal.file_hashes(personal.snapshot_package(backup)), first.data["installation"]["files"])
        self.assertTrue((backup / "opencode.json").is_file())
        self.assertTrue((backup / ".opencode" / "agents" / "personal-lead.md").is_file())
        self.assertEqual(json.loads((backup / "expert.json").read_text(encoding="utf-8"))["version"], "1.0.0")
        restored = self.install(backup, force=True, expected_revision=installed["revision"])
        self.assertEqual(restored.data["installation"]["files"], first.data["installation"]["files"])
        self.assertEqual(restored.data["installation"]["revision"], first.data["installation"]["revision"])
        restored_target = Path(restored.data["installation"]["packageDir"])
        self.assertEqual(json.loads((restored_target / "expert.json").read_text(encoding="utf-8"))["version"], "1.0.0")
        self.assertEqual(json.loads((Path(restored.data["installation"]["backupDir"]) / "expert.json").read_text(encoding="utf-8"))["version"], "2.0.0")

    def test_invalid_input_never_publishes(self) -> None:
        source = self.make_package()
        (source / "opencode.json").unlink()
        result = self.install(source)
        self.assertFalse(result.ok)
        self.assertEqual(result.gates["install"], "not-run")
        self.assertFalse(self.personal_root.exists())

    def test_bom_manifest_rejected_before_publish(self) -> None:
        source = self.make_package()
        manifest = source / "expert.json"
        manifest.write_bytes(b"\xef\xbb\xbf" + manifest.read_bytes())
        with self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(source)
        self.assertEqual(caught.exception.code, "PERSONAL_MANIFEST_INVALID")
        self.assertFalse(self.personal_root.exists())

    def test_symlink_input_and_ancestor_rejected(self) -> None:
        source = self.make_package()
        linked = source / "linked"
        try:
            linked.symlink_to(source / "expert.json")
        except OSError as error:
            self.skipTest(f"host cannot create fixture symlink: {error}")
        with self.assertRaises(safe_input.InputInspectionError):
            self.install(source)
        linked.unlink()
        alias = self.root / "source-alias"
        alias.symlink_to(source.parent, target_is_directory=True)
        with self.assertRaises(cli_contract.CliContractError):
            self.install(alias / source.name)
        self.assertFalse(self.personal_root.exists())

    def test_nested_source_target_rejected(self) -> None:
        source = self.make_package()
        nested_env = {**self.env, "MOBILEWORK_MY_EXPERTS_DIR": str(source / "nested-personal")}
        with self.assertRaises(cli_contract.CliContractError) as caught:
            personal.install_personal_package(source, env=nested_env, workspace_root=self.workspace)
        self.assertEqual(caught.exception.code, "PERSONAL_INPUT_TARGET_OVERLAP")
        self.assertFalse((source / "nested-personal").exists())

    def test_source_mutation_after_validation_installs_captured_bytes(self) -> None:
        source = self.make_package()
        expected = (source / "README.md").read_bytes()
        validate = personal.package_snapshot.validate_snapshot
        def mutate(snapshot):
            result = validate(snapshot)
            (source / "README.md").write_text("source changed after capture", encoding="utf-8")
            return result
        with patch.object(personal.package_snapshot, "validate_snapshot", side_effect=mutate):
            result = self.install(source)
        destination = Path(result.data["installation"]["packageDir"])
        self.assertEqual((destination / "README.md").read_bytes(), expected)

    def test_target_drift_before_swap_aborts_without_overwriting(self) -> None:
        source = self.make_package()
        first = self.install(source)
        destination = Path(first.data["installation"]["packageDir"])
        changed = self.make_package(suffix="changed", changed=True)
        readback = personal._readback
        drifted = False
        def drift(path, snapshot):
            nonlocal drifted
            if path != destination and ".staging-" in str(path) and not drifted:
                drifted = True
                (destination / "README.md").write_text("concurrent user edit", encoding="utf-8")
            return readback(path, snapshot)
        with patch.object(personal, "_readback", side_effect=drift), self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(changed, force=True, expected_revision=first.data["installation"]["revision"])
        self.assertEqual((destination / "README.md").read_text(encoding="utf-8"), "concurrent user edit")
        self.assertFalse(caught.exception.data["installation"]["rollbackVerified"])

    def test_concurrent_new_target_is_not_replaced(self) -> None:
        source = self.make_package()
        destination = self.personal_root / "personal-expert"
        rename = personal._rename_absent
        created = False
        def create_before_publish(current, target):
            nonlocal created
            if target == destination and not created:
                created = True
                target.mkdir()
                (target / "keep.txt").write_text("concurrent owner", encoding="utf-8")
            return rename(current, target)
        with patch.object(personal, "_rename_absent", side_effect=create_before_publish), self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(source)
        self.assertEqual(caught.exception.code, "PERSONAL_RECOVERY_REQUIRED")
        self.assertEqual((destination / "keep.txt").read_text(encoding="utf-8"), "concurrent owner")
        self.assertFalse((destination / "expert.json").exists())
        self.assertTrue((source / "expert.json").is_file())

    def test_git_worktree_pointer_is_rejected_without_modification(self) -> None:
        source = self.make_package()
        first = self.install(source)
        destination = Path(first.data["installation"]["packageDir"])
        pointer = destination / ".git"
        pointer.write_text("gitdir: external-history", encoding="utf-8")
        changed = self.make_package(suffix="changed", changed=True)
        with self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(changed, force=True, expected_revision=create_expert.calculate_package_revision(destination))
        self.assertEqual(caught.exception.code, "PERSONAL_GIT_LAYOUT_UNSUPPORTED")
        self.assertEqual(pointer.read_text(encoding="utf-8"), "gitdir: external-history")

    def test_extra_target_cache_cannot_be_hidden_from_readback_revision(self) -> None:
        source = self.make_package()
        first = self.install(source)
        destination = Path(first.data["installation"]["packageDir"])
        # The product ignores .pyc, but counts .pyo. It must participate in the
        # expected revision even though new source publishing omits both caches.
        cache = destination / "stale.pyo"
        cache.write_bytes(b"old cache")
        revision = create_expert.calculate_package_revision(destination)
        self.assertNotEqual(revision, first.data["installation"]["revision"])
        with self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(source)
        self.assertEqual(caught.exception.code, "PERSONAL_UPDATE_REQUIRES_REVISION")
        result = self.install(source, force=True, expected_revision=revision)
        self.assertEqual(result.data["installation"]["status"], "updated")
        self.assertFalse(cache.exists())

    def test_retired_recording_slugs_hidden_by_product_are_rejected(self) -> None:
        source = self.make_package()
        manifest_path = source / "expert.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for slug in ["cmjt-record-replay", "sop-recorder-skill-generator", "windows-sop-recorder-skill-generator"]:
            with self.subTest(slug=slug):
                manifest["slug"] = slug
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                with self.assertRaises(cli_contract.CliContractError) as caught:
                    self.install(source)
                self.assertEqual(caught.exception.code, "PERSONAL_SLUG_HIDDEN_BY_PRODUCT")
                self.assertFalse(self.personal_root.exists())

    def test_live_readback_failure_rolls_back_and_preserves_git(self) -> None:
        source = self.make_package()
        first = self.install(source)
        destination = Path(first.data["installation"]["packageDir"])
        (destination / ".git").mkdir()
        (destination / ".git" / "HEAD").write_text("keep history", encoding="utf-8")
        changed = self.make_package(suffix="changed", changed=True)
        changed_revision = personal.package_revision(personal.snapshot_package(changed))
        readback = personal._readback
        failed_once = False
        def fail_new_live(path, snapshot):
            nonlocal failed_once
            if path == destination and personal.package_revision(snapshot) == changed_revision and not failed_once:
                failed_once = True
                raise OSError("injected live readback failure")
            return readback(path, snapshot)
        with patch.object(personal, "_readback", side_effect=fail_new_live), self.assertRaises(cli_contract.CliContractError) as caught:
            self.install(changed, force=True, expected_revision=first.data["installation"]["revision"])
        self.assertEqual(caught.exception.code, "PERSONAL_INSTALL_ROLLED_BACK")
        self.assertTrue(caught.exception.data["installation"]["rollbackVerified"])
        self.assertEqual(create_expert.calculate_package_revision(destination), first.data["installation"]["revision"])
        self.assertEqual((destination / ".git" / "HEAD").read_text(encoding="utf-8"), "keep history")
        recovery = caught.exception.data["installation"]["recoveryPaths"]
        self.assertEqual(len(recovery), 1)
        self.assertTrue(Path(recovery[0]).is_dir())

    def test_reader_failure_keeps_successful_install_evidence(self) -> None:
        source = self.make_package()
        with patch.object(personal, "verify_discovery", return_value={"status": "failed", "reason": "injected"}):
            result = self.install(source)
        self.assertFalse(result.ok)
        self.assertEqual(result.exit_code, 1)
        self.assertEqual(result.gates["install"], "passed")
        self.assertEqual(result.data["installation"]["status"], "installed")
        self.assertEqual(result.runtime["status"], "not-tested")
        self.assertTrue(Path(result.data["installation"]["packageDir"]).is_dir())
        result.as_dict()  # The partial-success evidence must still obey schema v2.

    def test_reader_pair_and_package_embedded_reader_rejected(self) -> None:
        source = self.make_package()
        with self.assertRaises(cli_contract.CliArgumentError):
            self.install(source, reader_module=Path("my-experts.mjs"))
        embedded = source / "my-experts.mjs"
        embedded.write_text("throw new Error('must never run')", encoding="utf-8")
        with self.assertRaises(cli_contract.CliArgumentError):
            self.install(source, reader_module=embedded, node=Path(sys.executable))
        self.assertFalse(self.personal_root.exists())

    def test_cli_outputs_one_schema_v2_document(self) -> None:
        source = self.make_package()
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.dict(os.environ, self.env), redirect_stdout(stdout), redirect_stderr(stderr):
            exit_code = install_my_expert.main(["--package-dir", str(source)])
        payload = json.loads(stdout.getvalue())
        self.assertEqual(exit_code, 0, stderr.getvalue())
        self.assertEqual(list(payload), list(cli_contract.SCHEMA_V2_FIELDS))
        self.assertEqual(payload["operation"], "install-my-expert")

    def test_real_product_reader_finds_generated_expert_and_team(self) -> None:
        reader, node = self.trusted_reader()
        for team in (False, True):
            with self.subTest(team=team):
                source = self.make_package(team=team, suffix="team-source" if team else "expert-source")
                result = self.install(source, reader_module=reader, node=node)
                self.assertTrue(result.ok, result.as_dict())
                evidence = result.data["visibility"]["discovery"]
                self.assertEqual(evidence["status"], "passed")
                self.assertEqual(evidence["kind"], "team" if team else "expert")
                self.assertEqual(evidence["revision"], result.data["installation"]["revision"])
                self.assertEqual(evidence["packageDir"], result.data["installation"]["packageDir"])
                self.assertEqual(result.data["visibility"]["ui"]["status"], "not-tested")
                self.assertEqual(result.runtime["status"], "not-tested")

    def test_old_workspace_projection_is_not_in_product_personal_list(self) -> None:
        reader, node = self.trusted_reader()
        source = self.make_package()
        # Reproduce the previous projection shape: runtime resources/config,
        # without personal/<slug>/expert.json and root opencode.json.
        shutil.copytree(source / ".opencode", self.workspace / ".opencode")
        shutil.copyfile(source / "opencode.json", self.workspace / ".opencode" / "opencode.jsonc")
        self.personal_root.mkdir()
        trusted = personal._check_reader_arguments(reader, node, source=source, personal_root=self.personal_root)
        snapshot = personal.snapshot_package(source)
        evidence = personal.verify_discovery(self.personal_root, "personal-expert", "expert", personal.package_revision(snapshot), trusted)
        self.assert_reader_hash(evidence)
        self.assertEqual(evidence["status"], "failed")
        self.assertEqual(evidence["matchCount"], 0)
        self.assertIsNone(evidence["packageDir"])

    def test_real_reader_after_same_slug_update_and_in_place_verification(self) -> None:
        reader, node = self.trusted_reader()
        # Configuration text must remain data even when it resembles an old
        # implementation's substitution marker.
        self.personal_root = self.root / "READER personal"
        self.env["MOBILEWORK_MY_EXPERTS_DIR"] = str(self.personal_root)
        source = self.make_package()
        first = self.install(source, reader_module=reader, node=node)
        changed = self.make_package(suffix="changed", changed=True)
        second = self.install(changed, force=True, expected_revision=first.data["installation"]["revision"], reader_module=reader, node=node)
        self.assertEqual(second.data["visibility"]["discovery"]["status"], "passed")
        self.assertNotEqual(first.data["installation"]["revision"], second.data["installation"]["revision"])
        final = self.install(Path(second.data["installation"]["packageDir"]), reader_module=reader, node=node)
        self.assertEqual(final.data["installation"]["status"], "unchanged")
        self.assertEqual(final.data["visibility"]["discovery"]["status"], "passed")

    def test_real_reader_ignores_retained_backup_for_expert_and_git_team(self) -> None:
        reader, node = self.trusted_reader()
        for team in (False, True):
            with self.subTest(team=team):
                label = "team" if team else "expert"
                self.personal_root = self.root / ("reader-personal-" + label)
                self.env["MOBILEWORK_MY_EXPERTS_DIR"] = str(self.personal_root)
                source = self.make_package(team=team, suffix=label + "-old", version="1.0.0")
                first = self.install(source, reader_module=reader, node=node)
                target = Path(first.data["installation"]["packageDir"])
                if team:
                    (target / ".git").mkdir()
                    (target / ".git" / "HEAD").write_text("preserve history", encoding="utf-8")
                changed = self.make_package(team=team, suffix=label + "-new", changed=True, version="1.1.0")
                result = self.install(changed, force=True, expected_revision=first.data["installation"]["revision"], reader_module=reader, node=node)
                self.assertTrue(result.ok, result.as_dict())
                installed = result.data["installation"]
                backup = Path(installed["backupDir"])
                self.assertEqual(installed["backupReadback"], "passed")
                self.assertEqual(personal.package_revision(personal.snapshot_package(backup)), first.data["installation"]["revision"])
                evidence = result.data["visibility"]["discovery"]
                self.assertEqual(evidence["status"], "passed")
                self.assertEqual(evidence["matchCount"], 1)
                self.assertEqual(evidence["revision"], installed["revision"])
                self.assertEqual(evidence["packageDir"], str(target))
                self.assertNotEqual(evidence["revision"], installed["backupRevision"])
                self.assertNotIn("recoveryPaths", installed)


if __name__ == "__main__":
    unittest.main()
