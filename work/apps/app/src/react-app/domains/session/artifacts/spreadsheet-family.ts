/**
 * 表格扩展名的单一判定（SSOT）——`open-target.previewForPath` 的 preview 分类、
 * `file-preview.officeFamily` 的本地渲染器覆盖、`artifact-edit` 的编辑门控都从这一处
 * 派生，禁止任何调用方再各自维护扩展名列表（`.xlsm`/`.xls`/`.ods` 曾三处口径互斥）。
 *
 * 三档语义：
 * - `text`（.csv/.tsv）：按文本存取，编辑无损；
 * - `local`（.xlsx/.xlsm）：OOXML，有 ExcelJS 本地保真只读渲染器（`xlsx-model.ts`）；
 *   因 `serializeSpreadsheet` 写回丢多 sheet/样式，编辑关闭（只读）。
 * - `legacy`（.xls/.ods）：无本地只读渲染器（只读兜底是微软在线预览，内网部署不可达），
 *   经 SheetJS 的 SheetEditor 可看可编，但写回同样有损——保留编辑并在保存前显式确认。
 */
export type SpreadsheetFamily = "text" | "local" | "legacy";

const TEXT_SPREADSHEET_EXTS = [".csv", ".tsv"];
const LOCAL_SPREADSHEET_EXTS = [".xlsx", ".xlsm"];
const LEGACY_SPREADSHEET_EXTS = [".xls", ".ods"];

/** 按路径/URL 判定表格族；非表格返回 null。 */
export function spreadsheetFamilyForPath(value: string): SpreadsheetFamily | null {
  const name = (value.split(/[\\/]/).pop() ?? "").toLowerCase();
  const index = name.lastIndexOf(".");
  const ext = index >= 0 ? name.slice(index) : "";
  if (TEXT_SPREADSHEET_EXTS.includes(ext)) return "text";
  if (LOCAL_SPREADSHEET_EXTS.includes(ext)) return "local";
  if (LEGACY_SPREADSHEET_EXTS.includes(ext)) return "legacy";
  return null;
}
