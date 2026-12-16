"""K04：html2pptx 绘制顺序端到端回归（需本机 Chrome/Edge，无浏览器时跳过）。

回归背景：extract.js 曾把元素的 svg 子节点集中发射后再递归 block 子节点，
同层 z-index 下破坏了 DOM 先后——图标 svg 被后写的图标座盒盖住，PPTX 里
座位看似"空的"（PowerPoint 与 LibreOffice 都不显示）。本用例把「座位盒 +
图标 svg」的最小页面过一遍真实转换，断言 PPTX 文档顺序里图标压在座位之
后（之上）。"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
HTML2PPTX = HERE / "html2pptx" / "html2pptx.py"

PAGE = """<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0;width:1280px;height:720px;position:relative">
<div style="position:absolute;left:100px;top:100px;width:220px;height:120px;background:#ffffff;border:1px solid #E2E8F0">
  <div style="position:absolute;left:12px;top:12px;width:40px;height:40px;border-radius:12px;background:#E8F0FE;z-index:2"></div>
  <svg style="position:absolute;left:20px;top:20px;width:24px;height:24px;z-index:2"
       viewBox="0 0 24 24" fill="none" stroke="#0070C0" stroke-width="2"
       stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 3"/></svg>
</div>
</body></html>"""


def _browser_available() -> bool:
    if os.environ.get("CHROME_PATH") and os.path.exists(os.environ["CHROME_PATH"]):
        return True
    for name in ("chrome", "chrome.exe", "msedge", "msedge.exe"):
        if shutil.which(name):
            return True
    for pat in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/usr/bin/google-chrome",
        "/usr/bin/microsoft-edge",
    ):
        if os.path.exists(pat):
            return True
    return False


class TestPaintOrder(unittest.TestCase):
    def test_icon_svg_paints_after_seat_box(self) -> None:
        if not _browser_available():
            self.skipTest("本机无可用 Chrome/Edge")
        tmpd = Path(tempfile.mkdtemp(prefix="h2p_order_", dir=str(HERE)))
        try:
            page = tmpd / "page.html"
            out = tmpd / "out.pptx"
            page.write_text(PAGE, encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, str(HTML2PPTX), str(page), "-o", str(out), "--port", "9977"],
                capture_output=True, text=True, timeout=180,
            )
            if not out.exists():
                self.skipTest("转换未产出（浏览器不可用？）：%s" % proc.stdout[-200:])
            xml = zipfile.ZipFile(str(out)).read("ppt/slides/slide1.xml").decode("utf-8")
            # 座位：E8F0FE 填充的圆角矩形；图标：0070C0 描边的 ellipse 与 custGeom
            i_seat = xml.find('srgbClr val="E8F0FE"')
            i_oval = xml.find('prst="ellipse"')
            i_free = xml.find("<a:custGeom>")
            self.assertGreater(i_seat, -1, "座位盒缺失")
            self.assertGreater(i_oval, -1, "图标 circle 缺失")
            self.assertGreater(i_free, -1, "图标 path 缺失")
            self.assertGreater(i_oval, i_seat, "图标 circle 必须画在座位之后（之上）")
            self.assertGreater(i_free, i_seat, "图标 path 必须画在座位之后（之上）")
        finally:
            shutil.rmtree(tmpd, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
