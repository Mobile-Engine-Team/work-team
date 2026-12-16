/**
 * Parse an OOXML spreadsheet (`.xlsx/.xlsm`) ArrayBuffer into a lightweight,
 * render-ready model for the workbench Office preview. ExcelJS is imported
 * lazily (it bundles jszip and is heavy) so it only ships when a spreadsheet is
 * actually previewed — replacing the Microsoft online viewer for these files.
 *
 * Only the OOXML xlsx reader is used; binary `.xls`, `.xlsb` and ODF stay on the
 * Microsoft fallback (see `officeFamily` in `file-preview.ts`).
 *
 * 解析范围取「有内容的 used range」，不用 worksheet.rowCount/columnCount
 * （格式刷到远端空单元格会把维度撑到上万）。**不裁剪真实数据行/列**；大表卡顿
 * 由渲染层行虚拟化承担（见 `XlsxTable`）。
 */
import type { Fill, Cell, CellValue, Workbook, Worksheet } from "exceljs";

import {
  parseChartParts,
  type ChartDirection,
  type ChartKind,
  type ChartLegendPos,
  type ChartSourceSpec,
  type RawChart,
} from "./xlsx-charts";
import { formatSpreadsheetNumber } from "./xlsx-number-format";

export type CellAlign = "left" | "center" | "right";

export interface XlsxCell {
  text: string;
  colSpan: number;
  rowSpan: number;
  bold: boolean;
  italic: boolean;
  /** CSS color for the text, or null for the default. */
  color: string | null;
  /** CSS background color from a solid fill, or null. */
  background: string | null;
  align: CellAlign | null;
}

export interface XlsxSheet {
  name: string;
  /** Per-column width in Excel units (≈ characters); null = default. */
  columnWidths: (number | null)[];
  /** Row-major grid; `null` marks a cell covered by a merge above/left of it. */
  grid: (XlsxCell | null)[][];
}

export interface XlsxChartSeries {
  name: string;
  values: (number | null)[];
}

/** 数值已解析好的图表，渲染层直接消费。 */
export interface XlsxChart {
  sheetName: string;
  /** 锚点单元格（0-based），仅用于排序与后续网格定位。 */
  anchorRow: number;
  anchorCol: number;
  kind: ChartKind | null;
  /** 图表类型不支持时的中文名（如「环形图」）。 */
  unsupportedLabel: string | null;
  direction: ChartDirection;
  title: string;
  axisTitle: string;
  legendPos: ChartLegendPos | null;
  numberFormat: string | null;
  categories: string[];
  series: XlsxChartSeries[];
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
  charts: XlsxChart[];
}

const CELL_REF = /^([A-Z]+)(\d+)$/;

/** Convert a column letter run (`A`, `Z`, `AA`…) to a 1-based index. */
export function columnLetterToIndex(letters: string): number {
  let index = 0;
  for (const char of letters) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index;
}

export interface MergeRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** Parse an ExcelJS merge range like `"A1:B2"` into 1-based bounds. */
export function parseMergeRange(range: string): MergeRange | null {
  const [start, end] = range.split(":");
  if (!start || !end) return null;
  const startMatch = CELL_REF.exec(start);
  const endMatch = CELL_REF.exec(end);
  if (!startMatch || !endMatch) return null;
  const colA = columnLetterToIndex(startMatch[1]);
  const rowA = Number(startMatch[2]);
  const colB = columnLetterToIndex(endMatch[1]);
  const rowB = Number(endMatch[2]);
  return {
    top: Math.min(rowA, rowB),
    left: Math.min(colA, colB),
    bottom: Math.max(rowA, rowB),
    right: Math.max(colA, colB),
  };
}

/** Normalize an ExcelJS ARGB hex (`"FFRRGGBB"`) to a CSS `#RRGGBB`. */
export function argbToCss(argb: string | undefined): string | null {
  if (!argb) return null;
  const hex = argb.length === 8 ? argb.slice(2) : argb;
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return `#${hex.toLowerCase()}`;
}

function fillToCss(fill: Fill | undefined): string | null {
  if (!fill || fill.type !== "pattern" || fill.pattern !== "solid") return null;
  return argbToCss(fill.fgColor?.argb);
}

function cellAlign(value: string | undefined): CellAlign | null {
  return value === "left" || value === "center" || value === "right" ? value : null;
}

function cellText(cell: Cell): string {
  const value = cell.value;
  if (typeof value === "number") return formatSpreadsheetNumber(value, cell.numFmt);
  if (value && typeof value === "object" && "result" in value && typeof value.result === "number") {
    return formatSpreadsheetNumber(value.result, cell.numFmt);
  }
  return cell.text ?? "";
}

function toXlsxCell(cell: Cell, span: { rowSpan: number; colSpan: number } | undefined): XlsxCell {
  const font = cell.font ?? {};
  return {
    text: cellText(cell),
    colSpan: span?.colSpan ?? 1,
    rowSpan: span?.rowSpan ?? 1,
    bold: Boolean(font.bold),
    italic: Boolean(font.italic),
    color: argbToCss(font.color?.argb),
    background: fillToCss(cell.fill),
    align: cellAlign(cell.alignment?.horizontal),
  };
}

