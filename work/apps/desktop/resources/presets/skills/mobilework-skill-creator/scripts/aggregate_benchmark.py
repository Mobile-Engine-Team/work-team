"""Summarize observed skill evaluations without imputing missing measurements."""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global EVIDENCE_FIELDS, MAX_TOKENS, SafetyError, atomic_write, read_text, safe_root, scan_text, validate_usage, walk_files
    from .safety import SafetyError, atomic_write, read_text, safe_root, scan_text, walk_files
    from .usage import EVIDENCE_FIELDS, MAX_TOKENS, validate_usage


if __name__ != "__main__":
    _load_runtime()


import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
import math
from pathlib import Path, PurePosixPath
import re
import statistics


CONFIGURATIONS = ("with_skill", "without_skill", "old_skill")
STATUSES = ("pass", "fail", "blocked", "timeout", "not run")
TERMINAL_COMPLETIONS = ("completed", "failed", "timeout", "cancelled")
SOURCE_KINDS = ("codex_rollout", "mobilework_sqlite", "host_json")
RUN_RECORDS = {"grading.json", "execution.json", "timing.json", "usage.json"}


def resolve_run_status(execution_status, grading_status, total, passed):
    """Keep execution failures and incomplete grading visible in every report."""
    for recorded in (execution_status, grading_status):
        if recorded is not None and (not isinstance(recorded, str) or recorded not in STATUSES):
            raise SafetyError("run-record: invalid-status")
    if execution_status is not None and execution_status != "pass":
        return execution_status
    if grading_status is not None and grading_status != "pass":
        return grading_status
    return "pass" if total and passed == total else "fail" if total else "not run"


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return value if math.isfinite(value) and value >= 0 else None
    except OverflowError:
        return None


def calculate_stats(values):
    measured = [n for value in values if (n := number(value)) is not None]
    return {
        "mean": statistics.mean(measured) if measured else None,
        "stddev": statistics.stdev(measured) if len(measured) > 1 else (0.0 if measured else None),
        "min": min(measured) if measured else None,
        "max": max(measured) if measured else None,
        "count": len(measured),
        "missing": len(values) - len(measured),
    }


def _relative(value):
    if not isinstance(value, str) or not value or "\\" in value or value.startswith("/") or any(ord(c) < 32 for c in value):
        raise SafetyError("benchmark-plan: invalid-run-id")
    parts = value.split("/")
    if any(part in {"", ".", ".."} for part in parts) or re.match(r"^[A-Za-z]:", value):
        raise SafetyError("benchmark-plan: invalid-run-id")
    return parts


def _run_location(relative):
    parts = _relative(relative)
    config_positions = [index for index, part in enumerate(parts) if part in CONFIGURATIONS]
    if len(config_positions) != 1 or config_positions[0] == 0:
        raise SafetyError("benchmark-plan: invalid-run-location")
    index = config_positions[0]
    tail = parts[index + 1:]
    if tail and (len(tail) != 1 or not re.fullmatch(r"run-[1-9][0-9]*", tail[0])):
        raise SafetyError("benchmark-plan: invalid-run-location")
    return "/".join(parts[:index]), parts[index], int(tail[0][4:]) if tail else 1


def load_benchmark_plan(root, files=None):
    """Read the frozen expected run list; absent legacy plans remain inspectable."""
    files = set(walk_files(root)) if files is None else files
    plan = _document(root, "benchmark-plan.json", files)
    if plan is None:
        return None
    if type(plan.get("schema_version")) is not int or plan["schema_version"] != 1 or not isinstance(plan.get("runs"), list) or not 0 < len(plan["runs"]) <= 10_000:
        raise SafetyError("benchmark-plan: invalid-schema")
    ids, slots, case_paths, case_ids = set(), set(), {}, {}
    for item in plan["runs"]:
        if not isinstance(item, dict):
            raise SafetyError("benchmark-plan: invalid-run")
        relative = item.get("run_id")
        eval_path, config, repeat = _run_location(relative)
        if (item.get("configuration") != config or type(item.get("run_number")) is not int
                or item["run_number"] != repeat or not isinstance(item.get("eval_name"), str)
                or not item["eval_name"] or type(item.get("eval_id")) not in (str, int)
                or item["eval_id"] == ""):
            raise SafetyError("benchmark-plan: mismatched-run")
        slot = (eval_path, config, repeat)
        if relative in ids or slot in slots:
            raise SafetyError("benchmark-plan: duplicate-run")
        case = (item["eval_id"], item["eval_name"])
        if (eval_path in case_paths and case_paths[eval_path] != case
                or str(item["eval_id"]) in case_ids and case_ids[str(item["eval_id"])] != eval_path):
            raise SafetyError("benchmark-plan: mismatched-case")
        ids.add(relative)
        slots.add(slot)
        case_paths[eval_path] = case
        case_ids[str(item["eval_id"])] = eval_path
    return plan


