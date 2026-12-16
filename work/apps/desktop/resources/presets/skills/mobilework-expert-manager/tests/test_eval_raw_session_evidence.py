"""原始会话采集测试的所有 session/call 封套均是单测 fixture，不代表模型结果。"""
import copy
import hashlib
import json
import shlex
from pathlib import Path
import subprocess
import sys
import unittest
import test_eval_contract as fixtures
support = fixtures.support


class RawSessionEvidenceTests(fixtures.EvalContractTests):
    def fixture(self):
        run = self.make_run()
        record = self.write_transcript(run, [{"turn": n, "assistant": f"单测最终回复 {n}", "completed": True} for n in (1, 2)])
        snapshot = support.read_json(run / "evidence/session-source.json")
        path = Path(snapshot["sourceEvidence"]["path"])
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        return run, record, path, rows

    def refresh(self, run, record, path, rows, status_only=False):
        path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
        binding = {key: record[key] for key in ("threadId", "parentThreadId", "agentPath", "runId")}
        snapshot = support.session_snapshot(path, binding, path.parent)
        source_path = run / "evidence/session-source.json"
        support.write_json(source_path, snapshot)
        export_path = run / "evidence/thread-export.json"
        export = support.read_json(export_path)
        if status_only:
            export["exportScope"] = "status-only"
            for turn in export["turns"]:
                turn.pop("items", None)
            support.write_json(export_path, export)
        record["exportSha256"] = hashlib.sha256(export_path.read_bytes()).hexdigest()
        record["rawSessionSha256"] = hashlib.sha256(source_path.read_bytes()).hexdigest()
        record["turns"], record["infrastructureAttempts"] = support.collect_session_turns(run, support.read_json(run / "run.json"), snapshot, export)
        support.write_json(run / "evidence/transcript.json", record)
        return snapshot

    def test_wrong_child_or_parent_is_rejected_before_reading_body(self):
        run, record, path, rows = self.fixture()
        for key in ("threadId", "parentThreadId", "agentPath"):
            with self.subTest(key=key):
                binding = {name: record[name] for name in ("threadId", "parentThreadId", "agentPath", "runId")}
                binding[key] = "unregistered"
                path.write_text(json.dumps(rows[0]) + "\nINVALID BODY MUST NOT BE PARSED\n", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "child/parent"):
                    support.session_snapshot(path, binding, path.parent)

    def test_native_file_uri_and_api_shell_quoting_match_exact_argv(self):
        run, record, path, rows = self.fixture()
        native = next(row["payload"]["item"] for row in rows if row["payload"].get("type") == "item_completed" and row["payload"]["item"]["type"] == "CommandExecution")
        native["cwd"] = Path(native["cwd"]).as_uri()
        export_path = run / "evidence/thread-export.json"
        export = support.read_json(export_path)
        event = export["turns"][0]["items"][0]
        event["command"] = shlex.join(native["command"])
        support.write_json(export_path, export)
        self.refresh(run, record, path, rows)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        event["command"] += " ; echo unintended"
        support.write_json(export_path, export)
        with self.assertRaises(ValueError):
            self.refresh(run, record, path, rows)

    def test_missing_call_or_output_is_not_complete(self):
        run, record, path, original = self.fixture()
        for kind in ("custom_tool_call", "custom_tool_call_output"):
            rows = [row for row in copy.deepcopy(original) if not (row["type"] == "response_item" and row["payload"]["type"] == kind and row["payload"]["call_id"] == "unit-call-1")]
            self.refresh(run, record, path, rows, status_only=True)
            self.assertEqual(support.transcript_verdict(run)["status"], "not-verified")

    def test_native_input_marker_does_not_replace_missing_model_marker(self):
        run, record, path, rows = self.fixture()
        for row in rows:
            p = row["payload"]
            if p.get("type") == "custom_tool_call_output" and p["call_id"] == "unit-call-1":
                p["output"] = [{"type": "input_text", "text": "Warning: truncated output\nreader output omitted"}]
        self.refresh(run, record, path, rows)
        result = support.transcript_verdict(run)
        self.assertEqual(result["status"], "not-verified")
        self.assertIsNone(record["turns"][0]["user"])
        self.assertIn(support.INPUT_READ_PREFIX, record["turns"][0]["tool_events"][0]["output"]["text"])

    def test_recovered_input_preserves_failed_native_and_requires_actual_model_output(self):
        run, record, path, rows = self.fixture()
        metadata = support.read_json(run / "run.json")
        protocol = metadata["inputProtocol"]
        entry = Path(protocol["turns"][0]["path"])
        frozen = entry.read_bytes()
        entry.write_bytes(frozen + b"changed")
        failure = subprocess.run([sys.executable, "-B", "-X", "utf8", protocol["reader"]["path"],
            "--run-id", metadata["runId"], "--turn", "1", "--index-sha256", protocol["index"]["sha256"]],
            cwd=run / "workspace", capture_output=True)
        self.assertNotEqual(failure.returncode, 0)
        entry.write_bytes(frozen)
        tid = "unit-turn-1"
        stdout, stderr = failure.stdout.decode("utf-8"), failure.stderr.decode("utf-8")
        failed_records = [
            {"type": "response_item", "payload": {"type": "custom_tool_call", "call_id": "failed-reader-call", "name": "exec",
                "input": "unit-test fixture, not a real model call", "internal_chat_message_metadata_passthrough": {"turn_id": tid}}},
            {"type": "event_msg", "payload": {"type": "item_completed", "thread_id": record["threadId"], "turn_id": tid,
                "item": {"type": "CommandExecution", "id": "failed-reader-native", "command": ["pwsh", "-Command", protocol["turns"][0]["command"]],
                    "cwd": str(run / "workspace"), "status": "completed", "exit_code": failure.returncode,
                    "stdout": stdout, "stderr": stderr, "aggregated_output": stdout + stderr, "formatted_output": stdout + stderr}}},
            {"type": "response_item", "payload": {"type": "custom_tool_call_output", "call_id": "failed-reader-call",
                "output": [{"type": "input_text", "text": json.dumps({"output": stdout + stderr}, ensure_ascii=False)}],
                "internal_chat_message_metadata_passthrough": {"turn_id": tid}}},
        ]
        rows[2:2] = failed_records
        self.refresh(run, record, path, rows, status_only=True)
        turn = record["turns"][0]
        self.assertEqual(turn["inputReadEvidence"]["status"], "passed")
        self.assertEqual(turn["inputReadEvidence"]["failedReadEventIds"], ["failed-reader-native"])
        self.assertEqual(turn["inputReadEvidence"]["callId"], "unit-call-1")
        self.assertEqual(len(turn["modelToolCalls"]), 2)
        self.assertEqual(turn["nativeEvents"][0]["event"]["item"]["stderr"], stderr)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        for row in rows:
            payload = row["payload"]
            if payload.get("type") == "custom_tool_call_output" and payload["call_id"] == "unit-call-1":
                payload["output"] = [{"type": "input_text", "text": "actual input marker omitted"}]
        self.refresh(run, record, path, rows, status_only=True)
        self.assertEqual(support.transcript_verdict(run)["status"], "not-verified")
        self.assertIsNone(record["turns"][0]["user"])

    def test_model_limits_and_all_tools_are_preserved_without_losing_complete_records(self):
        run, record, path, rows = self.fixture()
        tid = "unit-turn-1"
        call = {"type": "response_item", "payload": {"type": "custom_tool_call", "call_id": "limited-discovery", "name": "exec",
                "input": "text(ALL_TOOLS)", "internal_chat_message_metadata_passthrough": {"turn_id": tid}}}
        output = {"type": "response_item", "payload": {"type": "custom_tool_call_output", "call_id": "limited-discovery",
                  "output": [{"type": "input_text", "text": "Warning: truncated output (original token count: 12000)\nhead …2000 tokens truncated… tail"}],
                  "internal_chat_message_metadata_passthrough": {"turn_id": tid}}}
        rows[5:5] = [call, output]
        self.refresh(run, record, path, rows)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        turn = record["turns"][0]
        self.assertEqual(len(turn["modelToolCalls"]), 2)
        limited = turn["modelToolCalls"][1]
        self.assertEqual(limited["nativeEventIds"], [])
        self.assertTrue(limited["explicitToolTruncation"])
        self.assertEqual(limited["modelVisibleOutput"], output["payload"])
        self.assertEqual(turn["modelReadSufficiency"]["status"], "not-verified")
        self.assertEqual(turn["lifecycleEvidence"]["status"], "passed")
        native = turn["nativeEvents"][0]
        for field, digest in native["fieldHashes"].items():
            self.assertEqual(digest["sha256"], hashlib.sha256(native["event"]["item"][field].encode("utf-8")).hexdigest())
        self.assertTrue(limited["callSourceLineSha256"])
        self.assertTrue(limited["outputSourceLineSha256"])

    def test_api_truncation_can_be_proven_by_native_source_but_not_as_model_full_read(self):
        run, record, path, rows = self.fixture()
        payload = next(row["payload"] for row in rows if row["payload"].get("type") == "custom_tool_call_output")
        full_model_output = copy.deepcopy(payload["output"])
        export_path = run / "evidence/thread-export.json"
        export = support.read_json(export_path)
        event = export["turns"][0]["items"][0]
        text = event["output"]["text"]
        event["output"] = {"text": text[:30], "truncated": True, "originalChars": len(text.encode("utf-16-le")) // 2}
        support.write_json(export_path, export)
        self.refresh(run, record, path, rows)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        self.assertEqual(record["turns"][0]["modelToolCalls"][0]["modelVisibleOutput"]["output"], full_model_output)
        self.assertEqual(support.read_json(export_path)["turns"][0]["items"][0]["output"]["truncated"], True)

    def test_raw_native_conflict_and_duplicate_id_are_rejected(self):
        run, record, path, original = self.fixture()
        for duplicate in (False, True):
            rows = copy.deepcopy(original)
            item = next(row for row in rows if row["payload"].get("type") == "item_completed" and row["payload"]["item"]["type"] == "CommandExecution")
            if duplicate:
                rows.insert(4, copy.deepcopy(item))
            else:
                item["payload"]["item"]["aggregated_output"] = "conflicting native output"
            with self.assertRaises(ValueError):
                self.refresh(run, record, path, rows)

    def test_missing_final_answer_is_failed(self):
        run, record, path, rows = self.fixture()
        rows = [row for row in rows if not (row["payload"].get("type") == "item_completed" and row["payload"].get("turn_id") == "unit-turn-1" and row["payload"]["item"]["type"] == "AgentMessage")]
        self.refresh(run, record, path, rows, status_only=True)
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_hidden_prompts_and_reasoning_never_enter_export(self):
        run, record, path, rows = self.fixture()
        secret = "PRIVATE-FIXTURE-CONTENT-MUST-NOT-BE-EXPORTED"
        rows[0]["payload"].update(base_instructions={"text": secret}, creator_user_id=secret)
        tid = "unit-turn-1"
        hidden = [
            {"type": "response_item", "payload": {"type": "message", "role": role, "content": secret}}
            for role in ("system", "developer", "assistant")
        ]
        hidden.extend({"type": "event_msg", "payload": {"type": "item_completed", "thread_id": record["threadId"],
                       "turn_id": tid, "item": {"type": kind, "id": "hidden-" + kind, "content": secret}}}
                      for kind in ("Reasoning", "SystemMessage", "DeveloperMessage"))
        hidden.append({"type": "event_msg", "payload": {"type": "item_completed", "thread_id": record["threadId"],
                       "turn_id": tid, "item": {"type": "AgentMessage", "id": "hidden-analysis", "phase": "analysis", "content": secret}}})
        rows[2:2] = hidden
        snapshot = self.refresh(run, record, path, rows)
        self.assertNotIn(secret, json.dumps(snapshot))
        self.assertNotIn("base_instructions", json.dumps(snapshot))
        self.assertNotIn("creator_user_id", json.dumps(snapshot))
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        self.assertTrue(snapshot["sourceEvidence"]["captureProof"]["sameIdentityAndPrefix"])
        rows.insert(3, {"type": "event_msg", "payload": {"type": "item_completed", "thread_id": record["threadId"],
                       "turn_id": tid, "item": {"type": "UnknownFutureItem", "id": "unknown-item", "content": secret}}})
        snapshot = self.refresh(run, record, path, rows)
        self.assertNotIn(secret, json.dumps(snapshot))
        self.assertEqual(support.transcript_verdict(run)["status"], "not-verified")

    def test_failed_or_interrupted_attempts_do_not_shift_business_turns(self):
        run, original_record, path, original_rows = self.fixture()
        export_path = run / "evidence/thread-export.json"
        original_export = support.read_json(export_path)
        for before, status in ((1, "failed"), (1, "interrupted"), (2, "failed"), (2, "interrupted")):
            with self.subTest(before=before, status=status):
                record, rows = copy.deepcopy(original_record), copy.deepcopy(original_rows)
                tid = "unit-infrastructure"
                index = next(index for index, row in enumerate(rows) if row["payload"].get("type") == "task_started" and row["payload"].get("turn_id") == f"unit-turn-{before}")
                rows.insert(index, {"type": "event_msg", "payload": {"type": "task_started", "turn_id": tid, "started_at": before - 0.5}})
                export = copy.deepcopy(original_export)
                export["turns"].append({"id": tid, "status": status, "startedAt": before - 0.5, "error": {"message": "synthetic infrastructure failure"}, "items": []})
                support.write_json(export_path, export)
                self.refresh(run, record, path, rows, status_only=True)
                self.assertEqual([turn["threadTurnId"] for turn in record["turns"]], ["unit-turn-1", "unit-turn-2"])
                self.assertEqual([turn["modelToolCalls"][0]["callId"] for turn in record["turns"]], ["unit-call-1", "unit-call-2"])
                self.assertEqual([turn["inputReadEvidence"]["status"] for turn in record["turns"]], ["passed", "passed"])
                attempt, = record["infrastructureAttempts"]
                self.assertEqual(attempt["requestedTurn"], before)
                self.assertEqual(attempt["status"], status)
                self.assertEqual(attempt["lifecycleEvidence"]["status"], "not-verified")
                self.assertEqual(support.transcript_verdict(run)["status"], "not-verified")
                record["infrastructureAttempts"] = []
                support.write_json(run / "evidence/transcript.json", record)
                self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_failed_outer_tool_activity_cannot_be_called_empty_infrastructure(self):
        run, record, path, rows = self.fixture()
        rows = [row for row in rows if not (row["type"] == "event_msg" and row["payload"].get("turn_id") == "unit-turn-1" and row["payload"].get("type") in {"item_completed", "task_complete"})]
        for row in rows:
            payload = row["payload"]
            if payload.get("call_id") == "unit-call-1":
                if payload.get("type") == "custom_tool_call":
                    payload["input"] = "text(ALL_TOOLS)"
                else:
                    payload["output"] = [{"type": "input_text", "text": "synthetic discovery result"}]
        export_path = run / "evidence/thread-export.json"
        export = support.read_json(export_path)
        export["turns"][0].update(status="failed", error={"message": "synthetic failure after discovery"}, items=[])
        support.write_json(export_path, export)
        self.refresh(run, record, path, rows, status_only=True)
        self.assertEqual(record["infrastructureAttempts"], [])
        self.assertEqual(len(record["turns"]), 2)
        self.assertEqual(record["turns"][0]["modelToolCalls"][0]["callId"], "unit-call-1")
        self.assertFalse(record["turns"][0]["completed"])
        self.assertEqual(record["turns"][0]["lifecycleEvidence"]["apiStatus"], "failed")
        self.assertEqual(record["turns"][0]["lifecycleEvidence"]["rawStatus"], "running")
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_repeated_task_start_cannot_discard_earlier_tool_records(self):
        run, record, path, rows = self.fixture()
        started = next(row for row in rows if row["payload"].get("type") == "task_started" and row["payload"]["turn_id"] == "unit-turn-1")
        after_output = next(index for index, row in enumerate(rows) if row["payload"].get("type") == "custom_tool_call_output" and row["payload"]["call_id"] == "unit-call-1") + 1
        rows.insert(after_output, copy.deepcopy(started))
        with self.assertRaisesRegex(ValueError, "task_started.*重复"):
            self.refresh(run, record, path, rows, status_only=True)

    def test_source_order_preserves_turns_when_start_timestamps_are_absent(self):
        run, record, path, rows = self.fixture()
        mapping = {"unit-turn-1": "z-first-observed", "unit-turn-2": "a-second-observed"}
        for row in rows:
            payload = row["payload"]
            if payload.get("turn_id") in mapping:
                payload["turn_id"] = mapping[payload["turn_id"]]
            context = payload.get("internal_chat_message_metadata_passthrough", {})
            if context.get("turn_id") in mapping:
                context["turn_id"] = mapping[context["turn_id"]]
            if payload.get("type") == "task_started":
                payload.pop("started_at", None)
        export_path = run / "evidence/thread-export.json"
        export = support.read_json(export_path)
        for turn in export["turns"]:
            turn["id"] = mapping[turn["id"]]
        support.write_json(export_path, export)
        self.refresh(run, record, path, rows, status_only=True)
        self.assertEqual([turn["threadTurnId"] for turn in record["turns"]], ["z-first-observed", "a-second-observed"])
        self.assertEqual([turn["inputReadEvidence"]["status"] for turn in record["turns"]], ["passed", "passed"])
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")

    def test_missing_payload_fields_are_not_complete_but_empty_payloads_are_preserved(self):
        run, original_record, path, original_rows = self.fixture()
        cases = [("custom_tool_call", "input", "ok"), ("function_call", "arguments", "ok"),
                 ("custom_tool_call", "output", "ok"), ("function_call", "output", "ok"),
                 ("custom_tool_call", "null-output", None), ("custom_tool_call", None, ""), ("function_call", None, [])]
        for call_type, missing, result in cases:
            with self.subTest(call_type=call_type, missing=missing, output=result):
                record, rows = copy.deepcopy(original_record), copy.deepcopy(original_rows)
                input_field = "input" if call_type == "custom_tool_call" else "arguments"
                call = {"type": "response_item", "payload": {"type": call_type, "call_id": "ordinary-tool", "name": "unit-tool",
                        input_field: "", "internal_chat_message_metadata_passthrough": {"turn_id": "unit-turn-1"}}}
                output = {"type": "response_item", "payload": {"type": call_type + "_output", "call_id": "ordinary-tool",
                          "output": result, "internal_chat_message_metadata_passthrough": {"turn_id": "unit-turn-1"}}}
                if missing == input_field:
                    call["payload"].pop(input_field)
                elif missing == "output":
                    output["payload"].pop("output")
                rows[5:5] = [call, output]
                self.refresh(run, record, path, rows)
                self.assertEqual(record["turns"][0]["inputReadEvidence"]["status"], "passed")
                self.assertEqual(record["turns"][0]["modelToolCalls"][1]["modelVisibleOutput"], output["payload"])
                self.assertEqual(support.transcript_verdict(run)["status"], "not-verified" if missing else "passed")

    def test_source_prefix_hash_and_whitelist_omission_are_not_accepted(self):
        run, record, path, rows = self.fixture()
        rows.insert(1, {"type": "response_item", "payload": {"type": "reasoning", "text": "PRIVATE-REASONING-NOT-COPIED"}})
        snapshot = self.refresh(run, record, path, rows)
        self.assertNotIn("PRIVATE-REASONING-NOT-COPIED", json.dumps(snapshot))
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        # Append is safe; the exact previously captured prefix is still verified.
        with path.open("a", encoding="utf-8") as stream:
            stream.write('{"type":"unused","payload":{}}\n')
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        source_path = run / "evidence/session-source.json"
        snapshot["records"].pop()
        support.write_json(source_path, snapshot)
        record["rawSessionSha256"] = hashlib.sha256(source_path.read_bytes()).hexdigest()
        support.write_json(run / "evidence/transcript.json", record)
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")


for _name in vars(fixtures.EvalContractTests):
    if _name.startswith("test_"):
        setattr(RawSessionEvidenceTests, _name, None)
