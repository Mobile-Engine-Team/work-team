from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_expert_vcs as fixtures

expert_vcs = fixtures.expert_vcs
create_expert = fixtures.create_expert


class VcsRecoveryTests(unittest.TestCase):
    generate = fixtures.ExpertVcsTests.generate
    configure_identity = fixtures.ExpertVcsTests.configure_identity

    def package(self, root: Path) -> Path:
        package = self.generate(root)
        self.configure_identity(package)
        return package

    def incomplete_release(self, package: Path) -> dict:
        original = expert_vcs._run

        def fail_tag(root, arguments, *, check=True):
            if arguments[0] == "tag" and "-a" in arguments:
                return subprocess.CompletedProcess(arguments, 1, "", "injected tag failure")
            return original(root, arguments, check=check)

        with patch.object(expert_vcs, "_run", side_effect=fail_tag):
            result = expert_vcs.release(package, "1.0.0")
        self.assertEqual(result["status"], "release-incomplete")
        self.assertEqual(result["recovery"]["expectedCommit"], result["commit"])
        return result

    def test_all_role_autonomy_changes_are_at_least_minor(self) -> None:
        levels = ("scripted", "fixed", "bounded", "guided", "adaptive")
        for before in (None, *levels):
            for after in (None, *levels):
                with self.subTest(before=before, after=after):
                    previous = {"slug": "a", "type": "expert", "agent": {"id": "a"}}
                    if before is not None:
                        previous["agent"]["autonomy"] = before
                    current = json.loads(json.dumps(previous))
                    if after is None:
                        current["agent"].pop("autonomy", None)
                    else:
                        current["agent"]["autonomy"] = after
                    expected = "patch" if before == after else "minor"
                    self.assertEqual(expert_vcs.classify_change(previous, current)[0], expected)
        previous = {"slug": "a", "type": "team", "primary_agent": {"id": "leader", "autonomy": "bounded"},
                    "subagents": [{"id": "worker", "autonomy": "bounded"}]}
        current = json.loads(json.dumps(previous))
        current["subagents"][0]["autonomy"] = "adaptive"
        self.assertEqual(expert_vcs.classify_change(previous, current)[0], "minor")
        current["slug"] = "renamed"
        self.assertEqual(expert_vcs.classify_change(previous, current)[0], "major")

    def test_real_git_index_lock_failure_restores_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original = (package / "expert.json").read_bytes()
            initial_index = expert_vcs._index_state(package)
            lock = package / ".git" / "index.lock"
            lock.write_bytes(b"fixture-owned index lock")
            try:
                with self.assertRaises(expert_vcs.ExpertVcsError) as caught:
                    expert_vcs.release(package, "1.0.0")
                self.assertNotIsInstance(caught.exception, expert_vcs.ExpertVcsRecoveryRequired)
                self.assertIn("index.lock", str(caught.exception))
                self.assertEqual((package / "expert.json").read_bytes(), original)
                self.assertEqual(expert_vcs._index_state(package), initial_index)
                self.assertEqual(lock.read_bytes(), b"fixture-owned index lock")
                self.assertIsNone(expert_vcs._head(package))
            finally:
                lock.unlink()

    def test_add_applied_then_failure_preserves_unknown_index_state(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            captured = {}

            def fail_after_add(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "add":
                    captured["index"] = expert_vcs._index_state(root)
                    captured["manifest"] = (root / "expert.json").read_bytes()
                    raise expert_vcs.ExpertVcsError("add outcome injected after Git wrote its index")
                return result

            with patch.object(expert_vcs, "_run", side_effect=fail_after_add):
                with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired) as caught:
                    expert_vcs.release(package, "1.0.0")
            self.assertEqual(caught.exception.result["status"], "release-recovery-required")
            self.assertEqual(expert_vcs._index_state(package), captured["index"])
            self.assertEqual((package / "expert.json").read_bytes(), captured["manifest"])
            self.assertIsNone(expert_vcs._head(package))

    def test_concurrent_manifest_or_index_change_is_not_rolled_back(self) -> None:
        for change in ("manifest", "index"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temp:
                package = self.package(Path(temp))
                original_run = expert_vcs._run
                captured = {}

                def fail_commit(root, arguments, *, check=True):
                    if arguments[0] == "commit":
                        if change == "manifest":
                            data = json.loads((root / "expert.json").read_text(encoding="utf-8"))
                            data["description"] = "concurrent user correction"
                            (root / "expert.json").write_text(json.dumps(data), encoding="utf-8")
                        else:
                            (root / "user-note.txt").write_text("concurrent note", encoding="utf-8")
                            original_run(root, ["add", "--", "user-note.txt"])
                        captured["index"] = expert_vcs._index_state(root)
                        captured["manifest"] = (root / "expert.json").read_bytes()
                        raise expert_vcs.ExpertVcsError("injected commit failure after concurrent change")
                    return original_run(root, arguments, check=check)

                with patch.object(expert_vcs, "_run", side_effect=fail_commit):
                    with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired):
                        expert_vcs.release(package, "1.0.0")
                self.assertEqual(expert_vcs._index_state(package), captured["index"])
                self.assertEqual((package / "expert.json").read_bytes(), captured["manifest"])
                self.assertIsNone(expert_vcs._head(package))

    def test_foreign_staged_path_during_add_is_preserved_and_not_committed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            captured = {}

            def concurrent_add(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "add":
                    (root / "user-note.txt").write_text("user-owned content", encoding="utf-8")
                    original_run(root, ["add", "--", "user-note.txt"])
                    captured["index"] = expert_vcs._index_state(root)
                    captured["manifest"] = (root / "expert.json").read_bytes()
                return result

            with patch.object(expert_vcs, "_run", side_effect=concurrent_add):
                with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired) as caught:
                    expert_vcs.release(package, "1.0.0")
            self.assertIn("outside the release paths", caught.exception.result["originalError"])
            self.assertEqual(expert_vcs._index_state(package), captured["index"])
            self.assertEqual((package / "expert.json").read_bytes(), captured["manifest"])
            self.assertEqual((package / "user-note.txt").read_text(encoding="utf-8"), "user-owned content")
            self.assertIsNone(expert_vcs._head(package))
            self.assertEqual(expert_vcs.last_release_tag(package), "")

    def test_external_commit_is_preserved_without_creating_release_tag(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            captured = {}

            def external_commit(root, arguments, *, check=True):
                if arguments[0] == "commit":
                    original_run(root, ["commit", "-m", "user-owned concurrent commit"])
                    captured["commit"] = expert_vcs._head(root)
                    raise expert_vcs.ExpertVcsError("injected external HEAD change")
                return original_run(root, arguments, check=check)

            with patch.object(expert_vcs, "_run", side_effect=external_commit):
                with self.assertRaises(expert_vcs.ExpertVcsRecoveryRequired):
                    expert_vcs.release(package, "1.0.0")
            self.assertEqual(expert_vcs._head(package), captured["commit"])
            self.assertEqual(expert_vcs._status(package), [])
            self.assertEqual(expert_vcs.last_release_tag(package), "")

    def test_commit_applied_then_error_does_not_restore_committed_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run

            def uncertain_commit(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "commit":
                    raise expert_vcs.ExpertVcsError("injected response loss after commit")
                return result

            with patch.object(expert_vcs, "_run", side_effect=uncertain_commit):
                result = expert_vcs.release(package, "1.0.0")
            self.assertTrue(result["ok"], result)
            self.assertEqual(expert_vcs._run(package, ["rev-list", "--count", "HEAD"]).stdout.strip(), "1")
            self.assertEqual(json.loads((package / "expert.json").read_text())["version"], "1.0.0")
            self.assertEqual(expert_vcs._status(package), [])

    def test_tag_applied_then_reported_failure_resumes_without_writes(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run

            def uncertain_tag(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "tag" and "-a" in arguments:
                    return subprocess.CompletedProcess(arguments, 1, "", "injected response loss")
                return result

            with patch.object(expert_vcs, "_run", side_effect=uncertain_tag):
                incomplete = expert_vcs.release(package, "1.0.0")
            self.assertEqual(incomplete["status"], "release-incomplete")
            with patch.object(expert_vcs, "_run", wraps=original_run) as observed:
                result = expert_vcs.resume_release(package, "1.0.0", incomplete["commit"])
            self.assertTrue(result["ok"], result)
            mutations = {"add", "commit", "tag", "restore", "rm", "read-tree"}
            self.assertFalse(any(call.args[1][0] in mutations for call in observed.call_args_list))
            self.assertEqual(result["commit"], incomplete["commit"])

    def test_tag_exception_returns_resumable_commit_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run

            def fail_tag(root, arguments, *, check=True):
                if arguments[0] == "tag" and "-a" in arguments:
                    raise OSError("injected Git launch failure")
                return original_run(root, arguments, check=check)

            with patch.object(expert_vcs, "_run", side_effect=fail_tag):
                incomplete = expert_vcs.release(package, "1.0.0")
            self.assertEqual(incomplete["status"], "release-incomplete")
            self.assertEqual(incomplete["recovery"]["expectedCommit"], expert_vcs._head(package))
            self.assertTrue(expert_vcs.resume_release(package, "1.0.0", incomplete["commit"])["ok"])
            self.assertEqual(expert_vcs._run(package, ["rev-list", "--count", "HEAD"]).stdout.strip(), "1")

    def test_resume_rejects_head_version_dirty_state_and_tag_conflicts(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            incomplete = self.incomplete_release(package)
            commit = incomplete["commit"]
            with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "HEAD"):
                expert_vcs.resume_release(package, "1.0.0", "0" * len(commit))
            with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "identity"):
                expert_vcs.resume_release(package, "9.9.9", commit)
            (package / "user-note.txt").write_text("keep", encoding="utf-8")
            with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "clean"):
                expert_vcs.resume_release(package, "1.0.0", commit)
            (package / "user-note.txt").unlink()
            expert_vcs._run(package, ["tag", "v1.0.0", commit])
            original_ref = expert_vcs._run(package, ["rev-parse", "refs/tags/v1.0.0"]).stdout
            result = expert_vcs.resume_release(package, "1.0.0", commit)
            self.assertFalse(result["ok"])
            self.assertFalse(result["retryable"])
            self.assertIn("annotated", result["message"])
            self.assertEqual(expert_vcs._run(package, ["rev-parse", "refs/tags/v1.0.0"]).stdout, original_ref)

    def test_resume_rejects_manifest_hidden_by_git_index_flags(self) -> None:
        for flag in ("--assume-unchanged", "--skip-worktree"):
            with self.subTest(flag=flag), tempfile.TemporaryDirectory() as temp:
                package = self.package(Path(temp))
                incomplete = self.incomplete_release(package)
                expert_vcs._run(package, ["update-index", flag, "--", "expert.json"])
                manifest = json.loads((package / "expert.json").read_text(encoding="utf-8"))
                manifest["version"] = "1.0.1"
                changed = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                (package / "expert.json").write_bytes(changed)
                self.assertEqual(expert_vcs._status(package), [])
                self.assertTrue(expert_vcs.validate_expert.validate_package(package).ok)
                with self.assertRaisesRegex(expert_vcs.ExpertVcsError, "working expert.json bytes"):
                    expert_vcs.resume_release(package, "1.0.0", incomplete["commit"])
                self.assertEqual((package / "expert.json").read_bytes(), changed)
                self.assertEqual(expert_vcs._head(package), incomplete["commit"])
                self.assertEqual(expert_vcs.last_release_tag(package), "")

    def test_tag_readback_detects_hidden_manifest_change_and_preserves_it(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            captured = {}

            def change_after_tag(root, arguments, *, check=True):
                result = original_run(root, arguments, check=check)
                if arguments[0] == "tag" and "-a" in arguments:
                    original_run(root, ["update-index", "--assume-unchanged", "--", "expert.json"])
                    manifest = json.loads((root / "expert.json").read_text(encoding="utf-8"))
                    manifest["version"] = "1.0.1"
                    captured["manifest"] = (json.dumps(manifest) + "\n").encode("utf-8")
                    (root / "expert.json").write_bytes(captured["manifest"])
                return result

            with patch.object(expert_vcs, "_run", side_effect=change_after_tag):
                result = expert_vcs.release(package, "1.0.0")
            self.assertEqual(result["status"], "release-incomplete")
            self.assertFalse(result["retryable"])
            self.assertIn("working expert.json bytes", result["message"])
            self.assertEqual((package / "expert.json").read_bytes(), captured["manifest"])
            self.assertEqual(expert_vcs._status(package), [])
            self.assertEqual(expert_vcs._head(package), result["commit"])

    def test_release_and_resume_hold_shared_package_lock(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            original_run = expert_vcs._run
            seen = set()

            def locked_run(root, arguments, *, check=True):
                if arguments[0] in {"add", "commit", "tag"}:
                    self.assertTrue(create_expert.package_lock_path(root.parent, root.name).is_dir())
                    seen.add(arguments[0])
                return original_run(root, arguments, check=check)

            with patch.object(expert_vcs, "_run", side_effect=locked_run):
                result = expert_vcs.release(package, "1.0.0")
                expert_vcs.resume_release(package, "1.0.0", result["commit"])
            self.assertTrue({"add", "commit", "tag"}.issubset(seen))

    def test_resume_cli_flags_and_both_json_envelopes(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            package = self.package(Path(temp))
            incomplete = self.incomplete_release(package)
            command = [sys.executable, str(fixtures.SCRIPTS / "version_expert.py"), "--package-dir", str(package)]
            environment = dict(os.environ, PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")
            for flags in (["--resume"], ["--expected-commit", incomplete["commit"]]):
                result = subprocess.run(command + flags, text=True, capture_output=True, env=environment)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertFalse(json.loads(result.stdout)["ok"])
            for version in (1, 2):
                result = subprocess.run(
                    command + ["--resume", "--expected-commit", incomplete["commit"], "--version", "1.0.0",
                               "--confirm", "--format", "json", "--schema-version", str(version)],
                    text=True, capture_output=True, env=environment,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                envelope = json.loads(result.stdout)
                self.assertEqual(envelope["schemaVersion"], version)
                payload = envelope["data"] if version == 2 else envelope
                self.assertEqual(payload["status"], "released")
                self.assertEqual(payload["commit"], incomplete["commit"])
                self.assertTrue(payload["resumed"])
            self.assertEqual(expert_vcs._run(package, ["rev-list", "--count", "HEAD"]).stdout.strip(), "1")


if __name__ == "__main__":
    unittest.main()
