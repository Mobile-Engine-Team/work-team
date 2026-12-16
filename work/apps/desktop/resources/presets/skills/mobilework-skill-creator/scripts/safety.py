"""MobileWork 文件边界、敏感数据检查与原子写入。

使用 Windows 句柄或 POSIX 目录描述符；不提供操作系统沙箱。
"""
from __future__ import annotations

import errno
import json
import math
import os
import re
import secrets as random_secrets
import stat
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from pathlib import Path
import yaml
from . import filesystem
from .fs_types import SafetyError, UNSET

FILE_LIMIT = 10 * 1024 * 1024
TREE_LIMIT = 50 * 1024 * 1024
STRUCTURE_DEPTH = 64
# The pinned repository catalog has 316,201 decoded nodes. Keep a bounded
# budget that accepts that baseline while the 10 MiB / 64-level caps still apply.
STRUCTURE_NODES = 500_000
ROOT_FILES = {"SKILL.md", "provenance.json", "SOURCE-MANIFEST.json", "PROVENANCE.md", "LICENSE.txt", "LICENSE.zh-CN.txt"}
ROOT_DIRS = {"scripts", "references", "assets", "agents", "eval-viewer", "evals", "tests"}
TEXT_SUFFIXES = {".md", ".txt", ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".yaml", ".yml", ".html", ".css", ".svg", ".csv", ".toml", ".sh", ".ps1"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
_PRIVATE_NAMES = {"auth.json", "credentials", "credentials.json", "credentials.yaml", "credentials.yml", "secrets.json", "secrets.yaml", "secrets.yml", "config.json", "config.jsonc", "config.yaml", "config.yml", "config.toml", "opencode.json", "opencode.jsonc", "settings.json", "settings.yaml", "settings.yml", "settings.local.json", "id_rsa", "id_ed25519", ".npmrc", ".pypirc", ".netrc", ".envrc"}
_PRIVATE_DIRS = {".ssh", ".aws", ".azure", ".config", ".opencode", ".claude", ".codex", ".git", "node_modules", ".venv", "venv"}
_SENSITIVE_SUFFIXES = {".key", ".pem", ".p12", ".pfx", ".sqlite", ".sqlite3", ".db"}


def _label(value: str) -> str:
    # Errors must never echo input values, absolute paths, or credential-shaped names.
    if not value or Path(value).is_absolute() or len(value) > 180:
        return "input"
    for _, pattern in globals().get("_SECRET_PATTERNS", ()):
        value = pattern.sub("[redacted]", value)
    # Also suppress long opaque filename segments whose issuer is unknown.
    value = re.sub(r"[A-Za-z0-9_=-]{24,}", "[redacted]", value)
    return re.sub(r"[^A-Za-z0-9_./\-\u3400-\u9fff]", "_", value)


def _fail(rule: str, label: str = "input", line: int | None = None):
    suffix = f":{line}" if line else ""
    raise SafetyError(f"{_label(label)}{suffix}: {rule}") from None


def _supported():
    if not filesystem.platform_capabilities().get("secure_file_api"):
        _fail("blocked: secure-file-api-unavailable")


def _parts(relative: str | Path) -> tuple[str, ...]:
    value = os.fspath(relative)
    if not isinstance(value, str) or not value or any(ord(c) < 32 or ord(c) == 127 for c in value) or "\\" in value or re.match(r"^[A-Za-z]:", value):
        _fail("invalid-relative-path")
    if value.startswith("/"):
        _fail("absolute-path")
    while value.startswith("./"):
        value = value[2:]
    parts = tuple(value.split("/"))
    if not parts or any(p in {"", ".", ".."} for p in parts):
        _fail("path-traversal")
    return parts


@contextmanager
def _root_fd(root: str | Path):
    handle = None
    try:
        handle = filesystem.open_root(Path(root))
        yield handle
    except OSError:
        _fail("unsafe-or-missing-root")
    finally:
        if handle is not None:
            filesystem.close(handle)


def safe_root(path: str | Path) -> Path:
    candidate = Path(os.path.abspath(os.fspath(path)))
    if ".." in Path(path).parts:
        _fail("path-traversal")
    with _root_fd(candidate):
        return candidate


@contextmanager
def _parent_fd(root: str | Path, parts: tuple[str, ...], create: bool = False):
    with _root_fd(root) as root_handle:
        handle = filesystem.duplicate(root_handle)
        try:
            for part in parts[:-1]:
                if create:
                    try:
                        filesystem.mkdir(handle, part)
                    except FileExistsError:
                        pass
                child = filesystem.open_dir(handle, part)
                filesystem.close(handle)
                handle = child
            yield handle
        except OSError:
            _fail("unsafe-or-missing-parent", "/".join(parts))
        finally:
            filesystem.close(handle)


def _check_leaf(fd: int, name: str, label: str, must_exist: bool = False):
    try:
        item = filesystem.lstat(fd, name)
    except FileNotFoundError:
        if must_exist:
            _fail("missing-file", label)
        return None
    if not stat.S_ISREG(item.st_mode) and not stat.S_ISDIR(item.st_mode):
        _fail("symlink-or-special-file", label)
    if stat.S_ISREG(item.st_mode) and item.st_nlink != 1:
        _fail("hard-linked-file", label)
    return item


def safe_path(root: str | Path, relative: str | Path, must_exist: bool = False) -> Path:
    root = safe_root(root)
    parts = _parts(relative)
    # Missing parents are allowed only for new output paths. Existing components
    # are still opened without following links before returning the lexical path.
    with _root_fd(root) as fd:
        current = filesystem.duplicate(fd)
        try:
            for i, part in enumerate(parts):
                item = _check_leaf(current, part, "/".join(parts), must_exist)
                if item is None:
                    break
                if i < len(parts) - 1:
                    if not stat.S_ISDIR(item.st_mode):
                        _fail("parent-not-directory", "/".join(parts))
                    nxt = filesystem.open_dir(current, part)
                    filesystem.close(current)
                    current = nxt
        except OSError:
            _fail("unsafe-path", "/".join(parts))
        finally:
            filesystem.close(current)
    return root.joinpath(*parts)


def scan_filename(relative: str | Path) -> None:
    parts = _parts(relative)
    lowered = tuple(p.casefold() for p in parts)
    if any(p in _PRIVATE_DIRS for p in lowered) or any(p == ".env" or p.startswith(".env.") for p in lowered):
        _fail("private-configuration-path", "/".join(parts))
    if lowered[-1] in _PRIVATE_NAMES or Path(lowered[-1]).suffix in _SENSITIVE_SUFFIXES:
        _fail("private-configuration-file", "/".join(parts))


_SECRET_PATTERNS = (
    ("url-userinfo", re.compile(r"\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@]+@")),
    ("private-key", re.compile(r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----")),
    ("provider-token", re.compile(r"\b(?:sk|rk)-(?:live-|test-)?[A-Za-z0-9_-]{24,}\b")),
    ("cloud-access-key", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")),
    ("service-token", re.compile(r"\b(?:ghp_|gho_|ghu_|ghs_|github_pat_|xox[baprs]-|npm_)[A-Za-z0-9_-]{24,}\b")),
    ("bearer-token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{20,}", re.I)),
    ("jwt-token", re.compile(r"\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b")),
)
_ASSIGNMENT = re.compile(r'''(?im)(?:^|[,{])\s*["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret[_-]?key|authorization)["']?\s*[:=]\s*["']?([^\s"',;#]{8,})''')
_PLACEHOLDER = re.compile(r"^(?:\$\{|\{env:|<|\[REDACTED\]|REDACTED|YOUR_|EXAMPLE_|example|placeholder|os\.environ|process\.env|None\b|null\b)", re.I)


def scan_text(text: str, label: str = "input", secrets=()) -> None:
    for value in secrets or ():
        if isinstance(value, str) and value and value in text:
            _fail("runtime-credential", label, text.count("\n", 0, text.find(value)) + 1)
    for rule, pattern in _SECRET_PATTERNS:
        hit = pattern.search(text)
        if hit:
            _fail(rule, label, text.count("\n", 0, hit.start()) + 1)
    for hit in _ASSIGNMENT.finditer(text):
        value = hit.group(1)
        if not _PLACEHOLDER.match(value) and not value.startswith(("{", "[", "re.compile", "argparse.", "self.", "args.")):
            _fail("credential-assignment", label, text.count("\n", 0, hit.start()) + 1)


def scan_data(value, label: str = "input", secrets=()) -> None:
    """扫描解码后的基础数据，包含映射键及键值组合；不信任转义前文本。"""
    count = 0
    active = set()
    def visit(item, depth=0):
        nonlocal count
        count += 1
        if count > STRUCTURE_NODES or depth > STRUCTURE_DEPTH:
            _fail("structured-complexity-limit", label)
        if isinstance(item, str):
            scan_text(item, label, secrets)
        elif item is None or isinstance(item, (int, bool)):
            return
        elif isinstance(item, float):
            if not math.isfinite(item):
                _fail("structured-nonfinite-number", label)
        elif isinstance(item, (dict, list, tuple)):
            identity = id(item)
            if identity in active:
                _fail("structured-reference-cycle", label)
            active.add(identity)
            try:
                if isinstance(item, dict):
                    for key, member in item.items():
                        if not isinstance(key, str):
                            _fail("structured-key-type", label)
                        visit(key, depth + 1)
                        visit(member, depth + 1)
                        if member is None or isinstance(member, (str, int, float, bool)):
                            try:
                                pair = json.dumps({key: member}, ensure_ascii=False)
                            except (ValueError, OverflowError):
                                _fail("structured-number-limit", label)
                            scan_text(pair, label, secrets)
                else:
                    for member in item:
                        visit(member, depth + 1)
            finally:
                active.remove(identity)
        else:
            _fail("structured-value-type", label)
    visit(value)


def _json_shape(text: str, label: str) -> None:
    """在解码器分配大型数组前限制词项和容器深度。"""
    depth = count = 0
    quoted = escaped = atom = False
    for char in text:
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
            continue
        if char == '"':
            quoted = True
            atom = False
            count += 1
        elif char in "[{":
            depth += 1
            count += 1
            atom = False
        elif char in "]}":
            depth -= 1
            atom = False
        elif char in ",:" or char.isspace():
            atom = False
        elif not atom:
            count += 1
            atom = True
        if count > STRUCTURE_NODES or depth > STRUCTURE_DEPTH:
            _fail("structured-complexity-limit", label)


def scan_structured(text: str, suffix: str, label: str, secrets=()) -> None:
    if len(text.encode("utf-8")) > FILE_LIMIT:
        _fail("structured-size-limit", label)
    if suffix == ".json":
        _json_shape(text, label)
        def pairs(items):
            mapping = {}
            for key, value in items:
                if key in mapping:
                    _fail("structured-duplicate-key", label)
                mapping[key] = value
            return mapping
        try:
            value = json.loads(text, object_pairs_hook=pairs)
        except (ValueError, RecursionError) as error:
            if isinstance(error, SafetyError):
                raise
            _fail("invalid-structured-json", label)
    else:
        class LimitedLoader(yaml.SafeLoader):
            def construct_mapping(self, node, deep=False):
                mapping = {}
                for key_node, value_node in node.value:
                    key = self.construct_object(key_node, deep=deep)
                    if not isinstance(key, str) or key in mapping:
                        _fail("structured-duplicate-or-invalid-key", label)
                    mapping[key] = self.construct_object(value_node, deep=deep)
                return mapping
        try:
            depth = 0
            for count, token in enumerate(yaml.scan(text), 1):
                if isinstance(token, (yaml.tokens.AliasToken, yaml.tokens.AnchorToken)):
                    _fail("structured-yaml-reference", label)
                if isinstance(token, (yaml.tokens.BlockMappingStartToken, yaml.tokens.BlockSequenceStartToken, yaml.tokens.FlowMappingStartToken, yaml.tokens.FlowSequenceStartToken)):
                    depth += 1
                if isinstance(token, (yaml.tokens.BlockEndToken, yaml.tokens.FlowMappingEndToken, yaml.tokens.FlowSequenceEndToken)):
                    depth -= 1
                if count > STRUCTURE_NODES or depth > STRUCTURE_DEPTH:
                    _fail("structured-complexity-limit", label)
            value = yaml.load(text, Loader=LimitedLoader)
        except (yaml.YAMLError, RecursionError, ValueError) as error:
            if isinstance(error, SafetyError):
                raise
            _fail("invalid-structured-yaml", label)
    scan_data(value, label, secrets)


def validate_svg(data: bytes | str, label: str = "image.svg", *, secrets=()) -> None:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    if len(raw) > FILE_LIMIT:
        _fail("svg-size-limit", label)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeError:
        _fail("svg-encoding", label)
    if "\x00" in text:
        _fail("svg-encoding", label)
    scan_text(text, label, secrets)
    if re.search(br"<!\s*(?:DOCTYPE|ENTITY)|<\?(?!xml(?:\s|\?))", raw, re.I):
        _fail("svg-declaration", label)
    try:
        parser = ET.XMLPullParser(events=("start", "end"))
        root = None
        depth = count = 0
        for offset in range(0, len(text), 4096):
            parser.feed(text[offset:offset + 4096])
            for event, node in parser.read_events():
                if event == "start":
                    root = root if root is not None else node
                    depth += 1
                    count += 1 + len(node.attrib)
                    if depth > STRUCTURE_DEPTH or count > STRUCTURE_NODES:
                        _fail("svg-complexity-limit", label)
                else:
                    depth -= 1
        parser.close()
    except SafetyError:
        raise
    except (ET.ParseError, ValueError):
        _fail("svg-invalid", label)
    if root is None or root.tag.split("}")[-1].casefold() != "svg":
        _fail("svg-root", label)
    forbidden = {"script", "foreignobject", "iframe", "object", "embed", "image", "audio", "video", "style", "animate", "animatetransform", "set"}
    for node in root.iter():
        for value in (node.tag, node.text, node.tail, *node.attrib.keys(), *node.attrib.values()):
            if value:
                scan_text(value, label, secrets)
        if node.text:
            scan_data({node.tag.split("}")[-1]: node.text}, label, secrets)
        if node.tag.split("}")[-1].casefold() in forbidden:
            _fail("svg-active-element", label)
        for attr, value in node.attrib.items():
            local = attr.split("}")[-1].casefold()
            scan_data({local: value}, label, secrets)
            if local.startswith("on") or local in {"href", "src", "style"}:
                _fail("svg-active-attribute", label)
            if "\\" in value or re.search(r"(?:url\s*\(|(?:https?|data|javascript|file):|@import)", value, re.I):
                _fail("svg-external-resource", label)


def scan_file(data: bytes, relative: str | Path, *, secrets=(), allow_binary: bool = False) -> None:
    """检查名字与内容。未知二进制默认拒绝；报告解码器可显式放行容器格式。"""
    scan_filename(relative)
    label = os.fspath(relative)
    suffix = Path(label).suffix.lower()
    if suffix == ".svg":
        validate_svg(data, label, secrets=secrets)
    if suffix in IMAGE_SUFFIXES:
        signatures = {".png": (b"\x89PNG\r\n\x1a\n",), ".jpg": (b"\xff\xd8\xff",), ".jpeg": (b"\xff\xd8\xff",), ".gif": (b"GIF87a", b"GIF89a")}
        valid = any(data.startswith(prefix) for prefix in signatures.get(suffix, ()))
        if suffix == ".webp":
            valid = len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        if not valid:
            _fail("image-format-mismatch", label)
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        # Search ASCII runs as well: binary metadata can still contain keys.
        scan_text(data.decode("latin-1"), label, secrets)
        if suffix in {".json", ".yaml", ".yml"}:
            _fail("structured-encoding", label)
        if not allow_binary and suffix not in IMAGE_SUFFIXES:
            _fail("unsupported-binary", label)
        return
    if "\x00" in text and not allow_binary and suffix not in IMAGE_SUFFIXES:
        _fail("unsupported-binary", label)
    scan_text(text, label, secrets)
    if suffix in {".json", ".yaml", ".yml"}:
        scan_structured(text, suffix, label, secrets)


def read_bytes(root: str | Path, relative: str | Path, max_bytes: int = FILE_LIMIT) -> bytes:
    parts = _parts(relative)
    label = "/".join(parts)
    scan_filename(label)
    if max_bytes < 0:
        _fail("invalid-size-limit", label)
    with _parent_fd(root, parts) as directory:
        try:
            fd = filesystem.open_file(directory, parts[-1])
        except OSError:
            _fail("unsafe-or-missing-file", label)
        try:
            state = filesystem.fstat(fd)
            if not stat.S_ISREG(state.st_mode):
                _fail("special-file", label)
            if state.st_nlink != 1:
                _fail("hard-linked-file", label)
            if state.st_size > max_bytes:
                _fail("file-size-limit", label)
            chunks = []
            remaining = max_bytes + 1
            while remaining:
                piece = filesystem.read(fd, min(65536, remaining))
                if not piece:
                    break
                chunks.append(piece)
                remaining -= len(piece)
            result = b"".join(chunks)
            after = filesystem.fstat(fd)
            if len(result) > max_bytes:
                _fail("file-size-limit", label)
            if (state.st_size, state.st_mtime_ns, state.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
                _fail("concurrent-file-change", label)
        finally:
            filesystem.close(fd)
    # Container formats are decoded and bounded by the caller. Names and ASCII
    # secrets are still checked here; checked_tree applies strict type policy.
    scan_file(result, label, allow_binary=True)
    return result


def read_text(root: str | Path, relative: str | Path, max_bytes: int = FILE_LIMIT) -> str:
    data = read_bytes(root, relative, max_bytes)
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        _fail("text-encoding", os.fspath(relative))
    if "\x00" in text:
        _fail("text-encoding", os.fspath(relative))
    return text


def safe_mkdir(root: str | Path, relative: str | Path, *, exist_ok: bool = True) -> Path:
    parts = _parts(relative)
    scan_filename(relative)
    with _parent_fd(root, parts, create=True) as parent:
        try:
            filesystem.mkdir(parent, parts[-1])
        except FileExistsError:
            if not exist_ok:
                _fail("target-exists", os.fspath(relative))
        fd = filesystem.open_dir(parent, parts[-1])
        filesystem.close(fd)
    return Path(root).joinpath(*parts)


def atomic_write(root: str | Path, relative: str | Path, data: str | bytes, *, expected=UNSET) -> None:
    payload = data.encode("utf-8") if isinstance(data, str) else data
    parts = _parts(relative)
    label = "/".join(parts)
    scan_file(payload, label, allow_binary=True)
    with _parent_fd(root, parts, create=True) as parent:
        def check_parent():
            with _parent_fd(root, parts) as observed:
                a, b = filesystem.fstat(parent), filesystem.fstat(observed)
                if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino):
                    _fail("concurrent-parent-change", label)
        def identity(item):
            return None if item is None else (item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
        def check_expected(item):
            if expected is UNSET:
                return
            actual = None if item is None else read_bytes(root, label)
            if actual != expected:
                _fail("concurrent-output-change", label)
        check_parent()
        before = _check_leaf(parent, parts[-1], label)
        if before is not None and not stat.S_ISREG(before.st_mode):
            _fail("output-not-file", label)
        check_expected(before)
        temporary = ".mw-write-" + random_secrets.token_hex(12)
        handle = filesystem.open_file(parent, temporary, writable=True, create=True, exclusive=True)
        try:
            try:
                offset = 0
                while offset < len(payload):
                    count = filesystem.write(handle, payload[offset:])
                    if count <= 0:
                        _fail("short-write", label)
                    offset += count
                filesystem.flush(handle)
            finally:
                filesystem.close(handle)
            check_parent()
            current = _check_leaf(parent, parts[-1], label)
            if identity(before) != identity(current):
                _fail("concurrent-output-change", label)
            check_expected(current)
            # This is an optimistic precondition plus a cooperative lock at the
            # caller. It does not claim atomic CAS against arbitrary writers.
            filesystem.rename(parent, temporary, parent, parts[-1], replace=True)
            filesystem.flush(parent)
        finally:
            try:
                filesystem.remove(parent, temporary)
            except FileNotFoundError:
                pass


def directory_identity(root: str | Path) -> tuple[int, int]:
    with _root_fd(root) as handle:
        info = filesystem.fstat(handle)
        return info.st_dev, info.st_ino


def rename_directory(root: str | Path, source, destination, expected_source) -> None:
    source_parts, destination_parts = _parts(source), _parts(destination)
    with _parent_fd(root, source_parts) as source_parent, _parent_fd(root, destination_parts) as target_parent:
        info = _check_leaf(source_parent, source_parts[-1], "/".join(source_parts), must_exist=True)
        if not stat.S_ISDIR(info.st_mode) or (info.st_dev, info.st_ino) != expected_source:
            _fail("concurrent-source-change")
        for parts, held in ((source_parts, source_parent), (destination_parts, target_parent)):
            with _parent_fd(root, parts) as observed:
                a, b = filesystem.fstat(held), filesystem.fstat(observed)
                if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino):
                    _fail("concurrent-parent-change")
        filesystem.rename(source_parent, source_parts[-1], target_parent, destination_parts[-1],
                          expected_identity=expected_source)


def remove_empty_directory(root: str | Path, relative) -> None:
    parts = _parts(relative)
    with _parent_fd(root, parts) as parent:
        filesystem.remove(parent, parts[-1], directory=True)


@contextmanager
def resource_lock(path: str | Path):
    path = Path(path).absolute()
    root = safe_root(path.parent)
    name = "." + path.name + ".lock"
    with _root_fd(root) as parent:
        handle = filesystem.open_file(parent, name, writable=True, create=True)
        try:
            info = filesystem.fstat(handle)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                _fail("unsafe-resource-lock")
            def verify_lock():
                current = _check_leaf(parent, name, "resource-lock", must_exist=True)
                if (info.st_dev, info.st_ino) != (current.st_dev, current.st_ino):
                    _fail("concurrent-lock-change")
            try:
                with filesystem.lock(handle):
                    verify_lock()
                    try:
                        yield
                    finally:
                        verify_lock()
            except BlockingIOError:
                _fail("resource-busy")
        finally:
            filesystem.close(handle)


def walk_files(root: str | Path, *, include_ignored: bool = False) -> list[str]:
    result = []
    entries = 0
    def visit(fd: int, prefix: str, depth: int = 0):
        nonlocal entries
        if depth > 32:
            _fail("directory-depth-limit", prefix.rstrip("/"))
        for name in sorted(filesystem.names(fd)):
            entries += 1
            if entries > 10000:
                _fail("tree-entry-limit")
            label = prefix + name
            item = filesystem.lstat(fd, name)
            if stat.S_ISLNK(item.st_mode) or not (stat.S_ISREG(item.st_mode) or stat.S_ISDIR(item.st_mode)):
                _fail("symlink-or-special-file", label)
            if stat.S_ISREG(item.st_mode) and item.st_nlink != 1:
                _fail("hard-linked-file", label)
            if not include_ignored and (name == "__pycache__" or name == ".DS_Store" or name.endswith(".pyc")):
                continue
            scan_filename(label)
            if stat.S_ISDIR(item.st_mode):
                child = filesystem.open_dir(fd, name)
                try:
                    visit(child, label + "/", depth + 1)
                finally:
                    filesystem.close(child)
            else:
                result.append(label)
    with _root_fd(root) as fd:
        visit(fd, "")
    return result


def checked_tree(root: str | Path, max_total: int = TREE_LIMIT) -> dict[str, bytes]:
    root = safe_root(root)
    contents = {}
    total = 0
    for relative in walk_files(root):
        parts = _parts(relative)
        if (len(parts) == 1 and parts[0] not in ROOT_FILES) or (len(parts) > 1 and parts[0] not in ROOT_DIRS):
            _fail("unapproved-skill-path", relative)
        suffix = Path(relative).suffix.lower()
        if suffix not in TEXT_SUFFIXES | IMAGE_SUFFIXES:
            _fail("unapproved-skill-file-type", relative)
        data = read_bytes(root, relative)
        scan_file(data, relative)
        total += len(data)
        if total > max_total:
            _fail("tree-size-limit", relative)
        contents[relative] = data
    return contents
