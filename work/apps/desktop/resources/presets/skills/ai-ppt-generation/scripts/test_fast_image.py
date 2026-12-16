"""快速档配方变量和配图清单。不启动浏览器，不生成图片。"""

from __future__ import annotations

import importlib.util
import json
import shutil
import unittest
from pathlib import Path


def load(name: str):
    path = Path(__file__).with_name(f"{name}.py")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


SHELL = """<div class="slide"><p class="title">标题</p><div id="slot">{slot}</div><div class="page-no">01</div></div>"""

RANGES = {
    "Sharp": {"card": 4, "tag": 0, "frame": 0, "pad": (13, 19), "gap": (13, 26), "block": (32, 45)},
    "Soft": {"card": 13, "tag": 6, "frame": 10, "pad": (19, 26), "gap": (19, 32), "block": (45, 64)},
    "Rounded": {"card": 26, "tag": 13, "frame": 19, "pad": (26, 38), "gap": (32, 51), "block": (64, 90)},
    "Pill": {"card": 38, "tag": 18, "frame": 32, "pad": (32, 51), "gap": (38, 64), "block": (77, 115)},
}


class TestFastRecipe(unittest.TestCase):
    def test_metrics_stay_inside_the_table(self) -> None:
        mod = load("fast_recipe")
        for name, bounds in RANGES.items():
            item = mod.METRICS[name]
            self.assertEqual(item["card"], bounds["card"])
            self.assertEqual(item["tag"], bounds["tag"])
            self.assertEqual(item["frame"], bounds["frame"])
            for key in ("pad", "gap", "block"):
                low, high = bounds[key]
                self.assertGreaterEqual(item[key], low)
                self.assertLessEqual(item[key], high)

    def test_stamp_rewrites_soft_declaration(self) -> None:
        mod = load("fast_recipe")
        html = '<div data-recipe="Soft" style="--card-r:13px;--tag-r:6px;--frame-r:10px;--pad:22px;--gap:24px;--block:54px;display:grid">'
        stamped = mod.stamp_html(html, "Sharp")
        self.assertIn('data-recipe="Sharp"', stamped)
        self.assertIn("--card-r:4px", stamped)
        self.assertIn("--gap:19px", stamped)
        self.assertNotIn("--card-r:13px", stamped)

    def test_stamp_leaves_html_without_recipe(self) -> None:
        mod = load("fast_recipe")
        html = "<b>01</b>"
        self.assertEqual(mod.stamp_html(html, "Pill"), html)


