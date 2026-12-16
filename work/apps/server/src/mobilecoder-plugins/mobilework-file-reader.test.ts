import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { MobileWorkFileReader } from "./mobilework-file-reader.js";
import {
  isPdftotextAvailable,
  isPdfTextQualityGood,
  parsePdfWithPdftotext,
} from "./file-reader-pdf-core.js";
import { chinesePdfFixture, legacyDocFixture, minimalPptBuffer } from "./mobilework-file-reader-fixtures.js";

// ── 测试辅助 ──

type ExecuteResult = string;

function makeContext(root: string): {
  directory?: string;
  worktree?: string;
} {
  return { directory: root, worktree: root };
}

// ── 最小 docx 生成（ZIP 内嵌最小 Word XML） ──

function minimalDocxBuffer(): Buffer {
  // 手工构造一个最小合法 docx：ZIP 包含 [Content_Types].xml + word/document.xml
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Hello World</w:t></w:r></w:p>
    <w:p><w:r><w:t>第二段文字</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  // 使用 fflate 压缩
  const { zipSync, strToU8 } = require("fflate");
  const zip = zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "word/document.xml": strToU8(documentXml),
  });
  return Buffer.from(zip);
}

// ── 最小 xlsx 生成 ──

function minimalXlsxBuffer(): Buffer {
  const XLSX = require("xlsx");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["姓名", "年龄", "城市"],
    ["张三", "28", "北京"],
    ["李四", "32", "上海"],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, "员工");
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  return Buffer.from(buf);
}

// ── 最小 pptx 生成 ──

