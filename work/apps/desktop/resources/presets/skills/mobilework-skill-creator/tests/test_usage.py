import copy
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts.collect_usage import save_usage, _write_expected
from scripts.safety import SafetyError, checked_tree
from scripts.usage import TOKEN_FIELDS, _source_fd, collect_usage, execution_completion, preflight_usage, validate_usage


START = "2026-10-06T01:00:00.000Z"
END = "2026-10-06T01:00:01.000Z"


def counts(input_tokens=100, output_tokens=10, cached=80, reasoning=3, write=0):
    return {"input_tokens": input_tokens, "output_tokens": output_tokens, "cached_input_tokens": cached, "cache_write_input_tokens": write, "reasoning_output_tokens": reasoning, "total_tokens": input_tokens + output_tokens}


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.output = self.root / "run"
        self.output.mkdir()

    def binding(self, filename="source.jsonl", task_id="task-1", parent="coordinator", turn="turn-1", agent="/root/executor"):
        value = {"task_id": task_id, "parent_task_id": parent, "source_file": filename, "turn_id": turn}
        if agent is not None: value["expected_agent_path"] = agent
        return value

    def manifest(self, kind="codex_rollout", tasks=None):
        tasks = tasks or [self.binding()]
        value = {"schema_version": 1, "run_id": "eval-one/with_skill/run-1", "source_kind": kind, "source_root": str(self.root), "files": list(dict.fromkeys(task["source_file"] for task in tasks)), "root_task_id": tasks[0]["task_id"], "tasks": tasks}
        if kind == "mobilework_sqlite": value["mobilework_version"] = "1.16.2"
        return value

    def codex(self, binding=None, *, complete=True, status="task_complete", tokens=None):
        b = binding or self.binding()
        token = tokens or counts()
        return [
            {"type": "session_meta", "payload": {"id": b["task_id"], "source": {"subagent": {"thread_spawn": {"parent_thread_id": b["parent_task_id"], "agent_path": b["expected_agent_path"]}}}}},
            {"type": "event_msg", "timestamp": START, "payload": {"type": "task_started", "turn_id": b["turn_id"]}},
            {"type": "turn_context", "payload": {"turn_id": b["turn_id"], "model": "gpt-6-astra"}},
            {"type": "event_msg", "timestamp": END, "payload": {"type": "token_count", "info": {"total_token_usage": token, "last_token_usage": token}}},
        ] + ([{"type": "event_msg", "timestamp": END, "payload": {"type": status, "turn_id": b["turn_id"]}}] if complete else [])

    def write_log(self, rows, filename="source.jsonl"):
        path = self.root / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        return path

    def collect(self, rows=None, manifest=None):
        self.write_log(rows or self.codex())
        return collect_usage(manifest or self.manifest())

    def test_codex_host_evidence_and_no_double_counted_subsets(self):
        value = self.collect()
        self.assertEqual(value["status"], "recorded")
        self.assertEqual(value["totals"], counts())
        self.assertEqual(value["tasks"][0]["evidence"]["sha256"], hashlib.sha256((self.root / "source.jsonl").read_bytes()).hexdigest())
        self.assertEqual(execution_completion(value)["status"], "completed")
        self.assertTrue(preflight_usage(self.manifest())["completion_observed"])

    def test_duplicate_usage_notification_is_not_summed_twice(self):
        rows = self.codex()
        rows.insert(4, copy.deepcopy(rows[3]))
        value = self.collect(rows)
        self.assertEqual(value["totals"]["total_tokens"], 110)
        self.assertEqual(value["tasks"][0]["evidence"]["usage_event_count"], 1)

    def test_duplicate_checkpoint_compaction_estimate_is_not_billed(self):
        rows = self.codex()
        duplicate = copy.deepcopy(rows[3])
        estimate = counts(0, 0, 0, 0); estimate["total_tokens"] = 789
        duplicate["payload"]["info"]["last_token_usage"] = estimate
        rows.insert(4, duplicate)
        value = self.collect(rows)
        self.assertEqual(value["totals"], counts())
        self.assertEqual(value["tasks"][0]["evidence"]["usage_event_count"], 1)
        # An unbilled estimate must not relax checking of a real increment.
        rows[4]["payload"]["info"]["total_token_usage"] = counts(200, 20, 160, 6)
        with self.assertRaises(SafetyError): self.collect(rows)

    def test_codex_only_cache_write_has_a_missing_field_default(self):
        rows = self.codex()
        for name in ("total_token_usage", "last_token_usage"):
            rows[3]["payload"]["info"][name] = dict(rows[3]["payload"]["info"][name])
            del rows[3]["payload"]["info"][name]["cache_write_input_tokens"]
        self.assertEqual(self.collect(rows)["totals"], counts())
        for field in ("input_tokens", "output_tokens", "cached_input_tokens", "reasoning_output_tokens", "total_tokens"):
            for name in ("total_token_usage", "last_token_usage"):
                with self.subTest(field=field, name=name):
                    invalid = copy.deepcopy(rows); del invalid[3]["payload"]["info"][name][field]
                    with self.assertRaisesRegex(SafetyError, "missing-token-components"): self.collect(invalid)
        canonical = self.collect(rows); del canonical["totals"]["cache_write_input_tokens"]
        with self.assertRaises(SafetyError): validate_usage(canonical)

    def test_multi_turn_uses_baseline_without_parent_or_prior_turn(self):
        prior = self.codex(self.binding(turn="turn-prior"))
        current = self.codex()[1:]
        current[2]["payload"]["info"]["total_token_usage"] = counts(200, 20, 160, 6)
        result = self.collect(prior + current)
        self.assertEqual(result["totals"], counts())
        self.assertEqual(result["tasks"][0]["evidence"]["baseline_line"], 4)

    def test_cumulative_and_last_delta_must_agree(self):
        rows = self.codex()
        rows[3]["payload"]["info"]["last_token_usage"] = counts(10, 1, 0, 0)
        with self.assertRaisesRegex(SafetyError, "delta-mismatch"): self.collect(rows)

    def test_cumulative_cannot_decrease(self):
        rows = self.codex()
        extra = copy.deepcopy(rows[3]); extra["payload"]["info"]["total_token_usage"] = counts(10, 1, 0, 0)
        rows.insert(4, extra)
        with self.assertRaisesRegex(SafetyError, "nonmonotonic"): self.collect(rows)

    def test_running_and_failed_host_tasks_are_separate_from_artifact_success(self):
        incomplete = self.collect(self.codex(complete=False))
        self.assertEqual(incomplete["status"], "partial")
        self.assertEqual(incomplete["totals"]["total_tokens"], 110)
        self.assertIsNone(execution_completion(incomplete))
        failed = self.collect(self.codex(status="task_failed"))
        self.assertEqual(failed["status"], "recorded")
        self.assertEqual(execution_completion(failed)["status"], "failed")

    def test_task_complete_with_error_preserves_usage_and_overrides_old_grade(self):
        from scripts.aggregate_benchmark import generate_benchmark
        rows = self.codex()
        rows[-1]["payload"]["error"] = {"message": "private-failure-details-" + "x" * 30}
        value = self.collect(rows)
        self.assertEqual(value["status"], "recorded")
        self.assertEqual(value["totals"], counts())
        self.assertEqual(execution_completion(value)["status"], "failed")
        self.assertNotIn("private-failure-details", json.dumps(value))
        benchmark_root = self.root / "benchmark"
        run = benchmark_root / self.manifest()["run_id"]; run.mkdir(parents=True)
        (run / "execution.json").write_text('{"status":"pass"}', encoding="utf-8")
        (run / "grading.json").write_text(json.dumps({"status": "pass", "expectations": [{"text": "旧成功评分", "passed": True, "evidence": "prior.txt:1"}]}), encoding="utf-8")
        save_usage(self.manifest(), run)
        result = generate_benchmark(benchmark_root)["runs"][0]
        self.assertEqual(result["status"], "fail")
        self.assertIsNone(result["result"]["pass_rate"])
        self.assertEqual(result["result"]["tokens"], 110)
        self.assertNotIn("private-failure-details", json.dumps(result))

    def test_missing_usage_not_zero(self):
        rows = self.codex(); del rows[3]
        result = self.collect(rows)
        self.assertEqual(result["status"], "partial")
        self.assertIsNone(result["totals"]["total_tokens"])
        with self.assertRaisesRegex(SafetyError, "preflight-host-usage-not-observed"):
            preflight_usage(self.manifest())

    def test_wrong_task_parent_turn_or_agent_binding_rejected(self):
        for field, value in (("task_id", "wrong"), ("parent_task_id", "wrong"), ("turn_id", "wrong"), ("expected_agent_path", "/root/wrong")):
            with self.subTest(field=field):
                manifest = self.manifest(); manifest["tasks"][0][field] = value
                if field == "task_id": manifest["root_task_id"] = value
                with self.assertRaises(SafetyError): self.collect(manifest=manifest)

    def test_task_tree_requires_observed_spawn_and_each_child_once(self):
        parent = self.binding(); child = self.binding("child.jsonl", "child-1", "task-1", "child-turn", "/root/executor/child")
        rows = self.codex()
        rows[3:3] = [
            {"type": "response_item", "payload": {"type": "function_call", "name": "collaboration.spawn_agent", "call_id": "call-1", "arguments": "ignored"}},
            {"type": "response_item", "payload": {"type": "function_call_output", "call_id": "call-1", "output": json.dumps({"task_name": child["expected_agent_path"]})}},
        ]
        self.write_log(rows); self.write_log(self.codex(child), "child.jsonl")
        manifest = self.manifest(tasks=[parent, child])
        value = collect_usage(manifest)
        self.assertEqual(value["totals"]["total_tokens"], 220)
        with self.assertRaisesRegex(SafetyError, "missing-execution-child"): collect_usage(self.manifest())
        manifest["tasks"].append(copy.deepcopy(child))
        with self.assertRaisesRegex(SafetyError, "duplicate"): collect_usage(manifest)

    def test_unobserved_or_failed_spawn_cannot_claim_tree_complete(self):
        rows = self.codex()
        rows.insert(3, {"type": "response_item", "payload": {"type": "function_call", "name": "spawn_agent", "call_id": "call-1"}})
        with self.assertRaisesRegex(SafetyError, "unverifiable-child-spawn"): self.collect(rows)

    def test_invalid_numbers_and_totals_rejected(self):
        original = self.collect()
        for bad in (-1, True, 1.5, float("nan"), float("inf"), 2**54, "100", None):
            with self.subTest(value=bad):
                value = copy.deepcopy(original); value["tasks"][0]["input_tokens"] = bad
                with self.assertRaises(SafetyError): validate_usage(value)
        for field in ("total_tokens", "cached_input_tokens", "reasoning_output_tokens"):
            value = copy.deepcopy(original); value["tasks"][0][field] = 1000
            with self.assertRaises(SafetyError): validate_usage(value)
        value = copy.deepcopy(original); value["totals"] = counts(200, 20, 160, 6)
        with self.assertRaisesRegex(SafetyError, "task-total-mismatch"): validate_usage(value)

    def test_run_binding_evidence_and_completion_are_required(self):
        original = self.collect()
        with self.assertRaisesRegex(SafetyError, "run-binding"): validate_usage(original, "another/run")
        for change in (lambda v: v["tasks"][0]["evidence"].pop("completion_line"), lambda v: v["tasks"][0].update(completed_at=None), lambda v: v["tasks"][0]["evidence"].update(source_file="../outside"), lambda v: v["tasks"][0]["evidence"].update(raw_body="hidden")):
            value = copy.deepcopy(original); change(value)
            with self.assertRaises(SafetyError): validate_usage(value)

    def test_arbitrary_malformed_types_raise_safety_error(self):
        for value in ([], None, {"status": []}, "secret", 1):
            with self.assertRaises(SafetyError): validate_usage(value)
        manifest = self.manifest(); manifest["files"] = [{}]
        with self.assertRaises(SafetyError): collect_usage(manifest)

    def test_source_bodies_are_not_returned(self):
        rows = self.codex()
        private = "body-never-exported-" + "x" * 50
        rows.insert(3, {"type": "response_item", "payload": {"type": "message", "content": private}})
        value = self.collect(rows)
        self.assertNotIn(private, json.dumps(value))
        self.assertNotIn(str(self.root), json.dumps(value))

    def test_relative_allowlist_rejects_paths_links_and_special_files(self):
        self.write_log(self.codex())
        for path in ("../source.jsonl", "/source.jsonl", "sub/../source.jsonl"):
            manifest = self.manifest(); manifest["files"] = [path]; manifest["tasks"][0]["source_file"] = path
            with self.assertRaises(SafetyError): collect_usage(manifest)
        source = self.root / "source.jsonl"
        original = self.root / "other.jsonl"; source.rename(original); source.symlink_to(original)
        with self.assertRaises(SafetyError): collect_usage(self.manifest())
        source.unlink(); os.link(original, source)
        with self.assertRaises(SafetyError): collect_usage(self.manifest())
        source.unlink()

    @unittest.skipUnless(hasattr(os, "mkfifo"), "当前平台没有 POSIX FIFO；Windows 特殊路径验收单列")
    def test_posix_fifo_source_is_rejected_without_blocking(self):
        source = self.root / "source.jsonl"
        os.mkfifo(source)
        with self.assertRaises(SafetyError): collect_usage(self.manifest())

    def test_root_and_parent_symlink_rejected(self):
        self.write_log(self.codex())
        link = self.root / "linked"; link.symlink_to(self.root, target_is_directory=True)
        manifest = self.manifest(); manifest["source_root"] = str(link)
        with self.assertRaises(SafetyError): collect_usage(manifest)

    def test_file_identity_change_rejected(self):
        self.write_log(self.codex())
        before = (self.root / "source.jsonl").read_bytes()
        rule = "identity-changed|unsafe-or-unavailable-source" if os.name == "nt" else "identity-changed"
        with self.assertRaisesRegex(SafetyError, rule):
            with _source_fd(self.root, "source.jsonl"):
                (self.root / "source.jsonl").rename(self.root / "prior.jsonl")
                self.write_log(self.codex())
        self.assertEqual((self.root / "source.jsonl").read_bytes(), before)
        if (self.root / "prior.jsonl").exists():
            self.assertEqual((self.root / "prior.jsonl").read_bytes(), before)
        else:
            self.assertEqual(os.name, "nt", "only Windows sharing may deny the attack before replacement")

    def test_source_size_and_duplicate_json_keys_rejected(self):
        self.write_log(self.codex())
        with patch("scripts.usage.FILE_LIMIT", 64):
            with self.assertRaisesRegex(SafetyError, "size-limit"): collect_usage(self.manifest())
        (self.root / "source.jsonl").write_text('{"type":"session_meta","payload":{},"payload":{}}\n', encoding="utf-8")
        with self.assertRaisesRegex(SafetyError, "duplicate-source-key"): collect_usage(self.manifest())

    def host_export(self, *, complete=True):
        task = {"task_id": "task-1", "parent_task_id": "coordinator", "turn_id": "turn-1", "model": "provider/model", "started_at": START, "completed_at": END if complete else None, "completion_status": "completed" if complete else "running", "children": [], "completion_event": {"id": "evt-1", "status": "completed", "timestamp": END} if complete else None, **counts()}
        value = {"schema_version": 1, "producer": "host-usage-export", "measurement_scope": "host_turn", "tasks": [task]}
        (self.root / "export.json").write_text(json.dumps(value), encoding="utf-8")
        return self.manifest("host_json", [self.binding("export.json", agent=None)]), value

    def test_host_export_requires_host_metadata_and_bound_task(self):
        manifest, value = self.host_export()
        result = collect_usage(manifest)
        self.assertEqual(result["status"], "recorded")
        self.assertEqual(result["tasks"][0]["evidence"]["completion_event_id"], "evt-1")
        value["tasks"][0]["completion_event"]["timestamp"] = START
        (self.root / "export.json").write_text(json.dumps(value), encoding="utf-8")
        with self.assertRaisesRegex(SafetyError, "completion-evidence-mismatch"): collect_usage(manifest)

    def test_host_export_rejects_secrets_and_unlisted_children(self):
        manifest, value = self.host_export()
        value["tasks"][0]["model"] = "sk-" + "X" * 30
        (self.root / "export.json").write_text(json.dumps(value), encoding="utf-8")
        with self.assertRaises(SafetyError) as failure: collect_usage(manifest)
        self.assertNotIn("X" * 30, str(failure.exception))
        manifest, value = self.host_export(); value["tasks"][0]["children"] = ["unknown-child"]
        (self.root / "export.json").write_text(json.dumps(value), encoding="utf-8")
        with self.assertRaisesRegex(SafetyError, "missing-execution-child"): collect_usage(manifest)

    def sqlite_fixture(self, *, zero=False):
        path = self.root / "session.db"
        connection = sqlite3.connect(path)
        connection.executescript("""
          CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, version TEXT, tokens_input INTEGER,
             tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_created INTEGER);
          CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
          CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
        """)
        buckets = [0] * 5 if zero else [100, 10, 3, 80, 5]
        connection.execute("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", ("task-1", "coordinator", "1.16.2", *buckets, 1791248400000))
        message = {"role": "assistant", "time": {"created": 1791248400000, "completed": 1791248401000}, "finish": "stop", "providerID": "provider", "modelID": "model", "private": "body-must-not-appear"}
        step = {"type": "step-finish", "tokens": {"input": buckets[0], "output": buckets[1], "reasoning": buckets[2], "cache": {"read": buckets[3], "write": buckets[4]}, "total": 777}}
        connection.execute("INSERT INTO message VALUES (?, ?, ?, ?)", ("msg-1", "task-1", 1791248400000, json.dumps(message)))
        connection.execute("INSERT INTO part VALUES (?, ?, ?, ?)", ("step-1", "msg-1", "task-1", json.dumps(step)))
        connection.commit(); connection.close()
        return self.manifest("mobilework_sqlite", [self.binding("session.db", turn=None, agent=None)])

    def test_sqlite_static_memory_snapshot_normalizes_five_buckets(self):
        manifest = self.sqlite_fixture()
        path = self.root / "session.db"; before = path.read_bytes(); names = set(os.listdir(self.root))
        value = collect_usage(manifest)
        self.assertEqual(value["status"], "recorded")
        self.assertEqual(value["measurement_scope"], "recorded_session_steps")
        self.assertEqual(value["totals"], counts(185, 13, 80, 3, 5))
        self.assertEqual(value["tasks"][0]["provider_total"], 777)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(set(os.listdir(self.root)), names)
        self.assertNotIn("body-must-not-appear", json.dumps(value))

    def test_sqlite_same_source_tree_requires_one_content_snapshot(self):
        manifest = self.sqlite_fixture()
        connection = sqlite3.connect(self.root / "session.db")
        connection.execute("INSERT INTO session SELECT 'child-1', 'task-1', version, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created FROM session WHERE id = 'task-1'")
        connection.execute("INSERT INTO message SELECT 'msg-child', 'child-1', time_created, data FROM message WHERE id = 'msg-1'")
        connection.execute("INSERT INTO part SELECT 'step-child', 'msg-child', 'child-1', data FROM part WHERE id = 'step-1'")
        connection.commit(); connection.close()
        manifest["tasks"].append(self.binding("session.db", task_id="child-1", parent="task-1", turn=None, agent=None))
        accepted = collect_usage(manifest)
        self.assertEqual(accepted["totals"]["total_tokens"], 396)
        self.assertEqual(len({task["evidence"]["sha256"] for task in accepted["tasks"]}), 1)
        from scripts import usage
        real = usage._mobilework_sqlite
        def change_between_tasks(root, filename, binding):
            if binding["task_id"] == "child-1":
                # Each individual read remains valid and stable. Only the batch
                # hash check can detect that the task tree mixed two snapshots.
                connection = sqlite3.connect(self.root / "session.db")
                connection.execute("UPDATE message SET data = json_set(data, '$.private', 'changed') WHERE id = 'msg-1'")
                connection.commit(); connection.close()
            return real(root, filename, binding)
        with patch("scripts.usage._mobilework_sqlite", side_effect=change_between_tasks):
            with self.assertRaisesRegex(SafetyError, "sqlite-source-snapshot-mismatch"):
                collect_usage(manifest)

    def test_sqlite_is_not_added_to_general_file_allowlist(self):
        self.sqlite_fixture()
        with self.assertRaises(SafetyError): checked_tree(self.root)

    def test_sqlite_sidecars_and_wal_header_are_blocked(self):
        manifest = self.sqlite_fixture()
        for suffix in ("-wal", "-shm", "-journal"):
            sidecar = self.root / ("session.db" + suffix); sidecar.write_bytes(b"")
            with self.assertRaisesRegex(SafetyError, "sidecar"): collect_usage(manifest)
            sidecar.unlink()
        path = self.root / "session.db"; raw = bytearray(path.read_bytes()); raw[18:20] = b"\x02\x02"; path.write_bytes(raw)
        with self.assertRaisesRegex(SafetyError, "nonstatic"): collect_usage(manifest)

    def test_sqlite_unsupported_schema_and_zero_provenance_rejected(self):
        manifest = self.sqlite_fixture(zero=True)
        with self.assertRaisesRegex(SafetyError, "zero-usage-provenance"): collect_usage(manifest)
        connection = sqlite3.connect(self.root / "session.db"); connection.execute("DROP TABLE part"); connection.close()
        with self.assertRaisesRegex(SafetyError, "unsupported-schema"): collect_usage(manifest)

    def test_sqlite_session_totals_must_equal_recorded_steps(self):
        manifest = self.sqlite_fixture()
        connection = sqlite3.connect(self.root / "session.db"); connection.execute("UPDATE session SET tokens_input = 101"); connection.commit(); connection.close()
        with self.assertRaisesRegex(SafetyError, "step-usage-mismatch"): collect_usage(manifest)

    def test_sqlite_unknown_version_and_unbound_session_rejected(self):
        manifest = self.sqlite_fixture()
        manifest["mobilework_version"] = "1.18.30"
        with self.assertRaisesRegex(SafetyError, "unsupported-mobilework"): collect_usage(manifest)
        manifest["mobilework_version"] = "1.16.2"; manifest["tasks"][0]["parent_task_id"] = "wrong"
        with self.assertRaisesRegex(SafetyError, "binding-or-version"): collect_usage(manifest)

    def test_sqlite_lock_conflict_is_blocked(self):
        manifest = self.sqlite_fixture()
        before = (self.root / "session.db").read_bytes()
        # SQLite supplies the independent exclusive writer and its real VFS
        # byte-range locks. This fixture does not call the backend under test.
        program = """import sqlite3, sys
connection = sqlite3.connect(sys.argv[1], timeout=0)
try:
    connection.execute('BEGIN EXCLUSIVE')
    print('locked', flush=True)
    sys.stdin.read(1)
finally:
    connection.rollback()
    connection.close()
"""
        process = subprocess.Popen([sys.executable, "-B", "-c", program, str(self.root / "session.db")], cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        try:
            self.assertEqual(process.stdout.readline().strip(), "locked")
            rule = "lock-conflict|unsafe-or-unavailable-source" if os.name == "nt" else "lock-conflict"
            with self.assertRaisesRegex(SafetyError, rule): collect_usage(manifest)
        finally:
            process.communicate("x", timeout=5)
        self.assertEqual(process.returncode, 0)
        self.assertEqual((self.root / "session.db").read_bytes(), before)

    def test_real_sqlite_writer_transaction_blocks_snapshot_until_release(self):
        manifest = self.sqlite_fixture()
        before = (self.root / "session.db").read_bytes()
        # BEGIN IMMEDIATE takes SQLite's reserved writer lock without a
        # sidecar. Even though SQLite readers may coexist with this transaction,
        # the offline collector must reject a source with a possible writer.
        program = """import sqlite3, sys
connection = sqlite3.connect(sys.argv[1], timeout=0)
try:
    connection.execute('BEGIN IMMEDIATE')
    print('locked', flush=True)
    sys.stdin.read(1)
finally:
    connection.rollback()
    connection.close()
"""
        process = subprocess.Popen([sys.executable, "-B", "-c", program, str(self.root / "session.db")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        try:
            self.assertEqual(process.stdout.readline().strip(), "locked")
            self.assertFalse((self.root / "session.db-journal").exists())
            rule = "lock-conflict|unsafe-or-unavailable-source" if os.name == "nt" else "lock-conflict"
            with self.assertRaisesRegex(SafetyError, rule):
                collect_usage(manifest)
        finally:
            process.communicate("x", timeout=5)
        self.assertEqual(process.returncode, 0)
        self.assertEqual((self.root / "session.db").read_bytes(), before)
        self.assertEqual(collect_usage(manifest)["status"], "recorded")

    def test_sqlite_file_replacement_during_snapshot_is_blocked(self):
        manifest = self.sqlite_fixture()
        before = (self.root / "session.db").read_bytes()
        from scripts import usage
        real = usage._sqlite_snapshot
        def replace(raw, filename, binding):
            answer = real(raw, filename, binding)
            path = self.root / filename; path.rename(self.root / "original.db"); path.write_bytes(raw)
            return answer
        with patch("scripts.usage._sqlite_snapshot", side_effect=replace):
            rule = "identity-changed|unsafe-or-unavailable-source" if os.name == "nt" else "identity-changed"
            with self.assertRaisesRegex(SafetyError, rule): collect_usage(manifest)
        self.assertEqual((self.root / "session.db").read_bytes(), before)
        if (self.root / "original.db").exists():
            self.assertEqual((self.root / "original.db").read_bytes(), before)
        else:
            self.assertEqual(os.name, "nt", "only Windows sharing may deny the attack before replacement")

    def test_save_preserves_outcome_and_custom_fields_is_idempotent(self):
        self.write_log(self.codex())
        original = {"status": "fail", "detail": "artifact-check-failed"}
        (self.output / "execution.json").write_text(json.dumps(original), encoding="utf-8")
        first = save_usage(self.manifest(), self.output); second = save_usage(self.manifest(), self.output)
        self.assertEqual(first, second)
        execution = json.loads((self.output / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(execution["status"], "fail")
        self.assertEqual(execution["detail"], original["detail"])
        self.assertEqual(execution["completion"]["status"], "completed")
        self.assertEqual(set(path.name for path in self.output.iterdir()), {"usage.json", "execution.json"})

    def test_save_does_not_treat_host_completion_as_artifact_pass(self):
        self.write_log(self.codex())
        save_usage(self.manifest(), self.output)
        self.assertEqual(json.loads((self.output / "execution.json").read_text(encoding="utf-8"))["status"], "not run")

    def test_save_can_advance_partial_but_cannot_replace_recorded(self):
        self.write_log(self.codex(complete=False)); save_usage(self.manifest(), self.output)
        self.write_log(self.codex()); save_usage(self.manifest(), self.output)
        self.write_log(self.codex(tokens=counts(200, 20, 160, 6)))
        with self.assertRaisesRegex(SafetyError, "existing-usage-conflict"): save_usage(self.manifest(), self.output)

    def test_existing_completion_and_concurrent_output_conflicts(self):
        self.write_log(self.codex())
        (self.output / "execution.json").write_text('{"status":"pass","completion":{"status":"failed"}}', encoding="utf-8")
        with self.assertRaisesRegex(SafetyError, "existing-completion-conflict"): save_usage(self.manifest(), self.output)
        self.assertFalse((self.output / "usage.json").exists())
        with self.assertRaisesRegex(SafetyError, "concurrent-output-change"): _write_expected(self.output, "execution.json", {}, None)

    def test_cli_preflight_read_only_and_diagnostics_do_not_echo_data(self):
        self.write_log(self.codex())
        path = self.root / "manifest.json"; path.write_text(json.dumps(self.manifest()), encoding="utf-8")
        cwd = Path(__file__).parents[1]
        before = set(os.listdir(self.output))
        result = subprocess.run([sys.executable, "-m", "scripts.collect_usage", "preflight", "--manifest", str(path)], cwd=cwd, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(json.loads(result.stdout)["status"], "ready")
        self.assertEqual(set(os.listdir(self.output)), before)
        path.write_text('{"sensitive": "' + "private-value-" * 5 + '"}', encoding="utf-8")
        failed = subprocess.run([sys.executable, "-m", "scripts.collect_usage", "collect", "--manifest", str(path), "--output-root", str(self.output)], cwd=cwd, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(failed.returncode, 2)
        self.assertNotIn("private-value", failed.stdout + failed.stderr)
        self.assertNotIn(str(self.root), failed.stdout + failed.stderr)


if __name__ == "__main__":
    unittest.main()
