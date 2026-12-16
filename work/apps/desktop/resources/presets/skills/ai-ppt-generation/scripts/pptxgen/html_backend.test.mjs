/**
 * html_backend 冒烟：形状 / 文本 / 表格能序列化，且不依赖 pptxgenjs。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HtmlPptx, ShapeType, slideToHtml } from "./html_backend.mjs";

test("HtmlPptx addShape/addText/addTable → HTML", () => {
 const pptx = new HtmlPptx;
 pptx.defineLayout({ name: "t", width: 1280 / 96, height: 720 / 96 });
 const slide = pptx.addSlide;
 slide.addShape(ShapeType.roundRect, {
 x: 0.5,
 y: 0.5,
 w: 2,
 h: 1,
 fill: { color: "0070C0" },
 rectRadius: 0.12,
 });
 slide.addText("你好", {
 x: 0.5,
 y: 0.6,
 w: 2,
 h: 0.4,
 fontSize: 14,
 color: "FFFFFF",
 bold: true,
 });
 slide.addTable(
 [
 [
 { text: "A", options: { bold: true, color: "FFFFFF", fill: { color: "0070C0" } } },
 { text: "B", options: { color: "24303E", fill: { color: "EEF4FB" } } },
 ],
 ],
 { x: 0.5, y: 2, w: 4, h: 1, colW: [2, 2] },
 );
 const tmp = fs.mkdtempSync(path.join(os.tmpdir, "aippt-html-"));
 const html = slideToHtml(slide, {
 outDir: tmp,
 projectRoot: tmp,
 skillRoot: tmp,
 title: "t",
 });
 assert.match(html, /你好/);
 assert.match(html, /<table/);
 assert.match(html, /border-radius/);
});

test("HtmlPptx addIcon → Lucide data-lucide + createIcons", () => {
 const pptx = new HtmlPptx;
 pptx.defineLayout({ name: "t", width: 1280 / 96, height: 720 / 96 });
 const slide = pptx.addSlide;
 slide.addIcon({
 x: 0.2,
 y: 0.2,
 w: 0.45,
 h: 0.45,
 glyph: "01",
 title: "安全防护",
 seq: 1,
 color: "0070C0",
 iconSize: 22,
 });
 slide.addRawHtml({
 x: 1,
 y: 1,
 w: 2,
 h: 2,
 html: '<svg class="loop-svg" width="10" height="10"></svg>',
 });
 const tmp = fs.mkdtempSync(path.join(os.tmpdir, "aippt-html-icon-"));
 // 无 vendor 时走 CDN；有 vendor 时走 _assets
 const skillWithVendor = path.resolve(
 path.dirname(fileURLToPath(import.meta.url)),
 "..",
 "..",
 );
 const html = slideToHtml(slide, {
 outDir: tmp,
 projectRoot: tmp,
 skillRoot: skillWithVendor,
 title: "icon",
 });
 assert.match(html, /data-lucide="shield"/);
 assert.match(html, /icon-seat/);
 assert.match(html, /lucide\.createIcons()/);
 assert.match(html, /loop-svg/);
 assert.match(html, /lucide\.min\.js/);
});
