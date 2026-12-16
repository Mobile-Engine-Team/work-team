"""Offline, explicitly bound host usage import. Never export source bodies.

Source logs/databases have their own narrow read boundary; they are not added
to the skill packaging or preview allowlists. Errors contain static rules only.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
from functools import wraps
import json
import os
from pathlib import Path
import re
import sqlite3
import stat

from .safety import filesystem, SafetyError, FILE_LIMIT, TREE_LIMIT, _parent_fd, _parts, safe_root, scan_data, scan_filename

TOKEN_FIELDS = ("input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens", "reasoning_output_tokens", "total_tokens")
SOURCE_KINDS = {"codex_rollout", "mobilework_sqlite", "host_json"}
TERMINAL = {"completed", "failed", "cancelled", "timeout"}
STATUSES = {"recorded", "partial", "unavailable", "blocked"}
MAX_TOKENS = 2**53 - 1
MAX_TASKS = 1000
EVIDENCE_FIELDS = {"source_file", "sha256", "session_id", "start_line", "end_line", "completion_line", "usage_line", "usage_event_count", "baseline_line", "step_count", "record_index", "completion_event_id"}


def _fail(rule):
    raise SafetyError("usage: " + rule) from None


def _safe_errors(function):
    @wraps(function)
    def checked(*args, **kwargs):
        try:
            return function(*args, **kwargs)
        except SafetyError:
            raise
        except (ValueError, TypeError, KeyError, OverflowError, RecursionError, OSError):
            _fail("invalid-or-unavailable-usage-input")
    return checked


def _object(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= set(value) or set(value) - set(required) - set(optional):
        _fail("invalid-or-unknown-fields")
    return value


def _id(value, *, nullable=False):
    if value is None and nullable:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", value):
        _fail("invalid-task-identifier")
    scan_data(value, "usage")
    return value


def _relative(value):
    if not isinstance(value, str):
        _fail("invalid-relative-file")
    result = "/".join(_parts(value))
    scan_data(result, "usage")
    return result


def _time(value, *, nullable=False):
    if value is None and nullable:
        return None
    if not isinstance(value, str) or len(value) > 40:
        _fail("invalid-host-time")
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        _fail("invalid-host-time")
    if result.tzinfo is None:
        _fail("timezone-required")
    return result


def _model(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}", value) or ".." in value:
        _fail("invalid-host-model")
    scan_data(value, "usage")
    return value


def _counts(value, *, nullable=False):
    if not isinstance(value, dict) or any(key not in value for key in TOKEN_FIELDS):
        _fail("missing-token-components")
    result = {key: value[key] for key in TOKEN_FIELDS}
    if nullable and all(number is None for number in result.values()):
        return result
    if any(type(number) is not int or not 0 <= number <= MAX_TOKENS for number in result.values()):
        _fail("invalid-token-number")
    if result["total_tokens"] != result["input_tokens"] + result["output_tokens"]:
        _fail("token-total-mismatch")
    if result["cached_input_tokens"] + result["cache_write_input_tokens"] > result["input_tokens"] or result["reasoning_output_tokens"] > result["output_tokens"]:
        _fail("token-subset-mismatch")
    return result


def _null_counts():
    return {field: None for field in TOKEN_FIELDS}


def _codex_counts(value):
    # Codex's host protocol explicitly defaults this field to zero. Do not
    # extend that compatibility default to any other bucket or canonical usage.
    if not isinstance(value, dict):
        _fail("missing-token-components")
    return _counts({"cache_write_input_tokens": 0, **value})


def _sum(tasks):
    if not tasks or any(task["total_tokens"] is None for task in tasks):
        return _null_counts()
    return _counts({field: sum(task[field] for task in tasks) for field in TOKEN_FIELDS})


def _tree(tasks, root):
    ids = [row["task_id"] for row in tasks]
    if len(set(ids)) != len(ids) or root not in ids:
        _fail("duplicate-or-missing-task")
    parents = {row["task_id"]: row["parent_task_id"] for row in tasks}
    if parents[root] in parents:
        _fail("root-parent-in-execution-tree")
    for task_id in ids:
        seen = set()
        while task_id != root:
            if task_id in seen or task_id not in parents:
                _fail("disconnected-or-cyclic-task-tree")
            seen.add(task_id)
            task_id = parents[task_id]


@_safe_errors
def validate_usage(value, expected_run_id=None):
    """Validate a canonical usage.json, preserving only the documented shape."""
    _object(value, {"schema_version", "status", "run_id", "source_kind", "scope", "measurement_scope", "root_task_id", "tasks", "totals"}, {"reason"})
    if type(value["schema_version"]) is not int or value["schema_version"] != 1 or value["status"] not in STATUSES or value["source_kind"] not in SOURCE_KINDS or value["scope"] != "execution_tree":
        _fail("unsupported-usage-schema")
    if value["measurement_scope"] not in {"host_turn", "recorded_session_steps"}:
        _fail("invalid-measurement-scope")
    if value["source_kind"] == "codex_rollout" and value["measurement_scope"] != "host_turn" or value["source_kind"] == "mobilework_sqlite" and value["measurement_scope"] != "recorded_session_steps":
        _fail("source-scope-mismatch")
    if _relative(value["run_id"]) != value["run_id"] or expected_run_id is not None and value["run_id"] != expected_run_id:
        _fail("run-binding-mismatch")
    root = _id(value["root_task_id"])
    reason = value.get("reason")
    if value["status"] == "recorded":
        if reason is not None:
            _fail("recorded-usage-has-failure-reason")
    elif not isinstance(reason, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,119}", reason):
        _fail("safe-reason-required")
    tasks = value["tasks"]
    if not isinstance(tasks, list) or len(tasks) > MAX_TASKS or not tasks and value["status"] not in {"unavailable", "blocked"}:
        _fail("invalid-task-list")
    for task in tasks:
        _object(task, {"task_id", "parent_task_id", "turn_id", "model", "started_at", "completed_at", "completion_status", "evidence", *TOKEN_FIELDS}, {"provider_total"})
        _id(task["task_id"]); _id(task["parent_task_id"], nullable=True); _id(task["turn_id"], nullable=True)
        _model(task["model"])
        started = _time(task["started_at"])
        completed = _time(task["completed_at"], nullable=True)
        if task["completion_status"] not in TERMINAL | {"running"} or (completed is None) != (task["completion_status"] == "running") or completed is not None and completed < started:
            _fail("invalid-host-completion")
        counts = _counts(task, nullable=value["status"] != "recorded")
        if value["status"] == "recorded" and task["completion_status"] not in TERMINAL:
            _fail("host-task-not-complete")
        if "provider_total" in task and (type(task["provider_total"]) is not int or not 0 <= task["provider_total"] <= MAX_TOKENS):
            _fail("invalid-provider-total")
        evidence = task["evidence"]
        _object(evidence, {"source_file", "sha256", "session_id"}, EVIDENCE_FIELDS)
        _relative(evidence["source_file"])
        if not isinstance(evidence["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", evidence["sha256"]) or evidence["session_id"] != task["task_id"]:
            _fail("invalid-source-evidence")
        for key, number in evidence.items():
            if key in {"source_file", "sha256", "session_id", "completion_event_id"}:
                continue
            if type(number) is not int or not 0 <= number <= MAX_TOKENS:
                _fail("invalid-evidence-location")
        if "completion_event_id" in evidence:
            _id(evidence["completion_event_id"])
        if value["status"] == "recorded":
            if value["source_kind"] == "codex_rollout" and (not task["turn_id"] or not all(evidence.get(key, 0) > 0 for key in ("start_line", "completion_line", "usage_line", "usage_event_count"))):
                _fail("missing-host-event-evidence")
            if value["source_kind"] == "host_json" and not evidence.get("completion_event_id"):
                _fail("missing-host-event-evidence")
            if value["source_kind"] == "mobilework_sqlite" and (not evidence.get("step_count", 0) or not evidence.get("completion_event_id")):
                _fail("missing-recorded-steps")
    if tasks:
        _tree(tasks, root)
        by_id = {task["task_id"]: task for task in tasks}
        for task in tasks:
            if task["task_id"] == root:
                continue
            parent = by_id[task["parent_task_id"]]
            if _time(task["started_at"]) < _time(parent["started_at"]) or parent["completed_at"] is not None and _time(task["started_at"]) > _time(parent["completed_at"]):
                _fail("child-outside-parent-execution")
    _object(value["totals"], TOKEN_FIELDS)
    if _counts(value["totals"], nullable=value["status"] != "recorded") != _sum(tasks):
        _fail("task-total-mismatch")
    scan_data(value, "usage")
    # Return a detached plain mapping; no source-owned custom objects survive.
    return json.loads(json.dumps(value, ensure_ascii=False))


@_safe_errors
def validate_manifest(value):
    _object(value, {"schema_version", "run_id", "source_kind", "source_root", "files", "root_task_id", "tasks"}, {"mobilework_version"})
    if type(value["schema_version"]) is not int or value["schema_version"] != 1 or value["source_kind"] not in SOURCE_KINDS:
        _fail("unsupported-binding-schema")
    _relative(value["run_id"]); _id(value["root_task_id"])
    root = safe_root(value["source_root"])
    files = value["files"]
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_TASKS or len(files) != len(set(files)):
        _fail("invalid-file-allowlist")
    for filename in files:
        _relative(filename)
        if value["source_kind"] != "mobilework_sqlite":
            scan_filename(filename)
        elif Path(filename).suffix not in {".db", ".sqlite", ".sqlite3"}:
            _fail("database-file-required")
        else:
            # Only the database suffix is an exception; private directories and
            # credential filenames remain disallowed in the relative allowlist.
            scan_filename(str(Path(filename).with_suffix(".usage-source")))
            if Path(filename).stem.casefold() in {"auth", "credentials", "secrets", "passwords"}:
                _fail("credential-database-forbidden")
    tasks = value["tasks"]
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= MAX_TASKS:
        _fail("invalid-task-bindings")
    for binding in tasks:
        _object(binding, {"task_id", "parent_task_id", "source_file", "turn_id"}, {"expected_agent_path"})
        _id(binding["task_id"]); _id(binding["parent_task_id"], nullable=True); _id(binding["turn_id"], nullable=True)
        if binding["source_file"] not in files:
            _fail("file-not-allowlisted")
        if value["source_kind"] == "codex_rollout":
            if not binding["turn_id"] or not isinstance(binding.get("expected_agent_path"), str) or not re.fullmatch(r"/root(?:/[a-z0-9_]+)+", binding["expected_agent_path"]):
                _fail("codex-subagent-binding-required")
        elif "expected_agent_path" in binding:
            _fail("unexpected-agent-path-binding")
        if value["source_kind"] == "mobilework_sqlite" and binding["turn_id"] is not None:
            _fail("sqlite-whole-session-required")
    if {row["source_file"] for row in tasks} != set(files):
        _fail("unused-source-file")
    _tree(tasks, value["root_task_id"])
    if value["source_kind"] == "mobilework_sqlite" and value.get("mobilework_version") != "1.16.2":
        _fail("unsupported-mobilework-version")
    return dict(value, source_root=str(root))


def _stamp(state):
    return (state.st_dev, state.st_ino, state.st_mode, state.st_nlink, state.st_size, state.st_mtime_ns, state.st_ctime_ns)


@contextmanager
def _source_fd(root, filename, *, limit=FILE_LIMIT, database=False):
    """Anchored no-follow read; reject leaf, ancestor, or content replacement."""
    parts = _parts(filename)
    if not database:
        scan_filename(filename)
    with _parent_fd(root, parts) as parent:
        fd = None
        try:
            fd = filesystem.open_file(parent, parts[-1], source=True)
            before = filesystem.fstat(fd)
            if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
                _fail("linked-or-special-source")
            if not 0 <= before.st_size <= limit:
                _fail("source-size-limit")
            def verify():
                with _parent_fd(root, parts) as current_parent:
                    if (filesystem.fstat(parent).st_dev, filesystem.fstat(parent).st_ino) != (filesystem.fstat(current_parent).st_dev, filesystem.fstat(current_parent).st_ino):
                        _fail("source-parent-changed")
                    leaf = filesystem.lstat(current_parent, parts[-1])
                if _stamp(before) != _stamp(filesystem.fstat(fd)) or _stamp(before) != _stamp(leaf):
                    _fail("source-identity-changed")
            verify()
            yield fd, parent, verify
            verify()
        except OSError:
            _fail("unsafe-or-unavailable-source")
        finally:
            if fd is not None:
                filesystem.close(fd)


def _read_source(root, filename):
    with _source_fd(root, filename) as (fd, _, verify):
        chunks, size = [], 0
        while True:
            chunk = filesystem.read(fd, min(65536, FILE_LIMIT + 1 - size))
            if not chunk:
                break
            chunks.append(chunk); size += len(chunk)
            if size > FILE_LIMIT:
                _fail("source-size-limit")
        verify()
        return b"".join(chunks)


def _json(text):
    def pairs(items):
        obj = {}
        for key, value in items:
            if key in obj:
                _fail("duplicate-source-key")
            obj[key] = value
        return obj
    try:
        # Bound depth before decoding, without exposing or scanning source text.
        depth = 0; quoted = escaped = False
        for char in text:
            if quoted:
                if escaped: escaped = False
                elif char == "\\": escaped = True
                elif char == '"': quoted = False
            elif char == '"': quoted = True
            elif char in "[{":
                depth += 1
                if depth > 64: _fail("source-complexity-limit")
            elif char in "]}": depth -= 1
        return json.loads(text, object_pairs_hook=pairs)
    except (ValueError, RecursionError, UnicodeError) as error:
        if isinstance(error, SafetyError):
            raise
        _fail("invalid-source-json")


def _codex(raw, binding, *, preflight=False):
    try:
        lines = raw.decode("utf-8").splitlines()
    except UnicodeError:
        _fail("invalid-source-encoding")
    if not lines or len(lines) > 100000:
        _fail("source-line-limit")
    target = binding["turn_id"]
    metadata = None; active = None; started = completed = model = None
    completion_status = "running"; start_line = complete_line = usage_line = baseline_line = 0
    running = {key: 0 for key in TOKEN_FIELDS}; selected = {key: 0 for key in TOKEN_FIELDS}
    count = 0; seen_start = False; calls = {}; spawned_paths = set(); pending_spawn = set()
    for line_number, line in enumerate(lines, 1):
        row = _json(line)
        if not isinstance(row, dict) or not isinstance(row.get("payload"), dict):
            _fail("invalid-codex-event")
        payload = row["payload"]; typ = row.get("type")
        if typ == "session_meta":
            if metadata is not None or line_number != 1:
                _fail("duplicate-codex-session-metadata")
            metadata = payload
            try:
                spawn = payload["source"]["subagent"]["thread_spawn"]
                matched = payload["id"] == binding["task_id"] and spawn["parent_thread_id"] == binding["parent_task_id"] and spawn["agent_path"] == binding["expected_agent_path"]
            except (KeyError, TypeError):
                matched = False
            if not matched:
                _fail("codex-task-binding-mismatch")
        elif typ == "turn_context" and payload.get("turn_id") == target:
            observed = _model(payload.get("model"))
            if model is not None and model != observed:
                _fail("mixed-model-turn")
            model = observed
        elif typ == "event_msg":
            event = payload.get("type")
            if event == "task_started":
                if active is not None:
                    _fail("overlapping-codex-turns")
                active = payload.get("turn_id")
                _id(active)
                if active == target:
                    if seen_start:
                        _fail("duplicate-host-task-start")
                    seen_start = True; started = row.get("timestamp"); _time(started); start_line = line_number
            elif event in {"task_complete", "task_failed", "turn_aborted", "task_timeout"}:
                turn = payload.get("turn_id")
                if turn != active:
                    _fail("host-completion-turn-mismatch")
                if turn == target:
                    completed = row.get("timestamp"); _time(completed); complete_line = line_number
                    completion_status = {"task_complete": "completed", "task_failed": "failed", "turn_aborted": "cancelled", "task_timeout": "timeout"}[event]
                    # TurnCompleteEvent is also the terminal event on failure.
                    # Only inspect the presence of an error; never export it.
                    if event == "task_complete" and payload.get("error") is not None:
                        completion_status = "failed"
                active = None
            elif event == "token_count" and payload.get("info") is not None:
                info = payload["info"]
                if not isinstance(info, dict):
                    _fail("invalid-codex-usage-event")
                cumulative = _codex_counts(info.get("total_token_usage"))
                delta = {key: cumulative[key] - running[key] for key in TOKEN_FIELDS}
                if any(number < 0 for number in delta.values()):
                    _fail("nonmonotonic-host-usage")
                # Duplicate checkpoints can carry an unbilled compaction
                # estimate in last_token_usage. Only parse last when the strictly
                # checked cumulative checkpoint shows a positive increment.
                if any(delta.values()):
                    last = _codex_counts(info.get("last_token_usage"))
                    if delta != last:
                        _fail("host-usage-delta-mismatch")
                    if active == target:
                        for key in TOKEN_FIELDS: selected[key] += delta[key]
                        count += 1; usage_line = line_number
                    elif active is None:
                        _fail("unbound-host-usage-event")
                    elif not seen_start:
                        baseline_line = line_number
                running = cumulative
        elif typ == "response_item" and active == target:
            if payload.get("type") == "function_call" and str(payload.get("name", "")).split(".")[-1] in {"followup_task", "resume_agent"}:
                _fail("multi-turn-child-accounting-unsupported")
            if payload.get("type") == "function_call" and str(payload.get("name", "")).split(".")[-1] == "spawn_agent":
                call_id = _id(payload.get("call_id")); pending_spawn.add(call_id)
            elif payload.get("type") == "function_call_output" and payload.get("call_id") in pending_spawn:
                # The host returns a canonical task path, not a UUID. Bind that
                # path to a separately allowlisted child session's host metadata.
                output = payload.get("output")
                if not isinstance(output, str): _fail("unverifiable-child-spawn")
                try: result = _json(output)
                except SafetyError: _fail("unverifiable-child-spawn")
                path = result.get("task_name") if isinstance(result, dict) else None
                if not isinstance(path, str) or not re.fullmatch(r"/root(?:/[a-z0-9_]+)+", path):
                    _fail("unverifiable-child-spawn")
                spawned_paths.add(path); pending_spawn.remove(payload["call_id"])
    if metadata is None or not seen_start or model is None:
        _fail("missing-bound-host-turn")
    if pending_spawn:
        _fail("unverifiable-child-spawn")
    evidence = {"source_file": binding["source_file"], "sha256": hashlib.sha256(raw).hexdigest(), "session_id": binding["task_id"], "start_line": start_line, "end_line": len(lines), "completion_line": complete_line, "usage_line": usage_line, "usage_event_count": count, "baseline_line": baseline_line}
    task = {"task_id": binding["task_id"], "parent_task_id": binding["parent_task_id"], "turn_id": target, "model": model, "started_at": started, "completed_at": completed, "completion_status": completion_status, "evidence": evidence, **(selected if count else _null_counts())}
    return task, spawned_paths


def _host_json(raw, binding):
    value = _json(raw.decode("utf-8"))
    _object(value, {"schema_version", "producer", "measurement_scope", "tasks"})
    if type(value["schema_version"]) is not int or value["schema_version"] != 1 or value["producer"] != "host-usage-export" or value["measurement_scope"] not in {"host_turn", "recorded_session_steps"} or not isinstance(value["tasks"], list) or len(value["tasks"]) > MAX_TASKS:
        _fail("unsupported-host-export")
    rows = [row for row in value["tasks"] if isinstance(row, dict) and row.get("task_id") == binding["task_id"]]
    if len(rows) != 1:
        _fail("host-task-binding-mismatch")
    row = rows[0]
    _object(row, {"task_id", "parent_task_id", "turn_id", "model", "started_at", "completed_at", "completion_status", "completion_event", "children", *TOKEN_FIELDS}, {"provider_total"})
    if any(row[key] != binding[key] for key in ("task_id", "parent_task_id", "turn_id")):
        _fail("host-task-binding-mismatch")
    children = row["children"]
    if not isinstance(children, list) or len(children) != len(set(children)):
        _fail("invalid-host-children")
    for child in children: _id(child)
    event = row["completion_event"]
    evidence = {"source_file": binding["source_file"], "sha256": hashlib.sha256(raw).hexdigest(), "session_id": binding["task_id"], "record_index": value["tasks"].index(row)}
    if row["completion_status"] in TERMINAL:
        _object(event, {"id", "status", "timestamp"})
        _id(event["id"])
        if event["status"] != row["completion_status"] or event["timestamp"] != row["completed_at"]:
            _fail("host-completion-evidence-mismatch")
        evidence["completion_event_id"] = event["id"]
    elif event is not None:
        _fail("unexpected-host-completion")
    task = {key: item for key, item in row.items() if key not in {"completion_event", "children"}}
    task["evidence"] = evidence
    return task, set(children), value["measurement_scope"]


def execution_completion(usage):
    clean = validate_usage(usage)
    root = next((task for task in clean["tasks"] if task["task_id"] == clean["root_task_id"]), None)
    if root is None or root["completion_status"] not in TERMINAL:
        return None
    return {"source_kind": clean["source_kind"], "task_id": root["task_id"], "turn_id": root["turn_id"], "started_at": root["started_at"], "completed_at": root["completed_at"], "status": root["completion_status"], "evidence": root["evidence"]}


@_safe_errors
def collect_usage(manifest):
    """Read only explicit sources. No model calls, directory search, or writes."""
    manifest = validate_manifest(manifest)
    kind = manifest["source_kind"]
    cache = {}; database_files = {}; total_size = 0
    tasks = []; scopes = set(); observed_children = {}
    for binding in manifest["tasks"]:
        filename = binding["source_file"]
        if kind == "mobilework_sqlite":
            task, children, source_size = _mobilework_sqlite(manifest["source_root"], filename, binding)
            if filename not in database_files:
                total_size += source_size; database_files[filename] = task["evidence"]["sha256"]
                if total_size > TREE_LIMIT: _fail("source-total-size-limit")
            elif database_files[filename] != task["evidence"]["sha256"]:
                _fail("sqlite-source-snapshot-mismatch")
            scope = "recorded_session_steps"
        else:
            if filename not in cache:
                cache[filename] = _read_source(manifest["source_root"], filename)
                total_size += len(cache[filename])
                if total_size > TREE_LIMIT: _fail("source-total-size-limit")
            if kind == "codex_rollout":
                task, children = _codex(cache[filename], binding)
                scope = "host_turn"
            else:
                task, children, scope = _host_json(cache[filename], binding)
        tasks.append(task); scopes.add(scope); observed_children[binding["task_id"]] = children
    if len(scopes) != 1:
        _fail("mixed-measurement-scopes")
    for task in tasks:
        bindings = [row for row in manifest["tasks"] if row["parent_task_id"] == task["task_id"]]
        expected = {row["expected_agent_path"] if kind == "codex_rollout" else row["task_id"] for row in bindings}
        if observed_children[task["task_id"]] != expected:
            _fail("unbound-or-missing-execution-child")
    complete = all(task["completion_status"] in TERMINAL and task["total_tokens"] is not None for task in tasks)
    result = {"schema_version": 1, "status": "recorded" if complete else "partial", "run_id": manifest["run_id"], "source_kind": kind, "scope": "execution_tree", "measurement_scope": next(iter(scopes)), "root_task_id": manifest["root_task_id"], "tasks": tasks, "totals": _sum(tasks), "reason": None if complete else "host-completion-or-usage-missing"}
    return validate_usage(result)


def preflight_usage(manifest):
    """Verify the available bound source now; not a guarantee of future usage."""
    value = collect_usage(manifest)
    if any(task["total_tokens"] is None for task in value["tasks"]):
        _fail("preflight-host-usage-not-observed")
    return {"schema_version": 1, "status": "ready", "run_id": value["run_id"], "source_kind": value["source_kind"], "task_count": len(value["tasks"]), "measurement_scope": value["measurement_scope"], "completion_observed": value["status"] == "recorded"}


def _mobilework_sqlite(root, filename, binding):
    """Read a locked, static rollback DB into bounded memory, never a disk copy.

    The original descriptor is never passed to SQLite. The SQLite connection is
    in-memory, query-only, with extensions disabled and a read authorizer. This
    avoids path reopen and WAL/SHM creation by the SQLite VFS.
    """
    if not hasattr(sqlite3.Connection, "deserialize"):
        _fail("sqlite-memory-deserialize-unavailable")
    parts = _parts(filename)
    with _source_fd(root, filename, database=True) as (fd, parent, verify):
        def no_sidecars():
            for suffix in ("-wal", "-shm", "-journal"):
                try:
                    filesystem.lstat(parent, parts[-1] + suffix)
                except FileNotFoundError:
                    continue
                _fail("sqlite-sidecar-or-live-database")
        no_sidecars()
        try:
            with filesystem.lock(fd, shared=True, source=True):
                chunks, size = [], 0
                while True:
                    chunk = filesystem.read(fd, min(65536, FILE_LIMIT + 1 - size))
                    if not chunk:
                        break
                    chunks.append(chunk)
                    size += len(chunk)
                    if size > FILE_LIMIT:
                        _fail("source-size-limit")
                raw = b"".join(chunks)
                if len(raw) < 100 or raw[:16] != b"SQLite format 3\x00" or raw[18:20] != b"\x01\x01":
                    _fail("sqlite-nonstatic-or-invalid-header")
                verify()
                no_sidecars()
                task, children = _sqlite_snapshot(raw, filename, binding)
                verify()
                no_sidecars()
                return task, children, len(raw)
        except BlockingIOError:
            _fail("sqlite-lock-conflict")



def _milliseconds(value):
    if type(value) is not int or not 0 <= value <= 253402300799999:
        _fail("invalid-host-time")
    return datetime.fromtimestamp(value / 1000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _sqlite_snapshot(raw, filename, binding):
    session_columns = {"id": "TEXT", "parent_id": "TEXT", "version": "TEXT", "tokens_input": "INTEGER", "tokens_output": "INTEGER", "tokens_reasoning": "INTEGER", "tokens_cache_read": "INTEGER", "tokens_cache_write": "INTEGER", "time_created": "INTEGER"}
    message_columns = {"id": "TEXT", "session_id": "TEXT", "time_created": "INTEGER", "data": "TEXT"}
    part_columns = {"id": "TEXT", "message_id": "TEXT", "session_id": "TEXT", "data": "TEXT"}
    allowed = {"session": session_columns, "message": message_columns, "part": part_columns}
    connection = None
    try:
        connection = sqlite3.connect(":memory:", timeout=0)
        connection.deserialize(raw)
        connection.execute("PRAGMA query_only = ON")
        connection.execute("PRAGMA trusted_schema = OFF")
        connection.enable_load_extension(False)
        # The original source is never reopened by SQLite. Reject virtual tables,
        # views, generated columns, and incompatible types before any data query.
        for table, expected in allowed.items():
            definition = connection.execute("SELECT type, sql FROM sqlite_master WHERE name = ?", (table,)).fetchall()
            if len(definition) != 1 or definition[0][0] != "table" or not isinstance(definition[0][1], str) or "VIRTUAL" in definition[0][1].upper():
                _fail("sqlite-unsupported-schema")
            # Identifiers here are compile-time constants, not input strings.
            statements = {"session": 'PRAGMA table_xinfo("session")', "message": 'PRAGMA table_xinfo("message")', "part": 'PRAGMA table_xinfo("part")'}
            fields = connection.execute(statements[table]).fetchall()
            actual = {field[1]: field[2].upper() for field in fields}
            if any(actual.get(name) != typ for name, typ in expected.items()) or any(field[6] != 0 for field in fields):
                _fail("sqlite-unsupported-schema")
        def authorizer(action, first, second, database, trigger):
            if action == sqlite3.SQLITE_SELECT: return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_READ and database == "main" and first in allowed and second in allowed[first]: return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_FUNCTION and second in {"json_extract", "json_type", "json_valid"}: return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY
        connection.set_authorizer(authorizer)
        progress_calls = 0
        def progress():
            nonlocal progress_calls
            progress_calls += 1
            return progress_calls > 10000
        connection.set_progress_handler(progress, 1000)
        task_id = binding["task_id"]
        rows = connection.execute("SELECT id, parent_id, version, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created FROM session WHERE id = ?", (task_id,)).fetchall()
        if len(rows) != 1 or rows[0][1] != binding["parent_task_id"] or rows[0][2] != "1.16.2":
            _fail("sqlite-session-binding-or-version-mismatch")
        session = rows[0]
        children = {row[0] for row in connection.execute("SELECT id FROM session WHERE parent_id = ?", (task_id,))}
        for child in children: _id(child)
        messages = connection.execute("""SELECT id, json_extract(data, '$.role'),
            json_extract(data, '$.time.created'), json_extract(data, '$.time.completed'),
            json_extract(data, '$.finish'), json_extract(data, '$.error.name'),
            json_extract(data, '$.providerID'), json_extract(data, '$.modelID')
            FROM message WHERE session_id = ? ORDER BY time_created, id""", (task_id,)).fetchall()
        steps = connection.execute("""SELECT id, message_id, json_extract(data, '$.tokens.input'),
            json_extract(data, '$.tokens.output'), json_extract(data, '$.tokens.reasoning'),
            json_extract(data, '$.tokens.cache.read'), json_extract(data, '$.tokens.cache.write'),
            json_extract(data, '$.tokens.total')
            FROM part WHERE session_id = ? AND json_extract(data, '$.type') = 'step-finish' ORDER BY id""", (task_id,)).fetchall()
        if not messages or not steps:
            _fail("sqlite-missing-recorded-steps")
        if len(messages) > 10000 or len(steps) > 10000:
            _fail("sqlite-record-count-limit")
        assistant = [message for message in messages if message[1] == "assistant"]
        if not assistant or any(message[1] not in {"assistant", "user"} for message in messages):
            _fail("sqlite-invalid-message-metadata")
        models = {_model(str(message[6]) + "/" + str(message[7])) for message in assistant if isinstance(message[6], str) and isinstance(message[7], str)}
        if len(models) != 1 or any(not isinstance(message[6], str) or not isinstance(message[7], str) for message in assistant):
            _fail("sqlite-missing-or-mixed-models")
        message_ids = {row[0] for row in assistant}
        sums = [0] * 5; providers = []
        for step in steps:
            if step[1] not in message_ids or any(type(number) is not int or not 0 <= number <= MAX_TOKENS for number in step[2:7]):
                _fail("sqlite-invalid-step-usage")
            # This engine coalesces missing provider usage to zero. Do not claim
            # an all-zero step is a verified zero-cost call.
            if sum(step[2:7]) == 0:
                _fail("sqlite-zero-usage-provenance-unavailable")
            sums = [left + right for left, right in zip(sums, step[2:7])]
            if step[7] is not None:
                if type(step[7]) is not int or not 0 <= step[7] <= MAX_TOKENS:
                    _fail("invalid-provider-total")
                providers.append(step[7])
        if tuple(sums) != tuple(session[3:8]):
            _fail("sqlite-session-step-usage-mismatch")
        input_uncached, output_text, reasoning, cache_read, cache_write = sums
        counts = _counts({"input_tokens": input_uncached + cache_read + cache_write, "output_tokens": output_text + reasoning, "cached_input_tokens": cache_read, "cache_write_input_tokens": cache_write, "reasoning_output_tokens": reasoning, "total_tokens": sum(sums)})
        last = messages[-1]
        complete = last[1] == "assistant" and all(row[3] is not None for row in assistant)
        finish = last[4]
        if complete and not last[5] and finish not in {"stop", "length", "content-filter", "other", "error"}:
            complete = False
        status = "running"
        completed = None
        if complete:
            completed = _milliseconds(last[3])
            status = "cancelled" if last[5] == "MessageAbortedError" else "failed" if last[5] or finish == "error" else "completed"
        evidence = {"source_file": filename, "sha256": hashlib.sha256(raw).hexdigest(), "session_id": task_id, "step_count": len(steps)}
        if complete:
            evidence["completion_event_id"] = _id(last[0])
        task = {"task_id": task_id, "parent_task_id": binding["parent_task_id"], "turn_id": None, "model": next(iter(models)), "started_at": _milliseconds(session[8]), "completed_at": completed, "completion_status": status, "evidence": evidence, **counts}
        if len(providers) == len(steps): task["provider_total"] = sum(providers)
        return task, children
    except SafetyError:
        raise
    except (sqlite3.Error, ValueError, OverflowError, OSError):
        _fail("sqlite-readonly-snapshot-unavailable")
    finally:
        if connection is not None: connection.close()
