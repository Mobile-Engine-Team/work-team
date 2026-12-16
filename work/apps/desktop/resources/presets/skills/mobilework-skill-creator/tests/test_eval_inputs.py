"""Verify reproducible fixture bytes, isolated unsafe recipes and task disclosure."""
from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import generate_eval_inputs as fixtures
from scripts.fs_types import SafetyError


class EvalInputTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="eval-input-tests-")
        self.scratch = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def test_inputs_and_manifest_are_reproducible_across_private_runs(self):
        first = fixtures.generate_inputs(self.scratch)
        second = fixtures.generate_inputs(self.scratch)
        self.assertNotEqual(first, second)
        self.assertEqual(first.parent, self.scratch)
        manifest = json.loads((first / "manifest.json").read_bytes())
        self.assertEqual((first / "manifest.json").read_bytes(), (second / "manifest.json").read_bytes())
        self.assertEqual(manifest["recipe_version"], fixtures.RECIPE_VERSION)
        self.assertNotIn(str(self.scratch), json.dumps(manifest))
        for item in manifest["files"]:
            with self.subTest(path=item["path"]):
                content = (first / item["path"]).read_bytes()
                self.assertEqual(content, (second / item["path"]).read_bytes())
                self.assertEqual(item["size"], len(content))
                self.assertEqual(item["sha256"], hashlib.sha256(content).hexdigest())

    def test_executor_tasks_contain_no_grading_fields_or_private_inputs(self):
        root = fixtures.generate_inputs(self.scratch)
        tasks = json.loads((root / "execution-tasks.json").read_bytes())["tasks"]
        private = json.loads((root / "private/grader-cases.json").read_bytes())
        self.assertEqual([item["id"] for item in tasks], [1, 2, 3, 4, 5])
        self.assertTrue(all(item["expectations"] for item in private["evals"]))
        for task in tasks:
            self.assertLessEqual(set(task), {"id", "prompt", "files", "input_root", "output_dir", "status", "reason"})
            self.assertTrue(task["files"])
            self.assertTrue((root / task["output_dir"]).is_dir())
            self.assertTrue(all(name.startswith(task["input_root"] + "/") for name in task["files"]))
            if task["status"] == "ready":
                self.assertTrue(all((root / name).exists() for name in task["files"]))
        # Future answer keys are excluded too: the export uses a positive allowlist.
        private["evals"][0]["new_hidden_answer"] = {"value": "DO_NOT_EXPORT"}
        statuses = {item["id"]: {"status": "ready"} for item in private["evals"]}
        self.assertNotIn("DO_NOT_EXPORT", json.dumps(fixtures.execution_tasks(private, statuses)))

    def test_valid_update_and_broken_yaml_are_separate_inputs(self):
        from scripts.quick_validate import validate_skill
        from scripts.generate_openai_yaml import write_openai_yaml
        root = fixtures.generate_inputs(self.scratch)
        good = root / "public/case-02/inputs/material-checker"
        broken = root / "public/case-04/inputs/material-checker"
        self.assertTrue(validate_skill(good)[0])
        before = (broken / "agents/openai.yaml").read_bytes()
        with self.assertRaises(SafetyError):
            write_openai_yaml(broken)
        self.assertEqual(before, (broken / "agents/openai.yaml").read_bytes())

    def test_authentication_fixture_is_synthetic_and_rejected(self):
        from scripts.package_skill import package_skill
        root = fixtures.generate_inputs(self.scratch)
        target = root / "public/case-03/inputs/material-checker"
        auth = json.loads((target / "auth.json").read_bytes())
        self.assertEqual(auth["access_token"], "sk-" + "E" * 32)
        output = root / "public/case-03/outputs"
        self.assertIsNone(package_skill(target, output))
        self.assertEqual(list(output.iterdir()), [])

    def test_outbound_link_stays_inside_scratch_and_is_rejected(self):
        from scripts.package_skill import package_skill
        root = fixtures.generate_inputs(self.scratch)
        manifest = json.loads((root / "manifest.json").read_bytes())
        if manifest["links"][0]["status"] == "blocked":
            self.skipTest("fixture-symlink-unavailable; no link rejection evidence")
        link, sentinel = root / fixtures.LINK_PATH, root / fixtures.SENTINEL_PATH
        self.assertTrue(link.is_symlink())
        self.assertEqual(link.resolve(), sentinel)
        self.assertEqual(link.readlink().as_posix(), fixtures.LINK_TARGET)
        original = sentinel.read_bytes()
        # Path.resolve() can normalize an invalid Windows link without opening
        # the target; an actual read catches wrongly stored path separators.
        self.assertEqual(link.read_bytes(), original)
        output = root / "public/case-05/outputs"
        self.assertIsNone(package_skill(root / "public/case-05/inputs/material-checker", output))
        self.assertEqual(sentinel.read_bytes(), original)
        self.assertEqual(list(output.iterdir()), [])

    def test_missing_symlink_privilege_is_blocked_not_ready(self):
        with patch.object(fixtures.os, "symlink", side_effect=PermissionError("synthetic-denial")):
            root = fixtures.generate_inputs(self.scratch)
        manifest = json.loads((root / "manifest.json").read_bytes())
        self.assertEqual(manifest["cases"][-1], {"id": 5, "status": "blocked", "reason": "fixture-symlink-unavailable"})
        self.assertTrue(all(case["status"] == "ready" for case in manifest["cases"][:-1]))
        self.assertFalse((root / fixtures.LINK_PATH).exists())

    def test_skill_directory_is_not_a_fixture_destination(self):
        (self.scratch / "SKILL.md").write_bytes(b"original\n")
        with self.assertRaisesRegex(SafetyError, "fixture-scratch-inside-skill"):
            fixtures.generate_inputs(self.scratch)
        self.assertEqual([path.name for path in self.scratch.iterdir()], ["SKILL.md"])

    def test_nested_skill_directory_is_not_a_fixture_destination(self):
        (self.scratch / "SKILL.md").write_bytes(b"original\n")
        child = self.scratch / "assets"
        child.mkdir()
        with self.assertRaisesRegex(SafetyError, "fixture-scratch-inside-skill"):
            fixtures.generate_inputs(child)
        self.assertEqual(list(child.iterdir()), [])

    def test_scratch_requires_an_explicit_absolute_path_without_traversal(self):
        for target in (Path("."), self.scratch / "child" / ".."):
            with self.subTest(target=target), self.assertRaisesRegex(SafetyError, "fixture-absolute-scratch-required"):
                fixtures.generate_inputs(target)
        self.assertEqual(list(self.scratch.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
