import { describe, expect, it } from "bun:test";

import type { OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import {
  autoEditsOnOpen,
  canEditAsText,
  isEditableTarget,
  isTextContent,
  sheetSaveIsLossy,
  textEditorLanguage,
  usesSheetEditor,
} from "../src/react-app/domains/session/artifacts/artifact-edit";

/**
 * 编辑门控(Phase 3d)。锁定「谁可编辑 / 用哪个编辑器 / 是否随开即编」的判定,尤其:
 * - 门控:仅 file(工作区)可编辑,url(远端)只读;
 * - csv/tsv 归 sheet 但按文本存取(isTextContent=true),故只读用表格编辑器、编辑用文本;
 * - xlsx 为二进制表格(isTextContent=false),仅表格编辑器;
 * - markdown 随开即编。
 */
function target(overrides: Partial<OpenTarget> & Pick<OpenTarget, "preview" | "value">): OpenTarget {
  return {
    id: overrides.id ?? `t:${overrides.value}`,
    kind: overrides.kind ?? "file",
    name: overrides.name ?? overrides.value,
    confidence: 1,
    reason: "test",
    ...overrides,
  };
}

const MD = target({ preview: "markdown", value: "report.md" });
const TXT = target({ preview: "text", value: "notes.txt" });
const HTML = target({ preview: "html", value: "page.html" });
const CSV = target({ preview: "sheet", value: "data.csv" });
const XLSX = target({ preview: "sheet", value: "book.xlsx" });
const XLSM = target({ preview: "sheet", value: "macro.xlsm" });
const XLS = target({ preview: "sheet", value: "legacy.xls" });
const ODS = target({ preview: "sheet", value: "open.ods" });
const IMG = target({ preview: "image", value: "pic.png" });
const PDF = target({ preview: "pdf", value: "doc.pdf" });
const REMOTE_MD = target({ preview: "markdown", value: "report.md", kind: "url" });

describe("isTextContent", () => {
  it("markdown/text/html/csv 为文本", () => {
    for (const t of [MD, TXT, HTML, CSV]) expect(isTextContent(t)).toBe(true);
  });
  it("mindmap(.markmap)按文本加载", () => {
    expect(isTextContent(target({ preview: "mindmap", value: "mind.markmap" }))).toBe(true);
    expect(canEditAsText(target({ preview: "mindmap", value: "mind.markmap" }))).toBe(true);
  });
  it("xlsx/xlsm/xls/ods/image/pdf 非文本", () => {
    for (const t of [XLSX, XLSM, XLS, ODS, IMG, PDF]) expect(isTextContent(t)).toBe(false);
  });
});

describe("isEditableTarget", () => {
  it("file 可编辑,url 只读", () => {
    expect(isEditableTarget(MD)).toBe(true);
    expect(isEditableTarget(REMOTE_MD)).toBe(false);
  });
});

describe("canEditAsText", () => {
  it("工作区文本类可文本编辑", () => {
    for (const t of [MD, TXT, HTML, CSV]) expect(canEditAsText(t)).toBe(true);
  });
  it("xlsx/image/pdf 不提供文本编辑", () => {
    for (const t of [XLSX, IMG, PDF]) expect(canEditAsText(t)).toBe(false);
  });
  it("远端文本只读(门控拦下)", () => {
    expect(canEditAsText(REMOTE_MD)).toBe(false);
  });
});

describe("usesSheetEditor", () => {
  it("csv 与 legacy 档(xls/ods)用表格编辑器", () => {
    expect(usesSheetEditor(CSV)).toBe(true);
    expect(usesSheetEditor(XLS)).toBe(true);
    expect(usesSheetEditor(ODS)).toBe(true);
  });
  it("local 档(xlsx/xlsm)只读：走 ExcelJS 保真渲染器，不进表格编辑器（写回丢多 sheet/样式）", () => {
    expect(usesSheetEditor(XLSX)).toBe(false);
    expect(usesSheetEditor(XLSM)).toBe(false);
  });
  it("非 sheet 不用", () => {
    for (const t of [MD, HTML, IMG]) expect(usesSheetEditor(t)).toBe(false);
  });
  it("远端 sheet 只读(门控拦下)", () => {
    expect(usesSheetEditor(target({ preview: "sheet", value: "data.csv", kind: "url" }))).toBe(false);
  });
});

describe("sheetSaveIsLossy", () => {
  it("仅 legacy 档(xls/ods)保存有损", () => {
    expect(sheetSaveIsLossy(XLS)).toBe(true);
    expect(sheetSaveIsLossy(ODS)).toBe(true);
    for (const t of [CSV, XLSX, XLSM, MD]) expect(sheetSaveIsLossy(t)).toBe(false);
  });
  it("远端 legacy 不落编辑器，谈不上有损保存", () => {
    expect(sheetSaveIsLossy(target({ preview: "sheet", value: "legacy.xls", kind: "url" }))).toBe(false);
  });
});

describe("autoEditsOnOpen", () => {
  it("仅工作区 markdown 随开即编", () => {
    expect(autoEditsOnOpen(MD)).toBe(true);
    expect(autoEditsOnOpen(TXT)).toBe(false);
    expect(autoEditsOnOpen(HTML)).toBe(false);
    expect(autoEditsOnOpen(REMOTE_MD)).toBe(false);
  });
});

describe("textEditorLanguage", () => {
  it("markdown → markdown,其余 → text", () => {
    expect(textEditorLanguage("markdown")).toBe("markdown");
    expect(textEditorLanguage("text")).toBe("text");
    expect(textEditorLanguage("sheet")).toBe("text");
    expect(textEditorLanguage("html")).toBe("text");
  });
});
