#!/usr/bin/env python3
"""写页期「本页体检」回归：``--check-only`` 现在只查刚写完的那一页（只读）。

背景：check-only 原先一条 slide-audit 都不跑，单页溢出要等全量 assemble 才暴露，
那时只能整页重写（≈1–2k 输出 token / 页）。现在写页当轮就能看到改页类溢出。

用真实无头浏览器（约 2–3 秒/例）；缺 node 或浏览器时跳过，不静默通过。
"""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path

from test_assemble_html_deck import load

BODY = (
    '<div class="slide" data-template="cmit" style="width:1280px;height:720px;position:relative;">'
    '<div id="slot" style="position:absolute;left:48px;top:132px;width:1184px;height:548px;overflow:hidden;">'
    "{inner}"
    "</div></div>"
)

OVERFLOW = BODY.format(
    inner='<div style="position:absolute;left:0;top:0;width:520px;height:240px;'
    'background:#fff;border:1px solid #D9E8F7;padding:16px;box-sizing:border-box;">'
    '<p style="margin:0;font-size:24px;line-height:1.8;color:#333;">'
    + "这段正文刻意写长，用来把定高卡片顶出至少 60 像素，触发容器口径的文字溢出。" * 4
    + "</p></div>"
)

CLEAN = BODY.format(
    inner='<div style="position:absolute;left:0;top:0;width:520px;height:240px;'
    'background:#fff;border:1px solid #D9E8F7;padding:16px;box-sizing:border-box;">'
    '<p style="margin:0;font-size:20px;line-height:1.6;color:#333;">一行说明。</p></div>'
)


class NewestPageAuditTest(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load()
        self.root = Path(tempfile.mkdtemp(prefix="aippt-page-audit-"))
        (self.root / "html_output").mkdir()
        (self.root / ".temp").mkdir()
        shutil.copytree(
            Path(__file__).resolve().parent.parent / "html" / "chrome",
            self.root / "chrome",
        )
        self._write("c01.html", CLEAN)

    def tearDown(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)

    def _write(self, name: str, inner: str) -> Path:
        html = self.root / "html_output" / name
        html.write_text(
            "<!DOCTYPE html><html><head><meta charset='utf-8'>"
            "<link rel='stylesheet' href='chrome/content.css'></head><body>"
            + inner
            + "</body></html>",
            encoding="utf-8",
        )
        return html

    def test_clean_newest_page_reports_nothing(self) -> None:
        hard, note = self.mod.audit_newest_page(self.root)
        if note:
            self.skipTest(note)
        self.assertEqual(hard, [])

    def test_overflowing_newest_page_is_hard(self) -> None:
        self._write("c02.html", OVERFLOW)
        hard, note = self.mod.audit_newest_page(self.root)
        if note:
            self.skipTest(note)
        self.assertTrue(hard, "本页溢出不进改页清单，写页期就白等了")
        self.assertTrue(any("TEXT_OVERFLOW" in line for line in hard), hard)
        # 只读体检不得改 HTML
        self.assertIn(
            "padding:16px",
            (self.root / "html_output" / "c02.html").read_text(encoding="utf-8"),
        )

    def test_only_newest_page_is_audited(self) -> None:
        self._write("c02.html", OVERFLOW)
        hard, note = self.mod.audit_newest_page(self.root)
        if note:
            self.skipTest(note)
        self.assertTrue(hard)
        self.assertFalse((self.root / ".temp" / "c01.audit.json").is_file())


if __name__ == "__main__":
    unittest.main()
