import type JSZip from "jszip";
import { SaxesParser } from "saxes";

/**
 * xlsx 图表解析（Phase 2）：只做「工作簿 → 图表规格 + 引用」，数值由调用方按
 * ExcelJS 单元格解析。支持柱状 / 折线 / 饼图。
 *
 * 兼容性要点（来自 q4 报表实测）：
 * - 生成器可能把 chart / drawing 命名空间写成默认命名空间，标签不带 `c:` / `xdr:` 前缀；
 *   因此所有匹配都按 localName，不按前缀。
 * - 图表可能只有 `<c:f>` 公式引用而没有 `numCache`；也有的文件带缓存。统一「缓存优先，
 *   无缓存回退引用解析」。
 */

export type ChartKind = "bar" | "line" | "pie";
export type ChartDirection = "col" | "bar";
export type ChartLegendPos = "r" | "l" | "t" | "b";

/** 一个系列的数据来源：缓存/字面量，或工作表引用（可能两者都有，缓存优先）。 */
export interface ChartSourceSpec {
  ref?: string;
  values?: (string | number | null)[];
  formatCode?: string | null;
}

export interface ChartSeriesSpec {
  name: ChartSourceSpec;
  categories: ChartSourceSpec;
  values: ChartSourceSpec;
}

export interface ChartSpec {
  kind: ChartKind | null;
  /** 不支持时用于提示的元素名，如「环形图」。 */
  unsupportedLabel: string | null;
  direction: ChartDirection;
  title: string;
  axisTitle: string;
  legendPos: ChartLegendPos | null;
  numberFormat: string | null;
  series: ChartSeriesSpec[];
}

export interface RawChart {
  sheetName: string;
  /** 锚点单元格，0-based，用于排序（Phase 3 可做网格定位）。 */
  anchorRow: number;
  anchorCol: number;
  spec: ChartSpec;
}

const CHART_KIND_MAP: Record<string, ChartKind> = {
  barChart: "bar",
  lineChart: "line",
  pieChart: "pie",
};

const UNSUPPORTED_CHART_LABELS: Record<string, string> = {
  areaChart: "面积图",
  area3DChart: "三维面积图",
  bar3DChart: "三维柱形图",
  bubbleChart: "气泡图",
  doughnutChart: "环形图",
  line3DChart: "三维折线图",
  ofPieChart: "复合饼图",
  pie3DChart: "三维饼图",
  radarChart: "雷达图",
  scatterChart: "散点图",
  stockChart: "股价图",
  surfaceChart: "曲面图",
  surface3DChart: "三维曲面图",
};

interface XmlNode {
  local: string;
  attributes: { local: string; value: string }[];
  children: XmlNode[];
  text: string;
}

function parseXml(xml: string): XmlNode {
  const document: XmlNode = { local: "#document", attributes: [], children: [], text: "" };
  const stack: XmlNode[] = [document];
  const parser = new SaxesParser<{ xmlns: true }>({ xmlns: true });
  parser.on("opentag", (tag) => {
    const node: XmlNode = {
      local: tag.local,
      attributes: Object.values(tag.attributes).map((attribute) => ({
        local: attribute.local,
        value: attribute.value,
      })),
      children: [],
      text: "",
    };
    stack[stack.length - 1]?.children.push(node);
    stack.push(node);
  });
  parser.on("text", (text) => {
    const node = stack[stack.length - 1];
    if (node) node.text += text;
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(xml).close();
  return document;
}

function attr(node: XmlNode | undefined, local: string): string | undefined {
  return node?.attributes.find((entry) => entry.local === local)?.value;
}

function child(node: XmlNode | undefined, local: string): XmlNode | undefined {
  return node?.children.find((entry) => entry.local === local);
}

function descendants(node: XmlNode, local: string): XmlNode[] {
  const result: XmlNode[] = [];
  const visit = (parent: XmlNode) => {
    for (const entry of parent.children) {
      if (entry.local === local) result.push(entry);
      visit(entry);
    }
  };
  visit(node);
  return result;
}

function textOf(node: XmlNode | undefined): string {
  if (!node) return "";
  let text = "";
  const visit = (entry: XmlNode) => {
    text += entry.text;
    for (const next of entry.children) visit(next);
  };
  visit(node);
  return text.trim();
}

/** OPC 部件路径：`/xl/...` 绝对路径，或相对于当前部件目录的路径。 */
function resolvePartPath(basePart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const baseDir = basePart.slice(0, basePart.lastIndexOf("/"));
  const parts = baseDir.split("/").filter(Boolean);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "." && segment !== "") parts.push(segment);
  }
  return parts.join("/");
}

function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

async function readPart(zip: JSZip, path: string): Promise<XmlNode | null> {
  const entry = zip.file(path);
  if (!entry) return null;
  return parseXml(await entry.async("string"));
}

async function readRelationships(zip: JSZip, path: string): Promise<Map<string, string>> {
  const root = await readPart(zip, path);
  const relationships = new Map<string, string>();
  if (!root) return relationships;
  for (const relationship of descendants(root, "Relationship")) {
    const id = attr(relationship, "Id");
    const target = attr(relationship, "Target");
    if (id && target) relationships.set(id, target);
  }
  return relationships;
}

function readSource(node: XmlNode | undefined): ChartSourceSpec {
  const source: ChartSourceSpec = {};
  if (!node) return source;

  const reference = child(node, "strRef") ?? child(node, "numRef");
  if (reference) {
    const formula = textOf(child(reference, "f"));
    if (formula) source.ref = formula;
    const cache = child(reference, "numCache") ?? child(reference, "strCache");
    if (cache) {
      source.values = readCache(cache, reference.local === "numRef");
      const formatCode = textOf(child(cache, "formatCode"));
      if (formatCode) source.formatCode = formatCode;
    }
    return source;
  }

  const literal = child(node, "numLit") ?? child(node, "strLit");
  if (literal) source.values = readCache(literal, literal.local === "numLit");
  return source;
}

