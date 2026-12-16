"""OPT-TE-16：coverage WARN-only、先图后 HTML、detect_layout 挂钩。"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parent


def load(name: str):
    path = SCRIPTS / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def minimal_pptx(path: Path) -> None:
    """无依赖 python-pptx 的最小可打开 PPTX（1 空白页）。"""
    slide_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        "<p:cSld><p:spTree>"
        "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>"
        "<p:grpSpPr/>"
        "</p:spTree></p:cSld>"
        "</p:sld>"
    )
    pres_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        "<p:sldIdLst><p:sldId id=\"256\" r:id=\"rId1\"/></p:sldIdLst>"
        '<p:sldSz cx="12192000" cy="6858000"/>'
        "</p:presentation>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
        "</Relationships>"
    )
    pres_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
        "</Relationships>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
        "</Types>"
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("ppt/presentation.xml", pres_xml)
        zf.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
        zf.writestr("ppt/slides/slide1.xml", slide_xml)


class TestOptTe16Gates(unittest.TestCase):
    def test_coverage_default_warn_only(self) -> None:
        gate = load("coverage_gate")
        self.assertEqual(gate.DEFAULT_ERROR_AT, 0.0)
        root = Path(tempfile.mkdtemp(prefix="cov_te16_"))
        try:
            # 足够长的源句，outline 几乎不承接 → 旧口径会 ERROR
            (root / "source.txt").write_text(
                "运行时安全治理需要统一身份认证与会话审计能力。"
                "主机基线检查覆盖补丁、账号与端口暴露面。"
                "容器镜像须扫描漏洞并阻断高危进入生产。" * 3,
                encoding="utf-8",
            )
            (root / "outline.json").write_text(
                json.dumps(
                    {
                        "pages": [
                            {
                                "title": "概述",
                                "sections": [{"points": ["统一身份", "基线检查"]}],
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            old = os.environ.pop("AIPPT_COVERAGE_MIN", None)
            try:
                errs, warns = gate.content_coverage_gate(root, None)
            finally:
                if old is not None:
                    os.environ["AIPPT_COVERAGE_MIN"] = old
            self.assertEqual(errs, [])
            self.assertEqual(warns, [])  # Agent 默认静默，不诱发放回
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_density_profile_default_baseline(self) -> None:
        old = os.environ.pop("AIPPT_DENSITY_PROFILE", None)
        try:
            # 重新加载 postprocess 片段：直接调已 import 的 density_profile 可能已缓存
            # 用独立加载避免污染其它测试
            pp = load("postprocess")
            self.assertEqual(pp.density_profile(), "baseline")
            os.environ["AIPPT_DENSITY_PROFILE"] = "dense"
            self.assertEqual(pp.density_profile(), "dense")
        finally:
            if old is None:
                os.environ.pop("AIPPT_DENSITY_PROFILE", None)
            else:
                os.environ["AIPPT_DENSITY_PROFILE"] = old

    def test_quality_images_before_html_gate(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(tempfile.mkdtemp(prefix="img_before_html_"))
        try:
            (root / "outline.json").write_text(
                json.dumps({"pages": [{"title": "甲", "type": "content"}]}, ensure_ascii=False),
                encoding="utf-8",
            )
            (root / ".temp").mkdir(parents=True)
            (root / "html_output").mkdir()
            (root / "images").mkdir()
            # plan 声明 P1 有图，选用未落盘；HTML 已写
            (root / ".temp" / "image-plan.md").write_text(
                "# 配图清单\n\n"
                "| 页码 | 主题 | 图片内容描述 | 像素比 | 文件像素 | HTML 槽位 | 状态 | 选用文件名 | 落选文件名 |\n"
                "|------|------|-------------|--------|----------|-----------|------|------------|------------|\n"
                "| 1 | 甲 | 架构 | 16/9 | 800×450 | 主图 | 已选用 | missing.png |  |\n",
                encoding="utf-8",
            )
            (root / "html_output" / "c01.html").write_text(
                '<div class="slide"><div id="slot"><p>正文</p></div></div>',
                encoding="utf-8",
            )
            (root / "user_constraints.json").write_text(
                json.dumps({"image_option": "lite"}, ensure_ascii=False),
                encoding="utf-8",
            )
            errs = mod.quality_images_before_html_errors(root)
            self.assertTrue(any("先图后 HTML" in e for e in errs), errs)

            # 落盘选用文件后应通过
            (root / "images" / "missing.png").write_bytes(
                b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
                + b"\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
                + b"\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N"
                + b"\x00\x00\x00\x00IEND\xaeB`\x82"
            )
            errs2 = mod.quality_images_before_html_errors(root)
            self.assertFalse(any("先图后 HTML" in e for e in errs2), errs2)

            plan = (root / ".temp" / "image-plan.md").read_text(encoding="utf-8")
            (root / ".temp" / "image-plan.md").write_text(
                plan.replace("已选用", "已降级").replace("missing.png", "—"),
                encoding="utf-8",
            )
            (root / "images" / "missing.png").unlink()
            errs3 = mod.quality_images_before_html_errors(root)
            self.assertFalse(any("先图后 HTML" in e for e in errs3), errs3)
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_run_detect_layout_writes_json(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(tempfile.mkdtemp(prefix="detect_layout_"))
        try:
            pptx = root / "deck.pptx"
            minimal_pptx(pptx)
            record = mod.run_detect_layout(root, pptx)
            out = root / ".temp" / "detect_layout.json"
            self.assertTrue(out.is_file())
            self.assertIn(record.get("status"), {"ok", "error"})
            # 最小 pptx 无文本，通常 ok + issues=0；缺 lxml 则为 error 且不 fail
            self.assertFalse(record.get("fail"))
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_quality_outline_completeness_rejects_thin(self) -> None:
        """OPT-TE-17：质量档禁止快速薄要点硬套。

        outline.md 由 save 发布链自动派生到 .temp/——测试同步用
        派生函数生成 md（模拟 save 后状态），再验内容页薄/厚两态。
        """
        mod = load("assemble_html_deck")
        rev = load("outline_revision")
        root = Path(tempfile.mkdtemp(prefix="q_outline_"))
        try:
            thin_pages = [
                {"title": "概述", "type": "content", "points": ["统一身份", "基线检查"]},
            ]
            (root / "outline.json").write_text(
                json.dumps({"pages": thin_pages}, ensure_ascii=False),
                encoding="utf-8",
            )
            # 模拟 save 发布链：派生 .temp/outline.md
            md = rev.write_derived_outline_md(root, thin_pages)
            self.assertIsNotNone(md)
            errs = mod.quality_outline_completeness_errors(root)
            self.assertEqual(errs, [], errs)  # md 已派生 + 有内容页 → Hard 过
            # 薄要点走 Soft WARN 通道（写作指引，不拦发布）
            warns = mod.quality_outline_soft_warns(root)
            self.assertTrue(any("120" in w or "偏薄" in w for w in warns), warns)

            pts = [
                "运行时安全治理需要统一身份认证与会话审计能力，覆盖主机、容器与跨域调用链路，并保留完整操作轨迹。",
                "主机基线检查覆盖补丁、账号与端口暴露面，并形成可复核台账与例外审批记录，按周期复测闭环。",
                "容器镜像须扫描漏洞并阻断高危进入生产，流水线门禁与人工复核并行落地，不合格制品不得放行。",
            ]
            self.assertGreaterEqual(len("".join(pts)), 120)
            rich_pages = [
                {"title": "安全治理", "type": "content", "points": pts},
            ]
            (root / "outline.json").write_text(
                json.dumps({"pages": rich_pages}, ensure_ascii=False),
                encoding="utf-8",
            )
            rev.write_derived_outline_md(root, rich_pages)
            errs2 = mod.quality_outline_completeness_errors(root)
            self.assertEqual(errs2, [], errs2)
            warns2 = mod.quality_outline_soft_warns(root)
            self.assertEqual(warns2, [], warns2)
        finally:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
