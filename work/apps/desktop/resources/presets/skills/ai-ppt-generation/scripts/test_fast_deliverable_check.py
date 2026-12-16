#!/usr/bin/env python3
"""快速档成片 P0 抽检。"""

from __future__ import annotations

import io
import unittest
import zipfile
from pathlib import Path

import fast_deliverable_check as fdc


def _minimal_pptx(*, png_bytes: bytes | None = None, slide_text: str = "正常正文") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
        )
        zf.writestr(
            "ppt/slides/slide1.xml",
            f'<?xml version="1.0"?><s><a:t>{slide_text}</a:t></s>',
        )
        if png_bytes is not None:
            zf.writestr("ppt/media/image1.png", png_bytes)
    return buf.getvalue()


class FastDeliverableCheck(unittest.TestCase):
    def test_ok_real_png(self) -> None:
        path = Path(__file__).with_name("_tmp_fast_ok.pptx")
        path.write_bytes(_minimal_pptx(png_bytes=fdc._PNG_SIG + b"rest"))
        self.addCleanup(lambda: path.unlink(missing_ok=True))
        errs, _ = fdc.check_pptx(path)
        self.assertEqual(errs, [])

    def test_fake_svg_png(self) -> None:
        path = Path(__file__).with_name("_tmp_fast_fake.pptx")
        path.write_bytes(_minimal_pptx(png_bytes=b"<svg xmlns='x'></svg>"))
        self.addCleanup(lambda: path.unlink(missing_ok=True))
        errs, _ = fdc.check_pptx(path)
        self.assertTrue(any("伪 PNG" in e for e in errs), errs)

    def test_placeholder_text(self) -> None:
        path = Path(__file__).with_name("_tmp_fast_ph.pptx")
        path.write_bytes(_minimal_pptx(slide_text="xxxx placeholder"))
        self.addCleanup(lambda: path.unlink(missing_ok=True))
        errs, _ = fdc.check_pptx(path)
        self.assertTrue(any("占位" in e for e in errs), errs)


if __name__ == "__main__":
    unittest.main()
