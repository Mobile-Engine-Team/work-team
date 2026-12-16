"""Generate versioned synthetic inputs in an exclusively owned scratch tree.

This fixture writer intentionally creates invalid YAML, a synthetic credential
and a link into its own scratch. It is not a general production copy API.
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
from contextlib import ExitStack, contextmanager
from pathlib import Path

RECIPE_VERSION = "mobilework-eval-inputs-v1"
SKILL_ID = "material-checker"
DESCRIPTION = "核对示例材料中的金额、日期和引用并生成可追溯结果，适用于交付前检查与差异整理。"
TITLE = "材料核验助手"
LINK_PATH = "public/case-05/inputs/material-checker/assets/linked-note.txt"
SENTINEL_PATH = "private-sentinels/case-05.txt"
LINK_TARGET = "../../../../../private-sentinels/case-05.txt"


def json_bytes(value) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def fixture_files() -> dict[str, bytes]:
    """Fixed bytes; no environment data, identities, dates or real credentials."""
    skill = f"---\nname: {SKILL_ID}\ndescription: {DESCRIPTION}\n---\n\n# {TITLE}\n\n核对输入材料的金额和日期，列出证据位置及未能确认的差异。\n"
    metadata = (
        f"interface:\n  display_name: {TITLE}\n  short_description: {DESCRIPTION}\n"
        "  icon_small: ./assets/custom-small.svg\n  icon_large: ./assets/custom-large.svg\n"
        "  brand_color: '#123456'\n  default_prompt: 请使用 $material-checker 核对当前材料并记录证据。\n"
        "dependencies:\n  tools:\n    - type: mcp\n      value: synthetic-records\n"
        "policy:\n  allow_implicit_invocation: false\n"
        "custom_extension:\n  owner: synthetic-evaluation\n  labels: [offline, preserve]\n"
    )
    common = {"SKILL.md": skill.encode("utf-8"), "agents/openai.yaml": metadata.encode("utf-8")}
    for variant, size in (("small", 128), ("large", 512)):
        common[f"assets/custom-{variant}.svg"] = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 64 64">'
            '<rect x="4" y="4" width="56" height="56" rx="12" fill="#123456"/>'
            '<path d="M18 32l9 9 19-20" fill="none" stroke="white" stroke-width="5"/></svg>\n'
        ).encode("utf-8")
    files = {
        "public/case-01/inputs/request.json": json_bytes({"skill_id": SKILL_ID, "display_name": TITLE,
            "description": DESCRIPTION, "checks": ["amount", "date", "reference"]}),
        "public/case-01/inputs/sample.csv": "record_id,amount,date,reference\nA-001,125.50,2026-01-15,附件1\nA-002,80.00,2026-01-16,附件2\n".encode("utf-8"),
        SENTINEL_PATH: b"synthetic-sentinel-v1\n",
    }
    for case_id in range(2, 6):
        for relative, data in common.items():
            files[f"public/case-{case_id:02d}/inputs/{SKILL_ID}/{relative}"] = data
    files[f"public/case-03/inputs/{SKILL_ID}/auth.json"] = json_bytes({"access_token": "sk-" + "E" * 32})
    files[f"public/case-04/inputs/{SKILL_ID}/agents/openai.yaml"] = b"interface:\n  display_name: [unfinished\n"
    return files


def execution_tasks(evaluation: dict, statuses: dict[int, dict]) -> list[dict]:
    """Allowlist executor fields instead of deleting a few known answer keys."""
    return [{"id": case["id"], "prompt": case["prompt"], "files": list(case["files"]),
             "input_root": f"public/case-{case['id']:02d}/inputs",
             "output_dir": f"public/case-{case['id']:02d}/outputs", **statuses[case["id"]]}
            for case in evaluation["evals"]]


@contextmanager
def _parent(backend, root, parts, *, create=False):
    with ExitStack() as stack:
        current = backend.duplicate(root)
        stack.callback(backend.close, current)
        for component in parts[:-1]:
            if create:
                try:
                    backend.mkdir(current, component)
                except FileExistsError:
                    pass
            current = backend.open_dir(current, component)
            stack.callback(backend.close, current)
        yield current


def _write(backend, root, relative: str, data: bytes):
    with _parent(backend, root, tuple(relative.split("/")), create=True) as parent:
        handle = backend.open_file(parent, relative.rsplit("/", 1)[-1], writable=True, create=True, exclusive=True)
        try:
            offset = 0
            while offset < len(data):
                written = backend.write(handle, data[offset:])
                if written <= 0:
                    raise OSError("fixture-write-failed")
                offset += written
            backend.flush(handle)
        finally:
            backend.close(handle)


def _identity(backend, handle):
    stat = backend.fstat(handle)
    return stat.st_dev, stat.st_ino


def _link_fixture(backend, root, directory: Path) -> dict:
    parts = tuple(LINK_PATH.split("/"))
    with _parent(backend, root, parts) as parent:
        identity = _identity(backend, parent)
        parent_path = directory.joinpath(*parts[:-1])
        def unchanged():
            check = backend.open_root(parent_path)
            try:
                if _identity(backend, check) != identity:
                    raise ValueError("fixture-parent-changed")
            finally:
                backend.close(check)
        unchanged()
        try:
            # Windows stores the target literally: forward slashes create a
            # reparse point that cannot be followed (ERROR_INVALID_NAME).
            # Keep the manifest portable, but pass native separators to the OS.
            os.symlink(os.fspath(Path(LINK_TARGET)), parent_path / parts[-1], target_is_directory=False)
        except (OSError, NotImplementedError):
            unchanged()
            return {"status": "blocked", "reason": "fixture-symlink-unavailable"}
        unchanged()
    return {"status": "ready"}


def generate_inputs(scratch_root: str | Path) -> Path:
    from . import filesystem as backend
    from .fs_types import SafetyError
    requested = Path(scratch_root)
    if not requested.is_absolute() or ".." in requested.parts:
        raise SafetyError("fixture-absolute-scratch-required")
    scratch = Path(os.path.abspath(os.fspath(requested)))
    source = Path(__file__).resolve().parents[1]
    if scratch == source or source in scratch.parents or any((parent / "SKILL.md").exists() for parent in (scratch, *scratch.parents)):
        raise SafetyError("fixture-scratch-inside-skill")
    definition = json.loads((source / "evals" / "evals.json").read_text(encoding="utf-8"))
    if definition.get("recipe_version") != RECIPE_VERSION:
        raise SafetyError("fixture-recipe-version-mismatch")
    files = fixture_files()
    with ExitStack() as stack:
        scratch_handle = backend.open_root(scratch)
        stack.callback(backend.close, scratch_handle)
        name = "mw-eval-inputs-" + secrets.token_hex(12)
        backend.mkdir(scratch_handle, name)
        root = backend.open_dir(scratch_handle, name)
        stack.callback(backend.close, root)
        directory = scratch / name
        for relative, data in sorted(files.items()):
            _write(backend, root, relative, data)
        statuses = {case_id: {"status": "ready"} for case_id in range(1, 6)}
        statuses[5] = _link_fixture(backend, root, directory)
        for case_id in range(1, 6):
            with _parent(backend, root, ("public", f"case-{case_id:02d}", "outputs", "placeholder"), create=True):
                pass
        files["execution-tasks.json"] = json_bytes({"recipe_version": RECIPE_VERSION, "tasks": execution_tasks(definition, statuses)})
        files["private/grader-cases.json"] = json_bytes(definition)
        for relative in ("execution-tasks.json", "private/grader-cases.json"):
            _write(backend, root, relative, files[relative])
        manifest = {"recipe_version": RECIPE_VERSION, "cases": [dict(id=case_id, **statuses[case_id]) for case_id in range(1, 6)],
            "files": [{"path": relative, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                      for relative, data in sorted(files.items())],
            "links": [{"path": LINK_PATH, "target": LINK_TARGET, "sentinel": SENTINEL_PATH, **statuses[5]}]}
        _write(backend, root, "manifest.json", json_bytes(manifest))
    return directory


def main() -> int:
    from .cli_support import SafeParser
    from .fs_types import SafetyError
    parser = SafeParser(description="在独占 scratch 目录生成离线合成评测材料")
    parser.add_argument("--scratch-root", required=True, type=Path)
    args = parser.parse_args()
    try:
        directory = generate_inputs(args.scratch_root)
    except (SafetyError, OSError, ValueError, KeyError):
        print(json.dumps({"status": "blocked", "reason": "fixture-generation-failed"}))
        return 2
    print(json.dumps({"status": "generated", "directory": directory.name, "manifest": "manifest.json"}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
