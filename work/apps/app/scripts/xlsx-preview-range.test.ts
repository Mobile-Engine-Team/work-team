import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import {
  measureUsedRange,
  parseSpreadsheet,
} from "../src/react-app/domains/session/artifacts/xlsx-model";
import { toArrayBuffer } from "../src/test/helpers/array-buffer";

describe("xlsx used-range（不裁剪真实数据）", () => {
  test("measureUsedRange 只扫有内容区域，忽略远端空格式列", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("明细");
    ws.getCell("A1").value = "名称";
    ws.getCell("B1").value = "金额";
    ws.getCell("A2").value = "中移信息技术";
    ws.getCell("B2").value = 12.34;
    // 格式刷到很远的空列——旧逻辑用 columnCount 会撑爆。
    ws.getColumn(200).width = 10;

    const used = measureUsedRange(ws);
    expect(used.rows).toBe(2);
    expect(used.cols).toBe(2);
  });

  test("parseSpreadsheet 保留全部 used 行，不做预览行数截断", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("资产明细预测");
    ws.getCell("A1").value = "header";
    for (let i = 2; i <= 600; i += 1) {
      ws.getCell(`A${i}`).value = `row-${i}`;
    }
    const buffer: ArrayBuffer | Uint8Array = await wb.xlsx.writeBuffer();
    const { sheets } = await parseSpreadsheet(toArrayBuffer(buffer));
    expect(sheets[0].grid.length).toBe(600);
    expect(sheets[0].grid[599]?.[0]?.text).toBe("row-600");
  });
});

describe("右侧预览表格深色底", () => {
  test("单元格与表头用 composer-shell（#2F3034），不用近黑 dls-surface", () => {
    const source = readFileSync(
      new URL("../src/react-app/domains/session/artifacts/remote-file-preview.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("dark:bg-[var(--mw-composer-shell)]");
    expect(source).not.toContain("dark:bg-dls-surface");
    expect(source).not.toContain("dark:bg-dls-canvas");
  });
});

// 命名空间标识只在 XML 内做匹配，不发起网络请求；这里用 urn 占位，避免夹具出现外网地址。
const DRAWING_REL_TYPE = "urn:ooxml:officeDocument:relationships/drawing";

/**
 * 复刻 q4 报表一类生成器的写法：drawing 部件把 spreadsheetDrawing 命名空间写成
 * 默认命名空间（标签不带 `xdr:` 前缀）。ExcelJS 4 的 DrawingXform 只认前缀形式，
 * 原样加载会抛 `Cannot read properties of undefined (reading 'anchors')`。
 */
async function buildUnprefixedDrawingWorkbook(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("模块进度");
  ws.getCell("A1").value = "标题";
  ws.getCell("A2").value = 1;
  const zip = await JSZip.loadAsync(toArrayBuffer(await wb.xlsx.writeBuffer()));

  zip.file(
    "xl/drawings/drawing1.xml",
    '<wsDr xmlns="urn:ooxml:drawingml:spreadsheetDrawing"><oneCellAnchor><from><col>0</col><colOff>0</colOff><row>3</row><rowOff>0</rowOff></from><ext cx="6480000" cy="2880000"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><a:graphic xmlns:a="urn:ooxml:drawingml:main"><a:graphicData uri="urn:ooxml:drawingml:chart"><c:chart xmlns:c="urn:ooxml:drawingml:chart" xmlns:r="urn:ooxml:officeDocument:relationships" r:id="rId1"/></a:graphicData></a:graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>',
  );
  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    '<Relationships xmlns="urn:ooxml:package:relationships"><Relationship Type="urn:ooxml:officeDocument:relationships/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<Relationships xmlns="urn:ooxml:package:relationships"><Relationship Type="${DRAWING_REL_TYPE}" Target="/xl/drawings/drawing1.xml" Id="rIdDrawing"/></Relationships>`,
  );

  const sheetXml = await zip.file("xl/worksheets/sheet1.xml")?.async("string");
  if (!sheetXml) throw new Error("测试夹具缺少 sheet1.xml");
  zip.file(
    "xl/worksheets/sheet1.xml",
    sheetXml.replace("</worksheet>", '<drawing r:id="rIdDrawing"/></worksheet>'),
  );

  return zip.generateAsync({ type: "arraybuffer" });
}

describe("含未加 xdr: 前缀 drawing 的 xlsx", () => {
  test("ExcelJS 原样加载会崩，parseSpreadsheet 去掉 drawing 后仍能预览表格", async () => {
    const buffer = await buildUnprefixedDrawingWorkbook();

    // 基线：证明夹具确实复现了 ExcelJS 的 drawing 解析缺陷。
    const raw = new ExcelJS.Workbook();
    await expect(raw.xlsx.load(buffer)).rejects.toThrow();

    const { sheets } = await parseSpreadsheet(buffer);
    expect(sheets.map((sheet) => sheet.name)).toEqual(["模块进度"]);
    expect(sheets[0]?.grid[0]?.[0]?.text).toBe("标题");
    expect(sheets[0]?.grid[1]?.[0]?.text).toBe("1");
  });
});
