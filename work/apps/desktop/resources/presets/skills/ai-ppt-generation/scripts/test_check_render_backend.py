"""K02：check_render_backend 契约单测（不依赖本机是否安装 LO）。"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


def _load():
    path = Path(__file__).with_name("check_render_backend.py")
    spec = importlib.util.spec_from_file_location("check_render_backend", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestCheckRenderBackend(unittest.TestCase):
    def test_candidates_returns_list(self) -> None:
        mod = _load()
        cands = mod._candidates()
        self.assertIsInstance(cands, list)

    def test_main_exit_codes(self) -> None:
        import sys

        mod = _load()
        argv = sys.argv
        try:
            sys.argv = [str(Path(__file__).with_name("check_render_backend.py"))]
            code = mod.main()
        finally:
            sys.argv = argv
        self.assertIn(code, (0, 1))


if __name__ == "__main__":
    unittest.main()
