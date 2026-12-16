"""壳几何 SSOT 与 themes+shells 一致。"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


def load():
    path = Path(__file__).with_name("build_shell_geometry.py")
    spec = importlib.util.spec_from_file_location("build_shell_geometry", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestShellGeometry(unittest.TestCase):
    def test_ssot_matches_themes_and_shells(self) -> None:
        mod = load()
        argv = sys.argv
        try:
            sys.argv = ["build_shell_geometry.py", "--check"]
            code = mod.main()
        finally:
            sys.argv = argv
        self.assertEqual(code, 0)

    def test_six_templates_have_slot(self) -> None:
        mod = load()
        data = mod.build_all()
        for tid in mod.TEMPLATES:
            geom = data["templates"][tid]
            self.assertEqual(geom["shell"]["slot"]["width"], 1184)
            # report 槽顶 160 / 高 520（避黄绿杠）；biz/tech 132 / 548；槽底统一 680
            if tid == "report":
                self.assertEqual(geom["shell"]["slot"]["top"], 160)
                self.assertEqual(geom["shell"]["slot"]["height"], 520)
            else:
                self.assertEqual(geom["shell"]["slot"]["top"], 132)
                self.assertEqual(geom["shell"]["slot"]["height"], 548)
            self.assertEqual(geom["canvas"]["height"], 720)
            # cmext 页题上移至 top:36（壳 HTML）；其余 ≥44
            min_title_top = 36 if tid == "cmext" else 44
            self.assertGreaterEqual(geom["shell"]["title"]["top"], min_title_top)
            # 页题底边不得侵入槽顶（titleH≈字号+6）
            title_bottom = (
                geom["shell"]["title"]["top"]
                + max(34, geom["shell"]["title"]["font_size"] + 6)
            )
            self.assertLessEqual(title_bottom + 12, geom["shell"]["slot"]["top"])
            self.assertEqual(
                geom["shell"]["slot"]["top"] + geom["shell"]["slot"]["height"],
                680,
            )
            self.assertIn("primary", geom["colors"])
            # 有底图或 panel 实底均可（公众版三模板无 content.png，靠 panel）
            self.assertTrue(
                geom["assets"]["content_bg"]
                or geom["shell"]["content_bg_href"]
                or geom["colors"].get("panel")
                or tid == "custom"
            )
            self.assertGreaterEqual(geom["shell"]["bg_opacity"], 0.98)


if __name__ == "__main__":
    unittest.main()
