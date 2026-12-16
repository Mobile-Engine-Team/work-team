"""Windows 10/11 x64/ARM64 / local NTFS capabilities, using the standard library.

Every directory capability pins its ancestors without delete sharing. Child
names use NtCreateFile relative to the held parent, without following reparse
points; rename uses NtSetInformationFile with the held destination directory.
The backend deliberately fails closed for aliases and unsupported filesystems.
Directory flush is a no-op; this module does not promise crash durability.
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes as W
from contextlib import contextmanager
import errno
import os
from pathlib import Path
import re
import stat
import sys
from types import SimpleNamespace

from .fs_types import SafetyError


if os.name != "nt":
    raise ImportError("Windows filesystem backend requires Windows")

K = ctypes.WinDLL("kernel32", use_last_error=True)
A = ctypes.WinDLL("advapi32", use_last_error=True)
N = ctypes.WinDLL("ntdll", use_last_error=True)
P = ctypes.c_void_p
DWORD = W.DWORD
BOOL = W.BOOL
HANDLE = W.HANDLE
INVALID_HANDLE = ctypes.c_void_p(-1).value
GENERIC_READ, GENERIC_WRITE = 0x80000000, 0x40000000
DELETE, READ_ATTRIBUTES = 0x10000, 0x80
SHARE_READ, SHARE_WRITE, SHARE_DELETE = 1, 2, 4
OPEN_EXISTING, OPEN_ALWAYS, CREATE_NEW = 3, 4, 1
BACKUP_SEMANTICS, OPEN_REPARSE_POINT = 0x02000000, 0x00200000
DIRECTORY, REPARSE_POINT = 0x10, 0x400
EPOCH_TICKS = 116444736000000000


class _SecurityAttributes(ctypes.Structure):
    _fields_ = [("nLength", DWORD), ("lpSecurityDescriptor", P), ("bInheritHandle", BOOL)]


class _FileTime(ctypes.Structure):
    _fields_ = [("low", DWORD), ("high", DWORD)]


class _FileInformation(ctypes.Structure):
    _fields_ = [
        ("attributes", DWORD), ("creation", _FileTime), ("access", _FileTime),
        ("write", _FileTime), ("serial", DWORD), ("size_high", DWORD),
        ("size_low", DWORD), ("links", DWORD), ("index_high", DWORD), ("index_low", DWORD),
    ]


class _BasicInformation(ctypes.Structure):
    _fields_ = [("creation", ctypes.c_longlong), ("access", ctypes.c_longlong),
                ("write", ctypes.c_longlong), ("change", ctypes.c_longlong), ("attributes", DWORD)]


class _FileIdInformation(ctypes.Structure):
    _fields_ = [("serial", ctypes.c_ulonglong), ("identifier", ctypes.c_ubyte * 16)]


class _RenameInformation(ctypes.Structure):
    # FileRenameInfo uses the BOOLEAN member of the four-byte flags union.
    _fields_ = [("flags", DWORD), ("root", HANDLE), ("length", DWORD), ("name", W.WCHAR * 1)]


class _DispositionInformation(ctypes.Structure):
    _fields_ = [("delete", W.BOOLEAN)]


class _DirectoryInformation(ctypes.Structure):
    _fields_ = [("next", DWORD), ("index", DWORD), ("creation", ctypes.c_longlong),
                ("access", ctypes.c_longlong), ("write", ctypes.c_longlong),
                ("change", ctypes.c_longlong), ("size", ctypes.c_longlong),
                ("allocation", ctypes.c_longlong), ("attributes", DWORD),
                ("name_length", DWORD), ("ea_size", DWORD), ("short_length", ctypes.c_byte),
                ("short_name", W.WCHAR * 12), ("file_id", ctypes.c_longlong), ("name", W.WCHAR * 1)]


class _Overlapped(ctypes.Structure):
    _fields_ = [("internal", ctypes.c_size_t), ("internal_high", ctypes.c_size_t),
                ("offset", DWORD), ("offset_high", DWORD), ("event", HANDLE)]


class _SidAndAttributes(ctypes.Structure):
    _fields_ = [("sid", P), ("attributes", DWORD)]


class _UnicodeString(ctypes.Structure):
    _fields_ = [("length", W.USHORT), ("maximum", W.USHORT), ("buffer", W.LPWSTR)]


class _ObjectAttributes(ctypes.Structure):
    _fields_ = [("length", DWORD), ("root", HANDLE), ("name", ctypes.POINTER(_UnicodeString)),
                ("attributes", DWORD), ("descriptor", P), ("quality", P)]


class _IoStatusBlock(ctypes.Structure):
    _fields_ = [("status", P), ("information", ctypes.c_size_t)]


class _SystemInformation(ctypes.Structure):
    _fields_ = [("architecture", W.WORD), ("reserved", W.WORD), ("page_size", DWORD),
                ("minimum_address", P), ("maximum_address", P), ("processor_mask", ctypes.c_size_t),
                ("processors", DWORD), ("processor_type", DWORD), ("allocation_granularity", DWORD),
                ("level", W.WORD), ("revision", W.WORD)]


def _prototype(library, name, args, result):
    function = getattr(library, name)
    function.argtypes, function.restype = args, result
    return function


_CreateFile = _prototype(K, "CreateFileW", [W.LPCWSTR, DWORD, DWORD, ctypes.POINTER(_SecurityAttributes), DWORD, DWORD, HANDLE], HANDLE)
_CloseHandle = _prototype(K, "CloseHandle", [HANDLE], BOOL)
_GetInformation = _prototype(K, "GetFileInformationByHandle", [HANDLE, ctypes.POINTER(_FileInformation)], BOOL)
_GetInformationEx = _prototype(K, "GetFileInformationByHandleEx", [HANDLE, ctypes.c_int, P, DWORD], BOOL)
_SetInformation = _prototype(K, "SetFileInformationByHandle", [HANDLE, ctypes.c_int, P, DWORD], BOOL)
_FinalPath = _prototype(K, "GetFinalPathNameByHandleW", [HANDLE, W.LPWSTR, DWORD, DWORD], DWORD)
_CreateDirectory = _prototype(K, "CreateDirectoryW", [W.LPCWSTR, ctypes.POINTER(_SecurityAttributes)], BOOL)
_CurrentProcess = _prototype(K, "GetCurrentProcess", [], HANDLE)
_DuplicateHandle = _prototype(K, "DuplicateHandle", [HANDLE, HANDLE, HANDLE, ctypes.POINTER(HANDLE), DWORD, BOOL, DWORD], BOOL)
_ReadFile = _prototype(K, "ReadFile", [HANDLE, P, DWORD, ctypes.POINTER(DWORD), P], BOOL)
_WriteFile = _prototype(K, "WriteFile", [HANDLE, P, DWORD, ctypes.POINTER(DWORD), P], BOOL)
_SetPointer = _prototype(K, "SetFilePointerEx", [HANDLE, ctypes.c_longlong, ctypes.POINTER(ctypes.c_longlong), DWORD], BOOL)
_Flush = _prototype(K, "FlushFileBuffers", [HANDLE], BOOL)
_Lock = _prototype(K, "LockFileEx", [HANDLE, DWORD, DWORD, DWORD, DWORD, ctypes.POINTER(_Overlapped)], BOOL)
_Unlock = _prototype(K, "UnlockFileEx", [HANDLE, DWORD, DWORD, DWORD, ctypes.POINTER(_Overlapped)], BOOL)
_DriveType = _prototype(K, "GetDriveTypeW", [W.LPCWSTR], DWORD)
_VolumeInformation = _prototype(K, "GetVolumeInformationByHandleW", [HANDLE, W.LPWSTR, DWORD, ctypes.POINTER(DWORD), ctypes.POINTER(DWORD), ctypes.POINTER(DWORD), W.LPWSTR, DWORD], BOOL)
_LocalFree = _prototype(K, "LocalFree", [P], P)
_OpenToken = _prototype(A, "OpenProcessToken", [HANDLE, DWORD, ctypes.POINTER(HANDLE)], BOOL)
_TokenInformation = _prototype(A, "GetTokenInformation", [HANDLE, ctypes.c_int, P, DWORD, ctypes.POINTER(DWORD)], BOOL)
_SidToString = _prototype(A, "ConvertSidToStringSidW", [P, ctypes.POINTER(W.LPWSTR)], BOOL)
_StringToDescriptor = _prototype(A, "ConvertStringSecurityDescriptorToSecurityDescriptorW", [W.LPCWSTR, DWORD, ctypes.POINTER(P), ctypes.POINTER(DWORD)], BOOL)
_NtCreateFile = _prototype(N, "NtCreateFile", [ctypes.POINTER(HANDLE), DWORD, ctypes.POINTER(_ObjectAttributes), ctypes.POINTER(_IoStatusBlock), P, DWORD, DWORD, DWORD, DWORD, P, DWORD], W.LONG)
_NtSetInformation = _prototype(N, "NtSetInformationFile", [HANDLE, ctypes.POINTER(_IoStatusBlock), P, DWORD, ctypes.c_int], W.LONG)
_StatusToError = _prototype(N, "RtlNtStatusToDosError", [W.LONG], DWORD)
_NativeSystemInformation = _prototype(K, "GetNativeSystemInfo", [ctypes.POINTER(_SystemInformation)], None)


def _error(code=None):
    """Never propagate OS exception text, user-controlled names, or paths."""
    code = ctypes.get_last_error() if code is None else code
    if code in (2, 3, 15):
        raise FileNotFoundError(errno.ENOENT, "blocked: missing-file") from None
    if code in (80, 183):
        raise FileExistsError(errno.EEXIST, "blocked: target-exists") from None
    if code in (32, 33, 36, 158):
        raise BlockingIOError(errno.EAGAIN, "blocked: file-in-use") from None
    if code in (5, 1314):
        raise PermissionError(errno.EACCES, "blocked: file-access-denied") from None
    number = {17: errno.EXDEV, 87: errno.EINVAL, 112: errno.ENOSPC,
              145: errno.ENOTEMPTY, 206: errno.ENAMETOOLONG}.get(code, errno.EIO)
    raise OSError(number, "blocked: windows-file-operation-failed") from None


def _fail(rule):
    raise SafetyError("blocked: " + rule) from None


def _nt_status(status):
    if status < 0:
        if status & 0xFFFFFFFF in (0xC000050B, 0xC0000279, 0xC0000280):
            _fail("reparse-point")
        _error(_StatusToError(status))


def _host_supported():
    information = _SystemInformation()
    _NativeSystemInformation(ctypes.byref(information))
    version = sys.getwindowsversion()
    return (ctypes.sizeof(P) == 8 and information.architecture in (9, 12)
            and (version.major, version.minor) == (10, 0)
            and version.product_type == 1 and version.build >= 10240)


def _name(value):
    if not isinstance(value, str) or not value or value in (".", ".."):
        _fail("invalid-component")
    if any(ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF or c in '<>:"/\\|?*~' for c in value):
        _fail("invalid-component")
    if value[-1] in " ." or value[0] == " ":
        _fail("ambiguous-component")
    base = value.split(".", 1)[0].upper()
    if base in {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} or re.fullmatch(r"(?:COM|LPT)[0-9¹²³]", base):
        _fail("device-component")
    return value


def _absolute(path):
    value = os.fspath(path)
    if not isinstance(value, str) or value.startswith(("\\", "/")):
        _fail("local-absolute-root-required")
    value = value.replace("/", "\\")
    if not re.match(r"^[A-Za-z]:\\", value):
        _fail("local-absolute-root-required")
    rest = value[3:]
    if rest.endswith("\\"):
        rest = rest[:-1]
    parts = rest.split("\\") if rest else []
    for part in parts:
        _name(part)
    return value[:2].upper() + "\\", parts


class _Pin:
    def __init__(self, value):
        self.value, self.references = value, 1

    def retain(self):
        self.references += 1

    def release(self):
        self.references -= 1
        if not self.references:
            value, self.value = self.value, None
            if value is not None:
                _CloseHandle(value)


class _Handle:
    def __init__(self, value, path, directory, ancestors=()):
        self.pin, self.path, self.directory = _Pin(value), path, directory
        self.ancestors, self.closed = tuple(ancestors), False
        for pin in self.ancestors:
            pin.retain()

    @property
    def value(self):
        if self.closed:
            raise OSError(errno.EBADF, "blocked: closed-file")
        return self.pin.value

    def __del__(self):
        if not getattr(self, "closed", True):
            close(self)


def close(handle):
    if handle.closed:
        return
    handle.closed = True
    handle.pin.release()
    for pin in reversed(handle.ancestors):
        pin.release()


def duplicate(handle):
    result = HANDLE()
    if not _DuplicateHandle(_CurrentProcess(), handle.value, _CurrentProcess(), ctypes.byref(result), 0, False, 2):
        _error()
    return _Handle(result.value, handle.path, handle.directory, handle.ancestors)


def _info(value):
    information = _FileInformation()
    if not _GetInformation(value, ctypes.byref(information)):
        _error()
    if information.attributes & REPARSE_POINT:
        _fail("reparse-point")
    if not information.attributes & DIRECTORY and information.links != 1:
        _fail("hard-linked-file")
    return information


def _canonical(value, requested):
    count = _FinalPath(value, None, 0, 0)
    if not count:
        _error()
    buffer = ctypes.create_unicode_buffer(count + 1)
    result = _FinalPath(value, buffer, len(buffer), 0)
    if not result or result >= len(buffer):
        _error()
    # GetFinalPathNameByHandle expands short names and reports the mounted path.
    expected = "\\\\?\\" + requested
    if buffer.value.rstrip("\\").casefold() != expected.rstrip("\\").casefold():
        _fail("path-alias")


def _open(path, access, share, creation=OPEN_EXISTING, attributes=None):
    pointer = ctypes.byref(attributes) if attributes is not None else None
    value = _CreateFile("\\\\?\\" + path, access, share, pointer, creation,
                        BACKUP_SEMANTICS | OPEN_REPARSE_POINT, None)
    if value == INVALID_HANDLE:
        _error()
    try:
        information = _info(value)
        _canonical(value, path)
        return value, bool(information.attributes & DIRECTORY)
    except BaseException:
        _CloseHandle(value)
        raise


def _child(parent, name):
    parent.value
    if not parent.directory:
        _fail("parent-not-directory")
    return parent.path.rstrip("\\") + "\\" + _name(name)


def _relative_open(parent, name, access, share, creation=OPEN_EXISTING, attributes=None, *, directory=False):
    """Open one name relative to a held object, never through its string path.

    NtCreateFile is the documented user-mode API for RootDirectory opens.
    This is also necessary if another same-user process changes the held
    directory into a reparse point: resolving a full path would follow it.
    """
    path = _child(parent, name)
    _info(parent.value)
    encoded = name.encode("utf-16-le")
    if len(encoded) > 65532:
        _fail("component-too-long")
    buffer = ctypes.create_unicode_buffer(name)
    text = _UnicodeString(len(encoded), len(encoded) + 2, ctypes.cast(buffer, W.LPWSTR))
    objects = _ObjectAttributes(ctypes.sizeof(_ObjectAttributes), parent.value, ctypes.pointer(text),
                                0x40 | 0x1000, attributes.lpSecurityDescriptor if attributes else None, None)
    result, status = HANDLE(), _IoStatusBlock()
    # FILE_OPEN / FILE_CREATE / FILE_OPEN_IF; none can truncate an existing file.
    disposition = {OPEN_EXISTING: 1, CREATE_NEW: 2, OPEN_ALWAYS: 3}[creation]
    options = 0x20 | 0x00200000 | (1 if directory else 0)
    _nt_status(_NtCreateFile(ctypes.byref(result), access | 0x100000, ctypes.byref(objects),
                             ctypes.byref(status), None, 0x80, share, disposition, options, None, 0))
    try:
        information = _info(result.value)
        _canonical(result.value, path)
        return result.value, bool(information.attributes & DIRECTORY)
    except BaseException:
        _CloseHandle(result.value)
        raise


def _check_volume(handle, anchor):
    if _DriveType(anchor) != 3:
        _fail("local-ntfs-required")
    filesystem = ctypes.create_unicode_buffer(32)
    serial, component, flags = DWORD(), DWORD(), DWORD()
    if not _VolumeInformation(handle.value, None, 0, ctypes.byref(serial), ctypes.byref(component),
                              ctypes.byref(flags), filesystem, len(filesystem)):
        _error()
    if filesystem.value.upper() != "NTFS" or not flags.value & 8:
        _fail("local-ntfs-required")


def open_root(path: Path):
    if not _host_supported():
        _fail("windows-10-or-11-x64-or-arm64-required")
    anchor, parts = _absolute(path)
    value, directory = _open(anchor, GENERIC_READ, SHARE_READ | SHARE_WRITE)
    current = _Handle(value, anchor, directory)
    try:
        _check_volume(current, anchor)
        for part in parts:
            child = open_dir(current, part)
            close(current)
            current = child
        return current
    except BaseException:
        close(current)
        raise


def open_dir(parent, name):
    path = _child(parent, name)
    value, directory = _relative_open(parent, name, GENERIC_READ, SHARE_READ | SHARE_WRITE)
    if not directory:
        _CloseHandle(value)
        _fail("parent-not-directory")
    return _Handle(value, path, True, (*parent.ancestors, parent.pin))


def _current_sid():
    token = HANDLE()
    if not _OpenToken(_CurrentProcess(), 8, ctypes.byref(token)):
        _error()
    try:
        size = DWORD()
        _TokenInformation(token, 1, None, 0, ctypes.byref(size))
        if ctypes.get_last_error() != 122 or not size.value:
            _error()
        data = ctypes.create_string_buffer(size.value)
        if not _TokenInformation(token, 1, data, size, ctypes.byref(size)):
            _error()
        sid = ctypes.cast(data, ctypes.POINTER(_SidAndAttributes)).contents.sid
        result = W.LPWSTR()
        if not _SidToString(sid, ctypes.byref(result)):
            _error()
        try:
            return result.value
        finally:
            _LocalFree(ctypes.cast(result, P))
    finally:
        _CloseHandle(token)


@contextmanager
def _private_attributes():
    # Protected DACL: the current user and SYSTEM only. Children inherit it.
    sid = _current_sid()
    descriptor = P()
    if not _StringToDescriptor(f"O:{sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid})", 1, ctypes.byref(descriptor), None):
        _error()
    try:
        yield _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), descriptor, False)
    finally:
        _LocalFree(descriptor)


def open_file(parent, name, *, writable=False, create=False, exclusive=False, source=False):
    path = _child(parent, name)
    if exclusive and not create:
        _fail("exclusive-create-required")
    if source and (writable or create):
        _fail("immutable-source-required")
    access = GENERIC_READ | (GENERIC_WRITE if writable else 0)
    share = SHARE_READ if source else SHARE_READ | SHARE_WRITE | SHARE_DELETE
    disposition = CREATE_NEW if exclusive else OPEN_ALWAYS if create else OPEN_EXISTING
    if create:
        with _private_attributes() as attributes:
            value, directory = _relative_open(parent, name, access, share, disposition, attributes)
    else:
        value, directory = _relative_open(parent, name, access, share)
    if directory:
        _CloseHandle(value)
        _fail("ordinary-file-required")
    return _Handle(value, path, False, (*parent.ancestors, parent.pin))


def fstat(handle):
    information = _info(handle.value)
    basic, identity = _BasicInformation(), _FileIdInformation()
    if not _GetInformationEx(handle.value, 0, ctypes.byref(basic), ctypes.sizeof(basic)):
        _error()
    if not _GetInformationEx(handle.value, 18, ctypes.byref(identity), ctypes.sizeof(identity)):
        _error()
    directory = bool(information.attributes & DIRECTORY)
    return SimpleNamespace(
        st_dev=identity.serial, st_ino=int.from_bytes(bytes(identity.identifier), "little"),
        st_mode=(stat.S_IFDIR | 0o700) if directory else (stat.S_IFREG | 0o600),
        st_nlink=information.links, st_size=(information.size_high << 32) | information.size_low,
        st_mtime_ns=(basic.write - EPOCH_TICKS) * 100, st_ctime_ns=(basic.change - EPOCH_TICKS) * 100,
    )


def lstat(parent, name):
    path = _child(parent, name)
    value, directory = _relative_open(parent, name, READ_ATTRIBUTES, SHARE_READ | SHARE_WRITE | SHARE_DELETE)
    handle = _Handle(value, path, directory, (*parent.ancestors, parent.pin))
    try:
        return fstat(handle)
    finally:
        close(handle)


def mkdir(parent, name):
    path = _child(parent, name)
    with _private_attributes() as attributes:
        value, directory = _relative_open(parent, name, GENERIC_READ, SHARE_READ | SHARE_WRITE,
                                           CREATE_NEW, attributes, directory=True)
    handle = _Handle(value, path, directory, (*parent.ancestors, parent.pin))
    close(handle)


def names(parent):
    parent.value
    if not parent.directory:
        _fail("parent-not-directory")
    _info(parent.value)
    result, restart = [], True
    while True:
        buffer = ctypes.create_string_buffer(65536)
        if not _GetInformationEx(parent.value, 11 if restart else 10, buffer, len(buffer)):
            code = ctypes.get_last_error()
            if code == 18:  # ERROR_NO_MORE_FILES
                return result
            _error(code)
        restart, offset = False, 0
        while True:
            item = _DirectoryInformation.from_buffer(buffer, offset)
            begin = offset + _DirectoryInformation.name.offset
            end = begin + item.name_length
            if item.name_length % 2 or end > len(buffer):
                _fail("invalid-directory-entry")
            name = bytes(buffer[begin:end]).decode("utf-16-le")
            if name not in (".", ".."):
                result.append(_name(name))
            if not item.next:
                break
            if item.next < ctypes.sizeof(_DirectoryInformation) or offset + item.next >= len(buffer):
                _fail("invalid-directory-entry")
            offset += item.next


def read(handle, count):
    if not isinstance(count, int) or count < 0 or count > 0xFFFFFFFF:
        _fail("invalid-read-size")
    buffer, actual = ctypes.create_string_buffer(count), DWORD()
    if not _ReadFile(handle.value, buffer, count, ctypes.byref(actual), None):
        _error()
    return buffer.raw[:actual.value]


def write(handle, data):
    data = bytes(data)
    if len(data) > 0xFFFFFFFF:
        _fail("invalid-write-size")
    buffer, actual = ctypes.create_string_buffer(data), DWORD()
    if not _WriteFile(handle.value, buffer, len(data), ctypes.byref(actual), None):
        _error()
    return actual.value


def seek(handle, offset):
    if not isinstance(offset, int) or not 0 <= offset <= 0x7FFFFFFFFFFFFFFF:
        _fail("invalid-seek-offset")
    if not _SetPointer(handle.value, offset, None, 0):
        _error()


def flush(handle):
    handle.value
    if not handle.directory and not _Flush(handle.value):
        _error()


def _mutation_handle(parent, name):
    path = _child(parent, name)
    value, directory = _relative_open(parent, name, DELETE | READ_ATTRIBUTES, SHARE_READ)
    return _Handle(value, path, directory, (*parent.ancestors, parent.pin))


def rename(source_parent, source_name, target_parent, target_name, *, replace=False, expected_identity=None):
    _child(target_parent, target_name)
    source = _mutation_handle(source_parent, source_name)
    try:
        source_info, target_parent_info = fstat(source), fstat(target_parent)
        if source_info.st_dev != target_parent_info.st_dev:
            _error(17)
        identity = (source_info.st_dev, source_info.st_ino)
        if expected_identity is not None and identity != expected_identity:
            _fail("source-identity-changed")
        try:
            target = lstat(target_parent, target_name)
        except FileNotFoundError:
            target = None
        if target is not None:
            if not replace or stat.S_ISDIR(target.st_mode):
                _error(183)
            if (target.st_dev, target.st_ino) == identity:
                _fail("same-file-target")
        # The NT API accepts RootDirectory, unlike the Win32 wrapper. The
        # destination lookup stays relative to the held directory object.
        encoded = target_name.encode("utf-16-le")
        length = ctypes.sizeof(_RenameInformation) + len(encoded)
        buffer = ctypes.create_string_buffer(length)
        information = _RenameInformation.from_buffer(buffer)
        information.flags, information.root, information.length = int(replace), target_parent.value, len(encoded)
        ctypes.memmove(ctypes.addressof(buffer) + _RenameInformation.name.offset, encoded, len(encoded))
        status = _IoStatusBlock()
        _nt_status(_NtSetInformation(source.value, ctypes.byref(status), buffer, len(buffer), 10))
    finally:
        close(source)


def remove(parent, name, *, directory=False):
    handle = _mutation_handle(parent, name)
    try:
        if handle.directory != bool(directory):
            _fail("unexpected-file-type")
        information = _DispositionInformation(True)
        if not _SetInformation(handle.value, 4, ctypes.byref(information), ctypes.sizeof(information)):
            _error()
    finally:
        close(handle)


@contextmanager
def lock(handle, *, shared=False, source=False):
    if handle.directory:
        _fail("ordinary-file-required")
    if source and not shared:
        _fail("source-shared-lock-required")
    overlapped = _Overlapped()
    # Includes the SQLite PENDING/RESERVED/SHARED bytes at 0x40000000.
    if not _Lock(handle.value, 1 | (0 if shared else 2), 0, 0xFFFFFFFF, 0x7FFFFFFF, ctypes.byref(overlapped)):
        _error()
    try:
        yield
    finally:
        if not _Unlock(handle.value, 0, 0xFFFFFFFF, 0x7FFFFFFF, ctypes.byref(overlapped)):
            _error()


def platform_capabilities(path=None):
    result = {"backend": "windows", "supported_os": "Windows 10/11 x64/ARM64", "supported_filesystem": "local NTFS",
              "handle_operations": True, "private_acl": True, "process_lock": "LockFileEx",
              "directory_flush": False, "cross_windows_wsl_locking": False,
              "supported": _host_supported()}
    if path is not None:
        try:
            handle = open_root(Path(path))
            close(handle)
            result["path_supported"] = True
        except (OSError, SafetyError) as error:
            result["path_supported"], result["reason"] = False, str(error)
            result["supported"] = False
    result["secure_file_api"] = result["supported"]
    return result