function readCache(cache: XmlNode, numeric: boolean): (string | number | null)[] {
  const points = descendants(cache, "pt");
  const declaredCount = Number(textOf(child(cache, "ptCount")) || "0");
  const highestIndex = points.reduce(
    (max, point) => Math.max(max, Number(attr(point, "idx") ?? "-1")),
    -1,
  );
  const size = Math.max(declaredCount, highestIndex + 1);
  const values: (string | number | null)[] = Array.from({ length: size }, () => null);
  for (const point of points) {
    const index = Number(attr(point, "idx"));
    if (!Number.isInteger(index) || index < 0) continue;
    const raw = textOf(child(point, "v"));
    if (raw === "") continue;
    values[index] = numeric ? Number(raw) : raw;
  }
  return values;
}

function readLegendPos(chart: XmlNode): ChartLegendPos | null {
  const legend = child(chart, "legend");
  const raw = attr(child(legend, "legendPos"), "val") ?? attr(legend, "val");
  if (raw === "r" || raw === "l" || raw === "t" || raw === "b") return raw;
  return null;
}

function readChartSpec(root: XmlNode): ChartSpec {
  const chart = descendants(root, "chart")[0] ?? root;
  const plotArea = child(chart, "plotArea");

  let plot: XmlNode | undefined;
  let kind: ChartKind | null = null;
  let unsupportedLabel: string | null = null;
  for (const candidate of plotArea?.children ?? []) {
    const mapped = CHART_KIND_MAP[candidate.local];
    if (mapped) {
      kind = mapped;
      plot = candidate;
      break;
    }
    if (!unsupportedLabel) unsupportedLabel = UNSUPPORTED_CHART_LABELS[candidate.local] ?? null;
    if (UNSUPPORTED_CHART_LABELS[candidate.local]) plot = candidate;
  }

  const direction: ChartDirection = attr(child(plot, "barDir"), "val") === "bar" ? "bar" : "col";

  const valueAxis = descendants(plotArea ?? chart, "valAx")[0];
  const formatCode = attr(child(valueAxis, "numFmt"), "formatCode");
  const axisTitle = textOf(child(valueAxis, "title"));

  const series: ChartSeriesSpec[] = [];
  for (const entry of plot?.children ?? []) {
    if (entry.local !== "ser") continue;
    series.push({
      name: readSource(child(entry, "tx")),
      categories: readSource(child(entry, "cat")),
      values: readSource(child(entry, "val")),
    });
  }

  return {
    kind,
    unsupportedLabel,
    direction,
    title: textOf(child(chart, "title")),
    axisTitle,
    legendPos: readLegendPos(chart),
    numberFormat: formatCode ?? null,
    series,
  };
}

interface ChartAnchor {
  row: number;
  col: number;
  chartPartPath: string;
}

async function readAnchors(
  zip: JSZip,
  drawingPath: string,
  drawing: XmlNode,
): Promise<ChartAnchor[]> {
  const relationships = await readRelationships(zip, relsPathFor(drawingPath));
  const anchors: ChartAnchor[] = [];
  const drawingRoot = child(drawing, "wsDr") ?? drawing;
  for (const anchor of drawingRoot.children) {
    if (
      anchor.local !== "oneCellAnchor" &&
      anchor.local !== "twoCellAnchor" &&
      anchor.local !== "absoluteAnchor"
    ) {
      continue;
    }
    const from = child(anchor, "from");
    const chartNode = descendants(child(anchor, "graphicFrame") ?? anchor, "chart")[0];
    const relId = attr(chartNode, "id");
    const target = relId ? relationships.get(relId) : undefined;
    if (!target) continue;
    anchors.push({
      row: Number(textOf(child(from, "row")) || "0"),
      col: Number(textOf(child(from, "col")) || "0"),
      chartPartPath: resolvePartPath(drawingPath, target),
    });
  }
  return anchors;
}

/** 读取工作簿里所有图表；解析失败返回空数组，由调用方决定是否忽略。 */
export async function parseChartParts(zip: JSZip): Promise<RawChart[]> {
  const workbook = await readPart(zip, "xl/workbook.xml");
  if (!workbook) return [];
  const workbookRels = await readRelationships(zip, "xl/_rels/workbook.xml.rels");

  const charts: RawChart[] = [];
  for (const sheet of descendants(workbook, "sheet")) {
    const sheetName = attr(sheet, "name");
    const relId = attr(sheet, "id");
    if (!sheetName || !relId) continue;
    const sheetTarget = workbookRels.get(relId);
    if (!sheetTarget) continue;
    const sheetPath = resolvePartPath("xl/workbook.xml", sheetTarget);
    const sheetXml = await readPart(zip, sheetPath);
    if (!sheetXml) continue;

    const drawingRelId = attr(descendants(sheetXml, "drawing")[0], "id");
    if (!drawingRelId) continue;
    const sheetRels = await readRelationships(zip, relsPathFor(sheetPath));
    const drawingTarget = sheetRels.get(drawingRelId);
    if (!drawingTarget) continue;
    const drawingPath = resolvePartPath(sheetPath, drawingTarget);
    const drawing = await readPart(zip, drawingPath);
    if (!drawing) continue;

    for (const anchor of await readAnchors(zip, drawingPath, drawing)) {
      const chartPart = await readPart(zip, anchor.chartPartPath);
      if (!chartPart) continue;
      charts.push({
        sheetName,
        anchorRow: anchor.row,
        anchorCol: anchor.col,
        spec: readChartSpec(chartPart),
      });
    }
  }
  return charts;
}
