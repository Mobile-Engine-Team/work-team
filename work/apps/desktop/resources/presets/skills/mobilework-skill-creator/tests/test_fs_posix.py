"""POSIX 原子提交的平台路由与真实文件系统回归。"""
import ctypes
import errno
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from scripts import fs_posix as fs
from scripts.fs_types import SafetyError


class PosixRenameRoutingTests(unittest.TestCase):
    def test_platform_selects_its_native_no_replace_api(self):
        for platform, symbol, flags in (("darwin", "renameatx_np", 4), ("linux", "renameat2", 1)):
            with self.subTest(platform=platform):
                call = mock.Mock(return_value=0)
                library = SimpleNamespace(**{symbol: call})
                with mock.patch.object(fs.sys, "platform", platform), \
                        mock.patch.object(fs.ctypes, "CDLL", return_value=library) as loader:
                    self.assertTrue(fs.platform_capabilities()["no_replace_rename"])
                    fs.rename(11, "源.txt", 22, "目标.txt")
                loader.assert_called_with(None, use_errno=True)
                call.assert_called_once_with(11, os.fsencode("源.txt"), 22, os.fsencode("目标.txt"), flags)
                self.assertEqual(call.argtypes, [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint])
                self.assertIs(call.restype, ctypes.c_int)

    def test_missing_native_symbol_blocks_without_fallback(self):
        for platform, foreign in (("darwin", "renameat2"), ("linux", "renameatx_np")):
            with self.subTest(platform=platform), mock.patch.object(fs.sys, "platform", platform), \
                    mock.patch.object(fs.ctypes, "CDLL", return_value=SimpleNamespace(**{foreign: mock.Mock()})), \
                    mock.patch.object(fs.os, "rename") as ordinary, mock.patch.object(fs.os, "replace") as replace:
                self.assertFalse(fs.platform_capabilities()["no_replace_rename"])
                with self.assertRaisesRegex(SafetyError, "no-replace-rename-unavailable"):
                    fs.rename(11, "source", 22, "target")
                ordinary.assert_not_called()
                replace.assert_not_called()

    def test_unsupported_platform_does_not_load_a_foreign_api(self):
        with mock.patch.object(fs.sys, "platform", "unsupported"), mock.patch.object(fs.ctypes, "CDLL") as loader:
            self.assertFalse(fs.platform_capabilities()["no_replace_rename"])
            with self.assertRaisesRegex(SafetyError, "no-replace-rename-unavailable"):
                fs.rename(11, "source", 22, "target")
            loader.assert_not_called()

    def test_unsupported_operation_blocks_without_fallback(self):
        for platform, symbol in (("darwin", "renameatx_np"), ("linux", "renameat2")):
            for code in (errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP):
                call = mock.Mock(return_value=-1)
                with self.subTest(platform=platform, code=code), mock.patch.object(fs.sys, "platform", platform), \
                        mock.patch.object(fs.ctypes, "CDLL", return_value=SimpleNamespace(**{symbol: call})), \
                        mock.patch.object(fs.ctypes, "get_errno", return_value=code), \
                        mock.patch.object(fs.os, "rename") as ordinary, mock.patch.object(fs.os, "replace") as replace:
                    with self.assertRaisesRegex(SafetyError, "no-replace-rename-unavailable"):
                        fs.rename(11, "source", 22, "target")
                    call.assert_called_once()
                    ordinary.assert_not_called()
                    replace.assert_not_called()

    def test_existing_target_remains_a_file_exists_error(self):
        for platform, symbol in (("darwin", "renameatx_np"), ("linux", "renameat2")):
            with self.subTest(platform=platform), mock.patch.object(fs.sys, "platform", platform), \
                    mock.patch.object(fs.ctypes, "CDLL", return_value=SimpleNamespace(**{symbol: mock.Mock(return_value=-1)})), \
                    mock.patch.object(fs.ctypes, "get_errno", return_value=errno.EEXIST):
                with self.assertRaises(FileExistsError):
                    fs.rename(11, "source", 22, "target")

    def test_darwin_enotsup_is_distinct_from_eopnotsupp(self):
        with mock.patch.object(fs.sys, "platform", "darwin"), \
                mock.patch.object(fs.ctypes, "CDLL", return_value=SimpleNamespace(renameatx_np=mock.Mock(return_value=-1))), \
                mock.patch.object(fs.errno, "ENOTSUP", 45), \
                mock.patch.object(fs.errno, "EOPNOTSUPP", 102), \
                mock.patch.object(fs.ctypes, "get_errno", return_value=45), \
                mock.patch.object(fs.os, "rename") as ordinary, mock.patch.object(fs.os, "replace") as replace:
            with self.assertRaisesRegex(SafetyError, "no-replace-rename-unavailable"):
                fs.rename(11, "source", 22, "target")
            ordinary.assert_not_called()
            replace.assert_not_called()

    def test_explicit_replace_still_uses_anchored_replace(self):
        with mock.patch.object(fs.os, "replace") as replace, mock.patch.object(fs, "_no_replace_rename") as select:
            fs.rename(11, "source", 22, "target", replace=True)
            replace.assert_called_once_with("source", "target", src_dir_fd=11, dst_dir_fd=22)
            select.assert_not_called()

    def test_source_identity_is_checked_before_native_call(self):
        with mock.patch.object(fs, "lstat", return_value=SimpleNamespace(st_dev=1, st_ino=2)), \
                mock.patch.object(fs, "_no_replace_rename") as select:
            with self.assertRaisesRegex(SafetyError, "concurrent-source-change"):
                fs.rename(11, "source", 22, "target", expected_identity=(1, 3))
            select.assert_not_called()


