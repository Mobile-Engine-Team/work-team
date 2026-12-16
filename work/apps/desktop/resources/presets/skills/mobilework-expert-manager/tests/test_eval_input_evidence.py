"""输入证据回归：真实运行中立 reader，宿主封套是明确的单测 fixture。"""
from __future__ import annotations
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import unittest
import test_eval_contract as fixtures
support = fixtures.support


class InputEvidenceTests(fixtures.EvalContractTests):
    # Inherit only shared fixture helpers, without rerunning the base contract cases.
    def make_evidence(self):
        run = self.make_run()
        support.write_json(run / "turns.json", [
            {"role": "user", "content": "请按固定输入办事：中文😀\r\n保留 CRLF。"},
            {"role": "user", "content": "确认第二轮；只解释，不生成。"}])
        record = self.write_transcript(run, [{"turn": n, "assistant": f"单测完整回答 {n}", "completed": True} for n in (1, 2)])
        return run, support.read_json(run / "run.json"), record

    def test_utf8_input_is_actual_bytes_with_non_ascii_and_crlf(self):
        run, metadata, record = self.make_evidence()
        entry = metadata["inputProtocol"]["turns"][0]
        actual = record["turns"][0]
        self.assertGreater(entry["byteLength"], len(actual["user"]))
        self.assertIn("\r\n", actual["user"])
        self.assertEqual(actual["inputReadEvidence"]["observed"]["sha256"], hashlib.sha256(Path(entry["path"]).read_bytes()).hexdigest())
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        self.assertEqual(actual["hostPrompt"], {"status": "not-visible", "value": None})

    def test_intent_only_or_assistant_receipt_never_supplies_observed_input(self):
        run, metadata, _ = self.make_evidence()
        intent = support.input_dispatch(run, 1)
        self.assertTrue(intent["message"].isascii())
        self.assertNotIn("请按固定输入", intent["message"])
        self.assertEqual(intent["hostPrompt"]["status"], "not-visible")
        fake = [{"id": "t1", "status": "completed", "items": [
            {"type": "agentMessage", "phase": "final_answer", "text": "我已读取并确认全部输入。"}]}]
        turns, _ = support.collect_transcript_turns(run, metadata, fake)
        self.assertIsNone(turns[0]["user"])
        self.assertEqual(turns[0]["inputReadEvidence"]["status"], "not-verified")

    def test_dispatch_record_is_exclusive_and_is_not_actual_input_evidence(self):
        run, metadata, _ = self.make_evidence()
        record = support.record_dispatch(run, 1, "/root/test_operator/child", "collaboration.spawn_agent")
        self.assertEqual(record["source"], "controller-pre-dispatch-record")
        path = run / "evidence/dispatch-intent-1.json"
        before = path.read_bytes()
        with self.assertRaises(FileExistsError):
            support.record_dispatch(run, 1, "/root/test_operator/child", "collaboration.spawn_agent")
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [])["status"], "not-verified")

    def test_read_output_missing_truncated_or_failed_cannot_pass(self):
        run, metadata, record = self.make_evidence()
        event = record["turns"][0]["tool_events"][0]
        for change, status in (({"output": {"text": event["output"]["text"], "truncated": True}}, "not-verified"),
                               ({"output": {}}, "not-verified"), ({"exitCode": 1}, "failed"),
                               ({"status": "running"}, "failed"), ({"id": None}, "not-verified"), ({"cwd": None}, "not-verified"),
                               ({"cwd": str(self.root)}, "failed")):
            with self.subTest(change=change):
                altered = dict(event, **change)
                self.assertEqual(support.input_read_verdict(run, metadata, 1, [altered])["status"], status)

    def test_wrong_bytes_hash_run_turn_or_file_is_failed(self):
        run, metadata, record = self.make_evidence()
        event = record["turns"][0]["tool_events"][0]
        original = event["output"]["text"]
        receipt = json.loads(original.removeprefix(support.INPUT_READ_PREFIX))
        for key, value in (("runId", "other-run"), ("turn", 2), ("path", "wrong.txt"),
                           ("byteLength", receipt["byteLength"] + 1), ("sha256", "0" * 64), ("content", "不同输入")):
            with self.subTest(field=key):
                altered = copy.deepcopy(event)
                changed = dict(receipt, **{key: value})
                altered["output"]["text"] = support.INPUT_READ_PREFIX + json.dumps(changed, ensure_ascii=False) + "\n"
                self.assertEqual(support.input_read_verdict(run, metadata, 1, [altered])["status"], "failed")

    def test_echo_or_appended_command_does_not_count_as_reader_execution(self):
        run, metadata, record = self.make_evidence()
        event = record["turns"][0]["tool_events"][0]
        for cmd in ("Write-Output 'MW_EVAL_INPUT_V1 {}' # " + event["command"], event["command"] + "; Write-Output 'extra'",
                    event["command"].replace("--turn 1", "--turn 2")):
            altered = dict(event, command=cmd)
            self.assertEqual(support.input_read_verdict(run, metadata, 1, [altered])["status"], "not-verified")
        wrapped = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "' + event["command"] + '"'
        for command in (wrapped, json.dumps(wrapped)[1:-1]):
            altered = dict(event, command=command)
            self.assertEqual(support.input_read_verdict(run, metadata, 1, [altered])["status"], "passed")
        altered = dict(event, command=event["command"].replace(metadata["runId"], metadata["runId"].upper()))
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [altered])["status"], "not-verified")

    def test_fixed_file_or_reader_tampering_cannot_be_dispatched(self):
        run, metadata, record = self.make_evidence()
        entry = metadata["inputProtocol"]["turns"][0]
        Path(entry["path"]).write_bytes(b"changed")
        self.assertEqual(support.input_read_verdict(run, metadata, 1, record["turns"][0]["tool_events"])["status"], "failed")
        with self.assertRaises(ValueError):
            support.input_dispatch(run, 1)
        # Updating a claimed SHA does not turn an arbitrary package script into the trusted reader.
        reader = Path(metadata["inputProtocol"]["reader"]["path"])
        reader.write_bytes(b"print('fabricated')\n")
        metadata["inputProtocol"]["reader"]["sha256"] = hashlib.sha256(reader.read_bytes()).hexdigest()
        self.assertEqual(support.input_read_verdict(run, metadata, 2, record["turns"][1]["tool_events"])["status"], "failed")

    def test_complete_transcript_is_bound_to_original_export_not_self_comparison(self):
        run, _, record = self.make_evidence()
        for key, value in (("user", "固定预期但非真实输入"), ("assistant", "替换了回答"), ("tool_events", []),
                           ("hostPrompt", {"status": "passed", "value": "伪造宿主 prompt"})):
            with self.subTest(field=key):
                changed = copy.deepcopy(record)
                changed["turns"][0][key] = value
                support.write_json(run / "evidence/transcript.json", changed)
                self.assertEqual(support.transcript_verdict(run)["status"], "failed")
        support.write_json(run / "evidence/transcript.json", record)
        export = run / "evidence/thread-export.json"
        export.write_bytes(export.read_bytes() + b" ")
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_old_expected_user_transcript_is_not_verified(self):
        run, _, record = self.make_evidence()
        record.pop("rawSessionReference")
        support.write_json(run / "evidence/transcript.json", record)
        self.assertEqual(support.transcript_verdict(run)["status"], "not-verified")

    def test_duplicate_read_events_fail_and_truncated_tool_history_stays_unverified(self):
        run, metadata, record = self.make_evidence()
        event = record["turns"][0]["tool_events"][0]
        self.assertEqual(support.input_read_verdict(run, metadata, 1, [event, event])["status"], "failed")
        export = support.read_json(run / "evidence/thread-export.json")
        export["turns"][0]["items"].append({"type": "commandExecution", "id": "large-business-output", "output": {"text": "partial", "truncated": True}})
        support.write_json(run / "evidence/thread-export.json", export)
        record["exportSha256"] = hashlib.sha256((run / "evidence/thread-export.json").read_bytes()).hexdigest()
        record["turns"], _ = support.collect_transcript_turns(run, metadata, export["turns"])
        support.write_json(run / "evidence/transcript.json", record)
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_export_retains_all_messages_tools_and_infrastructure_failures(self):
        run, metadata, _ = self.make_evidence()
        actual = self.reader_event(run, metadata, 1)
        messages = [{"type": "agentMessage", "id": "comment", "phase": "commentary", "text": "先核对。"},
                    {"type": "agentMessage", "id": "final", "phase": "final_answer", "text": "完整结论。"}]
        records = [{"id": "infra", "startedAt": 0, "status": "failed", "error": "host unavailable", "items": []},
                   {"id": "business", "startedAt": 1, "status": "completed", "items": [actual, *messages]}]
        turns, infra = support.collect_transcript_turns(run, metadata, records)
        self.assertEqual(len(turns), 1)
        self.assertEqual(turns[0]["agentMessages"], messages)
        self.assertEqual(turns[0]["tool_events"], [actual])
        self.assertEqual(turns[0]["assistant"], "先核对。\n\n完整结论。")
        self.assertIsNone(infra[0]["user"])
        self.assertEqual(infra[0]["requestedTurn"], 1)

    def test_collector_keeps_missing_input_and_null_tokens_without_inventing_host_prompt(self):
        # The collector is a controller-side task tool, deliberately outside delivered skill code.
        root = next((parent for parent in Path(__file__).resolve().parents if (parent / "scratch/collect_run.py").is_file()), None)
        if root is None:
            self.skipTest("独立控制器位于本次评测工作区，发布后的技能目录不随包携带它")
        spec = importlib.util.spec_from_file_location("input_evidence_collector", root / "scratch/collect_run.py")
        collector = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(collector)
        run, _, _ = self.make_evidence()
        raw = {"thread": {"id": "unit-test-thread"}, "turns": [{"id": "no-input", "startedAt": 1, "status": "completed",
               "items": [{"type": "agentMessage", "phase": "final_answer", "text": "只有回答，无读取证据。"}]}]}
        export = run / "evidence/thread-export.json"
        support.write_json(export, raw)
        session = self.root / "authorized-child.jsonl"
        session.write_text('{"type":"session_meta","payload":{"id":"unit-test-thread"}}\n', encoding="utf-8")
        summary = collector.collect(run, export, session, {"id": "unit-test-thread"}, "/root/unit", support)
        transcript = support.read_json(run / "evidence/transcript.json")
        self.assertIsNone(transcript["turns"][0]["user"])
        self.assertFalse(summary["readyForNextTurn"])
        self.assertIsNone(summary["timing"]["total_tokens"])
        self.assertEqual(transcript["hostPrompt"]["status"], "not-visible")


# Base TestCase supplies helpers; avoid executing its inherited contract cases twice.
for _name in list(vars(fixtures.EvalContractTests)):
    if _name.startswith("test_"):
        setattr(InputEvidenceTests, _name, None)

if __name__ == "__main__":
    unittest.main()
