import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import { parseSpreadsheet } from "../src/react-app/domains/session/artifacts/xlsx-model";
import { formatSpreadsheetNumber } from "../src/react-app/domains/session/artifacts/xlsx-number-format";
import { toArrayBuffer } from "../src/test/helpers/array-buffer";

// 命名空间标识只在 XML 内做匹配，不发起网络请求；这里用 urn 占位，避免夹具出现外网地址。
const CHART_NS = "urn:ooxml:drawingml:chart";
const DRAWING_NS = "urn:ooxml:drawingml:spreadsheetDrawing";
const MAIN_NS = "urn:ooxml:drawingml:main";
const REL_NS = "urn:ooxml:package:relationships";
const OFFICE_REL_NS = "urn:ooxml:officeDocument:relationships";

/** 无缓存、默认命名空间的柱状图：标签不带 `c:` 前缀，数值只能回表格取值。 */
const BAR_CHART_XML = `<chartSpace xmlns="${CHART_NS}" xmlns:a="${MAIN_NS}">
  <chart>
    <title><tx><rich><a:p><a:r><a:t>模块进度</a:t></a:r></a:p></rich></tx></title>
    <plotArea>
      <barChart>
        <barDir val="col"/>
        <ser>
          <idx val="0"/>
          <tx><strRef><f>'模块进度'!$B$4</f></strRef></tx>
          <cat><strRef><f>'模块进度'!$A$5:$A$10</f></strRef></cat>
          <val><numRef><f>'模块进度'!$B$5:$B$10</f></numRef></val>
        </ser>
        <ser>
          <idx val="1"/>
          <tx><strRef><f>'模块进度'!$C$4</f></strRef></tx>
          <cat><strRef><f>'模块进度'!$A$5:$A$10</f></strRef></cat>
          <val><numRef><f>'模块进度'!$C$5:$C$10</f></numRef></val>
        </ser>
      </barChart>
      <valAx>
        <title><tx><rich><a:p><a:r><a:t>完成率</a:t></a:r></a:p></rich></tx></title>
        <numFmt formatCode="0%" sourceLinked="0"/>
      </valAx>
    </plotArea>
    <legend><legendPos val="r"/></legend>
  </chart>
</chartSpace>`;

/** 带 numCache 的饼图：引用指向不存在的工作表，只能命中缓存。 */
const PIE_CHART_XML = `<c:chartSpace xmlns:c="${CHART_NS}">
  <c:chart>
    <c:plotArea>
      <c:pieChart>
        <c:ser>
          <c:idx val="0"/>
          <c:tx><c:strRef><c:f>缓存页!$B$4</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>占比</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:f>缓存页!$A$5:$A$7</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>甲</c:v></c:pt><c:pt idx="1"><c:v>乙</c:v></c:pt><c:pt idx="2"><c:v>丙</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:f>缓存页!$B$5:$B$7</c:f><c:numCache><c:formatCode>0.0</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:pieChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;

/** 不支持的类型：解析出中文名用于提示。 */
const DOUGHNUT_CHART_XML = `<c:chartSpace xmlns:c="${CHART_NS}">
  <c:chart><c:plotArea><c:doughnutChart><c:holeSize val="75"/></c:doughnutChart></c:plotArea></c:chart>
