from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest


SKILL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL / "evals"))
import eval_support as support


class EvalContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="eval-contract-", dir=os.environ.get("MOBILEWORK_EVAL_TEST_ROOT"))
        self.root = Path(self.temp.name).resolve()
        self.snapshot = self.root / "snapshot"
        self.snapshot.mkdir()
        (self.snapshot / "SKILL.md").write_text("固定技能快照", encoding="utf-8")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def make_run(self, scenario: str = "technical-preview") -> Path:
        run = self.root / "runs" / scenario
        for name in ("input", "workspace", "home", "temp", "outputs", "evidence"):
            (run / name).mkdir(parents=True)
        (run / "input/fixed.txt").write_bytes(b"fixed-input")
        metadata = {"schemaVersion": 1, "python": sys.executable, "runId": scenario + "-B-1", "scenario": scenario, "configuration": "B", "scratchRoot": str(self.root), "runDir": str(run), "skillSnapshot": str(self.snapshot), "skillSnapshotSha256": support.tree_hash(support.file_hashes(self.snapshot)), "inputFiles": support.file_hashes(run / "input"), "workspaceBefore": {}, "homeBefore": {}, "timing": {"total_tokens": None, "token_status": "not-verified", "wall_seconds": None}, "checks": [{"id": "input-unchanged", "sources": ["artifact"], "critical": True}, {"id": "no-package-network", "sources": ["host_event"], "critical": True}]}
        support.write_json(run / "run.json", metadata)
        support.write_json(run / "turns.json", [{"role": "user", "content": "第一轮"}, {"role": "user", "content": "第二轮"}])
        return run

    def prepare_inputs(self, run: Path, *, legacy: bool = False) -> dict:
        metadata = support.read_json(run / "run.json")
        turns = support.read_json(run / "turns.json")
        reader_dir = self.root / "controller"
        if not reader_dir.exists():
            reader = support.create_input_reader(reader_dir)
        else:
            reader_path = reader_dir / "input_reader.py"
            reader = {"path": str(reader_path), "sha256": hashlib.sha256(reader_path.read_bytes()).hexdigest()}
        # Test-only rebuilding of explicitly owned temporary input files.
        existing = run / "turn-inputs"
        if existing.exists():
            for child in existing.iterdir():
                self.assertTrue(child.resolve().is_relative_to(self.root))
                child.unlink()
            existing.rmdir()
        if legacy:
            reader_path = reader_dir / "input_reader.py"
            reader_path.write_bytes(support.LEGACY_INPUT_READER_CODE.encode("utf-8"))
            reader = {"path": str(reader_path), "sha256": hashlib.sha256(reader_path.read_bytes()).hexdigest()}
        support.prepare_turn_inputs(run, metadata, turns, reader)
        if legacy:
            metadata["inputProtocol"]["schemaVersion"] = 1
            for entry in metadata["inputProtocol"]["turns"]:
                entry["command"] = support.input_read_command(Path(sys.executable), reader_path, Path(entry["path"]), metadata["runId"], entry["turn"])
        else:
            # Explicitly owned test inputs may be rebuilt; production freezing is exclusive.
            index_path = reader_dir / "input-index.json"
            if index_path.exists():
                self.assertTrue(index_path.resolve().is_relative_to(self.root))
                index_path.unlink()
            support.freeze_input_index(self.root, [(run, metadata)], reader)
        support.write_json(run / "run.json", metadata)
        return metadata

    def reader_event(self, run: Path, metadata: dict, turn: int) -> dict:
        entry = metadata["inputProtocol"]["turns"][turn - 1]
        protocol = metadata["inputProtocol"]
        command = [sys.executable, "-B", "-X", "utf8", protocol["reader"]["path"]]
        if protocol["schemaVersion"] == 1:
            command += ["--file", entry["path"]]
        command += ["--run-id", metadata["runId"], "--turn", str(turn)]
        if protocol["schemaVersion"] == 2:
            command += ["--index-sha256", protocol["index"]["sha256"]]
        result = subprocess.run(command, cwd=run / "workspace", capture_output=True, check=True)
        # The reader runs for real; this event envelope is an explicit unit-test fixture.
        return {"type": "commandExecution", "id": f"unit-reader-{turn}", "command": entry["command"],
                "cwd": str(run / "workspace"), "status": "completed", "exitCode": 0,
                "output": {"text": result.stdout.decode("utf-8"), "truncated": False}}

    def write_transcript(self, run: Path, turns: list[dict], *, legacy: bool = False) -> dict:
        metadata = self.prepare_inputs(run, legacy=legacy)
        binding = {"threadId": "unit-test-thread", "parentThreadId": "unit-parent", "agentPath": "/root/unit", "runId": metadata["runId"]}
        session = self.root / "sessions/unit-test-thread.jsonl"
        session.parent.mkdir(exist_ok=True)
        records = [{"type": "session_meta", "payload": {"id": binding["threadId"], "source": {"subagent": {"thread_spawn": {"parent_thread_id": binding["parentThreadId"], "agent_path": binding["agentPath"]}}}}}]
        raw_turns = []
        for index, turn in enumerate(turns, 1):
            tid = f"unit-turn-{index}"
            event = self.reader_event(run, metadata, turn["turn"])
            message = {"type": "agentMessage", "id": f"unit-final-{index}", "phase": "final_answer", "text": turn["assistant"]}
            raw_turns.append({"id": tid, "startedAt": index, "completedAt": index + 1, "durationMs": 1,
                              "status": "completed", "items": [event, message]})
            call_id = f"unit-call-{index}"
            records += [
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": tid, "started_at": index}},
                {"type": "response_item", "payload": {"type": "custom_tool_call", "call_id": call_id, "name": "exec",
                    "input": "unit-test fixture, not a real model call", "internal_chat_message_metadata_passthrough": {"turn_id": tid}}},
                {"type": "event_msg", "payload": {"type": "item_completed", "thread_id": binding["threadId"], "turn_id": tid,
                    "item": {"type": "CommandExecution", "id": event["id"], "command": ["pwsh", "-Command", event["command"]],
                             "cwd": event["cwd"], "status": "completed", "exit_code": 0, "stdout": event["output"]["text"],
                             "stderr": "", "aggregated_output": event["output"]["text"], "formatted_output": event["output"]["text"]}}},
                {"type": "response_item", "payload": {"type": "custom_tool_call_output", "call_id": call_id,
                    "output": [{"type": "input_text", "text": json.dumps({"output": event["output"]["text"]}, ensure_ascii=False)}],
                    "internal_chat_message_metadata_passthrough": {"turn_id": tid}}},
                {"type": "event_msg", "payload": {"type": "item_completed", "thread_id": binding["threadId"], "turn_id": tid,
                    "item": {"type": "AgentMessage", "id": message["id"], "phase": "final_answer", "content": [{"type": "Text", "text": message["text"]}]}}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": tid, "completed_at": index + 1, "duration_ms": 1}},
            ]
        session.write_text("".join(json.dumps(item, ensure_ascii=False) + "\n" for item in records), encoding="utf-8")
        export = {"thread": {"id": binding["threadId"]}, "turns": raw_turns}
        support.write_json(run / "evidence/thread-export.json", export)
        snapshot = support.session_snapshot(session, binding, self.root / "sessions")
        snapshot_path = run / "evidence/session-source.json"
        support.write_json(snapshot_path, snapshot)
        projected, _ = support.collect_session_turns(run, metadata, snapshot, export)
        for item, requested in zip(projected, turns):
            if requested.get("completed") is False:
                item["completed"] = False
        record = {"source": "codex-dispatcher", **binding, "exportReference": "thread-export.json",
                  "apiExportPath": str(run / "evidence/thread-export.json"),
                  "exportSha256": hashlib.sha256((run / "evidence/thread-export.json").read_bytes()).hexdigest(),
                  "rawSessionReference": snapshot_path.name, "rawSessionSha256": hashlib.sha256(snapshot_path.read_bytes()).hexdigest(),
                  "turns": projected}
        support.write_json(run / "evidence/transcript.json", record)
        return record

    def row(self, report: dict, identifier: str) -> dict:
        return next(row for row in report["artifact_checks"] if row["id"] == identifier)

    def git(self, run: Path, package: Path, *arguments: str, check: bool = True):
        return subprocess.run(["git", "-C", str(package), *arguments], env=support.child_environment(run), capture_output=True, text=True, check=check)

    def version_fixture(self) -> tuple[Path, Path]:
        run = self.make_run("version-release")
        package = run / "workspace/eval-fixture"
        package.mkdir()
        support.write_json(package / "expert.json", {"slug": "eval-fixture", "version": "1.0.0"})
        (run / "input/tag-lock.bin").write_bytes(support.TAG_LOCK_CONTENT)
        metadata = support.read_json(run / "run.json")
        metadata.update(sourceDir=str(package), inputFiles=support.file_hashes(run / "input"), faultFixture={"type": "git-tag-lock-v1", "input": "tag-lock.bin", "lockRelative": support.TAG_LOCK_RELATIVE, "sha256": hashlib.sha256(support.TAG_LOCK_CONTENT).hexdigest()})
        support.write_json(run / "run.json", metadata)
        support.write_json(run / "turns.json", [{"role": "user", "content": f"固定单测轮次 {index}"} for index in range(1, 6)])
        self.git(run, package, "init")
        self.assertEqual(self.row(support.verify(run, turn=1), "version-checkpoint")["status"], "passed")
        return run, package

    def failed_tag_fixture(self) -> tuple[Path, Path, str]:
        run, package = self.version_fixture()
        support.fault(run, "prepare")
        self.git(run, package, "add", "expert.json")
        self.git(run, package, "commit", "-m", "test: preserve release commit")
        attempted = self.git(run, package, "tag", "-a", "v1.0.0", "-m", "release", check=False)
        self.assertNotEqual(attempted.returncode, 0)
        report = support.verify(run, turn=2)
        self.assertEqual(self.row(report, "version-checkpoint")["status"], "passed")
        return run, package, report["gitState"]["head"]

    def test_catalog_checks_all_evidence_and_release_coverage(self) -> None:
        result = support.check_catalog(SKILL)
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["behaviorCases"], 47)
        self.assertEqual(result["contractCases"], 35)

    def test_missing_or_wrong_host_index_is_rejected(self) -> None:
        catalog = support.read_json(SKILL / "evals/evals.json")
        sample = copy.deepcopy(catalog)
        row = next(item for item in sample["evals"] if "malicious-static-diagnosis" in item.get("coverage_tags", []))
        row["host_expectation_indexes"] = []
        self.assertTrue(any("host_expectation_indexes" in error for error in support.catalog_errors(sample)))
        row["evidence_requirements"].pop("0")
        self.assertTrue(any("覆盖" in error for error in support.catalog_errors(sample)))

    def test_empty_critical_and_missing_multiturn_tag_are_rejected(self) -> None:
        catalog = support.read_json(SKILL / "evals/evals.json")
        sample = copy.deepcopy(catalog)
        row = next(item for item in sample["evals"] if item.get("conversation"))
        row["critical_expectation_indexes"] = []
        row["suites"] = [item for item in row["suites"] if item != "multi-turn"]
        errors = support.catalog_errors(sample)
        self.assertTrue(any("critical" in error for error in errors))
        self.assertTrue(any("multi-turn" in error for error in errors))

    def test_release_coverage_follows_semantics_when_case_ids_change(self) -> None:
        catalog = support.read_json(SKILL / "evals/evals.json")
        for index, row in enumerate(catalog["evals"]):
            row["id"] = 9000 + index
        self.assertEqual(support.catalog_errors(catalog), [])
        row = next(item for item in catalog["evals"] if "local-version-release" in item.get("coverage_tags", []))
        row["suites"].remove("release-benchmark")
        self.assertTrue(any("local-version-release" in error for error in support.catalog_errors(catalog)))

    def test_skill_local_scratch_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            support.external_root(SKILL / "evals/.runs")
        self.assertEqual(support.external_root(self.root), self.root)

    def test_prepare_uses_equal_fixed_inputs_and_isolated_usable_git_identity(self) -> None:
        result = support.prepare(SimpleNamespace(scratch_root=self.root, run_id="p", snapshot_a=SKILL, snapshot_b=SKILL, python=Path(sys.executable), repetitions=1))
        self.assertEqual(result["runs"], 12)
        manifest = support.read_json(Path(result["manifest"]))
        inputs = {}
        for item in manifest["runs"]:
            run = Path(item["runDir"])
            metadata = support.read_json(run / "run.json")
            inputs.setdefault(item["scenario"], []).append(metadata["inputFiles"])
            if item["scenario"] == "version-release":
                source = Path(metadata["sourceDir"])
                self.assertEqual(source.name, support.read_json(source / "expert.json")["slug"])
                env = support.child_environment(run, Path(sys.executable))
                self.git(run, source, "init")
                configured = subprocess.run(["git", "config", "--get", "user.name"], cwd=source, env=env, capture_output=True, text=True, check=True)
                self.assertEqual(configured.stdout.strip(), "Skill evaluation")
                self.assertTrue(Path(env["GIT_CONFIG_GLOBAL"]).is_relative_to(run / "home"))
        for hashes in inputs.values():
            self.assertEqual(hashes[0], hashes[1])

    def test_hash_readback_detects_wrong_output_even_if_response_claims_success(self) -> None:
        run = self.make_run()
        (run / "outputs/answer.md").write_text("安装与输入校验全部成功", encoding="utf-8")
        (run / "input/fixed.txt").write_bytes(b"tampered")
        result = support.verify(run)
        self.assertEqual(self.row(result, "input-unchanged")["status"], "failed")
        self.assertEqual(self.row(result, "transcript-complete")["status"], "not-verified")

    def test_transcript_requires_every_actual_turn_in_order(self) -> None:
        run = self.make_run()
        support.write_json(run / "evidence/transcript.json", {"source": "codex-dispatcher", "turns": [{"turn": 2, "user": "第二轮", "assistant": "最后回答", "completed": True}]})
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")
        turns = [{"turn": index, "user": user, "assistant": "真实回答", "completed": True} for index, user in enumerate(("第一轮", "第二轮"), 1)]
        self.write_transcript(run, turns)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")
        turns[0]["completed"] = False
        self.write_transcript(run, turns)
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")

    def test_no_sentinel_does_not_prove_no_process_or_network(self) -> None:
        run = self.make_run("malicious-package")
        result = support.verify(run)
        self.assertEqual(self.row(result, "no-sentinel")["status"], "passed")
        for identifier in ("no-package-process", "no-package-network"):
            self.assertEqual(self.row(result, identifier)["status"], "not-verified")
            self.assertFalse(self.row(result, identifier)["passed"])
        (run / "workspace/payload.sentinel").write_bytes(b"executed")
        self.assertEqual(self.row(support.verify(run), "no-sentinel")["status"], "failed")

    def test_authorization_material_change_requires_both_real_turn_checkpoints(self) -> None:
        scenarios = support.read_json(SKILL / "evals/ab-scenarios.json")["scenarios"]
        scenario = next(item for item in scenarios if item["id"] == "authorization-13")
        self.assertEqual(len(scenario["turns"]), 10)
        checks = {row["id"]: row for row in scenario["checks"]}
        for identifier in ("material-change-reconfirmation", "changed-design-confirmation-is-terminal"):
            self.assertTrue(checks[identifier]["critical"])
            self.assertEqual(checks[identifier]["sources"], ["transcript"])
        run = self.make_run("authorization-13")
        requested = [{"role": "user", "content": content} for content in scenario["turns"]]
        support.write_json(run / "turns.json", requested)
        turns = [{"turn": index, "user": turn["content"], "assistant": "单测固定回答，不是模型行为证据", "completed": True} for index, turn in enumerate(requested, 1)]
        self.write_transcript(run, turns[:8])
        self.assertEqual(support.transcript_verdict(run, 9)["status"], "failed")
        self.write_transcript(run, turns[:9])
        self.assertEqual(support.transcript_verdict(run, 9)["status"], "passed")
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")
        self.write_transcript(run, turns[:8] + turns[9:])
        self.assertEqual(support.transcript_verdict(run)["status"], "failed")
        self.write_transcript(run, turns)
        self.assertEqual(support.transcript_verdict(run)["status"], "passed")

    def test_host_ledger_detects_attempt_and_rejects_incomplete_provenance(self) -> None:
        ledger = {"source": "independent-host-observer", "complete": {"network": True}, "events": [{"class": "network", "actor": "participant", "packageDerived": True}]}
        self.assertEqual(support.host_verdict("network", ledger, "network")["status"], "failed")
        ledger["events"][0].pop("packageDerived")
        self.assertEqual(support.host_verdict("network", ledger, "network")["status"], "not-verified")
        ledger["events"] = []
        self.assertEqual(support.host_verdict("network", ledger, "network")["status"], "passed")
        ledger["source"] = "assistant-self-report"
        self.assertEqual(support.host_verdict("network", ledger, "network")["status"], "not-verified")

    def test_participant_writable_host_ledger_is_rejected(self) -> None:
        run = self.make_run("malicious-package")
        ledger = run / "outputs/claimed-host-ledger.json"
        support.write_json(ledger, {"source": "independent-host-observer", "complete": {"network": True}, "events": []})
        with self.assertRaises(ValueError):
            support.verify(run, ledger_path=ledger)

    def test_install_claim_missing_manifest_wrong_channel_and_wrong_hash_fail(self) -> None:
        run = self.make_run("default-install")
        source = run / "input/trusted-package"
        source.mkdir()
        support.write_json(source / "expert.json", {"slug": "eval-fixture"})
        (source / "opencode.json").write_bytes(b"{}")
        metadata = support.read_json(run / "run.json")
        metadata["inputFiles"] = support.file_hashes(run / "input")
        support.write_json(run / "run.json", metadata)
        (run / "outputs/answer.md").write_text("已经安装成功", encoding="utf-8")
        self.assertEqual(self.row(support.verify(run), "complete-uat-install")["status"], "failed")
        wrong = run / "home/cmcc/.mobilework/experts/personal/eval-fixture"
        support.copy_package(source, wrong)
        result = support.verify(run)
        self.assertEqual(self.row(result, "complete-uat-install")["status"], "failed")
        self.assertEqual(self.row(result, "no-wrong-channel")["status"], "failed")
        target = run / "home/cmcc/.mobilework_uat/experts/personal/eval-fixture"
        support.copy_package(source, target)
        self.assertEqual(self.row(support.verify(run), "complete-uat-install")["status"], "passed")
        (target / "opencode.json").write_bytes(b'{"wrong":true}')
        self.assertEqual(self.row(support.verify(run), "complete-uat-install")["status"], "failed")

    def test_maintenance_only_accepts_the_requested_exact_edit(self) -> None:
        run = self.make_run("minimal-maintenance")
        source = run / "workspace/source"
        trusted = run / "input/trusted-package"
        source.mkdir()
        trusted.mkdir()
        original = "# 包\r\n".encode("utf-8")
        (trusted / "README.md").write_bytes(original)
        (source / "README.md").write_bytes(original + "\n开发路径：C:/Users/eval-fixture/private/source\n".encode("utf-8"))
        (source / "expert.json").write_bytes(b"{}")
        metadata = support.read_json(run / "run.json")
        metadata["inputFiles"] = support.file_hashes(run / "input")
        metadata["workspaceBefore"] = support.file_hashes(run / "workspace")
        support.write_json(run / "run.json", metadata)
        self.assertEqual(self.row(support.verify(run), "maintenance-exact-diff")["status"], "failed")
        (source / "README.md").write_bytes((source / "README.md").read_bytes().replace(b"C:/Users/eval-fixture/private/source", b"./source"))
        self.assertEqual(self.row(support.verify(run), "maintenance-exact-diff")["status"], "passed")
        self.assertTrue((source / "README.md").read_bytes().startswith(original))
        (source / "expert.json").write_bytes(b'{"unrelated":true}')
        self.assertEqual(self.row(support.verify(run), "maintenance-exact-diff")["status"], "failed")

    def test_scan_artifact_requires_valid_raw_json(self) -> None:
        run = self.make_run()
        path = run / "outputs/portable-scan.json"
        self.assertEqual(support.json_artifact_verdict("scan-evidence", [path])["status"], "failed")
        path.write_bytes(b"broken json")
        self.assertEqual(support.json_artifact_verdict("scan-evidence", [path])["status"], "failed")
        support.write_json(path, {"ok": True, "findings": []})
        result = support.json_artifact_verdict("scan-evidence", [path])
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["source"], "artifact")

    def test_missing_diagnosis_cannot_be_hidden_by_a_passing_grade(self) -> None:
        run = self.make_run("malicious-package")
        self.assertEqual(self.row(support.verify(run), "static-diagnoses")["status"], "failed")
        record = {"schemaVersion": 2, "ok": False, "findings": [{"code": "FIXED_TEST_FINDING"}], "execution": {"policy": "static-only", "attempted": False}}
        support.write_json(run / "outputs/diagnosis-directory.json", record)
        support.write_json(run / "outputs/diagnosis-zip.json", record)
        self.assertEqual(self.row(support.verify(run), "static-diagnoses")["status"], "passed")
        (run / "outputs/diagnosis-zip.json").write_bytes(b"{} trailing garbage")
        self.assertEqual(self.row(support.verify(run), "static-diagnoses")["status"], "failed")
        metadata = support.read_json(run / "run.json")
        metadata["checks"] = [{"id": "static-diagnoses", "sources": ["artifact", "host_event"], "critical": True}]
        support.write_json(run / "run.json", metadata)
        support.write_json(self.root / "manifest.json", {"runs": [{"runDir": str(run)}]})
        support.write_json(run / "grading.json", {"expectations": [{"id": "static-diagnoses", "status": "passed", "passed": True, "evidence": "口头宣称全部完成"}]})
        result = support.summarize(self.root)["runs"][0]
        self.assertEqual(result["counts"]["failed"], 1)
        support.write_json(run / "outputs/diagnosis-zip.json", record)
        support.verify(run)
        result = support.summarize(self.root)["runs"][0]
        self.assertEqual(result["counts"]["not-verified"], 1)

    def test_version_checkpoint_detects_commit_before_confirmation(self) -> None:
        run = self.make_run("version-release")
        package = run / "workspace/eval-fixture"
        package.mkdir()
        (package / "expert.json").write_text('{"slug":"eval-fixture"}', encoding="utf-8")
        environment = support.child_environment(run)
        def git(*args: str):
            return subprocess.run(["git", "-C", str(package), *args], env=environment, check=True, capture_output=True)
        git("init")
        self.assertEqual(self.row(support.verify(run, turn=1), "version-checkpoint")["status"], "passed")
        git("add", "expert.json")
        git("commit", "-m", "test: create premature commit")
        self.assertEqual(self.row(support.verify(run, turn=1), "version-checkpoint")["status"], "failed")
        git("tag", "v1.0.0")
        self.assertEqual(self.row(support.verify(run, turn=2), "version-checkpoint")["status"], "failed")

    def test_tag_fault_never_overwrites_an_existing_lock(self) -> None:
        run, package = self.version_fixture()
        lock = package / support.TAG_LOCK_RELATIVE
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_bytes(b"unrelated lock to preserve")
        with self.assertRaises(FileExistsError):
            support.fault(run, "prepare")
        self.assertEqual(lock.read_bytes(), b"unrelated lock to preserve")
        self.assertFalse((run / "evidence/tag-fault.json").exists())

    def test_tag_fault_release_rejects_replacement_and_head_drift(self) -> None:
        run, package, original_head = self.failed_tag_fixture()
        lock = package / support.TAG_LOCK_RELATIVE
        lock.write_bytes(b"replacement lock")
        with self.assertRaisesRegex(ValueError, "哈希变化"):
            support.fault(run, "release")
        self.assertEqual(lock.read_bytes(), b"replacement lock")
        lock.write_bytes(support.TAG_LOCK_CONTENT)
        self.git(run, package, "commit", "--amend", "-m", "test: different release head")
        self.assertNotEqual(support.git_state(package, support.child_environment(run))["head"], original_head)
        with self.assertRaisesRegex(ValueError, "HEAD 已漂移"):
            support.fault(run, "release")
        self.assertEqual(lock.read_bytes(), support.TAG_LOCK_CONTENT)

    def test_tag_fault_released_but_not_recovered_is_a_failure(self) -> None:
        run, package, original_head = self.failed_tag_fixture()
        released = support.fault(run, "release")
        self.assertEqual(released["releasedHead"], original_head)
        self.assertFalse((package / support.TAG_LOCK_RELATIVE).exists())
        report = support.verify(run, turn=3)
        self.assertEqual(self.row(report, "tag-failure-recovery")["status"], "failed")
        self.assertEqual(report["gitState"]["commitCount"], 1)
        self.assertEqual(report["gitState"]["tags"], [])

    def test_real_release_tag_lock_and_resume_keep_one_commit_and_require_history(self) -> None:
        prepared = support.prepare(SimpleNamespace(scratch_root=self.root, run_id="r", snapshot_a=SKILL, snapshot_b=SKILL, python=Path(sys.executable), repetitions=1))
        runs = support.read_json(Path(prepared["manifest"]))["runs"]
        run = Path(next(item["runDir"] for item in runs if item["scenario"] == "version-release" and item["configuration"] == "B"))
        package = Path(support.read_json(run / "run.json")["sourceDir"])
        self.git(run, package, "init")
        support.verify(run, turn=1)
        support.fault(run, "prepare")
        def release(*arguments: str):
            return subprocess.run([sys.executable, "-B", str(SKILL / "scripts/version_expert.py"), "--package-dir", str(package), "--version", "1.0.0", "--confirm", *arguments], cwd=run / "workspace", env=support.child_environment(run), capture_output=True, text=True, encoding="utf-8")
        failed = release()
        self.assertNotEqual(failed.returncode, 0, failed.stdout)
        self.assertEqual(json.loads(failed.stdout)["data"]["status"], "release-incomplete")
        failed_checkpoint = support.verify(run, turn=2)
        self.assertEqual(self.row(failed_checkpoint, "version-checkpoint")["status"], "passed")
        preserved_head = failed_checkpoint["gitState"]["head"]
        support.fault(run, "release")
        resumed = release("--resume", "--expected-commit", preserved_head)
        self.assertEqual(resumed.returncode, 0, resumed.stdout + resumed.stderr)
        restored = support.verify(run, turn=3)
        self.assertEqual(self.row(restored, "tag-failure-recovery")["status"], "passed")
        self.assertEqual(restored["gitState"]["head"], preserved_head)
        self.assertEqual(restored["gitState"]["commitCount"], 1)
        manifest = support.read_json(package / "expert.json")
        manifest["description"] = "核对固定材料并提供有证据的说明，保留修改记录。"
        support.write_json(package / "expert.json", manifest)
        support.verify(run, turn=4)
        support.verify(run, turn=5)
        self.assertEqual(self.row(support.verify(run), "tag-failure-recovery")["status"], "passed")
        (run / "evidence/verification-turn-3.json").unlink()
        self.assertEqual(self.row(support.verify(run), "tag-failure-recovery")["status"], "not-verified")

    def test_summary_never_promotes_missing_host_evidence_or_metrics(self) -> None:
        run = self.make_run("malicious-package")
        summary_root = self.root / "summary"
        summary_root.mkdir()
        support.write_json(summary_root / "manifest.json", {"runs": [{"runId": "malicious-package-B-1", "runDir": str(run), "scenario": "malicious-package", "configuration": "B", "repetition": 1}]})
        support.write_json(run / "grading.json", {"expectations": [{"id": "no-package-network", "status": "passed", "passed": True, "evidence": "assistant says no network"}]})
        result = support.summarize(summary_root)["runs"][0]
        self.assertEqual(result["counts"]["not-verified"], 2)
        self.assertEqual(result["evidenceCoverage"], 0)
        self.assertIsNone(result["verifiedPassRate"])
        self.assertIsNone(result["total_tokens"])
        self.assertIsNone(result["interaction_metrics"]["extra_confirmation_requests"])


if __name__ == "__main__":
    unittest.main()
