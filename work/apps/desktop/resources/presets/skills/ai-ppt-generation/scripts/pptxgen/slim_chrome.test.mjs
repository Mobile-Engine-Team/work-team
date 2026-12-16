import assert from "node:assert/strict";
import test from "node:test";
import { brandColors } from "./recipes.mjs";
import { paintFastContentsPage, paintFastContentChrome } from "./slim_chrome.mjs";

test("内容页有 contentBg 时设为 slide.background", () => {
  const shapes = [];
  const images = [];
  const texts = [];
  let background = null;
  const slide = {
    set background(v) {
      background = v;
    },
    get background() {
      return background;
    },
    addShape(_type, opts) {
      shapes.push(opts);
    },
    addText(text, opts) {
      texts.push({ text, ...opts });
    },
    addImage(opts) {
      images.push(opts);
    },
  };
  const pptx = { ShapeType: { rect: "rect", triangle: "triangle" } };
  const primary = "#0972FF";
  paintFastContentChrome(slide, pptx, {
    title: "单日跌幅",
    lead: "港股四日",
    chapterTag: "01 · 事件",
    pageIndex: 4,
    totalPages: 15,
    font: "Microsoft YaHei",
    primary,
    contentBg: "D:/fake/content.png",
    geom: {
      id: "tech",
      canvas: { width: 1280, height: 720 },
      colors: { panel: "#F9FFFF", primary },
      shell: {
        title: { left: 48, top: 48, font_size: 34, color: "var(--main)" },
        slot: { left: 48, top: 132, width: 1184, height: 548 },
        page_no: { right: 48, top: 688, font_size: 12 },
        bg_opacity: 1,
      },
    },
  });

  assert.deepEqual(background, { path: "D:/fake/content.png" }, "应恢复壳底图为 slide.background");
  assert.ok(
    texts.some((t) => t.text === "单日跌幅"),
    "页题应写入",
  );
});

test("目录左栏用模板主色，左栏文字为白", () => {
  const shapes = [];
  const texts = [];
  const slide = {
    addShape(_type, opts) {
      shapes.push(opts);
    },
    addText(text, opts) {
      texts.push({ text, ...opts });
    },
  };
  const pptx = { ShapeType: { rect: "rect" } };
  paintFastContentsPage(slide, pptx, {
    chapters: [{ title: "事件与技术突破", lead: "一日破万之后" }],
    deckTitle: "演示标题",
    font: "Microsoft YaHei",
    pageIndex: 2,
    totalPages: 13,
    primary: "#0972FF",
    geom: {
      canvas: { width: 1280, height: 720 },
      shell: { page_no: { right: 48, top: 688, font_size: 12 } },
    },
  });

  const panel = shapes.find((shape) => shape.fill?.color === "0972FF" && shape.x === 0);
  assert.ok(panel, "左栏应铺模板主色");
  assert.equal(panel.line.color, "0972FF");

  for (const label of ["目 录", "CONTENTS", "演示标题"]) {
    const item = texts.find((entry) => entry.text === label);
    assert.ok(item, `缺少左栏文字 ${label}`);
    assert.equal(item.color, "FFFFFF", `${label} 应为白字`);
  }

  // teleagent：目 录 → CONTENTS → 短横线紧挨在上块；题名靠栏底
  const tocTitle = texts.find((entry) => entry.text === "目 录");
  const contents = texts.find((entry) => entry.text === "CONTENTS");
  const deck = texts.find((entry) => entry.text === "演示标题");
  const underline = shapes.find(
    (shape) => shape.fill?.color === "FFFFFF" && shape.h < 0.1 && shape.w < 1,
  );
  assert.ok(underline, "左栏应有白色短横线");
  assert.ok(tocTitle.y < contents.y, "目 录应在 CONTENTS 上方");
  assert.ok(contents.y < underline.y, "CONTENTS 应在短横线上方");
  assert.ok(underline.y - contents.y < 0.5, "CONTENTS 与短横线应紧挨");
  assert.ok(deck.y > underline.y + 2, "题名应靠栏底，与上块分开");

  const chapterNo = texts.find((entry) => entry.text === "01");
  assert.equal(chapterNo.color, brandColors("#0972FF").accent);
});
