"""convert 不再调用已删除的 svg_to_pptx。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))

from postprocess import convert  # noqa: E402


class TestConvertRetired(unittest.TestCase):
    def test_convert_refuses_without_vendor(self) -> None:
        code = convert(Path("."), template="cmint", skip_quality=True)
        self.assertEqual(code, 2)
        self.assertFalse((SCRIPTS / "vendor" / "svg_to_pptx").exists())
        self.assertFalse((SCRIPTS / "vendor" / "svg_to_pptx.py").exists())


if __name__ == "__main__":
    unittest.main()