function minimalPptxBuffer(): Buffer {
  const { zipSync, strToU8 } = require("fflate");
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>`;
  const slide1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:txBody>
          <a:p><a:r><a:t>标题文本</a:t></a:r></a:p>
          <a:p><a:r><a:t>正文内容</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  const zip = zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "ppt/slides/slide1.xml": strToU8(slide1Xml),
  });
  return Buffer.from(zip);
}

// ── 测试 ──

describe("MobileWorkFileReader — read_document", () => {
  let root: string;
  let hooks: Awaited<ReturnType<typeof MobileWorkFileReader>>;

  test("插件初始化并暴露 read_document 工具", async () => {
    hooks = await MobileWorkFileReader();
    expect(hooks.tool.read_document).toBeDefined();
    expect(hooks.tool.read_document.description).toContain("Markdown");
    expect(hooks.tool.read_document.description).toContain("Working directory");
    expect(hooks.tool.read_document.description).toContain("绝对路径");
    expect(Object.keys(hooks.tool.read_document.args)).toContain("file_path");
  });

  test("解析 .docx 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-docx-"));
    const filePath = join(root, "test.docx");
    writeFileSync(filePath, minimalDocxBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("Hello World");
    expect(result).toContain("第二段文字");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .xlsx 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-xlsx-"));
    const filePath = join(root, "test.xlsx");
    writeFileSync(filePath, minimalXlsxBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("员工");
    expect(result).toContain("张三");
    expect(result).toContain("28");
    expect(result).toContain("北京");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .xlsx 指定 sheet_name", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-xlsx-sheet-"));
    const filePath = join(root, "test.xlsx");
    const XLSX = require("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["A"]]), "Sheet1");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["B"]]), "Sheet2");
    writeFileSync(filePath, Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath, sheet_name: "Sheet2" },
      makeContext(root),
    );
    expect(result).toContain("Sheet2");
    expect(result).toContain("B");
    expect(result).not.toContain("Sheet1");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .pptx 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pptx-"));
    const filePath = join(root, "test.pptx");
    writeFileSync(filePath, minimalPptxBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("幻灯片 1");
    expect(result).toContain("标题文本");
    expect(result).toContain("正文内容");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .doc 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-doc-"));
    const filePath = join(root, "test.doc");
    writeFileSync(filePath, legacyDocFixture());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("This is a simple file created with Word 97-SR2");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .ppt 文件（SLWT 占位文本 + Slide 容器形状文本）", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-ppt-"));
    const filePath = join(root, "test.ppt");
    writeFileSync(filePath, minimalPptBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    // 幻灯片按 persist ID 排序；每张合并占位文本与形状文本
    expect(result).toContain("## 幻灯片 1");
    expect(result).toContain("幻灯片标题一");
    expect(result).toContain("幻灯片一正文\n第二行");
    expect(result).toContain("TextBox content");
    expect(result).toContain("## 幻灯片 2");
    expect(result).toContain("幻灯片标题二");
    expect(result).toContain("Shape text");
    expect(result).toContain("自选图形文本");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析中文 PDF 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pdf-chinese-"));
    const filePath = join(root, "中文测试.pdf");
    writeFileSync(filePath, chinesePdfFixture());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("这是一份中文测试文档");
    expect(result).toContain("第二页的中文内容");
    rmSync(root, { recursive: true, force: true });
  });

  test("中文文件名的相对路径可解析", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pdf-chinese-relative-"));
    const filePath = join(root, "文档", "中文测试.pdf");
    const { mkdirSync } = require("node:fs");
    mkdirSync(join(root, "文档"), { recursive: true });
    writeFileSync(filePath, chinesePdfFixture());

    const result = await hooks.tool.read_document.execute(
      { file_path: join("文档", "中文测试.pdf") },
      makeContext(root),
    );
    expect(result).toContain("这是一份中文测试文档");
    rmSync(root, { recursive: true, force: true });
  });

  test("解析 .md 文件", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-md-"));
    const filePath = join(root, "test.md");
    const content = "# 标题\n\n这是一段 Markdown 文本。";
    writeFileSync(filePath, content, "utf8");

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toBe(content);
    rmSync(root, { recursive: true, force: true });
  });

  test("文件不存在时返回错误信息", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-missing-"));
    const result = await hooks.tool.read_document.execute(
      { file_path: join(root, "nonexistent.docx") },
      makeContext(root),
    );
    expect(result).toContain("文件不存在");
    rmSync(root, { recursive: true, force: true });
  });

  test("不支持的格式返回错误信息", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-unsupported-"));
    const filePath = join(root, "test.txt");
    writeFileSync(filePath, "hello", "utf8");

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath },
      makeContext(root),
    );
    expect(result).toContain("不支持的文件格式");
    expect(result).toContain(".txt");
    rmSync(root, { recursive: true, force: true });
  });

  test("路径穿越被拒绝", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-traversal-"));
    const result = await hooks.tool.read_document.execute(
      { file_path: "../outside.docx" },
      makeContext(root),
    );
    expect(result).toContain("不允许越界的相对路径");
    rmSync(root, { recursive: true, force: true });
  });

  test("相对路径在工作区内可解析", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-relative-"));
    const subDir = join(root, "sub");
    const { mkdirSync } = require("node:fs");
    mkdirSync(subDir, { recursive: true });
    const filePath = join(subDir, "readme.md");
    const content = "# Readme";
    writeFileSync(filePath, content, "utf8");

    const result = await hooks.tool.read_document.execute(
      { file_path: `sub${sep}readme.md` },
      makeContext(root),
    );
    expect(result).toBe(content);
    rmSync(root, { recursive: true, force: true });
  });

  test("PDF 文本质量评估", () => {
    expect(isPdfTextQualityGood("正常中文内容")).toBe(true);
    expect(isPdfTextQualityGood("")).toBe(false);
    expect(isPdfTextQualityGood("  \n  ")).toBe(false);
    // 乱码字符超过 5%
    expect(isPdfTextQualityGood("□□□□□正常")).toBe(false);
  });

  test("pdftotext 可用性检测", async () => {
    const available = await isPdftotextAvailable();
    expect(typeof available).toBe("boolean");
  });

  test("pdftotext 解析中文 PDF", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pdftotext-"));
    const filePath = join(root, "chinese.pdf");
    writeFileSync(filePath, chinesePdfFixture());

    const available = await isPdftotextAvailable();
    if (!available) {
      // 当前环境未安装 pdftotext，跳过本测试
      return;
    }

    const result = await parsePdfWithPdftotext(filePath);
    expect(result).toContain("这是一份中文测试文档");
    expect(result).toContain("## 第 1 页");
    expect(result).toContain("## 第 2 页");
    rmSync(root, { recursive: true, force: true });
  });

  test("PDF 分页读取", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pdf-page-"));
    const filePath = join(root, "chinese.pdf");
    writeFileSync(filePath, chinesePdfFixture());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath, start_page: 2, end_page: 2 },
      makeContext(root),
    );
    expect(result).toContain("第二页的中文内容");
    expect(result).not.toContain("这是一份中文测试文档");
    expect(result).toContain("## 第 2 页");
    rmSync(root, { recursive: true, force: true });
  });

  test("PPTX 分页读取", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pptx-page-"));
    const filePath = join(root, "test.pptx");
    writeFileSync(filePath, minimalPptxBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath, start_page: 1, end_page: 1 },
      makeContext(root),
    );
    expect(result).toContain("标题文本");
    expect(result).toContain("## 幻灯片 1");
    rmSync(root, { recursive: true, force: true });
  });

  test("PPT 分页读取", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-ppt-page-"));
    const filePath = join(root, "test.ppt");
    writeFileSync(filePath, minimalPptBuffer());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath, start_page: 1, end_page: 1 },
      makeContext(root),
    );
    expect(result).toContain("幻灯片标题一");
    expect(result).not.toContain("幻灯片标题二");
    expect(result).toContain("## 幻灯片 1");
    rmSync(root, { recursive: true, force: true });
  });

  test("PDF 无效页码范围返回错误信息", async () => {
    root = mkdtempSync(join(tmpdir(), "mfr-pdf-invalid-page-"));
    const filePath = join(root, "chinese.pdf");
    writeFileSync(filePath, chinesePdfFixture());

    const result = await hooks.tool.read_document.execute(
      { file_path: filePath, start_page: 5, end_page: 10 },
      makeContext(root),
    );
    expect(result).toContain("页码范围无效");
    rmSync(root, { recursive: true, force: true });
  });
});
describe("MobileWorkFileReader — tool.execute.before 附件路径自愈", () => {
  // 事故现场形态（2026-09-14）：会话 CWD = <容器>/<时间目录>，附件落在父目录的
  // .mobilework/inbox/<sid>/，消息标记写作 CWD 相对的 ../.mobilework/inbox/<sid>/<file>。
  const SESSION_ID = "ses_f62270e0fffe1P87I3JxfFB8vc";
  const FILE_NAME = "专家团未上传.txt";
  const INBOX_REL = `.mobilework/inbox/${SESSION_ID}/${FILE_NAME}`;
  const root = mkdtempSync(join(tmpdir(), "mfr-heal-"));
  const container = join(root, "hr9xcv5j");
  const tsDir = join(container, "2026-09-14-10-57-15");
  const inboxFile = join(container, ".mobilework", "inbox", SESSION_ID, FILE_NAME);

  mkdirSync(join(container, ".mobilework", "inbox", SESSION_ID), { recursive: true });
  mkdirSync(tsDir, { recursive: true });
  writeFileSync(inboxFile, "日志内容");

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("read 入参丢掉 ../：执行前自愈到父目录 inbox", async () => {
    const hooks = await MobileWorkFileReader({ directory: tsDir });
    const output: { args?: Record<string, unknown> } = { args: { filePath: INBOX_REL } };
    await hooks["tool.execute.before"]({ tool: "read", sessionID: SESSION_ID }, output);
    expect(output.args?.filePath).toBe(inboxFile);
  });

  test("read 入参拼成绝对路径：执行前自愈", async () => {
    const hooks = await MobileWorkFileReader({ directory: tsDir });
    const fabricated = join(tsDir, ...INBOX_REL.split("/"));
    const output: { args?: Record<string, unknown> } = { args: { filePath: fabricated } };
    await hooks["tool.execute.before"]({ tool: "read", sessionID: SESSION_ID }, output);
    expect(output.args?.filePath).toBe(inboxFile);
  });

  test("read_document 的 file_path 同样自愈", async () => {
    const hooks = await MobileWorkFileReader({ directory: tsDir });
    const output: { args?: Record<string, unknown> } = { args: { file_path: INBOX_REL } };
    await hooks["tool.execute.before"]({ tool: "read_document", sessionID: SESSION_ID }, output);
    expect(output.args?.file_path).toBe(inboxFile);
  });

  test("标记原样（带 ../）时入参零改动", async () => {
    const hooks = await MobileWorkFileReader({ directory: tsDir });
    const correct = `../${INBOX_REL}`;
    const output: { args?: Record<string, unknown> } = { args: { filePath: correct } };
    await hooks["tool.execute.before"]({ tool: "read", sessionID: SESSION_ID }, output);
    expect(output.args?.filePath).toBe(correct);
  });

  test("非读取工具与缺参不介入", async () => {
    const hooks = await MobileWorkFileReader({ directory: tsDir });
    const bashOutput: { args?: Record<string, unknown> } = { args: { command: `cat ${INBOX_REL}` } };
    await hooks["tool.execute.before"]({ tool: "bash", sessionID: SESSION_ID }, bashOutput);
    expect(bashOutput.args?.command).toBe(`cat ${INBOX_REL}`);

    const emptyOutput: { args?: Record<string, unknown> } = { args: { offset: 0 } };
    await hooks["tool.execute.before"]({ tool: "read", sessionID: SESSION_ID }, emptyOutput);
    expect(emptyOutput.args).toEqual({ offset: 0 });
  });

  test("插件未拿到 directory：不自愈（保持原参数）", async () => {
    const hooks = await MobileWorkFileReader();
    const output: { args?: Record<string, unknown> } = { args: { filePath: INBOX_REL } };
    await hooks["tool.execute.before"]({ tool: "read", sessionID: SESSION_ID }, output);
    expect(output.args?.filePath).toBe(INBOX_REL);
  });
});