class TestImagePlan(unittest.TestCase):
    def test_places_every_readable_ratio(self) -> None:
        mod = load("image_plan")
        self.assertEqual(mod.match_slot(400, 300)[:2], ("图文对开", "400/300"))
        self.assertEqual(mod.match_slot(1920, 1080)[:2], ("主图", "1920/1080"))
        self.assertEqual(mod.match_slot(1500, 1000)[:2], ("图文对开", "1500/1000"))
        self.assertEqual(mod.match_slot(100, 100)[:2], ("双栏", "100/100"))
        self.assertEqual(mod.match_slot(820, 600)[:2], ("图文对开", "820/600"))
        self.assertEqual(mod.match_slot(2940, 1120)[:2], ("主图", "2940/1120"))
        self.assertIsNone(mod.match_slot(0, 10))

    def test_sparse_keeps_two_topic_matches_and_names_rejects(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "基站机房"}, {"title": "会议室"}, {"title": "食堂"}]
        images = [
            {"name": "room.png", "width": 400, "height": 300, "desc": "基站机房外景"},
            {"name": "meet.png", "width": 1500, "height": 1000, "desc": "会议室全景"},
            {"name": "wide.png", "width": 1920, "height": 1080, "desc": "食堂窗口"},
            {"name": "square.png", "width": 100, "height": 100, "desc": "基站机房特写"},
        ]
        note, rows = mod.plan_rows(pages, images, "精简配图 + 候选")
        self.assertNotIn("生成", note)
        self.assertEqual([row["page"] for row in rows], [1, 2])
        self.assertEqual(rows[0]["file"], "room.png")
        self.assertEqual(rows[0]["slot"], "图文对开")
        self.assertNotIn("square.png", rows[0]["rejected"])
        self.assertEqual(rows[1]["file"], "meet.png")
        files = {row["file"] for row in rows}
        self.assertNotIn("wide.png", files)

    def test_many_prefers_topic_match_then_weak(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "基站"}, {"title": "无关页"}]
        images = [{"name": "site.png", "width": 1920, "height": 1080, "desc": "基站铁塔"}]
        _note, rows = mod.plan_rows(pages, images, "适合放图的页各 1 张")
        # 仅一张图：优先挂有关键词的第 1 页；第 2 页无剩余图
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["page"], 1)
        self.assertEqual(rows[0]["slot"], "主图")
        self.assertEqual(rows[0]["rejected"], "")
        self.assertEqual(rows[0]["status"], "已选用")
        self.assertEqual(rows[0]["ratio"], "1920/1080")

    def test_zero_keyword_still_hangs_fail_open(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "市场概况"}, {"title": "竞争格局"}]
        images = [
            {"name": "a.png", "width": 800, "height": 600, "desc": "办公大楼外景"},
            {"name": "b.png", "width": 1200, "height": 800, "desc": "数据中心机柜"},
        ]
        note, rows = mod.plan_rows(pages, images, "适合放图的页各 1 张")
        self.assertEqual(len(rows), 2)
        self.assertTrue(all("弱匹配" in str(r["status"]) for r in rows))
        self.assertIn("弱匹配", note)
        self.assertEqual({r["file"] for r in rows}, {"a.png", "b.png"})

    def test_wide_screenshot_is_kept(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "提交代码"}]
        images = [{"name": "hosts.png", "width": 2940, "height": 1120, "desc": "提交代码 hosts 界面"}]
        note, rows = mod.plan_rows(pages, images, "适合放图的页各 1 张")
        self.assertIn("宽高比", note)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["slot"], "主图")
        self.assertEqual(rows[0]["ratio"], "2940/1120")
        self.assertEqual(rows[0]["file"], "hosts.png")

    def test_adjacent_wide_pages_are_not_both_hero(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "提交代码"}, {"title": "上传镜像"}]
        images = [
            {"name": "a.png", "width": 2940, "height": 1120, "desc": "提交代码 hosts 界面"},
            {"name": "b.png", "width": 2940, "height": 1032, "desc": "上传镜像 docker 登录"},
        ]
        _note, rows = mod.plan_rows(pages, images, "适合放图的页各 1 张")
        self.assertEqual([row["slot"] for row in rows], ["主图", "图文对开"])

    def test_none_option_writes_no_image_row(self) -> None:
        mod = load("image_plan")
        note, rows = mod.plan_rows([{"title": "甲"}], [{"name": "a.png", "width": 400, "height": 300, "desc": "甲"}], "不需要")
        self.assertEqual(rows, [])
        self.assertIn("不配图", note)

    def test_candidate_lists_same_slot_rejects(self) -> None:
        mod = load("image_plan")
        pages = [{"title": "机房"}]
        images = [
            {"name": "a.png", "width": 400, "height": 300, "desc": "机房主机"},
            {"name": "b.png", "width": 800, "height": 600, "desc": "机房走廊"},
        ]
        _note, rows = mod.plan_rows(pages, images, "多配图 + 候选")
        self.assertEqual(len(rows), 1)
        self.assertIn("b.png", rows[0]["rejected"])
        self.assertNotIn(rows[0]["file"], rows[0]["rejected"])