@unittest.skipUnless(sys.platform == "darwin" or sys.platform.startswith("linux"), "需要原生 macOS 或 Linux")
class PosixNativeRenameTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=os.environ.get("MOBILEWORK_TEST_TMP"))
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.parent = fs.open_root(self.root)
        self.addCleanup(fs.close, self.parent)

    def test_create_and_rename_unicode_file(self):
        self.assertTrue(fs.platform_capabilities(self.root)["no_replace_rename"])
        handle = fs.open_file(self.parent, "原稿", writable=True, create=True, exclusive=True)
        try:
            fs.write(handle, b"validated")
            fs.flush(handle)
            identity = fs.fstat(handle)
        finally:
            fs.close(handle)
        fs.rename(self.parent, "原稿", self.parent, "成品", expected_identity=(identity.st_dev, identity.st_ino))
        self.assertFalse((self.root / "原稿").exists())
        self.assertEqual((self.root / "成品").read_bytes(), b"validated")

    def test_existing_file_is_not_overwritten(self):
        (self.root / "source").write_bytes(b"new")
        (self.root / "target").write_bytes(b"keep")
        with self.assertRaises(FileExistsError):
            fs.rename(self.parent, "source", self.parent, "target")
        self.assertEqual((self.root / "source").read_bytes(), b"new")
        self.assertEqual((self.root / "target").read_bytes(), b"keep")

    def test_existing_empty_directory_is_not_overwritten(self):
        fs.mkdir(self.parent, "source")
        fs.mkdir(self.parent, "target")
        source, target = fs.lstat(self.parent, "source"), fs.lstat(self.parent, "target")
        with self.assertRaises(FileExistsError):
            fs.rename(self.parent, "source", self.parent, "target")
        self.assertEqual(fs.lstat(self.parent, "source").st_ino, source.st_ino)
        self.assertEqual(fs.lstat(self.parent, "target").st_ino, target.st_ino)

    def test_directory_commit_preserves_contents(self):
        fs.mkdir(self.parent, "staging")
        (self.root / "staging" / "SKILL.md").write_bytes(b"skill")
        fs.rename(self.parent, "staging", self.parent, "installed")
        fs.flush(self.parent)
        self.assertFalse((self.root / "staging").exists())
        self.assertEqual((self.root / "installed" / "SKILL.md").read_bytes(), b"skill")


if __name__ == "__main__":
    unittest.main()
