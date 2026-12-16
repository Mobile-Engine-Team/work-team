"""清单索引输入回归；宿主封套仅为明确的单测 fixture。"""
from __future__ import annotations

import copy
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import test_eval_contract as fixtures

support = fixtures.support


class ManifestInputTests(fixtures.EvalContractTests):
    def reader_command(self, metadata, turn=1):
        protocol = metadata["inputProtocol"]
        return [sys.executable, "-B", "-X", "utf8", protocol["reader"]["path"],
                "--run-id", metadata["runId"], "--turn", str(turn),
                "--index-sha256", protocol["index"]["sha256"]]

    def frozen_run(self):
        run = self.make_run()
        return run, self.prepare_inputs(run)

    def assert_reader_blocked(self, run, metadata, *, command=None, cwd=None):
        result = subprocess.run(command or self.reader_command(metadata), cwd=cwd or run / "workspace", capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(support.INPUT_READ_PREFIX.encode(), result.stdout)
        return result

    def test_prepared_input_uses_frozen_index_not_arbitrary_file_argument(self):
        run = self.make_run()
        metadata = self.prepare_inputs(run)
        protocol = metadata["inputProtocol"]
        self.assertEqual(protocol["schemaVersion"], 2)
        self.assertNotIn("--file", protocol["turns"][0]["command"])
        self.assertNotIn(protocol["turns"][0]["path"], protocol["turns"][0]["command"])
        event = self.reader_event(run, metadata, 1)
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [event])["status"], "passed")

    def test_prepare_can_run_only_b_without_changing_six_scenarios(self):
        result = support.prepare(SimpleNamespace(scratch_root=self.root, run_id="single-b",
            snapshot_a=fixtures.SKILL, snapshot_b=fixtures.SKILL, python=Path(sys.executable),
            repetitions=1, configurations=["B"]))
        manifest = support.read_json(Path(result["manifest"]))
        self.assertEqual(result["runs"], 6)
        self.assertEqual({item["configuration"] for item in manifest["runs"]}, {"B"})
        self.assertEqual(len({item["scenario"] for item in manifest["runs"]}), 6)

    def test_prepare_b_only_three_repetitions_creates_eighteen_indexed_runs(self):
        result = support.prepare(SimpleNamespace(scratch_root=self.root, run_id="b-regression",
            snapshot_a=None, snapshot_b=fixtures.SKILL, python=Path(sys.executable),
            repetitions=3, configurations=["B"]))
        manifest = support.read_json(Path(result["manifest"]))
        index = support.read_json(Path(manifest["inputIndex"]["path"]))
        self.assertEqual(result["runs"], 18)
        self.assertEqual(set(index["runs"]), {item["runId"] for item in manifest["runs"]})
        self.assertEqual({item["configuration"] for item in manifest["runs"]}, {"B"})
        self.assertEqual({item["repetition"] for item in manifest["runs"]}, {1, 2, 3})
        for item in manifest["runs"]:
            metadata = support.read_json(Path(item["runDir"]) / "run.json")
            self.assertEqual(metadata["inputProtocol"]["index"], manifest["inputIndex"])
            self.assertEqual(support.input_read_verdict(Path(item["runDir"]), metadata, 1, [])["missingActualEvent"], True)

    def test_configurations_reject_missing_duplicate_or_unknown_snapshot_before_writing(self):
        for configurations in (["B", "B"], ["C"], [], ["A"]):
            with self.subTest(configurations=configurations), self.assertRaises(ValueError):
                support.prepare(SimpleNamespace(scratch_root=self.root, run_id="invalid",
                    snapshot_a=None, snapshot_b=fixtures.SKILL, python=Path(sys.executable),
                    repetitions=1, configurations=configurations))
            self.assertFalse((self.root / "invalid").exists())

    def test_reader_cli_rejects_arbitrary_file_argument(self):
        run, metadata = self.frozen_run()
        secret = self.root / "not-an-input.txt"
        secret.write_text("UNAUTHORIZED-FIXTURE-MUST-NOT-BE-READ", encoding="utf-8")
        command = self.reader_command(metadata) + ["--file", str(secret)]
        result = self.assert_reader_blocked(run, metadata, command=command)
        self.assertNotIn(b"UNAUTHORIZED-FIXTURE", result.stdout + result.stderr)

    def test_wrong_directory_and_unknown_run_or_turn_are_blocked(self):
        run, metadata = self.frozen_run()
        self.assert_reader_blocked(run, metadata, cwd=self.root)
        for argument, value in (("--run-id", "other-run"), ("--turn", "0"), ("--turn", "3")):
            with self.subTest(argument=argument, value=value):
                command = self.reader_command(metadata)
                command[command.index(argument) + 1] = value
                self.assert_reader_blocked(run, metadata, command=command)

    def test_index_hash_drift_or_missing_index_block_actual_reader_and_dispatch(self):
        run, metadata = self.frozen_run()
        index = Path(metadata["inputProtocol"]["index"]["path"])
        data = index.read_bytes()
        index.write_bytes(data + b" ")
        self.assert_reader_blocked(run, metadata)
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [])["status"], "failed")
        with self.assertRaises(ValueError):
            support.input_dispatch(run, 1)
        index.unlink()
        self.assert_reader_blocked(run, metadata)

    def test_reader_and_file_hash_drift_or_missing_file_are_blocked(self):
        run, metadata = self.frozen_run()
        entry = Path(metadata["inputProtocol"]["turns"][0]["path"])
        data = entry.read_bytes()
        entry.write_bytes(data + b"changed")
        self.assert_reader_blocked(run, metadata)
        entry.unlink()
        self.assert_reader_blocked(run, metadata)
        entry.write_bytes(data)
        reader = Path(metadata["inputProtocol"]["reader"]["path"])
        reader.write_bytes(reader.read_bytes() + b"\n# changed reader\n")
        self.assert_reader_blocked(run, metadata)
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [])["status"], "failed")

    def replace_index(self, metadata, change):
        path = Path(metadata["inputProtocol"]["index"]["path"])
        index = support.read_json(path)
        change(index)
        support.write_json(path, index)
        metadata["inputProtocol"]["index"]["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()

    def test_even_rehashed_index_cannot_escape_run_turn_or_root(self):
        run, metadata = self.frozen_run()
        path = Path(metadata["inputProtocol"]["index"]["path"])
        before = path.read_bytes()
        original = copy.deepcopy(metadata)
        changes = [lambda index: index.update(runRoot=str(self.root / "other")),
                   lambda index: index["runs"][metadata["runId"]].update(runDir="../outside"),
                   lambda index: index["runs"][metadata["runId"]]["turns"][0].update(path="../../not-an-input.txt"),
                   lambda index: index["reader"].update(sha256="0" * 64)]
        for change in changes:
            with self.subTest(change=change):
                path.write_bytes(before)
                metadata = copy.deepcopy(original)
                self.replace_index(metadata, change)
                self.assert_reader_blocked(run, metadata)

    def test_linked_input_directory_is_blocked_without_reading_link_target(self):
        run, metadata = self.frozen_run()
        directory = run / "turn-inputs"
        target = self.root / "owned-link-target"
        directory.rename(target)
        if os.name == "nt":
            linked = subprocess.run(["cmd", "/c", "mklink", "/J", str(directory), str(target)], capture_output=True)
            self.assertEqual(linked.returncode, 0, linked.stderr.decode(errors="replace"))
        else:
            directory.symlink_to(target, target_is_directory=True)
        try:
            self.assert_reader_blocked(run, metadata)
            self.assertEqual(support.input_read_verdict(run, metadata, 1, [])["status"], "failed")
        finally:
            if os.name == "nt":
                os.rmdir(directory)
            else:
                directory.unlink()

    def test_frozen_index_publication_is_exclusive(self):
        run, metadata = self.frozen_run()
        path = Path(metadata["inputProtocol"]["index"]["path"])
        before = path.read_bytes()
        with self.assertRaises(FileExistsError):
            support.freeze_input_index(self.root, [(run, metadata)], metadata["inputProtocol"]["reader"])
        self.assertEqual(path.read_bytes(), before)

    def test_failed_read_can_recover_in_same_turn_and_keeps_original_event(self):
        run, metadata = self.frozen_run()
        entry = Path(metadata["inputProtocol"]["turns"][0]["path"])
        frozen = entry.read_bytes()
        entry.write_bytes(frozen + b"wrong")
        failed = self.assert_reader_blocked(run, metadata)
        bad_event = {"type": "commandExecution", "id": "actual-failed-read", "command": metadata["inputProtocol"]["turns"][0]["command"],
            "cwd": str(run / "workspace"), "status": "completed", "exitCode": failed.returncode,
            "output": {"text": failed.stdout.decode("utf-8"), "truncated": False}}
        entry.write_bytes(frozen)
        good_event = self.reader_event(run, metadata, 1)
        records = [{"id": "actual-turn", "status": "completed", "items": [bad_event, good_event,
            {"type": "agentMessage", "phase": "final_answer", "text": "恢复后完整回答。"}]}]
        turns, attempts = support.collect_transcript_turns(run, metadata, records)
        self.assertFalse(attempts)
        self.assertEqual(turns[0]["inputReadEvidence"]["status"], "passed")
        self.assertEqual(turns[0]["inputReadEvidence"]["failedReadEventIds"], [bad_event["id"]])
        self.assertEqual(turns[0]["tool_events"], [bad_event, good_event])
        self.assertEqual(turns[0]["user"], frozen.decode("utf-8"))
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [good_event, bad_event])["status"], "failed")
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [good_event, good_event])["status"], "failed")

    def test_missing_input_cannot_advance_to_next_business_turn(self):
        run, metadata = self.frozen_run()
        with self.assertRaisesRegex(ValueError, "不得跳过"):
            support.input_dispatch(run, 2)
        self.write_transcript(run, [{"turn": 1, "assistant": "第一轮完整回答。", "completed": True}])
        self.assertIn("business turn 2", support.input_dispatch(run, 2)["message"])

    def test_legacy_v1_actual_input_and_model_visible_output_remain_readable(self):
        run = self.make_run()
        record = self.write_transcript(run, [{"turn": n, "assistant": "历史真实回答", "completed": True} for n in (1, 2)], legacy=True)
        metadata = support.read_json(run / "run.json")
        self.assertEqual(metadata["inputProtocol"]["schemaVersion"], 1)
        self.assertTrue(all(turn["inputReadEvidence"]["status"] == "passed" for turn in record["turns"]))
        before = {path: path.read_bytes() for path in (run / "run.json", Path(metadata["inputProtocol"]["reader"]["path"]), run / "evidence/transcript.json")}
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        self.assertTrue(all(path.read_bytes() == data for path, data in before.items()))


for _name in list(vars(fixtures.EvalContractTests)):
    if _name.startswith("test_"):
        setattr(ManifestInputTests, _name, None)