function key(row: number, col: number): string {
  return `${row}:${col}`;
}

/**
 * 扫描有内容的 used range（1-based 闭区间）。
 * 不用 worksheet.rowCount/columnCount：格式刷到远端空单元格会把维度撑到上万，解析即卡死。
 */
export function measureUsedRange(worksheet: Worksheet): { rows: number; cols: number } {
  let maxRow = 0;
  let maxCol = 0;
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber > maxRow) maxRow = rowNumber;
    row.eachCell({ includeEmpty: false }, (_cell, colNumber) => {
      if (colNumber > maxCol) maxCol = colNumber;
    });
  });
  // merges 可能落在「有值」区域外（仅合并空格），一并纳入 used range。
  for (const range of worksheet.model.merges ?? []) {
    const merge = parseMergeRange(range);
    if (!merge) continue;
    if (merge.bottom > maxRow) maxRow = merge.bottom;
    if (merge.right > maxCol) maxCol = merge.right;
  }
  return { rows: maxRow, cols: maxCol };
}

/**
 * 去掉副本里的 drawing 部件及其工作表引用，供 ExcelJS 解析失败时重试。
 *
 * ExcelJS 4 的 DrawingXform 只认带 `xdr:` 前缀的 spreadSheetDrawing 标签。部分
 * 生成器把该命名空间写成默认命名空间（标签不带前缀），drawing 解析结果为
 * undefined，`reconcile` 取 `drawing.anchors` 抛 TypeError，整个工作簿加载失败。
 * 预览只渲染单元格栅格，不需要 drawing（图表另行解析），所以解析失败时退化为
 * 「无 drawing」副本重试一次；正常文件不会走到这里。
 */
