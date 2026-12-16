"""F-96 remount: 错挂图按 img_desc 关键词迁到最佳页。"""
from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import postprocess as pp


class TestAutofixRemount(unittest.TestCase):
    def test_market_image_moves_off_background_page(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="aippt_remount_"))
        try:
            (root / "images").mkdir()
            name1 = "chart_market.png"
            name2 = "chart_compete.png"
            (root / "images" / name1).write_bytes(b"\x89PNG\r\n\x1a\n")
            (root / "images" / name2).write_bytes(b"\x89PNG\r\n\x1a\n")
            (root / "img_desc.json").write_text(
                json.dumps(
                    {
                        name1: {
                            "desc": "全球与中国智能语音及转写市场规模增长示意",
                            "desc_source": "filename",
                        },
                        name2: {
                            "desc": "语音转写主要厂商竞争格局与技术布局示意",
                            "desc_source": "filename",
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            pages = [
                {
                    "title": "行业背景与发展动力",
                    "page_motif": "statement",
                    "images": [f"images/{name1}"],
                    "sections": [
                        {
                            "section_title": "技术底座",
                            "points": ["深度学习推动识别准确率"],
                        },
                        {
                            "section_title": "竞争初态",
                            "points": ["头部厂商占据主导"],
                        },
                    ],
                },
                {
                    "title": "全球与中国市场规模",
                    "page_motif": "compare",
                    "sections": [
                        {
                            "section_title": "全球市场",
                            "points": ["2023年销售额约40亿元", "CAGR约4.5%"],
                        },
                        {
                            "section_title": "中国市场",
                            "points": ["智能语音规模341亿元", "年均复合约22.79%"],
                        },
                    ],
                },
                {
                    "title": "应用落地：政务会议",
                    "page_motif": "photo",
                    "images": [f"images/{name2}"],
                    "sections": [
                        {
                            "section_title": "政务",
                            "points": ["实时转写减轻秘书负担"],
                        }
                    ],
                },
                {
                    "title": "竞争格局：五类厂商对照",
                    "page_motif": "icon_grid",
                    "sections": [
                        {
                            "section_title": "科大讯飞",
                            "points": ["高精度低延迟", "会议教育庭审"],
                        },
                        {
                            "section_title": "云厂商",
                            "points": ["多语言方言", "技术布局完善"],
                        },
                    ],
                },
            ]
            notes: list[str] = []
            pp._autofix_remount_mismatched_images(root, pages, notes)
            self.assertNotIn(name1, pp.page_hung_image_names(pages[0]))
            self.assertIn(name1, pp.page_hung_image_names(pages[1]))
            self.assertNotIn(name2, pp.page_hung_image_names(pages[2]))
            self.assertIn(name2, pp.page_hung_image_names(pages[3]))
            self.assertTrue(any("remount" in n for n in notes))
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_weak_match_moves_to_better_page(self) -> None:
        """通用词「语音/转写」弱匹配时，仍迁到命中更高的竞争页。"""
        root = Path(tempfile.mkdtemp(prefix="aippt_remount2_"))
        try:
            (root / "images").mkdir()
            name = "compete.png"
            (root / "images" / name).write_bytes(b"\x89PNG\r\n\x1a\n")
            (root / "img_desc.json").write_text(
                json.dumps(
                    {
                        name: {
                            "desc": "语音转写主要厂商竞争格局与技术布局示意",
                            "desc_source": "filename",
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            pages = [
                {
                    "title": "应用落地：政务会议与在线教育",
                    "page_motif": "photo",
                    "images": [f"images/{name}"],
                    "sections": [
                        {
                            "section_title": "政务会议",
                            "points": ["语音转写减轻秘书负担", "实时转写留痕"],
                        }
                    ],
                },
                {
                    "title": "竞争格局：五类厂商对照",
                    "page_motif": "icon_grid",
                    "sections": [
                        {
                            "section_title": "科大讯飞",
                            "points": ["厂商竞争格局", "技术布局完善"],
                        },
                        {
                            "section_title": "云厂商",
                            "points": ["主要厂商对照", "竞争与布局"],
                        },
                    ],
                },
            ]
            notes: list[str] = []
            pp._autofix_remount_mismatched_images(root, pages, notes)
            self.assertNotIn(name, pp.page_hung_image_names(pages[0]))
            self.assertIn(name, pp.page_hung_image_names(pages[1]))
        finally:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