def _completion_time(value):
    if not isinstance(value, str):
        raise SafetyError("run-completion: invalid-time")
    try:
        instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise SafetyError("run-completion: invalid-time") from None
    if instant.tzinfo is None:
        raise SafetyError("run-completion: timezone-required")
    return instant


def validate_completion(execution, usage=None):
    """Validate the host terminal event separately from the assertion outcome."""
    completion = execution.get("completion")
    if completion is None:
        return None
    if (not isinstance(completion, dict) or set(completion) != {"status", "source_kind", "task_id", "turn_id", "started_at", "completed_at", "evidence"}
            or completion.get("status") not in TERMINAL_COMPLETIONS
            or completion.get("source_kind") not in SOURCE_KINDS
            or not isinstance(completion.get("task_id"), str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", completion["task_id"])
            or completion["turn_id"] is not None and (not isinstance(completion["turn_id"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", completion["turn_id"]))):
        raise SafetyError("run-completion: invalid-event")
    if _completion_time(completion.get("completed_at")) < _completion_time(completion.get("started_at")):
        raise SafetyError("run-completion: invalid-time-order")
    evidence = completion.get("evidence")
    if (not isinstance(evidence, dict) or not evidence or set(evidence) - EVIDENCE_FIELDS
            or not isinstance(evidence.get("sha256"), str)
            or not re.fullmatch(r"[0-9a-f]{64}", evidence["sha256"])
            or evidence.get("session_id") != completion["task_id"]):
        raise SafetyError("run-completion: missing-source-evidence")
    _relative(evidence.get("source_file"))
    for key, value in evidence.items():
        if key not in {"source_file", "sha256", "session_id", "completion_event_id"} and (type(value) is not int or not 0 <= value <= MAX_TOKENS):
            raise SafetyError("run-completion: invalid-source-location")
    if completion["source_kind"] == "codex_rollout" and (not completion["turn_id"] or any(evidence.get(key, 0) <= 0 for key in ("start_line", "completion_line"))):
        raise SafetyError("run-completion: missing-host-event")
    if completion["source_kind"] == "host_json" and (not isinstance(evidence.get("completion_event_id"), str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", evidence["completion_event_id"])):
        raise SafetyError("run-completion: missing-host-event")
    if completion["source_kind"] == "mobilework_sqlite" and not evidence.get("step_count", 0):
        raise SafetyError("run-completion: missing-host-event")
    if execution.get("task_id") is not None and execution["task_id"] != completion["task_id"]:
        raise SafetyError("run-completion: task-binding-mismatch")
    if usage and usage.get("tasks"):
        root = next((task for task in usage["tasks"] if task["task_id"] == usage["root_task_id"]), None)
        if (root is None or completion["source_kind"] != usage["source_kind"]
                or completion["task_id"] != root["task_id"]
                or any(completion.get(key) != root.get(key) for key in ("turn_id", "started_at", "completed_at", "evidence"))
                or completion["status"] != root["completion_status"]):
            raise SafetyError("run-completion: usage-evidence-mismatch")
    return completion


def load_run_evidence(root, relative, files, execution, timing):
    """A verified usage record is the sole source of measured benchmark tokens."""
    usage = _document(root, (relative + "/" if relative else "") + "usage.json", files)
    if usage is not None:
        usage = validate_usage(usage, expected_run_id=relative or "run")
        legacy = number(timing.get("total_tokens"))
        actual = usage.get("totals", {}).get("total_tokens")
        if legacy is not None and actual is not None and legacy != actual:
            raise SafetyError("run-usage: conflicting-legacy-total")
    completion = validate_completion(execution, usage)
    token_status = usage["status"] if usage else "legacy_unverified" if number(timing.get("total_tokens")) is not None else "unavailable"
    tokens = usage["totals"]["total_tokens"] if usage and usage["status"] == "recorded" else number(timing.get("total_tokens")) if usage is None else None
    return usage, completion, tokens, token_status


def _document(root, name, files):
    if name not in files:
        return None
    try:
        value = json.loads(read_text(root, name))
    except SafetyError:
        raise
    except (ValueError, UnicodeError):
        raise SafetyError("invalid-benchmark-json") from None
    if not isinstance(value, dict):
        raise SafetyError("expected-benchmark-object")
    return value


def load_run_results(benchmark_dir: Path, *, _context=False):
    root = safe_root(benchmark_dir)
    files = set(walk_files(root))
    plan = load_benchmark_plan(root, files)
    discovered = defaultdict(set)
    direct = set()
    for name in files:
        parts = Path(name).parts
        for index, part in enumerate(parts):
            if part in CONFIGURATIONS and index > 0:
                run = parts[index + 1] if len(parts) > index + 2 and parts[index + 1].startswith("run-") else None
                key = (str(Path(*parts[:index])), part)
                discovered[key].add(run)
                if run is None and len(parts) == index + 2 and parts[-1] in RUN_RECORDS:
                    direct.add(key)
                break
    for name in sorted(files):
        if name.endswith("/eval_metadata.json"):
            metadata = _document(root, name, files)
            configurations = metadata.get("configurations", [])
            if not isinstance(configurations, list) or any(c not in CONFIGURATIONS for c in configurations):
                raise SafetyError("invalid-expected-configurations")
            if plan is None:
                for config in configurations:
                    discovered.setdefault((str(Path(name).parent), config), {None})
    groups = set()
    for (eval_path, config), repeats in discovered.items():
        numbered = repeats - {None}
        if numbered and (eval_path, config) in direct:
            raise SafetyError("mixed-direct-and-numbered-runs")
        for repeat in numbered or {None}:
            groups.add((eval_path, config, repeat))
    planned = {item["run_id"]: item for item in plan["runs"]} if plan else {}
    if plan:
        actual = {f"{eval_path}/{config}" + (f"/{repeat}" if repeat else "") for eval_path, config, repeat in groups}
        if actual - planned.keys():
            raise SafetyError("benchmark-plan: unplanned-run")
        groups = set()
        for relative in planned:
            eval_path, config, repeat = _run_location(relative)
            groups.add((eval_path, config, PurePosixPath(relative).name if PurePosixPath(relative).name.startswith("run-") else None))
    if not groups:
        raise SafetyError("no-evaluation-runs")
    results = defaultdict(list)
    for eval_path, config, repeat in sorted(groups, key=lambda x: (x[0], CONFIGURATIONS.index(x[1]), x[2] or "")):
        relative = f"{eval_path}/{config}" + (f"/{repeat}" if repeat else "")
        grading = _document(root, relative + "/grading.json", files)
        execution = _document(root, relative + "/execution.json", files) or {}
        timing = _document(root, relative + "/timing.json", files) or {}
        metadata = _document(root, eval_path + "/eval_metadata.json", files) or {}
        expected = planned.get(relative)
        if expected:
            if any(key in metadata and metadata[key] != expected[key] for key in ("eval_id", "eval_name")):
                raise SafetyError("benchmark-plan: metadata-mismatch")
            metadata = {**metadata, "eval_id": expected["eval_id"], "eval_name": expected["eval_name"]}
        usage, completion, tokens, token_status = load_run_evidence(root, relative, files, execution, timing)
        expectations = (grading or {}).get("expectations", [])
        if not isinstance(expectations, list) or any(
            not isinstance(item, dict) or type(item.get("passed")) is not bool
            or not isinstance(item.get("text"), str) or not isinstance(item.get("evidence"), str)
            for item in expectations
        ):
            raise SafetyError("invalid-expectations")
        execution_status = execution.get("status")
        if execution_status is not None and (not isinstance(execution_status, str) or execution_status not in STATUSES):
            raise SafetyError("run-record: invalid-status")
        # A host failure cannot borrow a previously written successful grade.
        if completion and completion["status"] != "completed":
            execution_status = {"failed": "fail", "timeout": "timeout", "cancelled": "blocked"}[completion["status"]]
        grading_status = (grading or {}).get("status")
        total = len(expectations)
        passed = sum(item["passed"] for item in expectations)
        status = resolve_run_status(execution_status, grading_status, total, passed)
        rate = passed / total if total and status in ("pass", "fail") and execution_status != "fail" else None
        grader_timing = (grading or {}).get("timing", {})
        if not isinstance(grader_timing, dict):
            grader_timing = {}
        seconds = number(timing.get("total_duration_seconds"))
        if seconds is None:
            milliseconds = number(timing.get("duration_ms"))
            seconds = milliseconds / 1000 if milliseconds is not None else number(grader_timing.get("total_duration_seconds"))
        if repeat:
            try:
                run_number = int(repeat[4:])
                if run_number < 1:
                    raise ValueError
            except ValueError:
                raise SafetyError("invalid-run-number") from None
        else:
            run_number = 1
        reasons = []
        if completion is None:
            reasons.append("host-completion-missing")
        if rate is None:
            reasons.append("grading-missing" if grading is None else "grading-invalid-or-incomplete")
        if token_status != "recorded":
            reasons.append("legacy-token-unverified" if token_status == "legacy_unverified" else "token-" + token_status)
        results[config].append({
            "run_id": relative,
            "eval_id": metadata.get("eval_id", Path(eval_path).name),
            "eval_path": eval_path,
            "eval_name": metadata.get("eval_name", Path(eval_path).name),
            "configuration": config,
            "run_number": run_number,
            "status": status,
            "execution": execution or None,
            "usage": usage,
            "tokens_status": token_status,
            "completion": {"execution": completion is not None, "grading": rate is not None, "tokens": token_status == "recorded"},
            "missing_reasons": reasons,
            "result": {"pass_rate": rate, "passed": passed if rate is not None else None,
                       "failed": total - passed if rate is not None else None,
                       "total": total if grading else None, "time_seconds": seconds, "tokens": tokens},
            "expectations": expectations,
            "notes": (grading or {}).get("notes", []),
        })
    task_owners = {}
    for runs in results.values():
        for run in runs:
            usage = run["usage"]
            if not usage:
                continue
            for task in usage.get("tasks", []):
                identity = (usage["source_kind"], task["task_id"], task.get("turn_id"))
                if identity in task_owners and task_owners[identity] != run["run_id"]:
                    raise SafetyError("run-usage: duplicate-task-across-runs")
                task_owners[identity] = run["run_id"]
    return (dict(results), plan) if _context else dict(results)


def aggregate_results(results):
    summary = {}
    for config in CONFIGURATIONS:
        if config not in results:
            continue
        runs = results[config]
        summary[config] = {metric: calculate_stats([run["result"][metric] for run in runs])
                           for metric in ("pass_rate", "time_seconds")}
        measured_tokens = [run["result"]["tokens"] if run.get("tokens_status") == "recorded" else None for run in runs]
        summary[config]["tokens"] = calculate_stats(measured_tokens)
        summary[config]["tokens"]["sum"] = sum(n for n in measured_tokens if n is not None) if any(n is not None for n in measured_tokens) else None
        summary[config]["tokens"]["legacy_unverified"] = sum(run.get("tokens_status") == "legacy_unverified" for run in runs)
        summary[config]["status_counts"] = {s: sum(r["status"] == s for r in runs) for s in STATUSES}
        summary[config]["runs"] = len(runs)
        summary[config]["coverage"] = sum(r["result"]["pass_rate"] is not None for r in runs) / len(runs) if runs else 0
    baseline = "old_skill" if "old_skill" in summary else "without_skill"
    new_runs = {(r["eval_path"], r["run_number"]): r for r in results.get("with_skill", [])}
    old_runs = {(r["eval_path"], r["run_number"]): r for r in results.get(baseline, [])}
    pairs = new_runs.keys() & old_runs.keys()
    delta = {}
    for metric in ("pass_rate", "time_seconds", "tokens"):
        differences = []
        for key in pairs:
            new, old = new_runs[key], old_runs[key]
            if new["result"]["pass_rate"] is None or old["result"]["pass_rate"] is None:
                continue
            if metric == "tokens" and not token_comparable(new, old):
                continue
            a, b = new["result"][metric], old["result"][metric]
            if a is not None and b is not None:
                differences.append(a - b)
        delta[metric] = statistics.mean(differences) if differences else None
    summary["delta"] = delta
    return summary


def token_comparable(left, right):
    """Do not subtract unlike host scopes or different execution model sets."""
    if any(run.get("tokens_status") != "recorded" for run in (left, right)):
        return False
    def condition(run):
        usage = run["usage"]
        return usage["source_kind"], usage["measurement_scope"], usage["scope"], tuple(sorted({task["model"] for task in usage["tasks"]}))
    return condition(left) == condition(right)


def generate_benchmark(benchmark_dir: Path, skill_name="", skill_path=""):
    # Absolute local paths are intentionally omitted from portable reports.
    scan_text(skill_name, "skill-name")
    results, plan = load_run_results(benchmark_dir, _context=True)
    runs = [r for config in CONFIGURATIONS for r in results.get(config, [])]
    if "old_skill" in results and "without_skill" in results:
        raise SafetyError("ambiguous-baseline-configurations")
    baseline = "old_skill" if "old_skill" in results else "without_skill"
    new_keys = {(r["eval_path"], r["run_number"]) for r in results.get("with_skill", [])}
    old_keys = {(r["eval_path"], r["run_number"]) for r in results.get(baseline, [])}
    paired = bool(new_keys) and new_keys == old_keys
    left = {(run["eval_path"], run["run_number"]): run for run in results.get("with_skill", [])}
    right = {(run["eval_path"], run["run_number"]): run for run in results.get(baseline, [])}
    token_pairs = sum(token_comparable(left[key], right[key]) and left[key]["result"]["pass_rate"] is not None and right[key]["result"]["pass_rate"] is not None for key in left.keys() & right.keys())
    completion = {key: {"completed": sum(run["completion"][key] for run in runs), "expected": len(runs)} for key in ("execution", "grading", "tokens")}
    reasons = []
    if plan is None:
        reasons.append("benchmark-plan-missing")
    if not paired:
        reasons.append("unpaired-runs")
    for key, value in completion.items():
        if value["completed"] != value["expected"]:
            reasons.append(key + "-incomplete")
    notes = ["仅统计实际提供的指标；缺失数据未填零。", "通过率需与覆盖率及运行状态一起阅读。", "Token 均值与累计只统计已核验的执行任务树；评分者和协调者不计入。", "输入包含缓存输入，输出包含推理输出；分项不可再次相加。", "Token 差值仅比较评分有效且计量来源、范围及执行模型集合一致的配对。"]
    return {
        "schema_version": 2,
        "metadata": {"skill_name": skill_name, "timestamp": datetime.now(timezone.utc).isoformat(),
                     "evals_run": sorted({str(r["eval_id"]) for r in runs}),
                     "runs_per_configuration": {key: len(value) for key, value in results.items()},
                     "paired_runs": len(new_keys & old_keys),
                     "unpaired_runs": len(new_keys ^ old_keys),
                     "plan_status": "recorded" if plan else "missing",
                     "token_comparison": {"comparable_pairs": token_pairs, "excluded_pairs": len(new_keys & old_keys) - token_pairs},
                     "completion": completion, "incomplete_reasons": reasons,
                     "complete": not reasons, "notes": notes},
        "runs": runs,
        "run_summary": aggregate_results(results),
        "notes": notes,
    }


def generate_markdown(benchmark):
    def fmt(value):
        return "未提供" if value is None else f"{value:.3f}"
    completion = benchmark["metadata"]["completion"]
    lines = ["# MobileWork 技能评测", "", " · ".join(f"{label} {completion[key]['completed']}/{completion[key]['expected']}" for key, label in (("execution", "运行完成"), ("grading", "评分有效"), ("tokens", "Token 已采集"))), "", "| 配置 | 有效评分覆盖率 | 平均通过率 | 平均耗时（秒） | 平均 token | 累计 token |", "| --- | ---: | ---: | ---: | ---: | ---: |"]
    for config, summary in benchmark["run_summary"].items():
        if config == "delta":
            continue
        lines.append(f"| {config} | {summary['coverage']:.0%} | {fmt(summary['pass_rate']['mean'])} | {fmt(summary['time_seconds']['mean'])} | {fmt(summary['tokens']['mean'])} | {fmt(summary['tokens']['sum'])} |")
    lines += ["", "运行状态：", ""]
    for config, summary in benchmark["run_summary"].items():
        if config != "delta":
            lines.append(f"- {config}: " + ", ".join(f"{key}={value}" for key, value in summary["status_counts"].items()))
    lines += ["", "缺失数据未填零；中断和阻止不计为正确负例。", ""]
    return "\n".join(lines)


def main():
    parser = SafeParser(description="汇总 MobileWork 技能评测")
    parser.add_argument("benchmark_dir", type=Path)
    parser.add_argument("--skill-name", default="")
    parser.add_argument("--skill-path", default="", help="兼容参数；报告不保存本机绝对路径")
    parser.add_argument("--output", "-o", type=Path)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        benchmark = generate_benchmark(args.benchmark_dir, args.skill_name, args.skill_path)
        target = args.output or safe_root(args.benchmark_dir) / "benchmark.json"
        parent = safe_root(target.absolute().parent)
        atomic_write(parent, target.name, json.dumps(benchmark, ensure_ascii=False, indent=2) + "\n")
        atomic_write(parent, target.with_suffix(".md").name, generate_markdown(benchmark))
        print(json.dumps({"status": "pass", "complete": benchmark["metadata"]["complete"]}))
        return 0
    except (SafetyError, OSError):
        print('{"status":"blocked","reason":"benchmark-input-or-output-rejected"}')
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