async function stripDrawings(buffer: ArrayBuffer): Promise<ArrayBuffer | null> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buffer);
  const drawingNames = Object.keys(zip.files).filter((name) =>
    /^xl\/drawings\/drawing\d+\.xml$/.test(name),
  );
  if (drawingNames.length === 0) return null;

  for (const name of drawingNames) zip.remove(name);
  for (const name of Object.keys(zip.files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const entry = zip.file(name);
    if (!entry) continue;
    const xml = await entry.async("string");
    const stripped = xml.replace(/<drawing\b[^>]*\/>/g, "");
    if (stripped !== xml) zip.file(name, stripped);
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

function buildSheets(workbook: Workbook): XlsxSheet[] {
  const sheets: XlsxSheet[] = [];
  for (const worksheet of workbook.worksheets) {
    const used = measureUsedRange(worksheet);
    const rowCount = used.rows;
    const colCount = used.cols;

    const spanByMaster = new Map<string, { rowSpan: number; colSpan: number }>();
    const covered = new Set<string>();
    for (const range of worksheet.model.merges ?? []) {
      const merge = parseMergeRange(range);
      if (!merge) continue;
      if (merge.top > rowCount || merge.left > colCount) continue;
      const bottom = Math.min(merge.bottom, rowCount);
      const right = Math.min(merge.right, colCount);
      if (bottom < merge.top || right < merge.left) continue;
      spanByMaster.set(key(merge.top, merge.left), {
        rowSpan: bottom - merge.top + 1,
        colSpan: right - merge.left + 1,
      });
      for (let row = merge.top; row <= bottom; row += 1) {
        for (let col = merge.left; col <= right; col += 1) {
          if (row !== merge.top || col !== merge.left) covered.add(key(row, col));
        }
      }
    }

    const grid: (XlsxCell | null)[][] = [];
    for (let rowNumber = 1; rowNumber <= rowCount; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      const cells: (XlsxCell | null)[] = [];
      for (let colNumber = 1; colNumber <= colCount; colNumber += 1) {
        if (covered.has(key(rowNumber, colNumber))) {
          cells.push(null);
          continue;
        }
        cells.push(toXlsxCell(row.getCell(colNumber), spanByMaster.get(key(rowNumber, colNumber))));
      }
      grid.push(cells);
    }

    const columnWidths: (number | null)[] = [];
    for (let colNumber = 1; colNumber <= colCount; colNumber += 1) {
      columnWidths.push(worksheet.getColumn(colNumber).width ?? null);
    }

    sheets.push({ name: worksheet.name, columnWidths, grid });
  }
  return sheets;
}

/** `Sheet1!$A$1:$B$2` / `'模块 进度'!A1` 里的区域部分。 */
const RANGE_REF = /^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/;

function chartCellValue(value: CellValue | undefined): string | number | null {
  if (typeof value === "number" || typeof value === "string") return value;
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (value instanceof Date) return value.toISOString();
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("result" in value) {
    const result = value.result;
    if (typeof result === "number" || typeof result === "string") return result;
    if (result instanceof Date) return result.toISOString();
  }
  return null;
}

/** 解析系列引用：缓存优先；没有缓存时按 `'工作表'!$B$5:$B$10` 回表格取值。 */
function resolveSourceValues(
  source: ChartSourceSpec,
  sheetName: string,
  workbook: Workbook,
): (string | number | null)[] | null {
  if (source.values) return source.values;
  if (!source.ref) return null;

  const bang = source.ref.lastIndexOf("!");
  const rawSheet = bang >= 0 ? source.ref.slice(0, bang) : sheetName;
  const range = bang >= 0 ? source.ref.slice(bang + 1) : source.ref;
  const targetSheet =
    rawSheet.startsWith("'") && rawSheet.endsWith("'")
      ? rawSheet.slice(1, -1).replace(/''/g, "'")
      : rawSheet;
  const match = RANGE_REF.exec(range);
  if (!match) return null;

  const worksheet = workbook.getWorksheet(targetSheet);
  if (!worksheet) return null;

  const top = Number(match[2]);
  const left = columnLetterToIndex(match[1].toUpperCase());
  const bottom = match[3] ? Number(match[4]) : top;
  const right = match[3] ? columnLetterToIndex(match[3].toUpperCase()) : left;
  if (bottom < top || right < left) return null;
  if ((bottom - top + 1) * (right - left + 1) > 5000) return null;

  const values: (string | number | null)[] = [];
  for (let row = top; row <= bottom; row += 1) {
    for (let col = left; col <= right; col += 1) {
      values.push(chartCellValue(worksheet.getCell(row, col).value));
    }
  }
  return values;
}

function seriesName(
  source: ChartSourceSpec,
  sheetName: string,
  workbook: Workbook,
): string {
  const values = resolveSourceValues(source, sheetName, workbook);
  const first = values?.[0];
  if (typeof first === "string") return first;
  if (typeof first === "number") return formatSpreadsheetNumber(first, source.formatCode);
  return "";
}

function seriesValues(
  source: ChartSourceSpec,
  sheetName: string,
  workbook: Workbook,
): (number | null)[] {
  const values = resolveSourceValues(source, sheetName, workbook) ?? [];
  return values.map((value) => (typeof value === "number" ? value : null));
}

function categoryLabels(
  source: ChartSourceSpec,
  fallbackFormat: string | null,
  sheetName: string,
  workbook: Workbook,
): string[] {
  const values = resolveSourceValues(source, sheetName, workbook) ?? [];
  return values.map((value) => {
    if (value === null) return "";
    if (typeof value === "string") return value;
    return formatSpreadsheetNumber(value, source.formatCode ?? fallbackFormat);
  });
}

function resolveChart(raw: RawChart, workbook: Workbook): XlsxChart {
  const spec = raw.spec;
  const series = spec.series.map((entry, index) => ({
    name: seriesName(entry.name, raw.sheetName, workbook) || `系列 ${index + 1}`,
    values: seriesValues(entry.values, raw.sheetName, workbook),
  }));
  const categorySpec = spec.series
    .map((entry) => entry.categories)
    .find((entry) => entry.ref !== undefined || entry.values !== undefined);
  return {
    sheetName: raw.sheetName,
    anchorRow: raw.anchorRow,
    anchorCol: raw.anchorCol,
    kind: spec.kind,
    unsupportedLabel: spec.unsupportedLabel,
    direction: spec.direction,
    title: spec.title,
    axisTitle: spec.axisTitle,
    legendPos: spec.legendPos,
    numberFormat: spec.numberFormat,
    categories: categorySpec
      ? categoryLabels(categorySpec, spec.numberFormat, raw.sheetName, workbook)
      : [],
    series,
  };
}

/** zip 目录里的条目名是明文，按需扫一遍比整包解压便宜；没有 chart 部件就跳过解析。 */
function containsAscii(buffer: ArrayBuffer, needle: string): boolean {
  const bytes = new Uint8Array(buffer);
  const pattern = new TextEncoder().encode(needle);
  outer: for (let index = 0; index <= bytes.length - pattern.length; index += 1) {
    if (bytes[index] !== pattern[0]) continue;
    for (let offset = 1; offset < pattern.length; offset += 1) {
      if (bytes[index + offset] !== pattern[offset]) continue outer;
    }
    return true;
  }
  return false;
}

async function readRawCharts(buffer: ArrayBuffer): Promise<RawChart[]> {
  if (!containsAscii(buffer, "xl/charts/chart")) return [];
  const { default: JSZip } = await import("jszip");
  try {
    const zip = await JSZip.loadAsync(buffer);
    return await parseChartParts(zip);
  } catch {
    // 图表是附加信息：读不出来只影响图表区，不拖垮表格预览。
    return [];
  }
}

export async function parseSpreadsheet(buffer: ArrayBuffer): Promise<XlsxWorkbook> {
  const rawCharts = await readRawCharts(buffer);
  const ExcelJS = await import("exceljs");

  let workbook: Workbook;
  try {
    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
  } catch (error) {
    const stripped = await stripDrawings(buffer);
    if (stripped === null) throw error;
    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(stripped);
  }

  const sheets = buildSheets(workbook);
  const charts = rawCharts
    .map((raw) => resolveChart(raw, workbook))
    .sort((a, b) => a.anchorRow - b.anchorRow || a.anchorCol - b.anchorCol);
  return { sheets, charts };
}

