"""Recovery and process coordination at the public skill workflow boundaries."""
from __future__ import annotations

import importlib
import json
import multiprocessing
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import yaml

from scripts.generate_openai_yaml import write_openai_yaml
from scripts.init_skill import init_skill
from scripts.install_skill import install_skill
from scripts.safety import SafetyError


DESCRIPTION = "检查任务材料的结构与完整性，整理形成可复查的交付结果；需要核验材料或生成清单时使用。"


def _workflow_process(operation, arguments, result, ready=None, release=None):
    """Synchronize after the public API has acquired its real OS process lock."""
    try:
        if operation == "metadata":
            module = importlib.import_module("scripts.generate_openai_yaml")
            original = module.load_openai_snapshot

            def snapshot(*args, **kwargs):
                value = original(*args, **kwargs)
                if ready is not None:
                    ready.set()
                    if not release.wait(30):
                        raise RuntimeError("process-synchronization-timeout")
                return value

            with mock.patch.object(module, "load_openai_snapshot", side_effect=snapshot):
                module.write_openai_yaml(Path(arguments["path"]), arguments.get("overrides"))
        elif operation == "usage":
            module = importlib.import_module("scripts.collect_usage")
            original = module.execution_completion

            def completion(*args, **kwargs):
                value = original(*args, **kwargs)
                if ready is not None:
                    ready.set()
                    if not release.wait(30):
                        raise RuntimeError("process-synchronization-timeout")
                return value

            with mock.patch.object(module, "execution_completion", side_effect=completion):
                module.save_usage(arguments["manifest"], Path(arguments["path"]))
        elif operation == "install":
            with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": arguments["root"]}):
                install_skill(Path(arguments["path"]), update=True)
        else:
            raise RuntimeError("unsupported-test-operation")
        result.send(("pass", ""))
    except (SafetyError, BlockingIOError) as error:
        result.send(("blocked", str(error)))
    except Exception as error:
        result.send(("error", type(error).__name__ + ": " + str(error)))
    finally:
        result.close()


class WorkflowFixTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve())
        self.root = Path(self.temporary.name).resolve()
        self.addCleanup(self.temporary.cleanup)
        self.context = multiprocessing.get_context("spawn")

    def create(self, name="workflow-skill", parent=None):
        return init_skill(name, parent or self.root, DESCRIPTION, "材料核验")

    def install_root(self, name="installed"):
        root = self.root / name
        root.mkdir()
        return root

    def metadata(self, skill):
        return yaml.safe_load((skill / "agents/openai.yaml").read_text(encoding="utf-8"))

    def start_process(self, operation, arguments, *, pause=False):
        receiver, sender = self.context.Pipe(duplex=False)
        ready = self.context.Event() if pause else None
        release = self.context.Event() if pause else None
        process = self.context.Process(target=_workflow_process, args=(operation, arguments, sender, ready, release))
        process.start()
        sender.close()

        def cleanup():
            if release is not None and process.is_alive():
                release.set()
            process.join(5)
            if process.is_alive():
                process.terminate()
                process.join(5)
            receiver.close()

        self.addCleanup(cleanup)
        if pause:
            if not ready.wait(20):
                message = receiver.recv() if receiver.poll() else ("timeout", "worker did not reach the synchronization point")
                self.fail(str(message))
        return process, receiver, release

    def process_result(self, worker):
        process, receiver, _ = worker
        self.assertTrue(receiver.poll(30), "worker did not return")
        result = receiver.recv()
        process.join(10)
        self.assertFalse(process.is_alive(), "worker did not exit")
        self.assertEqual(process.exitcode, 0)
        return result

    def usage_fixture(self):
        output = self.install_root("run")
        source = self.root / "source.jsonl"
        tokens = {"input_tokens": 100, "output_tokens": 10, "cached_input_tokens": 80, "cache_write_input_tokens": 0, "reasoning_output_tokens": 3, "total_tokens": 110}
        rows = [
            {"type": "session_meta", "payload": {"id": "task-1", "source": {"subagent": {"thread_spawn": {"parent_thread_id": "coordinator", "agent_path": "/root/executor"}}}}},
            {"type": "event_msg", "timestamp": "2026-10-06T01:00:00.000Z", "payload": {"type": "task_started", "turn_id": "turn-1"}},
            {"type": "turn_context", "payload": {"turn_id": "turn-1", "model": "synthetic-test-model"}},
            {"type": "event_msg", "timestamp": "2026-10-06T01:00:01.000Z", "payload": {"type": "token_count", "info": {"total_token_usage": tokens, "last_token_usage": tokens}}},
            {"type": "event_msg", "timestamp": "2026-10-06T01:00:01.000Z", "payload": {"type": "task_complete", "turn_id": "turn-1"}},
        ]
        source.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        manifest = {"schema_version": 1, "run_id": "eval-one/with_skill/run-1", "source_kind": "codex_rollout", "source_root": str(self.root), "files": ["source.jsonl"], "root_task_id": "task-1", "tasks": [{"task_id": "task-1", "parent_task_id": "coordinator", "turn_id": "turn-1", "source_file": "source.jsonl", "expected_agent_path": "/root/executor"}]}
        (output / "execution.json").write_text(json.dumps({"status": "pass", "review_note": "preserve-me"}), encoding="utf-8")
        return manifest, output

    def test_invalid_initial_interface_has_no_partial_target_and_can_retry(self):
        for index, overrides in enumerate(({"brand_color": "invalid"}, {"default_prompt": "没有技能标记"}, {"short_description": "太短"}, {"icon_small": "../outside.svg"})):
            with self.subTest(overrides=overrides):
                parent = self.install_root("invalid-" + str(index))
                with self.assertRaises(SafetyError):
                    init_skill("retry-skill", parent, DESCRIPTION, "材料核验", interface_overrides=overrides)
                self.assertEqual(list(parent.iterdir()), [])
                self.assertTrue(self.create("retry-skill", parent).is_dir())

    def test_initialization_failure_keeps_final_name_available(self):
        module = importlib.import_module("scripts.init_skill")
        for index, boundary in enumerate(("_write_openai_yaml_unlocked", "rename_directory")):
            with self.subTest(boundary=boundary):
                parent = self.install_root("init-failure-" + str(index))
                with mock.patch.object(module, boundary, side_effect=OSError("injected-failure")):
                    with self.assertRaises((OSError, SafetyError)):
                        self.create("retry-skill", parent)
                self.assertFalse((parent / "retry-skill").exists())
                self.assertTrue(self.create("retry-skill", parent).is_dir())

    def test_initialization_validation_failure_never_commits(self):
        module = importlib.import_module("scripts.init_skill")
        with mock.patch.object(module, "validate_skill", return_value=(False, "blocked: injected-validation-failure")):
            with self.assertRaises(SafetyError):
                self.create()
        self.assertFalse((self.root / "workflow-skill").exists())
        self.assertTrue(self.create().is_dir())

    def test_install_preparation_failures_release_lock_and_preserve_old_skill(self):
        module = importlib.import_module("scripts.install_skill")
        source = self.create()
        original_text = (source / "SKILL.md").read_bytes()
        for index, boundary in enumerate(("safe_mkdir", "_directory_identity", "atomic_write")):
            with self.subTest(boundary=boundary):
                installation = self.install_root("install-failure-" + str(index))
                with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
                    install_skill(source)
                    (source / "SKILL.md").write_bytes(original_text + b"\nUpdated content.\n")
                    original = getattr(module, boundary)

                    def fail_stage(*args, **kwargs):
                        path = Path(args[0])
                        relative = str(args[1]) if len(args) > 1 else ""
                        if path.parent.name.startswith(".mw-stage-") or relative.startswith(".mw-stage-"):
                            raise OSError("injected-stage-failure")
                        return original(*args, **kwargs)

                    with mock.patch.object(module, boundary, side_effect=fail_stage):
                        with self.assertRaises((OSError, SafetyError)):
                            install_skill(source, update=True)
                    self.assertEqual((installation / source.name / "SKILL.md").read_bytes(), original_text)
                    self.assertFalse((installation / (".mw-install-lock-" + source.name)).exists())
                    self.assertEqual(install_skill(source, update=True)["status"], "pass")
                (source / "SKILL.md").write_bytes(original_text)

    def test_legacy_install_lock_is_not_removed_or_taken_over(self):
        source = self.create()
        installation = self.install_root()
        legacy = installation / (".mw-install-lock-" + source.name)
        legacy.mkdir()
        (legacy / "owner.txt").write_text("keep", encoding="utf-8")
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            with self.assertRaisesRegex(SafetyError, "legacy-install-lock-present"):
                install_skill(source)
        self.assertEqual((legacy / "owner.txt").read_text(encoding="utf-8"), "keep")
        self.assertFalse((installation / source.name).exists())

    def test_install_rename_failure_restores_old_skill_and_retry_succeeds(self):
        module = importlib.import_module("scripts.install_skill")
        source = self.create()
        installation = self.install_root()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            original_text = (source / "SKILL.md").read_bytes()
            (source / "SKILL.md").write_bytes(original_text + b"\nUpdated content.\n")
            rename = module._rename_directory

            def fail_commit(root, origin, destination, identity):
                if origin.startswith(".mw-stage-"):
                    raise OSError("injected-commit-failure")
                return rename(root, origin, destination, identity)

            with mock.patch.object(module, "_rename_directory", side_effect=fail_commit):
                with self.assertRaisesRegex(SafetyError, "install-rename-failed"):
                    install_skill(source, update=True)
            self.assertEqual((installation / source.name / "SKILL.md").read_bytes(), original_text)
            self.assertEqual(install_skill(source, update=True)["status"], "pass")

    def test_final_readback_failure_keeps_explicit_backup_and_releases_lock(self):
        module = importlib.import_module("scripts.install_skill")
        source = self.create()
        installation = self.install_root()
        destination = installation / source.name
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
            original_text = (source / "SKILL.md").read_bytes()
            (source / "SKILL.md").write_bytes(original_text + b"\nUpdated content.\n")
            check = module.checked_tree

            def failed_readback(path, *args, **kwargs):
                result = check(path, *args, **kwargs)
                return {} if Path(path) == destination else result

            with mock.patch.object(module, "checked_tree", side_effect=failed_readback):
                with self.assertRaisesRegex(SafetyError, "install-readback-mismatch; backup-retained"):
                    install_skill(source, update=True)
            backups = list((installation / ".mobilework-backups").glob("*/" + source.name + "/SKILL.md"))
            self.assertEqual([path.read_bytes() for path in backups], [original_text])
            self.assertEqual((destination / "SKILL.md").read_bytes(), (source / "SKILL.md").read_bytes())
            self.assertEqual(install_skill(source, update=True)["status"], "pass")

    def test_new_and_updated_readback_errors_report_actual_recovery_state(self):
        module = importlib.import_module("scripts.install_skill")
        for update in (False,True):
            for failure in ('mismatch','io','safety'):
                with self.subTest(update=update,failure=failure):
                    suffix=f'{int(update)}-{failure}'
                    source=self.create('recovery-'+suffix)
                    installation=self.install_root('installed-'+suffix)
                    destination=installation/source.name
                    with mock.patch.dict(os.environ,{'MOBILEWORK_SKILLS_DIR':str(installation)}):
                        original=(source/'SKILL.md').read_bytes()
                        if update:
                            install_skill(source)
                            (source/'SKILL.md').write_bytes(original+b'\nUpdated content.\n')
                        check=module.checked_tree
                        def failed_readback(path,*args,**kwargs):
                            if Path(path)!=destination:return check(path,*args,**kwargs)
                            if failure=='io':raise OSError('synthetic-private-detail')
                            if failure=='safety':raise SafetyError('synthetic-private-detail')
                            return {}
                        with mock.patch.object(module,'checked_tree',side_effect=failed_readback):
                            with self.assertRaises(SafetyError) as caught:
                                install_skill(source,update=update)
                        diagnostic=str(caught.exception)
                        self.assertIn('target-installed-unverified',diagnostic)
                        self.assertNotIn('synthetic-private-detail',diagnostic)
                        self.assertEqual((destination/'SKILL.md').read_bytes(),(source/'SKILL.md').read_bytes())
                        if update:
                            self.assertIn('backup-retained',diagnostic)
                            backup=diagnostic.split('; backup=',1)[1]
                            self.assertFalse(Path(backup).is_absolute())
                            self.assertEqual((installation/backup/'SKILL.md').read_bytes(),original)
                        else:
                            self.assertIn('no-previous-version',diagnostic)
                            self.assertNotIn('backup-retained',diagnostic)
                            self.assertFalse((installation/'.mobilework-backups').exists())
                        self.assertEqual(install_skill(source,update=True)['status'],'pass')

    def test_metadata_rejects_noncooperative_change_since_original_snapshot(self):
        module = importlib.import_module("scripts.generate_openai_yaml")
        skill = self.create()
        target = skill / "agents/openai.yaml"
        load = module.load_openai_snapshot
        changed = []

        def concurrent_change(*args, **kwargs):
            snapshot = load(*args, **kwargs)
            data = target.read_bytes() + b"\nconcurrent_extension: preserve-me\n"
            target.write_bytes(data)
            changed.append(data)
            return snapshot

        with mock.patch.object(module, "load_openai_snapshot", side_effect=concurrent_change):
            with self.assertRaisesRegex(SafetyError, "concurrent-output-change"):
                write_openai_yaml(skill, {"brand_color": "#123456"})
        self.assertEqual(target.read_bytes(), changed[0])

    def test_metadata_processes_conflict_without_lost_fields(self):
        skill = self.create()
        first = self.start_process("metadata", {"path": str(skill), "overrides": {"brand_color": "#224466"}}, pause=True)
        prompt = "请使用 $workflow-skill 检查这批材料并交付可复查的结果。"
        arguments = {"path": str(skill), "overrides": {"default_prompt": prompt}}
        second = self.start_process("metadata", arguments)
        self.assertEqual(self.process_result(second)[0], "blocked")
        first[2].set()
        self.assertEqual(self.process_result(first)[0], "pass")
        self.assertEqual(self.process_result(self.start_process("metadata", arguments))[0], "pass")
        result = self.metadata(skill)["interface"]
        self.assertEqual(result["brand_color"], "#224466")
        self.assertEqual(result["default_prompt"], prompt)

    def test_metadata_process_exit_releases_os_lock(self):
        skill = self.create()
        worker = self.start_process("metadata", {"path": str(skill)}, pause=True)
        worker[0].terminate()
        worker[0].join(10)
        self.assertFalse(worker[0].is_alive())
        write_openai_yaml(skill, {"brand_color": "#224466"})
        self.assertEqual(self.metadata(skill)["interface"]["brand_color"], "#224466")

    def test_install_and_metadata_update_use_same_destination_lock(self):
        source = self.create()
        installation = self.install_root()
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            install_skill(source)
        destination = installation / source.name
        updating = self.start_process("metadata", {"path": str(destination), "overrides": {"brand_color": "#224466"}}, pause=True)
        arguments = {"path": str(source), "root": str(installation)}
        contender = self.start_process("install", arguments)
        self.assertEqual(self.process_result(contender)[0], "blocked")
        updating[2].set()
        self.assertEqual(self.process_result(updating)[0], "pass")
        with mock.patch.dict(os.environ, {"MOBILEWORK_SKILLS_DIR": str(installation)}):
            result = install_skill(source, update=True)
        self.assertEqual(self.metadata(Path(result["backup"]))["interface"]["brand_color"], "#224466")

    def test_usage_interruption_between_files_is_retryable(self):
        module = importlib.import_module("scripts.collect_usage")
        manifest, output = self.usage_fixture()
        old_execution = (output / "execution.json").read_bytes()
        write = module._write_expected

        def interrupt(root, name, value, expected):
            if name == "execution.json":
                raise OSError("injected-interruption")
            return write(root, name, value, expected)

        with mock.patch.object(module, "_write_expected", side_effect=interrupt):
            with self.assertRaises((OSError, SafetyError)):
                module.save_usage(manifest, output)
        self.assertTrue((output / "usage.json").is_file())
        self.assertEqual((output / "execution.json").read_bytes(), old_execution)
        self.assertEqual(module.save_usage(manifest, output)["status"], "recorded")
        result = json.loads((output / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["review_note"], "preserve-me")
        self.assertEqual(result["completion"]["status"], "completed")

    def test_usage_rejects_noncooperative_change_and_retry_keeps_it(self):
        module = importlib.import_module("scripts.collect_usage")
        manifest, output = self.usage_fixture()
        target = output / "execution.json"
        completion = module.execution_completion

        def change_after_read(usage):
            target.write_text(json.dumps({"status": "pass", "review_note": "new-external-value"}), encoding="utf-8")
            return completion(usage)

        with mock.patch.object(module, "execution_completion", side_effect=change_after_read):
            with self.assertRaisesRegex(SafetyError, "concurrent-output-change"):
                module.save_usage(manifest, output)
        self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["review_note"], "new-external-value")
        module.save_usage(manifest, output)
        self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["review_note"], "new-external-value")

    def test_usage_processes_share_run_lock_and_preserve_execution_fields(self):
        manifest, output = self.usage_fixture()
        arguments = {"manifest": manifest, "path": str(output)}
        first = self.start_process("usage", arguments, pause=True)
        self.assertEqual(self.process_result(self.start_process("usage", arguments))[0], "blocked")
        first[2].set()
        self.assertEqual(self.process_result(first)[0], "pass")
        self.assertEqual(self.process_result(self.start_process("usage", arguments))[0], "pass")
        execution = json.loads((output / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(execution["status"], "pass")
        self.assertEqual(execution["review_note"], "preserve-me")


if __name__ == "__main__":
    unittest.main()
