import json
from pathlib import Path
import tempfile
import unittest

from scripts.aggregate_benchmark import generate_benchmark
from scripts.reporting import find_runs
from scripts.safety import SafetyError


def usage_record(run_id, *, task_id=None, terminal="completed", total=15):
    task_id = task_id or "task-" + run_id.replace("/", "-")
    evidence = {"source_file": "synthetic.jsonl", "sha256": "a" * 64, "session_id": task_id,
                "start_line": 1, "end_line": 4, "completion_line": 4, "usage_line": 3, "usage_event_count": 1}
    tokens = {"input_tokens": total, "output_tokens": 0, "cached_input_tokens": 0,
              "cache_write_input_tokens": 0, "reasoning_output_tokens": 0, "total_tokens": total}
    task = {"task_id": task_id, "parent_task_id": None, "turn_id": "turn-1", "model": "model-test",
            "started_at": "2026-10-05T00:00:00Z", "completed_at": "2026-10-05T00:00:01Z",
            "completion_status": terminal, "evidence": evidence, **tokens}
    return {"schema_version": 1, "status": "recorded", "run_id": run_id,
            "source_kind": "codex_rollout", "scope": "execution_tree", "measurement_scope": "host_turn",
            "root_task_id": task_id, "tasks": [task], "totals": tokens, "reason": None}


def completion_record(usage):
    task = usage["tasks"][0]
    return {"source_kind": usage["source_kind"], "task_id": task["task_id"], "turn_id": task["turn_id"],
            "status": task["completion_status"], "started_at": task["started_at"],
            "completed_at": task["completed_at"], "evidence": task["evidence"]}


