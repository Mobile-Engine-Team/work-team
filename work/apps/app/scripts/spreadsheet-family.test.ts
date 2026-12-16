import { describe, expect, it } from "bun:test";

import { spreadsheetFamilyForPath } from "../src/react-app/domains/session/artifacts/spreadsheet-family";

/**
 * 表格扩展名分类的唯一事实源。下游三处（open-target preview 分类 / file-preview
 * 本地渲染器覆盖 / artifact-edit 编辑门控）全部由此派生——本表改一行，三处同时生效。
 *
 * 档位语义：
 * - text   （.csv/.tsv）：按文本存取，编辑无损；
 * - local  （.xlsx/.xlsm）：OOXML，ExcelJS 保真只读渲染，编辑关闭（写回丢多 sheet/样式）；
 * - legacy （.xls/.ods）：无本地只读渲染器，保留编辑但保存前需有损确认。
 */
const CASES: Array<[string, ReturnType<typeof spreadsheetFamilyForPath>]> = [
  ["data.csv", "text"],
  ["sheet.tsv", "text"],
  ["book.xlsx", "local"],
  ["macro.xlsm", "local"],
  ["legacy.xls", "legacy"],
  ["open.ods", "legacy"],
  ["a/b/BOOK.XLSX", "local"], // 大小写不敏感
  ["report.md", null],
  ["app.ts", null],
  ["archive.zip", null],
  ["noext", null],
];

describe("spreadsheetFamilyForPath（表格扩展名单一判定）", () => {
  for (const [path, expected] of CASES) {
    it(`${path} → ${expected}`, () => {
      expect(spreadsheetFamilyForPath(path)).toBe(expected);
    });
  }
});
