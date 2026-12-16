from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_expert_vcs as fixtures
import test_permission_policy as permissions
import test_vcs_recovery as recovery

expert_vcs = fixtures.expert_vcs


class VcsFinalGuardTests(unittest.TestCase):
    generate = fixtures.ExpertVcsTests.generate
    configure_identity = fixtures.ExpertVcsTests.configure_identity
    package = recovery.VcsRecoveryTests.package
    incomplete_release = recovery.VcsRecoveryTests.incomplete_release

    def test_generated_permission_changes_require_minor_or_major(self) -> None:
        builder = permissions.PermissionPolicyTests()
        generated = {}
        manifests = {}
        for level in permissions.permission_policy.AUTONOMY_ORDER:
            role = permissions.role(autonomy=level)
            generated[level] = builder.build(role, [permissions.workflow("adaptive")])[0]
            manifests[level] = {"slug": "a", "type": "expert", "agent": role}
        changed = 0
        for before, old_permission in generated.items():
            for after, new_permission in generated.items():
                with self.subTest(before=before, after=after):
                    bump = expert_vcs.classify_change(manifests[before], manifests[after])[0]
                    if old_permission != new_permission:
                        changed += 1
                        self.assertEqual(bump, "minor")
                        renamed = {**manifests[after], "slug": "renamed"}
                        self.assertEqual(expert_vcs.classify_change(manifests[before], renamed)[0], "major")
                    else:
                        self.assertEqual(bump, "patch")
        self.assertEqual(changed, len(generated) * (len(generated) - 1))

    def test_readme_hidden_flags_block_release_and_resume_without_changing_index(self) -> None:
        for flag in ("--assume-unchanged", "--skip-worktree"):
            for action in ("release", "resume"):
                with self.subTest(flag=flag, action=action), tempfile.TemporaryDirectory() as temp:
                    package = self.package(Path(temp))
                    incomplete = self.incomplete_release(package)
                    expert_vcs._run(package, ["update-index", flag, "--", "README.md"])
                    readme = (package / "README.md").read_bytes() + b"\nUser-owned correction.\n"
                    (package / "README.md").write_bytes(readme)
                    self.assertEqual(expert_vcs._status(package), [])
                    self.assertTrue(expert_vcs.validate_expert.validate_package(package).ok)
                    index = expert_vcs._run(package, ["ls-files", "-v", "-z"]).stdout
                    manifest = (package / "expert.json").read_bytes()
                    with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "hidden index flags"):
                        if action == "release":
                            expert_vcs.release(package, "1.0.1")
                        else:
                            expert_vcs.resume_release(package, "1.0.0", incomplete["commit"])
                    self.assertEqual((package / "README.md").read_bytes(), readme)
                    self.assertEqual((package / "expert.json").read_bytes(), manifest)
                    self.assertEqual(expert_vcs._run(package, ["ls-files", "-v", "-z"]).stdout, index)
                    self.assertEqual(expert_vcs._head(package), incomplete["commit"])
                    self.assertEqual(expert_vcs.last_release_tag(package), "")

    def test_hidden_flag_added_before_tag_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            state = {"committed": False, "injected": False}

            def inject_flag(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "commit":
                    state["committed"] = True
                if (state["committed"] and not state["injected"]
                        and arguments[0] == "rev-parse" and arguments[-1] == "refs/tags/v1.0.0"):
                    original_run(root, ["update-index", "--skip-worktree", "--", "README.md"])
                    state["injected"] = True
                return result

            with patch.object(expert_vcs, "_run", side_effect=inject_flag):
                with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired) as caught:
                    expert_vcs.release(package, "1.0.0")
            self.assertIn("hidden index flags", caught.exception.result["recoveryError"])
            self.assertTrue(state["injected"])
            self.assertIsNotNone(expert_vcs._head(package))
            self.assertEqual(expert_vcs.last_release_tag(package), "")
            self.assertIn("S README.md\0", expert_vcs._run(package, ["ls-files", "-v", "-z"]).stdout)

    def test_hidden_readme_change_after_tag_is_detected_without_removing_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            captured = {}

            def inject_flag(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "tag" and "-a" in arguments:
                    original_run(root, ["update-index", "--assume-unchanged", "--", "README.md"])
                    captured["readme"] = (root / "README.md").read_bytes() + b"\nUser correction.\n"
                    (root / "README.md").write_bytes(captured["readme"])
                return result

            with patch.object(expert_vcs, "_run", side_effect=inject_flag):
                result = expert_vcs.release(package, "1.0.0")
            self.assertEqual(result["status"], "release-incomplete")
            self.assertFalse(result["retryable"])
            self.assertIn("hidden index flags", result["message"])
            self.assertEqual((package / "README.md").read_bytes(), captured["readme"])
            self.assertIn("h README.md\0", expert_vcs._run(package, ["ls-files", "-v", "-z"]).stdout)
            self.assertEqual(expert_vcs._head(package), result["commit"])

    def test_commit_response_and_followup_read_failures_preserve_both_errors(self) -> None:
        for failed_read in ("head", "head-returncode", "parents", "tree"):
            with self.subTest(failed_read=failed_read), tempfile.TemporaryDirectory() as temp:
                package = self.package(Path(temp))
                original_run = expert_vcs._run
                committed = False

                def fail_readback(root, arguments, *, check=True):
                    nonlocal committed
                    if arguments[0] == "commit":
                        original_run(root, arguments, check=check)
                        committed = True
                        raise expert_vcs.ExpertVcsError("injected commit response loss")
                    is_failed_read = (
                        (failed_read in {"head", "head-returncode"} and arguments[0] == "rev-parse" and arguments[-1] == "HEAD")
                        or (failed_read == "parents" and arguments[0] == "show" and "--format=%P" in arguments)
                        or (failed_read == "tree" and arguments[0] == "rev-parse" and arguments[-1].endswith("^{tree}"))
                    )
                    if committed and is_failed_read:
                        if failed_read == "head-returncode":
                            return subprocess.CompletedProcess(arguments, 128, "", "injected followup read failure")
                        raise expert_vcs.ExpertVcsError("injected followup read failure")
                    return original_run(root, arguments, check=check)

                with patch.object(expert_vcs, "_run", side_effect=fail_readback):
                    with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired) as caught:
                        expert_vcs.release(package, "1.0.0")
                result = caught.exception.result
                self.assertEqual(result["originalError"], "injected commit response loss")
                self.assertIn("injected followup read failure", result["recoveryError"])
                self.assertEqual(expert_vcs._run(package, ["rev-list", "--count", "HEAD"]).stdout.strip(), "1")
                self.assertEqual(json.loads((package / "expert.json").read_text())["version"], "1.0.0")
                self.assertEqual(expert_vcs._status(package), [])
                self.assertEqual(expert_vcs.last_release_tag(package), "")

    def test_rollback_head_read_failure_does_not_overwrite_original_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            failed = False
            reads = 0

            def fail_rollback_read(root, arguments, *, check=True):
                nonlocal failed, reads
                if arguments[0] == "commit":
                    failed = True
                    raise expert_vcs.ExpertVcsError("injected commit failure")
                if failed and arguments[0] == "rev-parse" and arguments[-1] == "HEAD":
                    reads += 1
                    if reads >= 2:
                        raise expert_vcs.ExpertVcsError("injected rollback HEAD read failure")
                return original_run(root, arguments, check=check)

            with patch.object(expert_vcs, "_run", side_effect=fail_rollback_read):
                with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired) as caught:
                    expert_vcs.release(package, "1.0.0")
            result = caught.exception.result
            self.assertEqual(result["originalError"], "injected commit failure")
            self.assertIn("injected rollback HEAD read failure", result["recoveryError"])
            self.assertEqual(reads, 2)
            self.assertEqual(json.loads((package / "expert.json").read_text())["version"], "1.0.0")
            self.assertTrue(expert_vcs._index_state(package))
            self.assertIsNone(expert_vcs._head(package))

    def test_intent_to_add_blocks_release_and_preserves_user_index(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            expert_vcs._run(package, ["add", "-N", "--", "README.md"])
            self.assertIn((" A", "README.md"), expert_vcs._status(package))
            index = (package / ".git" / "index").read_bytes()
            manifest = (package / "expert.json").read_bytes()
            with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "intent-to-add"):
                expert_vcs.release(package, "1.0.0")
            self.assertEqual((package / ".git" / "index").read_bytes(), index)
            self.assertEqual((package / "expert.json").read_bytes(), manifest)
            self.assertIsNone(expert_vcs._head(package))


if __name__ == "__main__":
    unittest.main()
