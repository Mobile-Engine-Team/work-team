#!/usr/bin/env python3
"""`overflow_autofix` 结构性修复的纯函数回归（不开浏览器）。

覆盖 2026-10-29 交付件的三类真实根因：
1. ``img{height:100%}`` + 图注 → 图吃满卡高，图注被挤出（c08 24px / c09 21px）
2. ``img{max-height:136px}`` + 图注 → 图太高，图注放不下（c04 96px）
3. 图是唯一子节点时 ``height:100%`` 是正确写法，不能改

运行：python -m unittest test_overflow_autofix
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import overflow_autofix as ox  # noqa: E402

IMG_100 = (
    '<div style="display:flex;flex-direction:column;height:300px;">'
    '<img src="data:image/png;base64,AAAA" style="width:100%;height:100%;object-fit:contain;">'
    '<div style="margin-top:8px;font-size:13px;">图注：这条会被挤出卡片</div>'
    "</div>"
)

IMG_ONLY = (
    '<div style="height:300px;">'
    '<img src="data:image/png;base64,AAAA" style="width:100%;height:100%;object-fit:contain;">'
    "</div>"
)


def _issue(text: str, px: int, path: str = "#slot > div:2 > div:6 > div") -> dict:
    return {
        "rule": "TEXT_OVERFLOW",
        "severity": "error",
        "path": path,
        "text": text,
        "message": f"文字超出内容区约 {px}px（下越界）",
        "style": "margin-top:4px;font-size:12px;color:#888888;",
    }


class FlexImgTest(unittest.TestCase):
    def test_img_full_height_with_caption_becomes_flex(self) -> None:
        out, notes = ox.fix_flex_img_overflow(IMG_100)
        self.assertTrue(notes, "应当改掉 height:100%")
        self.assertIn("height: auto", out)
        self.assertIn("flex: 1 1 auto", out)
        self.assertIn("min-height: 0", out)

    def test_img_as_only_child_is_left_alone(self) -> None:
        out, notes = ox.fix_flex_img_overflow(IMG_ONLY)
        self.assertEqual(notes, [])
        self.assertEqual(out, IMG_ONLY)

    def test_non_full_height_img_is_left_alone(self) -> None:
        html = IMG_100.replace("height:100%", "max-height:136px")
        out, notes = ox.fix_flex_img_overflow(html)
        self.assertEqual(notes, [])
        self.assertEqual(out, html)


class ShrinkImgTest(unittest.TestCase):
    HTML = (
        '<div style="position:absolute;width:690px;height:416px;">'
        '<img src="data:image/png;base64,AAAA" style="width:100%;max-height:136px;object-fit:contain;">'
        '<div style="margin-top:4px;font-size:12px;">接口文档信息示意</div>'
        "</div>"
    )

    def test_max_height_is_reduced_by_overflow(self) -> None:
        out, notes = ox.shrink_img_for_overflow(self.HTML, [_issue("接口文档信息示意", 96)])
        self.assertTrue(notes, "应当缩图")
        self.assertIn("max-height: 60px", out)  # 136 - 96 = 40 → 下限 60
        self.assertNotIn("max-height:136px", out)

    def test_small_overflow_is_ignored(self) -> None:
        out, notes = ox.shrink_img_for_overflow(self.HTML, [_issue("接口文档信息示意", 8)])
        self.assertEqual(notes, [])
        self.assertEqual(out, self.HTML)

    def test_skips_when_container_boundary_between_img_and_text(self) -> None:
        html = self.HTML.replace(
            '<div style="margin-top:4px;font-size:12px;">',
            '</div><div style="margin-top:4px;font-size:12px;">',
        )
        out, notes = ox.shrink_img_for_overflow(html, [_issue("接口文档信息示意", 96)])
        self.assertEqual(notes, [], "跨过容器边界时不应猜图，交给 Agent")

    def test_skips_out_of_slot_path(self) -> None:
        out, notes = ox.shrink_img_for_overflow(
            self.HTML, [_issue("接口文档信息示意", 96, path="div:1.slide-header > p.title")]
        )
        self.assertEqual(notes, [])

    def test_skips_warning_severity(self) -> None:
        issue = _issue("接口文档信息示意", 96)
        issue["severity"] = "warning"
        out, notes = ox.shrink_img_for_overflow(self.HTML, [issue])
        self.assertEqual(notes, [])


BODY_NO_HEIGHT = "margin:0;font-size:40px;line-height:1.5;color:#222"


def _container_issue(px: int, box_h: int, severity: str = "error") -> dict:
    """engine 容器口径/文字叶子口径的 TEXT_OVERFLOW：叶子自己没有 height。"""
    return {
        "rule": "TEXT_OVERFLOW",
        "severity": severity,
        "path": "#slot > div > p",
        "text": "这里是一段刻意超长的说明文字",
        "message": f"文字超出内容区约 {px}px（下越界）",
        "style": BODY_NO_HEIGHT,
        "data": {"boxH": box_h, "overflowPx": px},
    }


class HostHeightFallbackTest(unittest.TestCase):
    """文字叶子没有自己的 height 时，用 engine 给的承载高度算缩放比。

    回归：卡片定高 420、段落无 inline height（高度由父卡定）→ 旧逻辑取不到
    ``height`` 直接返回 None，「卡片装不下这段字」永远缩不了字号，只能整页重写。
    """

    def test_uses_host_height_when_element_has_none(self) -> None:
        new_style = ox.mutate_style_for_issue(BODY_NO_HEIGHT, _container_issue(40, 420))
        self.assertIsNotNone(new_style, "有承载高度就应当给出缩后的字号")
        self.assertIn("font-size:", new_style)
        self.assertLess(float(ox._px(ox.parse_style_map(new_style)["font-size"])), 40.0)

    def test_far_overflow_keeps_font_size_and_only_squeezes_line_height(self) -> None:
        # 127px / 420px ≈ 30% —— 超过 18% 单轮上限：字号不动（观感），行高按需压到
        # 下限 1.2。仍放不下时不再靠自愈，交给交付前硬闸（blocked_items）拦。
        new_style = ox.mutate_style_for_issue(BODY_NO_HEIGHT, _container_issue(127, 420))
        self.assertIsNotNone(new_style, "行高还能让出空间，不该整条放弃")
        merged = ox.parse_style_map(new_style)
        self.assertEqual(ox._px(merged["font-size"]), 40.0)
        self.assertEqual(merged["line-height"], "1.2")

    def test_line_height_solves_moderate_overflow(self) -> None:
        # 150px 内容塞 120px 盒：需要缩到 0.8，超过字号档 18% 上限 → 改压行高
        style = "margin:0;font-size:21px;line-height:1.55;color:#222"
        issue = dict(_container_issue(30, 120), style=style)
        new_style = ox.mutate_style_for_issue(style, issue)
        self.assertIsNotNone(new_style)
        merged = ox.parse_style_map(new_style)
        self.assertEqual(merged["line-height"], "1.24")
        self.assertEqual(merged["font-size"], "21px")

    def test_out_of_canvas_squeezes_vertical_spacing(self) -> None:
        style = "margin-top:12px;flex:1;display:flex;align-items:flex-end"
        issue = {
            "rule": "OUT_OF_CANVAS",
            "severity": "error",
            "path": "#slot > div > div:4",
            "message": "内容超出画布约 8px",
            "style": style,
            "data": {"suggestions": []},
        }
        new_style = ox.mutate_style_for_issue(style, issue)
        self.assertIsNotNone(new_style, "出画布的包裹层只能从间距里挤")
        self.assertEqual(ox.parse_style_map(new_style)["margin-top"], "4px")

    def test_spacing_squeeze_floor_is_respected(self) -> None:
        style = "margin-top:2px;gap:2px"
        issue = {
            "rule": "OUT_OF_CANVAS",
            "severity": "error",
            "path": "#slot > div",
            "message": "内容超出画布约 40px",
            "style": style,
        }
        self.assertIsNone(ox.mutate_style_for_issue(style, issue))

    def test_out_of_canvas_counts_as_action_rule(self) -> None:
        payload = {
            "issues": [
                {
                    "rule": "OUT_OF_CANVAS",
                    "severity": "error",
                    "path": "#slot > div > div:4",
                    "message": "内容超出画布约 8px",
                    "style": "margin-top:12px",
                }
            ]
        }
        self.assertEqual(len(ox._targets(payload)), 1)

    def test_targets_ignore_warning_and_noise(self) -> None:
        payload = {
            "issues": [
                _container_issue(40, 420),
                _container_issue(120, 420, severity="warning"),
                _container_issue(4, 420),
                dict(_container_issue(40, 420), path="div:1.slide-header > p.title"),
            ]
        }
        targets = ox._targets(payload)
        self.assertEqual(len(targets), 1, targets)
        self.assertEqual(targets[0]["path"], "#slot > div > p")


if __name__ == "__main__":
    unittest.main()
