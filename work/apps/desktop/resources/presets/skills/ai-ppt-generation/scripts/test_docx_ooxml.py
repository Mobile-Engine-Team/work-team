"""docx_ooxml：无 python-docx 的标准库解析冒烟。"""
from __future__ import annotations

import io
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from docx_ooxml import extract_docx_text_tables, parse_docx_rich

# 1x1 PNG
_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00"
    b"\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"
)
# inflate to >800 bytes for keep filter
_PNG_PAD = _PNG + (b"\x00" * 900)


def _minimal_docx(path: Path, *, with_image: bool = False) -> None:
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>你好 Word</w:t></w:r></w:p>
"""
    if with_image:
        doc_xml += """
    <w:p>
      <w:r>
        <w:drawing>
          <a:blip r:embed="rId1"/>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p><w:r><w:t>图1：测试题注说明</w:t></w:r></w:p>
"""
    doc_xml += """
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>列A</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>列B</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  </w:body>
</w:document>
"""
    content_types = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml"
    ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>
"""
    root_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>
"""
    doc_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
"""
    if with_image:
        doc_rels += (
            '  <Relationship Id="rId1" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
            'Target="media/image1.png"/>\n'
        )
    doc_rels += "</Relationships>\n"

    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        if with_image:
            zf.writestr("word/media/image1.png", _PNG_PAD)


class TestDocxOoxml(unittest.TestCase):
    def test_text_and_table_without_docx_pkg(self) -> None:
        with TemporaryDirectory() as tmp:
            docx = Path(tmp) / "a.docx"
            _minimal_docx(docx)
            text, tables = extract_docx_text_tables(
                docx,
                md_table=lambda h, r: "|".join(h),
                table_obj=lambda *a, **k: {"headers": a[2], "rows": a[3]},
            )
            self.assertIn("你好 Word", text)
            self.assertEqual(len(tables), 1)
            self.assertEqual(tables[0]["headers"], ["列A", "列B"])

    def test_rich_image_caption(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            docx = root / "b.docx"
            images = root / "images"
            images.mkdir()
            _minimal_docx(docx, with_image=True)

            def keep(p: Path) -> bool:
                return p.stat().st_size >= 800

            text, tables, imgs, descs = parse_docx_rich(
                docx,
                images,
                name_prefix="t",
                md_table=lambda h, r: "|".join(h),
                table_obj=lambda *a, **k: {},
                safe_stem=lambda s: s[:40],
                keep_extracted=keep,
            )
            self.assertIn("[image_file]", text)
            self.assertEqual(len(imgs), 1)
            self.assertTrue(any("测试题注" in v for v in descs.values()))


if __name__ == "__main__":
    unittest.main()
