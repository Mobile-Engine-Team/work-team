/**
 * Smoke test for xlsx-model parsing: build a workbook in-memory with merges,
 * styles and multiple sheets, then assert parseSpreadsheet reproduces them.
 * Run: cd apps/app && bun scripts/xlsx-model-smoke.ts
 */
import ExcelJS from "exceljs";
import { parseSpreadsheet, parseMergeRange, columnLetterToIndex, argbToCss } from "../src/react-app/domains/session/artifacts/xlsx-model";
import { toArrayBuffer } from "../src/test/helpers/array-buffer";

function assert(label: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${label}`);
  console.log(`ok: ${label}`);
}

// pure helpers
assert("columnLetterToIndex A=1", columnLetterToIndex("A") === 1);
assert("columnLetterToIndex AA=27", columnLetterToIndex("AA") === 27);
assert("parseMergeRange A1:B2", JSON.stringify(parseMergeRange("A1:B2")) === JSON.stringify({ top: 1, left: 1, bottom: 2, right: 2 }));
assert("argbToCss FF1890FF", argbToCss("FF1890FF") === "#1890ff");
assert("argbToCss bad", argbToCss("xyz") === null);

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet("数据");
ws.getCell("A1").value = "标题";
ws.getCell("A1").font = { bold: true, color: { argb: "FF1890FF" } };
ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF6FF" } };
ws.mergeCells("A1:B1");
ws.getCell("A2").value = "左";
ws.getCell("A2").alignment = { horizontal: "center" };
ws.getCell("B2").value = 42;
ws.getColumn(1).width = 20;
wb.addWorksheet("第二页").getCell("A1").value = "x";

// exceljs 声明 writeBuffer(): Promise<Buffer>，运行时在浏览器/bun 下也可能直接
// 给 ArrayBuffer。用 ArrayBuffer.isView 而非 `instanceof ArrayBuffer` 做分流：
// 前者是 TS 内置的 ArrayBufferView 类型守卫，后者在新版 lib 下会把 else 支窄化
// 成 never，取 .buffer/.byteOffset 反而报错。
const buffer: ArrayBuffer | Uint8Array = await wb.xlsx.writeBuffer();
const { sheets, charts } = await parseSpreadsheet(toArrayBuffer(buffer));

assert("two sheets", sheets.length === 2);
assert("no charts", charts.length === 0);
const first = sheets[0];
assert("sheet name", first.name === "数据");
const a1 = first.grid[0][0];
assert("A1 text", a1?.text === "标题");
assert("A1 bold", a1?.bold === true);
assert("A1 colSpan=2", a1?.colSpan === 2);
assert("A1 color", a1?.color === "#1890ff");
assert("A1 background", a1?.background === "#eff6ff");
assert("B1 covered (null)", first.grid[0][1] === null);
assert("A2 center align", first.grid[1][0]?.align === "center");
assert("B2 text 42", first.grid[1][1]?.text === "42");
assert("col1 width", first.columnWidths[0] === 20);
assert("second sheet name", sheets[1].name === "第二页");

console.log("\nALL PASSED");
