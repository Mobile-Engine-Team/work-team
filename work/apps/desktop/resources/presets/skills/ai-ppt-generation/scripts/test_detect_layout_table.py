"""表格页不应被空白检测当成空页。"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


def load():
    path = Path(__file__).with_name("detect_layout.py")
    spec = importlib.util.spec_from_file_location("detect_layout", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


SLIDE = """<?xml version="1.0"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:graphicFrame>
      <p:xfrm>
        <a:off x="400000" y="400000"/>
        <a:ext cx="8000000" cy="5500000"/>
      </p:xfrm>
      <a:graphic><a:graphicData>
        <a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>订阅</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl>
      </a:graphicData></a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>
"""


class DetectTableBlankTests(unittest.TestCase):
    def test_table_frame_counts_as_content(self) -> None:
        mod = load()
        textboxes, images, groups, visual = mod.parse_slide_xml(SLIDE, 2, {})
        tables = [item for item in visual if item.get("type") == "table"]
        self.assertEqual(len(tables), 1)
        self.assertEqual(textboxes, [])
        issues = mod.detect_blank_areas(textboxes + images + groups + visual, 2, 5)
        self.assertEqual(issues, [])


if __name__ == "__main__":
    unittest.main()
