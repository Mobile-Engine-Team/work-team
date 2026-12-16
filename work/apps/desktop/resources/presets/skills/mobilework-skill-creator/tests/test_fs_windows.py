"""Native Windows security and process tests; no PyYAML or third-party imports."""
from contextlib import contextmanager
import ctypes
import errno
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

if os.name == "nt":
    from scripts import fs_windows as fs
    from scripts.fs_types import SafetyError


@unittest.skipUnless(os.name == "nt", "Windows HANDLE, NTFS and ACL tests require native Windows")
class WindowsFilesystemTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ.get("MOBILEWORK_TEST_TMP"))
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    @contextmanager
    def root_handle(self):
        handle = fs.open_root(self.root)
        try:
            yield handle
        finally:
            fs.close(handle)

    def write_file(self, parent, name, data=b"original"):
        handle = fs.open_file(parent, name, writable=True, create=True, exclusive=True)
        try:
            self.assertEqual(fs.write(handle, data), len(data))
            fs.flush(handle)
        finally:
            fs.close(handle)

    def make_junction(self, name="junction"):
        outside, junction = self.root / "outside", self.root / name
        outside.mkdir(exist_ok=True)
        (outside / "sentinel").write_bytes(b"unchanged")
        junction.mkdir()
        self.addCleanup(lambda: os.rmdir(junction) if junction.exists() else None)
        substitute, display = ("\\??\\" + str(outside)).encode("utf-16-le"), str(outside).encode("utf-16-le")
        path_buffer = substitute + b"\0\0" + display + b"\0\0"
        payload = struct.pack("<IHHHHHH", 0xA0000003, 8 + len(path_buffer), 0,
                              0, len(substitute), len(substitute) + 2, len(display)) + path_buffer
        function = fs._prototype(fs.K, "DeviceIoControl", [fs.HANDLE, fs.DWORD, fs.P, fs.DWORD, fs.P, fs.DWORD, ctypes.POINTER(fs.DWORD), fs.P], fs.BOOL)
        handle = fs._CreateFile(str(junction), fs.GENERIC_WRITE, 7, None, 3, fs.BACKUP_SEMANTICS | fs.OPEN_REPARSE_POINT, None)
        if handle == fs.INVALID_HANDLE:
            self.fail("cannot open temporary junction fixture")
        try:
            returned, buffer = fs.DWORD(), ctypes.create_string_buffer(payload)
            self.assertTrue(function(handle, 0x900A4, buffer, len(payload), None, 0, ctypes.byref(returned), None), "cannot create temporary junction fixture")
        finally:
            fs._CloseHandle(handle)
        return junction, outside

    def test_capabilities_accept_local_ntfs(self):
        capabilities = fs.platform_capabilities(self.root)
        self.assertTrue(capabilities["supported"])
        self.assertTrue(capabilities["path_supported"])
        self.assertFalse(capabilities["cross_windows_wsl_locking"])

    def test_host_gate_accepts_windows_10_and_11(self):
        for architecture in (9, 12):
            def native_information(pointer):
                ctypes.cast(pointer, ctypes.POINTER(fs._SystemInformation)).contents.architecture = architecture

            for build in (10240, 19044, 19045, 22000, 26100):
                version = SimpleNamespace(major=10, minor=0, build=build, product_type=1)
                with self.subTest(architecture=architecture, build=build), \
                        mock.patch.object(fs, '_NativeSystemInformation', side_effect=native_information), \
                        mock.patch.object(fs.sys, 'getwindowsversion', return_value=version):
                    self.assertTrue(fs.platform_capabilities(self.root)['secure_file_api'])
                    with self.root_handle() as parent:
                        self.write_file(parent, f'{architecture}-{build}', b'version-gate-accepted')

    def test_host_gate_rejects_unsupported_architecture_and_python_bitness(self):
        for architecture, pointer_size in ((0, 4), (9, 4), (12, 4), (5, 8), (6, 8), (65535, 8)):
            def native_information(pointer):
                ctypes.cast(pointer, ctypes.POINTER(fs._SystemInformation)).contents.architecture = architecture

            with self.subTest(architecture=architecture, pointer_size=pointer_size), \
                    mock.patch.object(fs, '_NativeSystemInformation', side_effect=native_information), \
                    mock.patch.object(fs.ctypes, 'sizeof', return_value=pointer_size):
                with self.assertRaisesRegex(SafetyError, 'windows-10-or-11-x64-or-arm64-required'):
                    fs.open_root(self.root)

    def test_host_gate_rejects_server_and_other_windows_versions(self):
        for major,minor,build,product_type in ((10,0,26100,3),(10,0,26100,2),(10,0,10239,1),(6,1,7601,1),(6,3,9600,1),(10,1,26200,1)):
            version=SimpleNamespace(major=major,minor=minor,build=build,product_type=product_type)
            with self.subTest(version=version),mock.patch.object(fs.sys,'getwindowsversion',return_value=version):
                self.assertFalse(fs.platform_capabilities()['secure_file_api'])
                with self.assertRaisesRegex(SafetyError,'windows-10-or-11-x64-or-arm64-required'):
                    fs.open_root(self.root)

    def test_create_read_enumerate_unicode_and_remove(self):
        with self.root_handle() as parent:
            fs.mkdir(parent, "目录")
            child = fs.open_dir(parent, "目录")
            try:
                self.write_file(child, "input.txt", b"abc")
                handle = fs.open_file(child, "input.txt")
                try:
                    self.assertEqual(fs.read(handle, 2), b"ab")
                    fs.seek(handle, 0)
                    self.assertEqual(fs.read(handle, 20), b"abc")
                    self.assertEqual(fs.fstat(handle).st_size, 3)
                finally:
                    fs.close(handle)
                self.assertEqual(fs.names(child), ["input.txt"])
                self.assertEqual(fs.names(child), ["input.txt"])
                fs.remove(child, "input.txt")
            finally:
                fs.close(child)
            fs.remove(parent, "目录", directory=True)
            self.assertEqual(fs.names(parent), [])

    def test_creation_never_truncates_existing_data(self):
        with self.root_handle() as parent:
            self.write_file(parent, "data")
            handle = fs.open_file(parent, "data", writable=True, create=True)
            try:
                self.assertEqual(fs.read(handle, 50), b"original")
            finally:
                fs.close(handle)
            with self.assertRaises(FileExistsError):
                fs.open_file(parent, "data", writable=True, create=True, exclusive=True)
            with self.assertRaises(FileExistsError):
                fs.mkdir(parent, "data")
        self.assertEqual((self.root / "data").read_bytes(), b"original")

    def test_missing_paths_preserve_exception_type_without_name(self):
        name = "sk-" + "a9" * 20
        with self.root_handle() as parent:
            for action in (lambda: fs.lstat(parent, name), lambda: fs.open_file(parent, name), lambda: fs.open_dir(parent, name)):
                with self.assertRaises(FileNotFoundError) as caught:
                    action()
                self.assertEqual(caught.exception.errno, errno.ENOENT)
                self.assertNotIn(name, str(caught.exception))
                self.assertIsNone(caught.exception.filename)

    def test_rejects_ads_devices_short_names_and_ambiguous_names(self):
        with self.root_handle() as parent:
            for name in ("x:stream", "CON", "NUL.txt", "COM1", "LPT².txt", "CONOUT$", "foo.", "foo ", " lead", "SHORT~1", "..", "a\\b", "a/b", "x\x00y", "bad\ud800"):
                with self.subTest(name_kind=len(name)), self.assertRaises(SafetyError):
                    fs.open_file(parent, name, writable=True, create=True)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_rejects_unc_device_relative_and_traversal_roots(self):
        for path in ("\\\\server\\share", "\\\\?\\C:\\", "\\\\.\\C:", "C:relative", "C:\\a\\..\\b", "C:\\a\\.\\b"):
            with self.subTest(path_kind=len(path)), self.assertRaises(SafetyError):
                fs.open_root(path)

    def test_case_alias_has_same_identity_and_cannot_replace_itself(self):
        with self.root_handle() as parent:
            self.write_file(parent, "MixedCase.txt")
            first, second = fs.lstat(parent, "MixedCase.txt"), fs.lstat(parent, "mixedcase.TXT")
            self.assertEqual((first.st_dev, first.st_ino), (second.st_dev, second.st_ino))
            with self.assertRaises(SafetyError):
                fs.rename(parent, "MixedCase.txt", parent, "mixedcase.TXT", replace=True)
        self.assertEqual((self.root / "MixedCase.txt").read_bytes(), b"original")

    def test_rejects_hardlinks_on_open_and_stat(self):
        (self.root / "original").write_bytes(b"unchanged")
        os.link(self.root / "original", self.root / "linked")
        with self.root_handle() as parent:
            for action in (lambda: fs.open_file(parent, "linked"), lambda: fs.lstat(parent, "original"),
                           lambda: fs.rename(parent, "linked", parent, "output"), lambda: fs.remove(parent, "linked")):
                with self.assertRaises(SafetyError):
                    action()
        self.assertEqual((self.root / "original").read_bytes(), b"unchanged")

    def test_rejects_junction_root_ancestor_and_leaf(self):
        junction, outside = self.make_junction()
        (outside / "child").mkdir()
        for path in (junction, junction / "child"):
            with self.assertRaises(SafetyError):
                fs.open_root(path)
        with self.root_handle() as parent:
            for action in (lambda: fs.open_dir(parent, junction.name), lambda: fs.lstat(parent, junction.name),
                           lambda: fs.remove(parent, junction.name, directory=True),
                           lambda: fs.rename(parent, junction.name, parent, "renamed")):
                with self.assertRaises(SafetyError):
                    action()
        self.assertEqual((outside / "sentinel").read_bytes(), b"unchanged")

    def test_rejects_native_file_symlink(self):
        (self.root / "original").write_bytes(b"unchanged")
        try:
            (self.root / "linked").symlink_to(self.root / "original")
        except OSError as error:
            if error.winerror == 1314:
                self.skipTest("native symlink creation privilege unavailable")
            raise
        with self.root_handle() as parent:
            with self.assertRaises(SafetyError):
                fs.open_file(parent, "linked")
            with self.assertRaises(SafetyError):
                fs.lstat(parent, "linked")
        self.assertEqual((self.root / "original").read_bytes(), b"unchanged")

    def test_child_keeps_ancestors_pinned_after_parent_close(self):
        (self.root / "parent").mkdir()
        (self.root / "parent" / "child").mkdir()
        root = fs.open_root(self.root)
        parent = fs.open_dir(root, "parent")
        child = fs.open_dir(parent, "child")
        fs.close(parent)
        fs.close(root)
        try:
            with self.assertRaises(OSError):
                os.rename(self.root / "parent", self.root / "moved")
            self.write_file(child, "data")
        finally:
            fs.close(child)
        os.rename(self.root / "parent", self.root / "moved")
        self.assertEqual((self.root / "moved" / "child" / "data").read_bytes(), b"original")

    def test_parent_changed_to_junction_at_open_does_not_escape(self):
        parent_path, outside = self.root / "parent", self.root / "outside"
        parent_path.mkdir()
        outside.mkdir()
        (outside / "sentinel").write_bytes(b"unchanged")
        substitute, display = ("\\??\\" + str(outside)).encode("utf-16-le"), str(outside).encode("utf-16-le")
        paths = substitute + b"\0\0" + display + b"\0\0"
        payload = struct.pack("<IHHHHHH", 0xA0000003, 8 + len(paths), 0, 0, len(substitute), len(substitute) + 2, len(display)) + paths
        control = fs._prototype(fs.K, "DeviceIoControl", [fs.HANDLE, fs.DWORD, fs.P, fs.DWORD, fs.P, fs.DWORD, ctypes.POINTER(fs.DWORD), fs.P], fs.BOOL)
        with self.root_handle() as root:
            parent = fs.open_dir(root, "parent")
            attack = fs._CreateFile(str(parent_path), fs.GENERIC_WRITE, 7, None, 3, fs.BACKUP_SEMANTICS | fs.OPEN_REPARSE_POINT, None)
            self.assertNotEqual(attack, fs.INVALID_HANDLE)
            original = fs._NtCreateFile
            changed = False
            def interleave(*args):
                nonlocal changed
                buffer, returned = ctypes.create_string_buffer(payload), fs.DWORD()
                self.assertTrue(control(attack, 0x900A4, buffer, len(payload), None, 0, ctypes.byref(returned), None))
                changed = True
                return original(*args)
            try:
                with mock.patch.object(fs, "_NtCreateFile", side_effect=interleave):
                    try:
                        handle = fs.open_file(parent, "escaped", writable=True, create=True, exclusive=True)
                    except (OSError, SafetyError):
                        pass
                    else:
                        fs.close(handle)
                self.assertTrue(changed)
                self.assertFalse((outside / "escaped").exists())
                self.assertEqual((outside / "sentinel").read_bytes(), b"unchanged")
            finally:
                if changed:
                    payload = struct.pack("<IHH", 0xA0000003, 0, 0)
                    buffer, returned = ctypes.create_string_buffer(payload), fs.DWORD()
                    self.assertTrue(control(attack, 0x900AC, buffer, len(payload), None, 0, ctypes.byref(returned), None))
                fs._CloseHandle(attack)
                fs.close(parent)

    def test_directory_handle_does_not_block_child_creation(self):
        with self.root_handle() as parent:
            (self.root / "external").write_bytes(b"external")
            self.assertEqual(fs.names(parent), ["external"])

    def test_target_parent_changed_to_junction_at_rename_does_not_escape(self):
        destination, outside = self.root / "destination", self.root / "outside"
        destination.mkdir()
        outside.mkdir()
        (outside / "sentinel").write_bytes(b"unchanged")
        substitute, display = ("\\??\\" + str(outside)).encode("utf-16-le"), str(outside).encode("utf-16-le")
        paths = substitute + b"\0\0" + display + b"\0\0"
        payload = struct.pack("<IHHHHHH", 0xA0000003, 8 + len(paths), 0, 0, len(substitute), len(substitute) + 2, len(display)) + paths
        control = fs._prototype(fs.K, "DeviceIoControl", [fs.HANDLE, fs.DWORD, fs.P, fs.DWORD, fs.P, fs.DWORD, ctypes.POINTER(fs.DWORD), fs.P], fs.BOOL)
        with self.root_handle() as parent:
            self.write_file(parent, "source")
            target = fs.open_dir(parent, "destination")
            attack = fs._CreateFile(str(destination), fs.GENERIC_WRITE, 7, None, 3, fs.BACKUP_SEMANTICS | fs.OPEN_REPARSE_POINT, None)
            self.assertNotEqual(attack, fs.INVALID_HANDLE)
            original, changed = fs._NtSetInformation, False
            def interleave(*args):
                nonlocal changed
                buffer, returned = ctypes.create_string_buffer(payload), fs.DWORD()
                self.assertTrue(control(attack, 0x900A4, buffer, len(payload), None, 0, ctypes.byref(returned), None))
                changed = True
                return original(*args)
            try:
                with mock.patch.object(fs, "_NtSetInformation", side_effect=interleave):
                    try:
                        fs.rename(parent, "source", target, "escaped")
                    except (OSError, SafetyError):
                        pass
                self.assertTrue(changed)
                self.assertFalse((outside / "escaped").exists())
                self.assertEqual((outside / "sentinel").read_bytes(), b"unchanged")
            finally:
                if changed:
                    payload = struct.pack("<IHH", 0xA0000003, 0, 0)
                    buffer, returned = ctypes.create_string_buffer(payload), fs.DWORD()
                    self.assertTrue(control(attack, 0x900AC, buffer, len(payload), None, 0, ctypes.byref(returned), None))
                fs._CloseHandle(attack)
                fs.close(target)

    def test_rename_is_anchored_identity_checked_and_non_overwriting(self):
        with self.root_handle() as parent:
            fs.mkdir(parent, "destination")
            destination = fs.open_dir(parent, "destination")
            try:
                self.write_file(parent, "source")
                self.write_file(destination, "taken", b"keep")
                identity = fs.lstat(parent, "source")
                with self.assertRaises(SafetyError):
                    fs.rename(parent, "source", destination, "new", expected_identity=(0, 0))
                with self.assertRaises(FileExistsError):
                    fs.rename(parent, "source", destination, "taken")
                fs.rename(parent, "source", destination, "new", expected_identity=(identity.st_dev, identity.st_ino))
                self.assertEqual((self.root / "destination" / "new").read_bytes(), b"original")
                self.assertEqual((self.root / "destination" / "taken").read_bytes(), b"keep")
            finally:
                fs.close(destination)

    def test_rename_refuses_target_created_at_commit_boundary(self):
        with self.root_handle() as parent:
            self.write_file(parent, "source")
            original = fs._NtSetInformation
            def interleave(*args):
                (self.root / "target").write_bytes(b"concurrent")
                return original(*args)
            with mock.patch.object(fs, "_NtSetInformation", side_effect=interleave):
                with self.assertRaises(FileExistsError):
                    fs.rename(parent, "source", parent, "target")
        self.assertEqual((self.root / "target").read_bytes(), b"concurrent")
        self.assertEqual((self.root / "source").read_bytes(), b"original")

    def test_replace_preserves_source_contents(self):
        with self.root_handle() as parent:
            self.write_file(parent, "source", b"replacement")
            self.write_file(parent, "target", b"old")
            fs.rename(parent, "source", parent, "target", replace=True)
            fs.mkdir(parent, "directory")
            self.write_file(parent, "source")
            with self.assertRaises(FileExistsError):
                fs.rename(parent, "source", parent, "directory", replace=True)
        self.assertEqual((self.root / "target").read_bytes(), b"replacement")

    def test_directory_rename_and_nonempty_remove(self):
        with self.root_handle() as parent:
            fs.mkdir(parent, "source")
            fs.rename(parent, "source", parent, "target")
            child = fs.open_dir(parent, "target")
            try:
                self.write_file(child, "data")
            finally:
                fs.close(child)
            with self.assertRaises(OSError) as caught:
                fs.remove(parent, "target", directory=True)
            self.assertEqual(caught.exception.errno, errno.ENOTEMPTY)

    def test_private_acl_and_noninheritable_handles(self):
        get_security = fs._prototype(fs.A, "GetSecurityInfo", [fs.HANDLE, ctypes.c_int, fs.DWORD, fs.P, fs.P, fs.P, fs.P, ctypes.POINTER(fs.P)], fs.DWORD)
        as_string = fs._prototype(fs.A, "ConvertSecurityDescriptorToStringSecurityDescriptorW", [fs.P, fs.DWORD, fs.DWORD, ctypes.POINTER(fs.W.LPWSTR), ctypes.POINTER(fs.DWORD)], fs.BOOL)
        handle_info = fs._prototype(fs.K, "GetHandleInformation", [fs.HANDLE, ctypes.POINTER(fs.DWORD)], fs.BOOL)
        with self.root_handle() as parent:
            fs.mkdir(parent, "private")
            directory = fs.open_dir(parent, "private")
            file = fs.open_file(directory, "data", writable=True, create=True, exclusive=True)
            try:
                for handle in (directory, file):
                    descriptor, output, flags = fs.P(), fs.W.LPWSTR(), fs.DWORD()
                    self.assertEqual(get_security(handle.value, 1, 5, None, None, None, None, ctypes.byref(descriptor)), 0)
                    try:
                        self.assertTrue(as_string(descriptor, 1, 5, ctypes.byref(output), None))
                        try:
                            sddl = output.value
                            self.assertIn("D:P", sddl)
                            self.assertEqual(sddl.count("(A;"), 2)
                            self.assertIn(";;;SY)", sddl)
                            self.assertIn(";;;" + fs._current_sid() + ")", sddl)
                            self.assertNotIn(";;;WD)", sddl)
                        finally:
                            fs._LocalFree(ctypes.cast(output, fs.P))
                    finally:
                        fs._LocalFree(descriptor)
                    self.assertTrue(handle_info(handle.value, ctypes.byref(flags)))
                    self.assertEqual(flags.value & 1, 0)
            finally:
                fs.close(file)
                fs.close(directory)

    def test_immutable_source_denies_live_writer_and_replacement(self):
        with self.root_handle() as parent:
            self.write_file(parent, "source")
            source = fs.open_file(parent, "source", source=True)
            try:
                with self.assertRaises(BlockingIOError):
                    fs.open_file(parent, "source", writable=True)
                with self.assertRaises(BlockingIOError):
                    fs.rename(parent, "source", parent, "moved")
            finally:
                fs.close(source)

    def test_shared_locks_allow_readers_and_block_writer(self):
        with self.root_handle() as parent:
            self.write_file(parent, "lock")
            first, second = fs.open_file(parent, "lock"), fs.open_file(parent, "lock")
            try:
                with fs.lock(first, shared=True, source=True):
                    with fs.lock(second, shared=True, source=True):
                        pass
                    with self.assertRaises(BlockingIOError):
                        with fs.lock(second):
                            pass
                with fs.lock(second):
                    pass
            finally:
                fs.close(first)
                fs.close(second)

    def test_source_lock_conflicts_with_sqlite_reserved_byte(self):
        connection = sqlite3.connect(self.root / "usage.sqlite", timeout=0)
        self.addCleanup(connection.close)
        connection.execute("CREATE TABLE usage (id INTEGER)")
        connection.commit()
        connection.execute("BEGIN IMMEDIATE")
        with self.root_handle() as parent:
            source = fs.open_file(parent, "usage.sqlite")
            try:
                with self.assertRaises(BlockingIOError):
                    with fs.lock(source, shared=True, source=True):
                        pass
                connection.rollback()
                with fs.lock(source, shared=True, source=True):
                    with self.assertRaises(sqlite3.OperationalError):
                        connection.execute("BEGIN IMMEDIATE")
            finally:
                fs.close(source)

    def test_nonblocking_process_lock_and_exit_release(self):
        (self.root / "lock").write_bytes(b"")
        code = "from scripts import fs_windows as f; from pathlib import Path; import sys; p=f.open_root(Path(sys.argv[1])); h=f.open_file(p,'lock',writable=True); c=f.lock(h); c.__enter__(); print('locked',flush=True); sys.stdin.read(1)"
        child = subprocess.Popen([sys.executable, "-B", "-c", code, str(self.root)], cwd=Path(__file__).resolve().parents[1],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            with self.root_handle() as parent:
                handle = fs.open_file(parent, "lock", writable=True)
                try:
                    with self.assertRaises(BlockingIOError):
                        with fs.lock(handle):
                            pass
                    child.kill()
                    child.wait(timeout=10)
                    # LockFileEx documents that OS cleanup after process exit
                    # may be delayed. Observe that specific transition within
                    # a fixed bound; do not retry any other failure or the busy
                    # assertion while the child is alive.
                    started, deadline_seconds = time.monotonic(), 3.0
                    deadline, attempts, acquired = started + deadline_seconds, 0, False
                    while time.monotonic() < deadline:
                        attempts += 1
                        try:
                            with fs.lock(handle):
                                pass
                        except BlockingIOError:
                            remaining = deadline - time.monotonic()
                            if remaining > 0:
                                time.sleep(min(0.02, remaining))
                        else:
                            acquired = True
                            break
                    elapsed = time.monotonic() - started
                    print(f"WINDOWS_LOCK_EXIT_RELEASE elapsed_ms={elapsed * 1000:.3f} "
                          f"attempts={attempts} deadline_ms={deadline_seconds * 1000:.0f} "
                          f"acquired={acquired}", flush=True)
                    self.assertTrue(acquired and elapsed <= deadline_seconds,
                                    f"OS lock release deadline exceeded: {elapsed:.3f}s, {attempts} attempts")
                finally:
                    fs.close(handle)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=10)
            for stream in (child.stdin, child.stdout, child.stderr):
                stream.close()

    def test_handle_lifetime_has_no_leak(self):
        count = fs._prototype(fs.K, "GetProcessHandleCount", [fs.HANDLE, ctypes.POINTER(fs.DWORD)], fs.BOOL)
        before, after = fs.DWORD(), fs.DWORD()
        self.assertTrue(count(fs._CurrentProcess(), ctypes.byref(before)))
        for _ in range(30):
            root = fs.open_root(self.root)
            copy = fs.duplicate(root)
            fs.close(root)
            self.assertEqual(fs.names(copy), [])
            fs.close(copy)
        self.assertTrue(count(fs._CurrentProcess(), ctypes.byref(after)))
        self.assertLessEqual(after.value, before.value + 1)


if __name__ == "__main__":
    unittest.main()
