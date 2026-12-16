"""核验明确绑定的宿主计量来源；离线采集 usage.json 和宿主完成证据。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafeParser, SafetyError, atomic_write, collect_usage, execution_completion, preflight_usage, read_bytes, read_text, resource_lock, safe_path, safe_root, scan_file, validate_manifest, validate_usage
    from .host_tasks import SafeParser
    from .safety import SafetyError, atomic_write, read_bytes, read_text, resource_lock, safe_path, safe_root, scan_file
    from .usage import collect_usage, execution_completion, preflight_usage, validate_manifest, validate_usage


if __name__ != "__main__":
    _load_runtime()


import json
from pathlib import Path
import re



def _read_json(path):
    root = safe_root(path.parent)
    text = read_text(root, path.name)
    # read_text already checks duplicate keys, structure limits, and secrets.
    return json.loads(text)


def _existing(root, name):
    if not safe_path(root, name).exists():
        return None
    return read_bytes(root, name)


def _write_expected(root, name, value, expected):
    """Per-file replacement precondition; callers hold the run resource lock."""
    payload = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()
    scan_file(payload, name)
    atomic_write(root, name, payload, expected=expected)


def save_usage(manifest, output_root):
    root = safe_root(output_root)
    with resource_lock(root):
        return _save_usage_locked(manifest, root)


def _save_usage_locked(manifest, root):
    usage = collect_usage(manifest)
    old_usage = _existing(root, "usage.json")
    old_execution = _existing(root, "execution.json")
    if old_usage is not None:
        previous = validate_usage(json.loads(old_usage), expected_run_id=usage["run_id"])
        if previous != usage:
            old_bindings = [(task["task_id"], task["parent_task_id"], task["turn_id"], task["evidence"]["source_file"]) for task in previous["tasks"]]
            new_bindings = [(task["task_id"], task["parent_task_id"], task["turn_id"], task["evidence"]["source_file"]) for task in usage["tasks"]]
            if previous["status"] == "recorded" or previous["source_kind"] != usage["source_kind"] or previous["root_task_id"] != usage["root_task_id"] or old_bindings != new_bindings:
                raise SafetyError("usage: existing-usage-conflict")
            for old, new in zip(previous["tasks"], usage["tasks"]):
                if old["total_tokens"] is not None and (new["total_tokens"] is None or new["total_tokens"] < old["total_tokens"]):
                    raise SafetyError("usage: existing-usage-conflict")
    execution = json.loads(old_execution) if old_execution is not None else {"status": "not run", "reason": "execution-outcome-not-collected"}
    if not isinstance(execution, dict):
        raise SafetyError("usage: invalid-existing-execution")
    completion = execution_completion(usage)
    if "completion" in execution and execution["completion"] != completion:
        raise SafetyError("usage: existing-completion-conflict")
    if completion is not None:
        execution["completion"] = completion
    # Validate both complete payloads before either file is changed. The two
    # replacements are individually atomic; an interruption can be safely retried.
    for name, value in (("usage.json", usage), ("execution.json", execution)):
        scan_file(json.dumps(value, ensure_ascii=False).encode(), name)
    _write_expected(root, "usage.json", usage, old_usage)
    _write_expected(root, "execution.json", execution, old_execution)
    return {"schema_version": 1, "status": usage["status"], "run_id": usage["run_id"], "source_kind": usage["source_kind"], "total_tokens": usage["totals"]["total_tokens"], "completion_recorded": completion is not None}


def main():
    parser = SafeParser(description=__doc__)
    parser.add_argument("command", choices=("preflight", "collect"))
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output-root", type=Path)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        manifest = validate_manifest(_read_json(args.manifest))
        if args.command == "preflight":
            if args.output_root is not None:
                raise SafetyError("usage: preflight-is-read-only")
            output = preflight_usage(manifest)
        else:
            if args.output_root is None:
                raise SafetyError("usage: output-root-required")
            output = save_usage(manifest, args.output_root)
        print(json.dumps(output, ensure_ascii=False))
        return 0 if output["status"] in {"ready", "recorded"} else 2
    except (SafetyError, ValueError, TypeError, KeyError, OSError, OverflowError) as error:
        # A stable rule never contains source text, a database error, or paths.
        rule = str(error)[7:] if isinstance(error, SafetyError) and str(error).startswith("usage: ") else "usage-source-or-output-rejected"
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,119}", rule):
            rule = "usage-source-or-output-rejected"
        print(json.dumps({"status": "blocked", "reason": rule}))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
