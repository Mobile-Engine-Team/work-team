"""浏览器和 LibreOffice 入口：环境变量优先，找不到不安装。"""

from __future__ import annotations

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path


def _load():
    path = Path(__file__).with_name("host_runtime.py")
    spec = importlib.util.spec_from_file_location("host_runtime", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestHostRuntime(unittest.TestCase):
    def test_soffice_env_comes_first(self) -> None:
        mod = _load()
        marker = Path(__file__).with_name("_tmp_soffice_marker.exe")
        marker.write_bytes(b"")
        previous = os.environ.get("MOBILEWORK_SOFFICE_BIN")
        os.environ["MOBILEWORK_SOFFICE_BIN"] = str(marker)
        try:
            found = mod.soffice_candidates()
            self.assertEqual(found[0].resolve(), marker.resolve())
        finally:
            if previous is None:
                os.environ.pop("MOBILEWORK_SOFFICE_BIN", None)
            else:
                os.environ["MOBILEWORK_SOFFICE_BIN"] = previous
            marker.unlink(missing_ok=True)

    def test_chrome_path_wins(self) -> None:
        mod = _load()
        marker = Path(__file__).with_name("_tmp_chrome_marker.exe")
        marker.write_bytes(b"")
        previous = os.environ.get("CHROME_PATH")
        os.environ["CHROME_PATH"] = str(marker)
        try:
            found = mod.find_browser()
            self.assertIsNotNone(found)
            assert found is not None
            self.assertEqual(found.resolve(), marker.resolve())
        finally:
            if previous is None:
                os.environ.pop("CHROME_PATH", None)
            else:
                os.environ["CHROME_PATH"] = previous
            marker.unlink(missing_ok=True)

    def test_spec_covers_domestic_linux_paths(self) -> None:
        """统信/麒麟的浏览器路径必须在清单里（此前只有 /usr/bin 的四种）。"""
        mod = _load()
        paths = mod.browser_spec().get("paths")
        assert isinstance(paths, dict)
        linux = [item.lower() for item in paths.get("linux", [])]
        self.assertTrue(any("deepin-browser" in item for item in linux))
        self.assertTrue(any("kylin-browser" in item for item in linux))
        self.assertEqual(set(paths), {"win32", "darwin", "linux"})

    def test_win32_localappdata_placeholder_expands(self) -> None:
        """``${LOCALAPPDATA}`` 由清单写法展开，不靠代码里另拼路径。"""
        mod = _load()
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "Google" / "Chrome" / "Application" / "chrome.exe"
            target.parent.mkdir(parents=True)
            target.write_bytes(b"")
            previous = os.environ.get("LOCALAPPDATA")
            previous_chrome = os.environ.pop("CHROME_PATH", None)
            os.environ["LOCALAPPDATA"] = tmp
            try:
                found = mod.browser_candidates("win32")
            finally:
                if previous is None:
                    os.environ.pop("LOCALAPPDATA", None)
                else:
                    os.environ["LOCALAPPDATA"] = previous
                if previous_chrome is not None:
                    os.environ["CHROME_PATH"] = previous_chrome
            resolved = [item.resolve() for item in found]
            self.assertIn(target.resolve(), resolved)

    def test_sandbox_flags_only_outside_windows(self) -> None:
        """非 Windows 必须带沙箱开关（统信/麒麟常关 user namespace）。

        Windows 不加：沙箱正常且没有 ``/dev/shm``，保持已验证的启动行为。
        """
        mod = _load()
        self.assertEqual(mod.headless_sandbox_flags("win32"), [])
        for platform in ("linux", "darwin"):
            flags = mod.headless_sandbox_flags(platform)
            self.assertIn("--no-sandbox", flags)
            self.assertIn("--disable-dev-shm-usage", flags)

    def test_slide_audit_shares_the_same_spec(self) -> None:
        """node 侧不再另写一份候选表：改一份清单两边同时生效。"""
        source = Path(__file__).with_name("slide-audit").joinpath("slide-audit.mjs")
        text = source.read_text(encoding="utf-8")
        self.assertIn("host_browser.json", text)
        self.assertIn("sandbox_flags_non_windows", text)
        self.assertNotIn("C:\\\\Program Files\\\\Google\\\\Chrome", text)

    def test_soffice_found_in_components_root_at_runtime(self) -> None:
        """运行时布局：技能在 ~/.mobilework/skills，LibreOffice 在 components 下。

        回归：旧写法 ``parents[4]`` 在运行时指向用户主目录，随包 LibreOffice
        永远找不到，干净机器上直接判成"没有渲染后端"。
        """
        mod = _load()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            if os.name == "nt":
                so = root / "libreoffice" / "program" / "soffice.exe"
            else:
                so = root / "libreoffice" / "program" / "soffice"
            so.parent.mkdir(parents=True)
            so.write_bytes(b"")
            previous = os.environ.get("MOBILEWORK_COMPONENTS_ROOT")
            previous_bin = os.environ.pop("MOBILEWORK_SOFFICE_BIN", None)
            os.environ["MOBILEWORK_COMPONENTS_ROOT"] = tmp
            try:
                found = mod.soffice_candidates()
            finally:
                if previous is None:
                    os.environ.pop("MOBILEWORK_COMPONENTS_ROOT", None)
                else:
                    os.environ["MOBILEWORK_COMPONENTS_ROOT"] = previous
                if previous_bin is not None:
                    os.environ["MOBILEWORK_SOFFICE_BIN"] = previous_bin
            self.assertIn(so.resolve(), [item.resolve() for item in found])

    def test_components_default_roots_follow_channel_data_dirs(self) -> None:
        mod = _load()
        previous = os.environ.pop("MOBILEWORK_COMPONENTS_ROOT", None)
        try:
            roots = mod.components_roots()
        finally:
            if previous is not None:
                os.environ["MOBILEWORK_COMPONENTS_ROOT"] = previous
        home = Path.home()
        self.assertEqual(roots, [home / "cmcc" / ".mobilework" / "components", home / "cmcc" / ".mobilework_uat" / "components"])

    def test_resource_roots_walk_up_to_sidecars(self) -> None:
        """dev 布局：往上找到含 sidecars/ 的那一级，不靠固定层级数。"""
        mod = _load()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            deep = root / "presets" / "skills" / "ai-ppt-generation" / "scripts"
            deep.mkdir(parents=True)
            (root / "sidecars").mkdir()
            self.assertEqual(mod._ancestor_with_sidecars(deep), root)
            with tempfile.TemporaryDirectory() as other:
                self.assertIsNone(mod._ancestor_with_sidecars(Path(other)))


if __name__ == "__main__":
    unittest.main()