class TestApplyImagePlan(unittest.TestCase):
    def test_short_plan_table_writes_outline_images(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(__file__).with_name("_tmp_apply_plan")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "images").mkdir()
        png = root / "images" / "market.png"
        png.write_bytes(
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
            b"\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00"
            b"\x00\x0cIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18"
            b"\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        (root / ".temp").mkdir()
        (root / ".temp" / "image-plan.md").write_text(
            "# 配图\n\n"
            "| 页 | 槽位 | 来源 | 图片 | 状态 |\n"
            "|----|------|------|------|------|\n"
            "| P3 市场规模 | 配图 | 材料图 | ../images/market.png | 已挂 |\n",
            encoding="utf-8",
        )
        pages = [
            {"page_type": "cover", "title": "封面"},
            {"page_type": "toc", "title": "目录"},
            {"page_type": "content", "page_motif": "kpi", "title": "市场规模", "images": []},
        ]
        notes = mod.apply_image_plan_to_outline(root, pages)
        self.assertTrue(any("market.png" in n for n in notes))
        self.assertEqual(pages[2]["images"], ["../images/market.png"])
        shutil.rmtree(root)

    def test_fail_open_hangs_when_plan_empty(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(__file__).with_name("_tmp_fail_open_hang")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "images").mkdir()
        (root / "images" / "a.png").write_bytes(b"x")
        (root / "images" / "b.png").write_bytes(b"y")
        pages = [
            {"page_type": "cover", "title": "封面"},
            {"page_type": "content", "page_motif": "compare", "title": "甲", "images": []},
            {"page_type": "content", "page_motif": "statement", "title": "乙", "images": []},
        ]
        notes = mod.fail_open_hang_material_images(root, pages, "multi")
        self.assertEqual(len(notes), 2)
        self.assertTrue(pages[1]["images"])
        self.assertTrue(pages[2]["images"])
        shutil.rmtree(root)

    def test_fail_open_fills_remaining_when_partial_hung(self) -> None:
        """已有一页挂图时仍补挂未用材料图（放宽：不要求整本零挂）。"""
        mod = load("assemble_html_deck")
        root = Path(__file__).with_name("_tmp_fail_open_partial")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "images").mkdir()
        (root / "images" / "a.png").write_bytes(b"x")
        (root / "images" / "b.png").write_bytes(b"y")
        pages = [
            {"page_type": "cover", "title": "封面"},
            {
                "page_type": "content",
                "page_motif": "compare",
                "title": "甲",
                "images": ["../images/a.png"],
            },
            {"page_type": "content", "page_motif": "kpi", "title": "乙", "images": []},
        ]
        notes = mod.fail_open_hang_material_images(root, pages, "multi")
        self.assertEqual(len(notes), 1)
        self.assertIn("b.png", pages[2]["images"][0])
        # 已挂页不动
        self.assertEqual(pages[1]["images"], ["../images/a.png"])
        shutil.rmtree(root)


class TestFastGate(unittest.TestCase):

    def test_fast_rejects_two_cards_in_a_four_cell_layout(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(__file__).with_name("_tmp_fast_cells")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "outline.json").write_text(
            json.dumps({"style_recipe": "Soft", "pages": [{"title": "甲"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "layout").mkdir()
        (root / "html_output").mkdir()
        cards = "".join(
            f'<article style="border-top:6px solid var(--main)"><b>0{i}</b><p>已填内容</p></article>'
            for i in (1, 2)
        )
        (root / "layout" / "page_1.json").write_text(
            json.dumps({"logic": "矩阵", "layout_mode": "矩阵网格", "design_note": "", "fallback": ""}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "html_output" / "c01.html").write_text(SHELL.format(slot=cards), encoding="utf-8")
        errors = mod.validate(root, "fast")
        self.assertTrue(any("格子数" in item for item in errors))
        shutil.rmtree(root)

    def test_fast_rejects_recipe_pixels_that_disagree(self) -> None:
        mod = load("assemble_html_deck")
        root = Path(__file__).with_name("_tmp_fast_recipe")
        if root.exists():
            shutil.rmtree(root)
        root.mkdir()
        (root / "outline.json").write_text(
            json.dumps({"style_recipe": "Sharp", "pages": [{"title": "甲"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "layout").mkdir()
        (root / "html_output").mkdir()
        slot = (
            '<div data-recipe="Soft" style="--card-r:13px;--tag-r:6px;--frame-r:10px;'
            '--pad:22px;--gap:24px;--block:54px">'
            '<article style="border-top:6px solid var(--main)"><b>01</b><p>已填</p></article>'
            "</div>"
        )
        (root / "layout" / "page_1.json").write_text(
            json.dumps({"logic": "自由组合", "layout_mode": "自由分区", "design_note": "", "fallback": ""}, ensure_ascii=False),
            encoding="utf-8",
        )
        (root / "html_output" / "c01.html").write_text(SHELL.format(slot=slot), encoding="utf-8")
        errors = mod.validate(root, "fast")
        self.assertTrue(any("配方变量不是 Sharp" in item for item in errors))
        shutil.rmtree(root)


if __name__ == "__main__":
    unittest.main()
