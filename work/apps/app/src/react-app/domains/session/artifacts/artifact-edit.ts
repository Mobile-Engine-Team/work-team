import type { OpenTarget, OpenTargetPreview } from "./open-target";
import { spreadsheetFamilyForPath } from "./spreadsheet-family";

/**
 * 交付物「编辑门控」(Phase 3d)——把「谁可编辑 / 用哪个编辑器 / 是否随开即编」这些
 * 原先散落在 ArtifactPanel 里的判定,收敛成一组与 React 无关、可单测的纯函数。
 *
 * 核心门控:**仅工作区文件(kind==="file")可编辑**;远端 URL 交付物(kind==="url")
 * 只读。合并后工作台(A)将同时承载远端与工作区两种来源(Phase 3e),届时据此决定
 * 「渲染只读预览」还是「渲染可编辑器」——远端 sheet/文本走注册表的只读视图、工作区的
 * 才挂编辑器。此处先把语义与门控定下来,Panel B 经此消费,行为保持不变。
 *
 * 表格编辑按 `spreadsheet-family.ts` 分档：`text`(csv/tsv)无损可编;`local`(xlsx/xlsm)
 * 因写回丢多 sheet/样式而**只读**(有 ExcelJS 保真渲染器兜底);`legacy`(xls/ods)无本地
 * 只读渲染器,保留编辑但保存有损(保存前经 `sheetSaveIsLossy` 显式确认)。
 */

/** 支持的编辑器种类。 */
export type ArtifactEditor = "text" | "sheet";

const TEXT_EDIT_PREVIEWS: OpenTargetPreview[] = ["markdown", "text", "sheet", "html", "mindmap"];

/**
 * 内容是否按**文本**加载/编辑:markdown/text/html,以及 text 档表格(csv/tsv 归
 * `sheet` 但按文本存取)。local/legacy 档(xlsx/xlsm/xls/ods)为二进制表格,不在此列。
 * 既决定取数模式(文本 vs 二进制),也是文本可编辑的必要条件。
 */
export function isTextContent(target: OpenTarget): boolean {
  const family = spreadsheetFamilyForPath(target.value);
  return TEXT_EDIT_PREVIEWS.includes(target.preview) && family !== "local" && family !== "legacy";
}

/** 门控:仅工作区文件可编辑,远端 URL 交付物只读。 */
export function isEditableTarget(target: OpenTarget): boolean {
  return target.kind === "file";
}

/** 是否提供**文本编辑器**(可编辑 且 内容为文本)。Panel B 的「编辑」按钮据此显隐。 */
export function canEditAsText(target: OpenTarget): boolean {
  return isEditableTarget(target) && isTextContent(target);
}

/** 是否用**表格编辑器**(可编辑 且 preview 为 sheet)。local 档(xlsx/xlsm)只读走保真渲染器;csv/tsv 只读时表格编辑器亦作展示。 */
export function usesSheetEditor(target: OpenTarget): boolean {
  return isEditableTarget(target) && target.preview === "sheet" && spreadsheetFamilyForPath(target.value) !== "local";
}

/** 表格保存是否有损(serialize 只写单 sheet 纯值):legacy 档(xls/ods)保存前需显式确认。 */
export function sheetSaveIsLossy(target: OpenTarget): boolean {
  return usesSheetEditor(target) && spreadsheetFamilyForPath(target.value) === "legacy";
}

/** markdown 打开即进入编辑草稿(所见即所得),其余文本需先点「编辑」。 */
export function autoEditsOnOpen(target: OpenTarget): boolean {
  return canEditAsText(target) && target.preview === "markdown";
}

/** 文本编辑器高亮语言:markdown 用 markdown,其余(含 csv/tsv 原文)用 text。 */
export function textEditorLanguage(preview: OpenTargetPreview): "markdown" | "text" {
  return preview === "markdown" ? "markdown" : "text";
}
