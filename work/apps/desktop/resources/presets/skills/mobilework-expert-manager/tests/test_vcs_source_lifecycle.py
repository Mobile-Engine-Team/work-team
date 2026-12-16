from __future__ import annotations

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_expert_vcs as fixtures
import import_reference
import import_skill

expert_vcs = fixtures.expert_vcs
create_expert = fixtures.create_expert


class VcsSourceLifecycleTests(unittest.TestCase):
    generate = fixtures.ExpertVcsTests.generate

    def unversioned_package(self, root: Path) -> Path:
        generated = self.generate(root)
        target = root / "unversioned" / generated.name
        shutil.copytree(generated, target, ignore=shutil.ignore_patterns(".git"))
        self.assertFalse((target / ".git").exists())
        return target

    def source_skill(self, root: Path, *, valid: bool = True) -> Path:
        source = root / "uploads" / "review-checklist"
        source.mkdir(parents=True)
        (source / "SKILL.md").write_text(
            "---\nname: review-checklist\ndescription: Apply a review checklist to a draft.\n---\n\n"
            "# Review checklist\n\nCheck the supplied draft and report supported corrections.\n"
            if valid else "invalid skill without frontmatter\n",
            encoding="utf-8",
        )
        return source

    def apply_skill(self, package: Path, source: Path) -> dict:
        return import_skill.import_skill(
            package, source, assign_to=[], all_members=False, replace=False, confirm_managed=False,
        )

    def apply_reference(self, package: Path, source: Path, *, replace: bool = False) -> dict:
        return import_reference.import_reference(
            package, source, alias="review-guidance", description="Review a draft using the supplied guidance.",
            assign_to=[], all_members=False, hidden=False, replace=replace, confirmed=True,
        )

    def test_first_skill_and_reference_import_finalize_inside_shared_lock(self) -> None:
        for kind in ("skill", "reference"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                package = self.unversioned_package(root)
                source = self.source_skill(root) if kind == "skill" else root / "source.md"
                if kind == "reference":
                    source.write_text("# Guidance\nUse the supplied evidence.\n", encoding="utf-8")
                original = expert_vcs.finalize_trusted_source_change

                def checked_finalize(target, *, previous_revision):
                    self.assertTrue(create_expert.package_lock_path(target.parent, target.name).is_dir())
                    return original(target, previous_revision=previous_revision)

                with patch.object(expert_vcs, "finalize_trusted_source_change", side_effect=checked_finalize):
                    result = self.apply_skill(package, source) if kind == "skill" else self.apply_reference(package, source)
                self.assertTrue(result["vcs"]["initialized"])
                self.assertTrue(result["vcs"]["versionPending"])
                self.assertEqual(expert_vcs.repository_root(package), package.resolve())
                self.assertEqual(expert_vcs.propose_version(package).version, "1.0.0")
                self.assertIsNone(expert_vcs._head(package))
                self.assertEqual(expert_vcs._run(package, ["remote"]).stdout, "")

    def test_reused_skill_and_identical_reference_do_not_initialize(self) -> None:
        for kind in ("skill", "reference"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                package = self.unversioned_package(root)
                source = self.source_skill(root) if kind == "skill" else root / "source.md"
                if kind == "reference":
                    source.write_text("# Guidance\nUse the supplied evidence.\n", encoding="utf-8")
                if kind == "skill":
                    self.apply_skill(package, source)
                else:
                    self.apply_reference(package, source)
                (package / ".git").rename(root / "saved-history")
                before = create_expert.calculate_package_revision(package)
                with patch.object(expert_vcs, "initialize_repository", side_effect=AssertionError("unexpected init")):
                    result = (
                        self.apply_skill(package, source) if kind == "skill"
                        else self.apply_reference(package, source, replace=True)
                    )
                self.assertEqual(result["vcs"], {"changed": False, "status": "unchanged"})
                self.assertFalse((package / ".git").exists())
                self.assertEqual(create_expert.calculate_package_revision(package), before)

    def test_failed_import_does_not_initialize_or_change_source(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            package = self.unversioned_package(root)
            source = self.source_skill(root, valid=False)
            before = create_expert.calculate_package_revision(package)
            with patch.object(expert_vcs, "initialize_repository", side_effect=AssertionError("unexpected init")):
                with self.assertRaises(import_skill.ImportSkillError):
                    self.apply_skill(package, source)
            self.assertFalse((package / ".git").exists())
            self.assertEqual(create_expert.calculate_package_revision(package), before)

    def test_missing_git_keeps_import_successful_without_version_pending(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            package = self.unversioned_package(root)
            source = self.source_skill(root)
            before = create_expert.calculate_package_revision(package)
            with patch.object(expert_vcs.shutil, "which", return_value=None):
                result = self.apply_skill(package, source)
            self.assertEqual(result["status"], "package-valid")
            self.assertEqual(result["vcs"], {"changed": True, "status": "git-unavailable"})
            self.assertNotEqual(create_expert.calculate_package_revision(package), before)
            self.assertFalse((package / ".git").exists())

    def test_initialization_failure_reports_successful_source_change(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            package = self.unversioned_package(root)
            source = self.source_skill(root)
            before = create_expert.calculate_package_revision(package)
            with patch.object(expert_vcs, "initialize_repository", side_effect=expert_vcs.ExpertVcsError("injected init failure")):
                with self.assertRaisesRegex(import_skill.ImportSkillError, "SOURCE_UPDATED_VCS_PENDING"):
                    self.apply_skill(package, source)
            self.assertNotEqual(create_expert.calculate_package_revision(package), before)
            self.assertFalse((package / ".git").exists())
            manifest = json.loads((package / "expert.json").read_text(encoding="utf-8"))
            self.assertIn("review-checklist", manifest["agent"]["skills"])
            self.assertTrue(fixtures.expert_vcs.validate_expert.validate_package(package).ok)

    def test_installed_git_launch_failure_is_not_treated_as_missing_git(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.unversioned_package(Path(temp))
            with (
                patch.object(expert_vcs.shutil, "which", return_value="git"),
                patch.object(expert_vcs.subprocess, "run", side_effect=PermissionError("launch denied")),
            ):
                with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "SOURCE_UPDATED_VCS_PENDING.*Git could not be started"):
                    expert_vcs.finalize_trusted_source_change(package, previous_revision=None)
            self.assertFalse((package / ".git").exists())


if __name__ == "__main__":
    unittest.main()
