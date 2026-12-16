"""Anchored POSIX filesystem operations used by the policy layer."""
from __future__ import annotations
from contextlib import contextmanager
import ctypes
import errno
import os
from pathlib import Path
import stat
import sys

from .fs_types import SafetyError


def _check():
    if not hasattr(os, "O_NOFOLLOW") or os.open not in os.supports_dir_fd or os.mkdir not in os.supports_dir_fd:
        raise SafetyError("secure-file-api-unavailable")


def _name(name):
    if not isinstance(name, str) or not name or name in {".", ".."} or "/" in name or "\\" in name or "\x00" in name:
        raise SafetyError("invalid-relative-path")
    return name


def open_root(path):
    _check()
    path = Path(path)
    if not path.is_absolute() or ".." in path.parts:
        raise SafetyError("absolute-root-required")
    fd = os.open(path.anchor, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in path.parts[1:]:
            next_fd = open_dir(fd, part)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise


def open_dir(parent, name):
    return os.open(_name(name), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)


def open_file(parent, name, *, writable=False, create=False, exclusive=False, source=False):
    flags = (os.O_RDWR if writable else os.O_RDONLY) | os.O_NOFOLLOW | os.O_NONBLOCK
    if create:
        flags |= os.O_CREAT
    if exclusive:
        flags |= os.O_EXCL
    fd = os.open(_name(name), flags, 0o600, dir_fd=parent)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        os.close(fd)
        raise SafetyError("linked-or-special-file")
    return fd


def duplicate(handle):
    return os.dup(handle)


def close(handle):
    os.close(handle)


def fstat(handle):
    return os.fstat(handle)


def lstat(parent, name):
    return os.stat(_name(name), dir_fd=parent, follow_symlinks=False)


def mkdir(parent, name):
    os.mkdir(_name(name), mode=0o700, dir_fd=parent)


def names(parent):
    return os.listdir(parent)


def read(handle, count):
    return os.read(handle, count)


def write(handle, data):
    return os.write(handle, data)


def seek(handle, offset):
    os.lseek(handle, offset, os.SEEK_SET)


def flush(handle):
    os.fsync(handle)


def _no_replace_rename():
    # 两个平台均使用目录句柄和原子排他重命名，不能以先检查后重命名代替。
    # Darwin 标志来自 xnu/bsd/sys/stdio.h，Linux 为 RENAME_NOREPLACE。
    if sys.platform == "darwin":
        symbol, flags = "renameatx_np", 0x00000004
    elif sys.platform.startswith("linux"):
        symbol, flags = "renameat2", 1
    else:
        return None, 0
    library = ctypes.CDLL(None, use_errno=True)
    call = getattr(library, symbol, None)
    if call is not None:
        call.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        call.restype = ctypes.c_int
    return call, flags


def rename(source_parent, source_name, target_parent, target_name, *, replace=False, expected_identity=None):
    source_name, target_name = _name(source_name), _name(target_name)
    if expected_identity is not None:
        info = lstat(source_parent, source_name)
        if (info.st_dev, info.st_ino) != expected_identity:
            raise SafetyError("concurrent-source-change")
    if replace:
        os.replace(source_name, target_name, src_dir_fd=source_parent, dst_dir_fd=target_parent)
        return
    call, flags = _no_replace_rename()
    if call is None:
        raise SafetyError("no-replace-rename-unavailable")
    if call(source_parent, os.fsencode(source_name), target_parent, os.fsencode(target_name), flags):
        code = ctypes.get_errno()
        if code in {errno.ENOSYS, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EINVAL}:
            raise SafetyError("no-replace-rename-unavailable")
        raise OSError(code, "filesystem-rename-failed")


def remove(parent, name, *, directory=False):
    if directory:
        os.rmdir(_name(name), dir_fd=parent)
    else:
        os.unlink(_name(name), dir_fd=parent)


@contextmanager
def lock(handle, *, shared=False, source=False):
    import fcntl
    operation = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
    if source:
        fcntl.lockf(handle, operation | fcntl.LOCK_NB, 0, 0)
    else:
        fcntl.flock(handle, operation | fcntl.LOCK_NB)
    try:
        yield
    finally:
        if source:
            fcntl.lockf(handle, fcntl.LOCK_UN, 0, 0)
        else:
            fcntl.flock(handle, fcntl.LOCK_UN)


def platform_capabilities(path=None):
    available = hasattr(os, "O_NOFOLLOW") and os.open in os.supports_dir_fd and os.mkdir in os.supports_dir_fd
    rename_call, _ = _no_replace_rename()
    return {"backend": "posix", "secure_file_api": available, "locks": sys.platform != "win32",
            "no_replace_rename": rename_call is not None,
            "directory_flush": True, "mixed_windows_wsl_writers": False}