</c:chartSpace>`;

function anchorXml(row: number, relId: string): string {
  return `<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="6480000" cy="2880000"/><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="1" name="Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic xmlns:a="${MAIN_NS}"><a:graphicData uri="${CHART_NS}"><c:chart xmlns:c="${CHART_NS}" xmlns:r="${OFFICE_REL_NS}" r:id="${relId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`;
}

/** 构造带 3 张图表的工作簿（柱状无缓存 / 饼图带缓存 / 不支持的环形图）。 */
async function buildChartWorkbook(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("模块进度");
  ws.getCell("B4").value = "计划完成率";
  ws.getCell("C4").value = "实际完成率";
  const categories = ["立项", "研发", "测试", "上线", "复盘", "归档"];
  const planned = [0.4, 0.55, 0.6, 0.7, 0.8, 0.9];
  const actual = [0.35, 0.5, 0.65, 0.72, 0.78, 0.95];
  categories.forEach((label, index) => {
    const row = 5 + index;
    ws.getCell(`A${row}`).value = label;
    ws.getCell(`B${row}`).value = planned[index] ?? 0;
    ws.getCell(`B${row}`).numFmt = "0%";
    ws.getCell(`C${row}`).value = actual[index] ?? 0;
  });
  ws.getCell("D5").value = 1234.5;
  ws.getCell("D5").numFmt = "#,##0.00";

  const zip = await JSZip.loadAsync(toArrayBuffer(await wb.xlsx.writeBuffer()));
  zip.file("xl/charts/chart1.xml", BAR_CHART_XML);
  zip.file("xl/charts/chart2.xml", PIE_CHART_XML);
  zip.file("xl/charts/chart3.xml", DOUGHNUT_CHART_XML);
  zip.file(
    "xl/drawings/drawing1.xml",
    `<xdr:wsDr xmlns:xdr="${DRAWING_NS}" xmlns:a="${MAIN_NS}">${anchorXml(11, "rId1")}${anchorXml(29, "rId2")}${anchorXml(44, "rId3")}</xdr:wsDr>`,
  );
  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    `<Relationships xmlns="${REL_NS}"><Relationship Type="${OFFICE_REL_NS}/chart" Target="/xl/charts/chart1.xml" Id="rId1"/><Relationship Type="${OFFICE_REL_NS}/chart" Target="/xl/charts/chart2.xml" Id="rId2"/><Relationship Type="${OFFICE_REL_NS}/chart" Target="/xl/charts/chart3.xml" Id="rId3"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<Relationships xmlns="${REL_NS}"><Relationship Type="${OFFICE_REL_NS}/drawing" Target="/xl/drawings/drawing1.xml" Id="rIdDrawing"/></Relationships>`,
  );
  const sheetXml = await zip.file("xl/worksheets/sheet1.xml")?.async("string");
  if (!sheetXml) throw new Error("测试夹具缺少 sheet1.xml");
  zip.file(
    "xl/worksheets/sheet1.xml",
    sheetXml.replace("</worksheet>", '<drawing r:id="rIdDrawing"/></worksheet>'),
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

describe("xlsx 图表解析", () => {
  test("柱状图：无 numCache 时按引用回表格取值，并解析标题/轴/图例/数字格式", async () => {
    const buffer = await buildChartWorkbook();
    const { sheets, charts } = await parseSpreadsheet(buffer);

    expect(sheets.map((sheet) => sheet.name)).toEqual(["模块进度"]);
    expect(charts).toHaveLength(3);

    const bar = charts[0];
    expect(bar?.sheetName).toBe("模块进度");
    expect(bar?.anchorRow).toBe(11);
    expect(bar?.kind).toBe("bar");
    expect(bar?.direction).toBe("col");
    expect(bar?.title).toBe("模块进度");
    expect(bar?.axisTitle).toBe("完成率");
    expect(bar?.legendPos).toBe("r");
    expect(bar?.numberFormat).toBe("0%");
    expect(bar?.categories).toEqual(["立项", "研发", "测试", "上线", "复盘", "归档"]);
    expect(bar?.series.map((series) => series.name)).toEqual(["计划完成率", "实际完成率"]);
    expect(bar?.series[0]?.values).toEqual([0.4, 0.55, 0.6, 0.7, 0.8, 0.9]);
    expect(bar?.series[1]?.values).toEqual([0.35, 0.5, 0.65, 0.72, 0.78, 0.95]);
  });

  test("饼图：有 numCache 时优先用缓存，不解析引用", async () => {
    const buffer = await buildChartWorkbook();
    const { charts } = await parseSpreadsheet(buffer);

    const pie = charts[1];
    expect(pie?.kind).toBe("pie");
    expect(pie?.anchorRow).toBe(29);
    expect(pie?.categories).toEqual(["甲", "乙", "丙"]);
    expect(pie?.series[0]?.name).toBe("占比");
    expect(pie?.series[0]?.values).toEqual([1, 2, 3]);
  });

  test("不支持的类型保留中文名，供 UI 提示", async () => {
    const buffer = await buildChartWorkbook();
    const { charts } = await parseSpreadsheet(buffer);

    const doughnut = charts[2];
    expect(doughnut?.kind).toBeNull();
    expect(doughnut?.unsupportedLabel).toBe("环形图");
  });

  test("单元格数字格式（百分比 / 千分位）进入表格文本", async () => {
    const buffer = await buildChartWorkbook();
    const { sheets } = await parseSpreadsheet(buffer);

    expect(sheets[0]?.grid[4]?.[1]?.text).toBe("40%");
    expect(sheets[0]?.grid[4]?.[3]?.text).toBe("1,234.50");
  });
});

describe("formatSpreadsheetNumber", () => {
  test("百分比", () => {
    expect(formatSpreadsheetNumber(0.4, "0%")).toBe("40%");
    expect(formatSpreadsheetNumber(0.125, "0.0%")).toBe("12.5%");
  });

  test("千分位与定点小数", () => {
    expect(formatSpreadsheetNumber(1234.5, "#,##0.00")).toBe("1,234.50");
    expect(formatSpreadsheetNumber(1.5, "0.00")).toBe("1.50");
    expect(formatSpreadsheetNumber(1.6, "0")).toBe("2");
  });

  test("General / 未给格式时保留原值", () => {
    expect(formatSpreadsheetNumber(1.5, null)).toBe("1.5");
    expect(formatSpreadsheetNumber(42, "General")).toBe("42");
    expect(formatSpreadsheetNumber(Number.NaN, "0")).toBe("");
  });
});