class BenchmarkTests(unittest.TestCase):
    def write_pair(self, root, execution, grading, timing=None):
        for config in ("with_skill", "old_skill"):
            run = root / "case-status" / config / "run-1"
            run.mkdir(parents=True)
            if execution is not None:
                (run / "execution.json").write_text(json.dumps({"status": execution}), encoding="utf-8")
            if grading is not None:
                (run / "grading.json").write_text(json.dumps(grading), encoding="utf-8")
            if timing is not None:
                (run / "timing.json").write_text(json.dumps(timing), encoding="utf-8")

    def add_verified_pair(self, root, *, terminal="completed", total=15):
        planned = []
        for config in ("with_skill", "old_skill"):
            run_id = f"case-status/{config}/run-1"
            run = root / run_id
            run.mkdir(parents=True, exist_ok=True)
            usage = usage_record(run_id, terminal=terminal, total=total)
            (run / "usage.json").write_text(json.dumps(usage), encoding="utf-8")
            (run / "execution.json").write_text(json.dumps({"status": "pass", "completion": completion_record(usage)}), encoding="utf-8")
            planned.append({"run_id": run_id, "eval_id": "case-status", "eval_name": "case-status",
                            "configuration": config, "run_number": 1})
        (root / "benchmark-plan.json").write_text(json.dumps({"schema_version": 1, "runs": planned}), encoding="utf-8")
        return planned

    def test_incomplete_grading_cannot_be_hidden_by_execution(self):
        expectation = {"text": "有记录", "passed": True, "evidence": "result.txt:1"}
        cases = [
            ("pass", "blocked", "blocked"), ("pass", "timeout", "timeout"),
            ("pass", "not run", "not run"), ("blocked", "pass", "blocked"),
            ("timeout", "pass", "timeout"), ("not run", "pass", "not run"),
            ("timeout", "blocked", "timeout"),
        ]
        for execution, grading, expected in cases:
            with self.subTest(execution=execution, grading=grading), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, execution, {"status": grading, "expectations": [expectation]})
                data = generate_benchmark(root)
                self.assertFalse(data["metadata"]["complete"])
                for run in data["runs"]:
                    self.assertEqual(run["status"], expected)
                    self.assertEqual(run["expectations"], [expectation])
                    for metric in ("pass_rate", "passed", "failed"):
                        self.assertIsNone(run["result"][metric])
                    self.assertEqual(data["run_summary"][run["configuration"]]["coverage"], 0)
                self.assertTrue(all(run["status"] == expected for run in find_runs(root)))

    def test_failed_execution_has_no_effective_score_or_paired_delta(self):
        full_score = [{"text": "旧评分", "passed": True, "evidence": "result.txt:1"}]
        for grading in (None, {"status": "pass", "expectations": full_score}, {"status": "blocked", "expectations": full_score}):
            with self.subTest(grading=grading), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, "fail", grading, {"total_duration_seconds": 1.25, "total_tokens": 12})
                data = generate_benchmark(root)
                self.assertFalse(data["metadata"]["complete"])
                for run in data["runs"]:
                    self.assertEqual(run["status"], "fail")
                    self.assertIsNone(run["result"]["pass_rate"])
                    self.assertIsNone(run["result"]["passed"])
                    self.assertIsNone(run["result"]["failed"])
                    self.assertEqual(run["result"]["time_seconds"], 1.25)
                    self.assertEqual(run["result"]["tokens"], 12)
                self.assertTrue(all(value is None for value in data["run_summary"]["delta"].values()))
                self.assertTrue(all(run["status"] == "fail" for run in find_runs(root)))

    def test_legacy_grading_remains_readable_but_is_not_strictly_complete(self):
        partial = {"status": "fail", "expectations": [
            {"text": "第一项", "passed": True, "evidence": "result.txt:1"},
            {"text": "第二项", "passed": False, "evidence": "result.txt:2"},
        ]}
        for grading, expected_status, expected_rate, complete in [(None, "not run", None, False), ({"status": "pass", "expectations": []}, "not run", None, False), (partial, "fail", 0.5, False)]:
            with self.subTest(grading=grading), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, "pass", grading)
                data = generate_benchmark(root)
                self.assertEqual(data["metadata"]["complete"], complete)
                self.assertIn("benchmark-plan-missing", data["metadata"]["incomplete_reasons"])
                for run in data["runs"]:
                    self.assertEqual(run["status"], expected_status)
                    self.assertEqual(run["result"]["pass_rate"], expected_rate)
                    self.assertIsNone(run["result"]["time_seconds"])
                    self.assertIsNone(run["result"]["tokens"])
                self.assertTrue(all(run["status"] == expected_status for run in find_runs(root)))

    def test_both_status_sources_are_validated(self):
        expectations = [{"text": "有结果", "passed": True, "evidence": "result.txt:1"}]
        for invalid in ("unknown", [], 1):
            for execution, grading in (("pass", invalid), (invalid, "pass")):
                with self.subTest(execution=execution, grading=grading), tempfile.TemporaryDirectory() as temporary:
                    root = Path(temporary).resolve()
                    self.write_pair(root, execution, {"status": grading, "expectations": expectations})
                    with self.assertRaises(SafetyError):
                        generate_benchmark(root)
                    with self.assertRaises(SafetyError):
                        find_runs(root)

    def test_missing_measurements_and_failed_execution(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for config, repeat in (("with_skill", ""), ("old_skill", "run-1")):
                run = root / "case-create" / config / repeat
                run.mkdir(parents=True)
                (run / "grading.json").write_text(json.dumps({"expectations": [{"text": "完成输出", "passed": True, "evidence": "output.txt:1"}], "execution_metrics": {"output_chars": 999}}), encoding="utf-8")
            (root / "case-create/old_skill/run-1/execution.json").write_text('{"status":"timeout"}', encoding="utf-8")
            data = generate_benchmark(root, "sample")
            self.assertEqual(len(data["runs"]), 2)
            new, old = data["runs"]
            self.assertEqual(new["result"]["pass_rate"], 1)
            self.assertIsNone(new["result"]["time_seconds"])
            self.assertIsNone(new["result"]["tokens"])
            self.assertEqual(old["status"], "timeout")
            self.assertIsNone(old["result"]["pass_rate"])
            self.assertFalse(data["metadata"]["complete"])
            self.assertEqual(data["run_summary"]["old_skill"]["coverage"], 0)

    def test_real_timing_and_derived_grading(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            run = root / "eval-1/with_skill/run-1"
            run.mkdir(parents=True)
            (run / "grading.json").write_text(json.dumps({"summary": {"pass_rate": 1}, "expectations": [{"text": "有结果", "passed": False, "evidence": "未产生输出"}]}), encoding="utf-8")
            (run / "timing.json").write_text('{"duration_ms":1250,"total_tokens":24}', encoding="utf-8")
            value = generate_benchmark(root)["runs"][0]
            self.assertEqual(value["status"], "fail")
            self.assertEqual(value["result"]["time_seconds"], 1.25)
            self.assertEqual(value["result"]["tokens"], 24)
            self.assertEqual(value["result"]["pass_rate"], 0)

    def test_missing_grading_is_visible(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            run = root / "eval-2/with_skill/outputs"
            run.mkdir(parents=True)
            (run / "result.txt").write_text("ungraded", encoding="utf-8")
            data = generate_benchmark(root)
            self.assertEqual(data["runs"][0]["status"], "not run")
            self.assertFalse(data["metadata"]["complete"])

    def test_linked_evidence_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            run = root / "eval-1/with_skill"
            run.mkdir(parents=True)
            (root / "outside.txt").write_text("outside", encoding="utf-8")
            (run / "grading.json").symlink_to(root / "outside.txt")
            with self.assertRaises(SafetyError):
                generate_benchmark(root)

    def test_unmatched_cases_have_no_delta(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for case, config in (("case-a", "with_skill"), ("case-b", "old_skill")):
                run = root / case / config
                run.mkdir(parents=True)
                (run / "grading.json").write_text(json.dumps({"expectations": [{"text": "结果", "passed": config == "with_skill", "evidence": "result.txt:1"}]}), encoding="utf-8")
            data = generate_benchmark(root)
            self.assertFalse(data["metadata"]["complete"])
            self.assertEqual(data["metadata"]["unpaired_runs"], 2)
            self.assertIsNone(data["run_summary"]["delta"]["pass_rate"])

    def test_side_notes_do_not_create_a_duplicate_run(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            run = root / "eval-1/with_skill/run-1"
            run.mkdir(parents=True)
            (run.parent / "notes.txt").write_text("说明", encoding="utf-8")
            (run / "grading.json").write_text(json.dumps({"expectations": [{"text": "结果", "passed": True, "evidence": "result.txt:1"}]}), encoding="utf-8")
            (run / "timing.json").write_text(json.dumps({"total_tokens": 10**1000}), encoding="utf-8")
            data = generate_benchmark(root)
            self.assertEqual(len(data["runs"]), 1)
            self.assertIsNone(data["runs"][0]["result"]["tokens"])

    def test_expected_but_absent_configuration_is_visible(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            case = root / "eval-1"
            case.mkdir()
            (case / "eval_metadata.json").write_text('{"configurations":["with_skill","old_skill"]}', encoding="utf-8")
            data = generate_benchmark(root)
            self.assertEqual(len(data["runs"]), 2)
            self.assertTrue(all(run["status"] == "not run" for run in data["runs"]))

    def test_complete_accepts_assertion_failures_with_real_tokens_and_host_events(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            self.write_pair(root, "pass", {"status": "fail", "expectations": [{"text": "断言", "passed": False, "evidence": "result.txt:1"}]})
            self.add_verified_pair(root)
            data = generate_benchmark(root)
            self.assertEqual(data["schema_version"], 2)
            self.assertTrue(data["metadata"]["complete"])
            self.assertEqual(data["metadata"]["completion"], {key: {"completed": 2, "expected": 2} for key in ("execution", "grading", "tokens")})
            self.assertTrue(all(run["status"] == "fail" and run["result"]["pass_rate"] == 0 for run in data["runs"]))
            self.assertEqual(data["run_summary"]["with_skill"]["tokens"]["sum"], 15)
            self.assertEqual(data["run_summary"]["with_skill"]["tokens"]["mean"], 15)

    def test_missing_tokens_and_completion_have_independent_coverage(self):
        for missing, metric in (("usage.json", "tokens"), ("completion", "execution")):
            with self.subTest(missing=missing), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, "pass", {"expectations": [{"text": "断言", "passed": True, "evidence": "result.txt:1"}]})
                self.add_verified_pair(root)
                run = root / "case-status/with_skill/run-1"
                if missing == "usage.json":
                    (run / missing).unlink()
                else:
                    (run / "execution.json").write_text('{"status":"pass"}', encoding="utf-8")
                data = generate_benchmark(root)
                self.assertFalse(data["metadata"]["complete"])
                for key, count in data["metadata"]["completion"].items():
                    self.assertEqual(count, {"completed": 1 if key == metric else 2, "expected": 2})

    def test_plan_materializes_absent_runs_and_rejects_unplanned_records(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan = [{"run_id": f"eval-1/{config}/run-1", "eval_id": "eval-1", "eval_name": "缺失用例", "configuration": config, "run_number": 1} for config in ("with_skill", "without_skill")]
            (root / "benchmark-plan.json").write_text(json.dumps({"schema_version": 1, "runs": plan}), encoding="utf-8")
            data = generate_benchmark(root)
            self.assertEqual(len(data["runs"]), 2)
            self.assertTrue(all(run["status"] == "not run" for run in data["runs"]))
            self.assertTrue(all(count == {"completed": 0, "expected": 2} for count in data["metadata"]["completion"].values()))
            unplanned = root / "eval-1/with_skill/run-2"
            unplanned.mkdir(parents=True)
            (unplanned / "execution.json").write_text('{"status":"pass"}', encoding="utf-8")
            with self.assertRaisesRegex(SafetyError, "unplanned-run"):
                generate_benchmark(root)

    def test_plan_rejects_duplicate_slots_and_wrong_directory_bindings(self):
        for change in ("duplicate", "alias", "configuration", "run_number", "traversal", "metadata"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                plan = self.add_verified_pair(root)
                if change == "duplicate":
                    plan.append(dict(plan[0]))
                elif change == "alias":
                    plan.append({**plan[0], "run_id": "case-status/with_skill"})
                elif change == "configuration":
                    plan[0]["configuration"] = "without_skill"
                elif change == "run_number":
                    plan[0]["run_number"] = 2
                elif change == "traversal":
                    plan[0]["run_id"] = "../case-status/with_skill/run-1"
                elif change == "metadata":
                    (root / "case-status/eval_metadata.json").write_text('{"eval_id":"other"}', encoding="utf-8")
                (root / "benchmark-plan.json").write_text(json.dumps({"schema_version": 1, "runs": plan}), encoding="utf-8")
                with self.assertRaises(SafetyError):
                    generate_benchmark(root)

    def test_usage_conflicts_and_wrong_run_or_completion_binding_are_rejected(self):
        for change in ("total", "run_id", "task_id", "turn_id", "time", "source", "evidence"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.add_verified_pair(root)
                run = root / "case-status/with_skill/run-1"
                if change == "total":
                    (run / "timing.json").write_text('{"total_tokens":999}', encoding="utf-8")
                elif change == "run_id":
                    record = json.loads((run / "usage.json").read_text(encoding="utf-8"))
                    record["run_id"] = "other/with_skill/run-1"
                    (run / "usage.json").write_text(json.dumps(record), encoding="utf-8")
                else:
                    record = json.loads((run / "execution.json").read_text(encoding="utf-8"))
                    completion = record["completion"]
                    if change in ("task_id", "turn_id"):
                        completion[change] = "wrong"
                    elif change == "time":
                        completion["started_at"] = "2026-10-04T00:00:00Z"
                    elif change == "source":
                        completion["source_kind"] = "host_json"
                    else:
                        completion["evidence"]["sha256"] = "b" * 64
                    (run / "execution.json").write_text(json.dumps(record), encoding="utf-8")
                with self.assertRaises(SafetyError):
                    generate_benchmark(root)

    def test_same_host_task_cannot_be_counted_in_two_runs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan = self.add_verified_pair(root)
            for item in plan:
                run = root / item["run_id"]
                record = usage_record(item["run_id"], task_id="shared-task")
                (run / "usage.json").write_text(json.dumps(record), encoding="utf-8")
                (run / "execution.json").write_text(json.dumps({"status": "pass", "completion": completion_record(record)}), encoding="utf-8")
            with self.assertRaisesRegex(SafetyError, "duplicate-task-across-runs"):
                generate_benchmark(root)

    def test_host_failure_keeps_real_consumption_but_cannot_receive_a_score(self):
        for terminal, status in (("failed", "fail"), ("timeout", "timeout"), ("cancelled", "blocked")):
            with self.subTest(terminal=terminal), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, "pass", {"expectations": [{"text": "旧评分", "passed": True, "evidence": "result.txt:1"}]})
                self.add_verified_pair(root, terminal=terminal)
                data = generate_benchmark(root)
                self.assertEqual(data["metadata"]["completion"]["execution"]["completed"], 2)
                self.assertEqual(data["metadata"]["completion"]["tokens"]["completed"], 2)
                self.assertEqual(data["metadata"]["completion"]["grading"]["completed"], 0)
                self.assertFalse(data["metadata"]["complete"])
                self.assertTrue(all(run["status"] == status and run["result"]["pass_rate"] is None and run["result"]["tokens"] == 15 for run in data["runs"]))

    def test_legacy_tokens_are_visible_but_excluded_from_measured_totals(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            self.write_pair(root, "pass", {"expectations": [{"text": "断言", "passed": True, "evidence": "result.txt:1"}]}, {"total_tokens": 15})
            data = generate_benchmark(root)
            self.assertTrue(all(run["result"]["tokens"] == 15 and run["tokens_status"] == "legacy_unverified" for run in data["runs"]))
            self.assertEqual(data["metadata"]["completion"]["tokens"]["completed"], 0)
            self.assertIsNone(data["run_summary"]["with_skill"]["tokens"]["sum"])
            self.assertEqual(data["run_summary"]["with_skill"]["tokens"]["legacy_unverified"], 1)

    def test_zero_recorded_tokens_are_measured_not_missing(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            self.add_verified_pair(root, total=0)
            data = generate_benchmark(root)
            self.assertEqual(data["metadata"]["completion"]["tokens"]["completed"], 2)
            self.assertEqual(data["run_summary"]["with_skill"]["tokens"]["sum"], 0)
            self.assertEqual(data["run_summary"]["with_skill"]["tokens"]["missing"], 0)

    def test_token_delta_excludes_different_execution_models_or_measurement_scopes(self):
        for change in ("model", "scope"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                self.write_pair(root, "pass", {"expectations": [{"text": "断言", "passed": True, "evidence": "result.txt:1"}]})
                self.add_verified_pair(root)
                run = root / "case-status/old_skill/run-1"
                usage = json.loads((run / "usage.json").read_text(encoding="utf-8"))
                if change == "model":
                    usage["tasks"][0]["model"] = "different-model"
                else:
                    usage["source_kind"] = "mobilework_sqlite"
                    usage["measurement_scope"] = "recorded_session_steps"
                    usage["tasks"][0]["evidence"]["step_count"] = 1
                    usage["tasks"][0]["evidence"]["completion_event_id"] = "assistant-message-1"
                    usage["tasks"][0]["turn_id"] = None
                (run / "usage.json").write_text(json.dumps(usage), encoding="utf-8")
                (run / "execution.json").write_text(json.dumps({"status": "pass", "completion": completion_record(usage)}), encoding="utf-8")
                data = generate_benchmark(root)
                self.assertTrue(data["metadata"]["complete"])
                self.assertIsNone(data["run_summary"]["delta"]["tokens"])
                self.assertEqual(data["metadata"]["token_comparison"], {"comparable_pairs": 0, "excluded_pairs": 1})


if __name__ == "__main__":
    unittest.main()
