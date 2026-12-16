from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SKILL_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL_ROOT / "scripts"
SCRIPT_PATH = SCRIPTS / "create_expert.py"

sys.path.insert(0, str(SCRIPTS))
import expert_vcs
import execution_context
from spec_templates import load_spec_text


def load_generator_module():
    spec = importlib.util.spec_from_file_location("mobilework_create_expert", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load generator: {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


GENERATOR = load_generator_module()


class OutputDirectoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.home = self.root / "home"
        self.cwd = self.root / "cwd"
        self.home.mkdir()
        self.cwd.mkdir()
        self.manifest = self.cwd / "expert.json"
        self.manifest.write_text(
            load_spec_text("legacy-expert-json"), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def run_generator(
        self, *extra_args: str, env_updates: dict[str, str | None] | None = None,
        cwd: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        env = os.environ.copy()
        env["HOME"] = str(self.home)
        env["USERPROFILE"] = str(self.home)
        for key in (
            "MOBILEWORK_EXPERT_MANAGER_HOST", "MOBILEWORK_MY_EXPERTS_DIR",
            "MOBILEWORK_EXPERT_MANAGER_TARGET",
            "MOBILEWORK_DEV_MODE", "MOBILEWORK_ELECTRON_USERDATA", "MOBILEWORK_SKILLS_DIR",
            "OPENCODE_TEST_HOME", "MOBILEWORK_ENV",
        ):
            env.pop(key, None)
        env["MOBILEWORK_ENV_NAME"] = "prod"
        for key, value in (env_updates or {}).items():
            if value is None:
                env.pop(key, None)
            else:
                env[key] = value
        return subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--manifest", str(self.manifest), *extra_args],
            cwd=cwd or self.cwd,
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )

    def test_external_default_output_uses_personal_directory(self) -> None:
        result = self.run_generator()

        expected = self.home / "cmcc" / ".mobilework" / "experts" / "personal" / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())
        self.assertFalse((self.cwd / "contract-review-expert").exists())
        self.assertFalse((self.home / "cmcc" / ".mobilework" / "my-experts").exists())

    def test_default_without_channel_does_not_write_to_workspace_or_prod(self) -> None:
        result = self.run_generator(env_updates={"MOBILEWORK_ENV_NAME": None})

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("MOBILEWORK_CHANNEL_REQUIRED", result.stderr)
        self.assertFalse((self.cwd / "contract-review-expert").exists())
        self.assertFalse((self.home / "cmcc" / ".mobilework").exists())

    def test_cli_channel_selects_uat_without_service_environment(self) -> None:
        result = self.run_generator("--mobilework-channel", "uat", env_updates={"MOBILEWORK_ENV_NAME": None})

        expected = self.home / "cmcc" / ".mobilework_uat" / "experts" / "personal" / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())
        self.assertFalse((self.home / "cmcc" / ".mobilework").exists())

    def test_default_generation_uses_dev_home_with_uat_service(self) -> None:
        result = self.run_generator(env_updates={"MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ENV_NAME": "uat"})
        expected = self.home / ".mobilework" / "electron-dev" / "openwork-dev-data" / "home" / ".mobilework" / "experts" / "personal" / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())
        self.assertFalse((self.home / ".mobilework-uat").exists())
        self.assertFalse((self.home / "cmcc" / ".mobilework" / "experts").exists())

    def test_environment_channel_routes_each_supported_version(self) -> None:
        cases = (
            ({"MOBILEWORK_ENV_NAME": "prod"}, "cmcc/.mobilework/experts/personal", "prod", "MOBILEWORK_ENV_NAME"),
            ({"MOBILEWORK_ENV_NAME": "uat"}, "cmcc/.mobilework_uat/experts/personal", "uat", "MOBILEWORK_ENV_NAME"),
            ({"MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ENV_NAME": "uat"}, ".mobilework/electron-dev/openwork-dev-data/home/.mobilework/experts/personal", "dev", "MOBILEWORK_DEV_MODE"),
            ({"MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ENV_NAME": "prod"}, ".mobilework/electron-dev/openwork-dev-data/home/.mobilework/experts/personal", "dev", "MOBILEWORK_DEV_MODE"),
        )
        for environment, relative, channel, source in cases:
            with self.subTest(environment=environment):
                context = execution_context.resolve_execution_context(
                    env={"HOME": str(self.home), "USERPROFILE": str(self.home), **environment}, workspace_root=self.cwd
                )
                self.assertEqual(context.output_root, (self.home / relative).resolve())
                self.assertEqual(context.target_mode, "my-experts")
                self.assertEqual(context.mobilework_channel, channel)
                self.assertEqual(context.channel_source, source)

    def test_explicit_channel_has_priority_without_host_contract(self) -> None:
        context = execution_context.resolve_execution_context(
            env={"HOME": str(self.home), "USERPROFILE": str(self.home), "MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ENV_NAME": "prod"},
            workspace_root=self.cwd, mobilework_channel="uat",
        )
        self.assertEqual(context.output_root, self.home / "cmcc" / ".mobilework_uat" / "experts" / "personal")
        self.assertEqual(context.channel_source, "explicit-channel")

    def test_unknown_service_value_and_legacy_service_env_do_not_select_prod(self) -> None:
        for environment in ({}, {"MOBILEWORK_ENV_NAME": "staging"}, {"MOBILEWORK_ENV": "prod"}, {"MOBILEWORK_DEV_MODE": "true"}):
            with self.subTest(environment=environment):
                with self.assertRaises(execution_context.ExecutionContextError) as caught:
                    execution_context.resolve_execution_context(env=environment, workspace_root=self.cwd)
                self.assertEqual(caught.exception.code, "MOBILEWORK_CHANNEL_REQUIRED")

    def test_dev_redirected_home_is_not_nested_twice(self) -> None:
        virtual_home = self.home / ".mobilework" / "electron-dev" / "openwork-dev-data" / "home"
        context = execution_context.resolve_execution_context(
            env={"HOME": str(virtual_home), "USERPROFILE": str(virtual_home), "MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ENV_NAME": "uat"},
            workspace_root=self.cwd,
        )
        self.assertEqual(context.output_root, virtual_home / ".mobilework" / "experts" / "personal")
        self.assertEqual(context.path_source, "dev-runtime-home")

    def test_dev_userdata_override_controls_runtime_home(self) -> None:
        override = self.root / "custom-electron-data"
        context = execution_context.resolve_execution_context(
            env={"HOME": str(self.home), "USERPROFILE": str(self.home), "MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ELECTRON_USERDATA": str(override)},
            workspace_root=self.cwd,
        )
        self.assertEqual(context.output_root, override / "openwork-dev-data" / "home" / ".mobilework" / "experts" / "personal")
        self.assertEqual(context.path_source, "dev-userdata-override")

    def test_relative_dev_userdata_override_is_rejected(self) -> None:
        with self.assertRaises(execution_context.ExecutionContextError) as caught:
            execution_context.resolve_execution_context(
                env={"MOBILEWORK_DEV_MODE": "1", "MOBILEWORK_ELECTRON_USERDATA": "relative"}, workspace_root=self.cwd
            )
        self.assertEqual(caught.exception.code, "CREATION_TARGET_PATH_INVALID")

    def test_explicit_packaged_channel_recovers_system_home_from_dev_home(self) -> None:
        virtual_home = self.root / "custom-dev" / "openwork-dev-data" / "home"
        context = execution_context.resolve_execution_context(
            env={"HOME": str(virtual_home), "USERPROFILE": str(virtual_home), "MOBILEWORK_SKILLS_DIR": str(self.home / "cmcc" / ".mobilework" / "skills")},
            workspace_root=self.cwd, mobilework_channel="prod",
        )
        self.assertEqual(context.output_root, self.home / "cmcc" / ".mobilework" / "experts" / "personal")

    def test_unprovable_system_home_from_custom_dev_home_is_rejected(self) -> None:
        virtual_home = self.root / "custom-dev" / "openwork-dev-data" / "home"
        with self.assertRaises(execution_context.ExecutionContextError) as caught:
            execution_context.resolve_execution_context(
                env={"HOME": str(virtual_home), "USERPROFILE": str(virtual_home)}, workspace_root=self.cwd, mobilework_channel="uat"
            )
        self.assertEqual(caught.exception.code, "CREATION_TARGET_PATH_INVALID")

    def test_external_generation_does_not_modify_workspace_root_configs(self) -> None:
        opencode_dir = self.cwd / ".opencode"
        opencode_dir.mkdir()
        sentinels = {
            opencode_dir / "sentinel.txt": b"keep project agents and skills unchanged\n",
            self.cwd / "opencode.json": b'{"sentinel":"opencode"}\n',
            self.cwd / "mobilework.jsonc": b'{"sentinel":"mobilework"}\n',
        }
        for target, content in sentinels.items():
            target.write_bytes(content)

        result = self.run_generator("--creation-target", "workspace", env_updates={"MOBILEWORK_ENV_NAME": None})

        expected = self.cwd / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((expected / "expert.json").is_file())
        for target, content in sentinels.items():
            self.assertEqual(target.read_bytes(), content)
        self.assertEqual(
            sorted(path.name for path in self.cwd.iterdir()),
            [".opencode", "contract-review-expert", "expert.json", "mobilework.jsonc", "opencode.json"],
        )

    def test_my_experts_flag_uses_external_user_home_as_compatibility_alias(self) -> None:
        result = self.run_generator("--my-experts")

        expected = (
            self.home
            / "cmcc" / ".mobilework"
            / "experts"
            / "personal"
            / "contract-review-expert"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())
        self.assertFalse((self.home / "cmcc" / ".mobilework" / "my-experts").exists())

    def test_explicit_output_dir_only_asserts_resolved_workspace(self) -> None:
        result = self.run_generator("--creation-target", "workspace", "--output-dir", str(self.cwd))

        expected = self.cwd / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())

    def test_explicit_custom_output_is_rejected(self) -> None:
        custom = self.root / "custom-output"
        result = self.run_generator("--output-dir", str(custom))

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("OUTPUT_ROOT_MISMATCH", result.stderr)
        self.assertFalse(custom.exists())

    def test_explicit_custom_target_uses_existing_safe_parent(self) -> None:
        custom = self.root / "custom-output"
        custom.mkdir()

        result = self.run_generator(
            "--creation-target", "custom", "--output-dir", str(custom),
            env_updates={"MOBILEWORK_ENV_NAME": None},
        )

        expected = custom / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())

    def test_custom_target_requires_output_dir(self) -> None:
        result = self.run_generator("--creation-target", "custom")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CREATION_TARGET_PATH_INVALID", result.stderr)

    def test_custom_target_rejects_missing_relative_root_and_special_file(self) -> None:
        special = self.root / "not-a-directory"
        special.write_text("fixture\n", encoding="utf-8")
        cases = (
            self.root / "missing",
            Path("relative-output"),
            special,
            Path(Path.cwd().anchor),
        )
        for custom in cases:
            with self.subTest(custom=custom):
                result = self.run_generator(
                    "--creation-target", "custom", "--output-dir", str(custom)
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("CREATION_TARGET_PATH_INVALID", result.stderr)

    def test_custom_target_rejects_symlinked_parent(self) -> None:
        real = self.root / "real-custom"
        real.mkdir()
        linked = self.root / "linked-custom"
        linked.symlink_to(real, target_is_directory=True)

        result = self.run_generator(
            "--creation-target", "custom", "--output-dir", str(linked)
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CREATION_TARGET_PATH_INVALID", result.stderr)
        self.assertFalse((real / "contract-review-expert").exists())

    def test_custom_target_rejects_windows_reparse_attribute(self) -> None:
        custom = self.root / "custom-output"
        custom.mkdir()
        original_lstat = execution_context.os.lstat

        def fake_lstat(path: object):
            metadata = original_lstat(path)
            if Path(path) == custom:
                return SimpleNamespace(
                    st_mode=metadata.st_mode,
                    st_file_attributes=execution_context.REPARSE_POINT_ATTRIBUTE,
                )
            return metadata

        with patch.object(execution_context.os, "lstat", side_effect=fake_lstat):
            with self.assertRaisesRegex(
                execution_context.ExecutionContextError,
                "reparse point",
            ) as caught:
                execution_context.validate_custom_output_root(custom)
        self.assertEqual(caught.exception.code, "CREATION_TARGET_PATH_INVALID")

    def test_explicit_workspace_target_overrides_mobilework_default(self) -> None:
        managed = self.root / "managed" / "experts" / "personal"
        env = os.environ.copy()
        env[execution_context.HOST_ENV] = execution_context.MOBILEWORK_HOST
        env[execution_context.MY_EXPERTS_ENV] = str(managed)

        result = subprocess.run(
            [
                sys.executable,
                str(SCRIPT_PATH),
                "--manifest",
                str(self.manifest),
                "--creation-target",
                "workspace",
            ],
            cwd=self.cwd,
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )

        expected = self.cwd / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertFalse(managed.exists())

    def test_multiple_target_selectors_are_rejected(self) -> None:
        result = self.run_generator(
            "--my-experts", "--creation-target", "workspace"
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CREATION_TARGET_ANSWER_AMBIGUOUS", result.stderr)

    def test_custom_existing_slug_still_requires_force(self) -> None:
        custom = self.root / "custom-output"
        custom.mkdir()
        target = custom / "contract-review-expert"
        target.mkdir()
        sentinel = target / "sentinel.txt"
        sentinel.write_text("preserve\n", encoding="utf-8")

        blocked = self.run_generator(
            "--creation-target", "custom", "--output-dir", str(custom)
        )
        self.assertNotEqual(blocked.returncode, 0)
        self.assertTrue(sentinel.is_file())

        replaced = self.run_generator(
            "--creation-target",
            "custom",
            "--output-dir",
            str(custom),
            "--force",
        )
        self.assertEqual(replaced.returncode, 0, replaced.stderr)
        self.assertFalse(sentinel.exists())
        self.assertTrue((target / "expert.json").is_file())

    def test_selected_parent_rejects_slug_escape(self) -> None:
        custom = self.root / "custom-output"
        custom.mkdir()
        context = execution_context.resolve_execution_context(
            env={},
            workspace_root=self.cwd,
            requested_output_dir=custom,
            creation_target="custom",
        )

        with self.assertRaises(execution_context.ExecutionContextError) as caught:
            execution_context.validate_package_target(context, "../escape")
        self.assertEqual(caught.exception.code, "TARGET_OUTSIDE_ROOT")

    def test_mobilework_contract_uses_injected_real_user_root(self) -> None:
        my_experts = (
            self.root / "real-user" / "cmcc" / ".mobilework" / "experts" / "personal"
        )
        env = os.environ.copy()
        env["HOME"] = str(self.root / "virtual-home")
        env["MOBILEWORK_EXPERT_MANAGER_HOST"] = "mobilework"
        env["MOBILEWORK_MY_EXPERTS_DIR"] = str(my_experts)

        result = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--manifest", str(self.manifest), "--my-experts"],
            cwd=self.cwd,
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )

        expected = my_experts / "contract-review-expert"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
        self.assertTrue((expected / "expert.json").is_file())
        virtual_home = Path(env["HOME"])
        self.assertFalse(
            (virtual_home / ".mobilework" / "experts" / "personal").exists()
        )
        self.assertFalse((virtual_home / ".mobilework" / "my-experts").exists())

    def test_host_root_has_priority_over_service_environment(self) -> None:
        managed = self.home / ".mobilework" / "electron-dev" / "openwork-dev-data" / "home" / ".mobilework" / "experts" / "personal"
        context = execution_context.resolve_execution_context(
            env={execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: str(managed), "MOBILEWORK_ENV_NAME": "uat"},
            workspace_root=self.cwd,
        )
        self.assertEqual(context.output_root, managed)
        self.assertEqual(context.mobilework_channel, "dev")
        self.assertEqual(context.channel_source, "mobilework-main-process")

    def test_host_personal_root_can_equal_or_be_inside_workspace(self) -> None:
        managed = self.home / "cmcc" / ".mobilework" / "experts" / "personal"
        managed.mkdir(parents=True)
        environment = {
            execution_context.HOST_ENV: execution_context.MOBILEWORK_HOST,
            execution_context.MY_EXPERTS_ENV: str(managed),
        }

        for workspace in (managed, self.home):
            with self.subTest(workspace=workspace):
                context = execution_context.resolve_execution_context(
                    env=environment, workspace_root=workspace,
                )
                self.assertEqual(context.host_mode, "mobilework")
                self.assertEqual(context.workspace_root, workspace.resolve())
                self.assertEqual(context.output_root, managed.resolve())
                self.assertEqual(context.target_mode, "my-experts")
                self.assertEqual(context.path_source, "mobilework-main-process")
                self.assertEqual(
                    execution_context.validate_package_target(context, "contract-review-expert"),
                    managed / "contract-review-expert",
                )

    def test_host_cli_generates_from_personal_root_and_ancestor(self) -> None:
        for relation in ("same", "ancestor"):
            with self.subTest(relation=relation):
                runtime_home = self.home / relation
                managed = runtime_home / ".mobilework" / "experts" / "personal"
                managed.mkdir(parents=True)
                workspace = managed if relation == "same" else runtime_home
                sentinel = workspace / "sentinel.txt"
                sentinel.write_bytes(b"preserve workspace contents\n")

                result = self.run_generator(
                    "--creation-target", "my-experts", cwd=workspace,
                    env_updates={
                        execution_context.HOST_ENV: execution_context.MOBILEWORK_HOST,
                        execution_context.MY_EXPERTS_ENV: str(managed),
                    },
                )

                expected = managed / "contract-review-expert"
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
                self.assertEqual(
                    json.loads((expected / "expert.json").read_text(encoding="utf-8"))["slug"],
                    "contract-review-expert",
                )
                self.assertTrue((expected / "opencode.json").is_file())
                self.assertEqual(sentinel.read_bytes(), b"preserve workspace contents\n")
                if relation == "ancestor":
                    self.assertFalse((workspace / "contract-review-expert").exists())

    def test_host_personal_root_cwd_still_rejects_other_output_root(self) -> None:
        managed = self.home / "cmcc" / ".mobilework" / "experts" / "personal"
        managed.mkdir(parents=True)
        outside = self.root / "outside"

        result = self.run_generator(
            "--output-dir", str(outside), cwd=managed,
            env_updates={
                execution_context.HOST_ENV: execution_context.MOBILEWORK_HOST,
                execution_context.MY_EXPERTS_ENV: str(managed),
            },
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("OUTPUT_ROOT_MISMATCH", result.stderr)
        self.assertFalse(outside.exists())
        self.assertEqual(list(managed.iterdir()), [])

    def test_host_personal_root_cwd_still_rejects_other_controlled_target(self) -> None:
        managed = self.home / "cmcc" / ".mobilework" / "experts" / "personal"
        managed.mkdir(parents=True)
        outside = self.root / "outside" / "contract-review-expert"

        result = self.run_generator(
            "--expected-revision", "0" * 64, cwd=managed,
            env_updates={
                execution_context.HOST_ENV: execution_context.MOBILEWORK_HOST,
                execution_context.MY_EXPERTS_ENV: str(managed),
                "MOBILEWORK_EXPERT_MANAGER_TARGET": str(outside),
            },
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("controlled target requires its parent as --output-dir", result.stderr)
        self.assertFalse(outside.parent.exists())
        self.assertEqual(list(managed.iterdir()), [])

    def test_host_personal_root_cwd_still_rejects_symlink_target(self) -> None:
        managed = self.home / "cmcc" / ".mobilework" / "experts" / "personal"
        managed.mkdir(parents=True)
        outside = self.root / "outside"
        outside.mkdir()
        sentinel = outside / "sentinel.txt"
        sentinel.write_bytes(b"preserve outside contents\n")
        (managed / "contract-review-expert").symlink_to(outside, target_is_directory=True)

        result = self.run_generator(
            cwd=managed,
            env_updates={
                execution_context.HOST_ENV: execution_context.MOBILEWORK_HOST,
                execution_context.MY_EXPERTS_ENV: str(managed),
            },
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TARGET_OUTSIDE_ROOT", result.stderr)
        self.assertIn("package target must not be a symlink", result.stderr)
        self.assertEqual(list(outside.iterdir()), [sentinel])
        self.assertEqual(sentinel.read_bytes(), b"preserve outside contents\n")

    def test_host_channel_conflict_is_rejected_without_redirecting_output(self) -> None:
        managed = self.home / "cmcc" / ".mobilework_uat" / "experts" / "personal"
        with self.assertRaises(execution_context.ExecutionContextError) as caught:
            execution_context.resolve_execution_context(
                env={execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: str(managed)},
                workspace_root=self.cwd, mobilework_channel="prod",
            )
        self.assertEqual(caught.exception.code, "MOBILEWORK_CHANNEL_CONFLICT")

    def test_custom_host_path_is_used_without_guessing_its_channel(self) -> None:
        managed = self.root / "custom-host" / "personal"
        context = execution_context.resolve_execution_context(
            env={execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: str(managed), "MOBILEWORK_ENV_NAME": "uat"},
            workspace_root=self.cwd, mobilework_channel="prod",
        )
        self.assertEqual(context.output_root, managed)
        self.assertIsNone(context.mobilework_channel)
        self.assertIsNone(context.channel_source)

    def test_invalid_explicit_channel_is_rejected(self) -> None:
        with self.assertRaises(execution_context.ExecutionContextError) as caught:
            execution_context.resolve_execution_context(env={}, workspace_root=self.cwd, mobilework_channel="staging")
        self.assertEqual(caught.exception.code, "MOBILEWORK_CHANNEL_INVALID")

    def test_illegal_and_half_host_contracts_do_not_fall_back(self) -> None:
        cases = (
            {execution_context.MY_EXPERTS_ENV: str(self.root / "personal")},
            {execution_context.HOST_ENV: "different-host", execution_context.MY_EXPERTS_ENV: str(self.root / "personal")},
            {execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: "relative"},
            {execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: Path(self.root.anchor).as_posix()},
        )
        for environment in cases:
            with self.subTest(environment=environment):
                with self.assertRaises(execution_context.ExecutionContextError) as caught:
                    execution_context.resolve_execution_context(env=environment, workspace_root=self.cwd, mobilework_channel="prod")
                self.assertEqual(caught.exception.code, "HOST_CONTRACT_INCOMPLETE")

    def test_personal_root_rejects_reparse_ancestor_before_canonicalization(self) -> None:
        ancestor = self.root / "linked-home"
        ancestor.mkdir()
        original_lstat = execution_context.os.lstat

        def fake_lstat(path: object):
            metadata = original_lstat(path)
            if Path(path) == ancestor:
                return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=execution_context.REPARSE_POINT_ATTRIBUTE)
            return metadata

        with patch.object(execution_context.os, "lstat", side_effect=fake_lstat):
            with self.assertRaises(execution_context.ExecutionContextError) as caught:
                execution_context.resolve_execution_context(
                    env={execution_context.HOST_ENV: "mobilework", execution_context.MY_EXPERTS_ENV: str(ancestor / "cmcc" / ".mobilework" / "experts" / "personal")},
                    workspace_root=self.cwd,
                )
        self.assertEqual(caught.exception.code, "HOST_CONTRACT_INCOMPLETE")

    def test_mobilework_my_experts_target_uses_each_injected_runtime_root(self) -> None:
        virtual_home = self.root / "virtual-home"
        runtime_roots = {
            "source-dev": (
                self.root
                / "source-dev"
                / ".mobilework"
                / "electron-dev"
                / "openwork-dev-data"
                / "home"
                / ".mobilework"
                / "experts"
                / "personal"
            ),
            "packaged-prod": (
                self.root
                / "packaged-prod"
                / "cmcc" / ".mobilework"
                / "experts"
                / "personal"
            ),
            "packaged-uat": (
                self.root
                / "packaged-uat"
                / "cmcc" / ".mobilework_uat"
                / "experts"
                / "personal"
            ),
        }

        for runtime_mode, my_experts in runtime_roots.items():
            with self.subTest(runtime_mode=runtime_mode):
                env = os.environ.copy()
                env["HOME"] = str(virtual_home)
                env[execution_context.HOST_ENV] = execution_context.MOBILEWORK_HOST
                env[execution_context.MY_EXPERTS_ENV] = str(my_experts)
                env["MOBILEWORK_ENV"] = "uat" if runtime_mode == "packaged-uat" else "prod"

                result = subprocess.run(
                    [
                        sys.executable,
                        str(SCRIPT_PATH),
                        "--manifest",
                        str(self.manifest),
                        "--creation-target",
                        "my-experts",
                    ],
                    cwd=self.cwd,
                    env=env,
                    text=True,
                    capture_output=True,
                    check=False,
                )

                expected = my_experts / "contract-review-expert"
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(Path(result.stdout.strip()).resolve(), expected.resolve())
                self.assertTrue((expected / "expert.json").is_file())
                self.assertFalse((self.cwd / "contract-review-expert").exists())

        self.assertFalse(
            (virtual_home / ".mobilework" / "experts" / "personal").exists()
        )
        self.assertFalse((virtual_home / ".mobilework" / "my-experts").exists())

    def test_incomplete_mobilework_contract_fails_closed(self) -> None:
        env = os.environ.copy()
        env["MOBILEWORK_EXPERT_MANAGER_HOST"] = "mobilework"
        env.pop("MOBILEWORK_MY_EXPERTS_DIR", None)

        result = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--manifest", str(self.manifest)],
            cwd=self.cwd,
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HOST_CONTRACT_INCOMPLETE", result.stderr)

    def test_existing_symlink_target_cannot_escape_workspace(self) -> None:
        outside = self.root / "outside"
        outside.mkdir()
        (self.cwd / "contract-review-expert").symlink_to(outside, target_is_directory=True)

        result = self.run_generator("--creation-target", "workspace")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TARGET_OUTSIDE_ROOT", result.stderr)

    def test_main_rejects_generated_project_outside_expected_destination(self) -> None:
        wrong_project = self.root / "wrong" / "contract-review-expert"
        argv = [str(SCRIPT_PATH), "--manifest", str(self.manifest), "--creation-target", "workspace"]

        with (
            patch.object(sys, "argv", argv),
            patch.object(GENERATOR.Path, "cwd", return_value=self.cwd),
            patch.object(GENERATOR, "_write_project_locked", return_value=wrong_project) as writer,
            patch.object(expert_vcs, "finalize_trusted_source_change") as finalizer,
            contextlib.redirect_stdout(io.StringIO()) as stdout,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
        ):
            self.assertEqual(GENERATOR.main(), 1)
        writer.assert_called_once()
        finalizer.assert_not_called()
        self.assertIn("generated project directory mismatch", stdout.getvalue() + stderr.getvalue())

    def test_main_rejects_missing_core_generated_files(self) -> None:
        project_dir = self.cwd / "contract-review-expert"
        project_dir.mkdir(parents=True)
        argv = [str(SCRIPT_PATH), "--manifest", str(self.manifest), "--creation-target", "workspace"]

        with (
            patch.object(sys, "argv", argv),
            patch.object(GENERATOR.Path, "cwd", return_value=self.cwd),
            patch.object(GENERATOR, "_write_project_locked", return_value=project_dir) as writer,
            patch.object(expert_vcs, "finalize_trusted_source_change") as finalizer,
            contextlib.redirect_stdout(io.StringIO()) as stdout,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
        ):
            self.assertEqual(GENERATOR.main(), 1)
        writer.assert_called_once()
        finalizer.assert_not_called()
        self.assertIn("missing required generated file", stdout.getvalue() + stderr.getvalue())

    def test_generated_json_files_must_be_readable(self) -> None:
        project_dir = self.root / "generated" / "contract-review-expert"
        project_dir.mkdir(parents=True)
        (project_dir / "README.md").write_text("# Readme\n", encoding="utf-8")

        for invalid_file in ("expert.json", "opencode.json"):
            with self.subTest(invalid_file=invalid_file):
                (project_dir / "expert.json").write_text(
                    json.dumps({"slug": "contract-review-expert"}),
                    encoding="utf-8",
                )
                (project_dir / "opencode.json").write_text("{}", encoding="utf-8")
                (project_dir / invalid_file).write_text("{invalid", encoding="utf-8")

                with self.assertRaisesRegex(SystemExit, f"invalid generated JSON: {invalid_file}"):
                    GENERATOR.validate_generated_project(
                        project_dir,
                        project_dir.parent,
                        "contract-review-expert",
                    )

    def test_generated_manifest_slug_must_match_destination(self) -> None:
        project_dir = self.root / "generated" / "contract-review-expert"
        project_dir.mkdir(parents=True)
        (project_dir / "README.md").write_text("# Readme\n", encoding="utf-8")
        (project_dir / "expert.json").write_text(
            json.dumps({"slug": "wrong-slug"}),
            encoding="utf-8",
        )
        (project_dir / "opencode.json").write_text("{}", encoding="utf-8")

        with self.assertRaisesRegex(SystemExit, "generated expert.json slug mismatch"):
            GENERATOR.validate_generated_project(
                project_dir,
                project_dir.parent,
                "contract-review-expert",
            )


if __name__ == "__main__":
    unittest.main()
