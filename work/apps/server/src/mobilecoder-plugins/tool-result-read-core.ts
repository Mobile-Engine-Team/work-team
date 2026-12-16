import { isAbsolute, relative, resolve, sep } from "node:path";
import { directoryComparisonKey, directoryWithin } from "@openwork/mobilework-paths/directory-identity";
import { z } from "zod";
import { TOOL_RESULT_BUDGET, toolResultDigest } from "./tool-result-store.js";
import type { ToolPartState } from "./compaction-pruner-core.js";

const displaySchema = z.object({
  type: z.literal("file"), path: z.string(), text: z.string(),
  lineStart: z.number().int().positive(), lineEnd: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(), truncated: z.boolean(),
});

// 包括真实状态/元数据/附件；任何后置过滤或状态变更都不再投影旧版本。
export function toolResultHash(state: ToolPartState): string {
  return toolResultDigest(JSON.stringify([state.input, state.output, state.title, state.metadata, state.attachments]));
}

/** 仅适配固定引擎的原生文件文本 read；不解析未知工具、目录、媒体或附带规则的输出。 */
export function fixedReadView(state: ToolPartState, id: string, worktree: string) {
  const output = state.output;
  const parsed = displaySchema.safeParse(state.metadata?.display);
  if (typeof output !== "string" || !parsed.success || state.attachments?.length ||
    !Array.isArray(state.metadata?.loaded) || state.metadata.loaded.length ||
    typeof state.metadata.truncated !== "boolean") return;
  const display = parsed.data;
  const input = state.input;
  if (!input || Object.keys(input).some(key => !["filePath", "offset", "limit"].includes(key)) ||
    typeof input.filePath !== "string" || !isAbsolute(input.filePath) || !isAbsolute(display.path) ||
    directoryComparisonKey(input.filePath) !== directoryComparisonKey(display.path) ||
    !directoryWithin(resolve(display.path), resolve(worktree), sep) || display.truncated !== state.metadata.truncated ||
    display.lineStart !== (input.offset ?? 1)) return;
  const lines = display.text.split("\n");
  if (display.lineEnd !== display.lineStart + lines.length - 1 || display.totalLines < display.lineEnd) return;
  const numbered = lines.map((line, index) => `${display.lineStart + index}: ${line}`).join("\n");
  const prefix = `<path>${display.path}</path>\n<type>file</type>\n<content>\n`;
  if (!output.startsWith(prefix + numbered + "\n\n") || !output.endsWith("\n</content>")) return;
  const footer = output.slice((prefix + numbered).length, -"\n</content>".length);
  const expected = display.truncated
    ? [`\n\n(Output capped at 50 KB. Showing lines ${display.lineStart}-${display.lineEnd}. Use offset=${display.lineEnd + 1} to continue.)`,
      `\n\n(Showing lines ${display.lineStart}-${display.lineEnd} of ${display.totalLines}. Use offset=${display.lineEnd + 1} to continue.)`]
    : [`\n\n(End of file - total ${display.totalLines} lines)`];
  if (!expected.includes(footer)) return;
  // 短结果仍登记并免年龄剪枝，但不包装、不另存全文。
  if (Buffer.byteLength(output) <= TOOL_RESULT_BUDGET) return { text: output, path: display.path, permissionPattern: relative(worktree, display.path) };
  const sourceHash = toolResultDigest(output);
  const header = `[固定 read 片段 v1]\n路径: ${display.path}\n执行状态: completed；来源全文完整性: unknown\n` +
    `捕获阶段: native-after（已有首次限长）；capture_complete=true，仅指保存的工具输出\n` +
    `捕获行: ${display.lineStart}-${display.lineEnd}；引擎截断: ${display.truncated}；长行裁切按原文标记\n` +
    `同版详情: result_read({"result_id":"${id}","version":"${sourceHash}","cursor":0})\n` +
    "回读的是本次已保存片段，不是最新文件或未捕获全文。cursor 是保存输出的 UTF-16 偏移。\n\n";
  const suffix = `\n[本视图只含以下完整行；其余已捕获内容请按同版引用回读]${footer}\n`;
  let text = header;
  for (let index = 0; index < lines.length; index++) {
    const line = `${display.lineStart + index}: ${lines[index]}\n`;
    if (Buffer.byteLength(text + line + suffix) > TOOL_RESULT_BUDGET) break;
    text += line;
  }
  text += suffix;
  if (Buffer.byteLength(text) > TOOL_RESULT_BUDGET || text === header + suffix) return;
  return { text, path: display.path, permissionPattern: relative(worktree, display.path) };
}

/** 固定预算分页；不切代理对，优先完整行，超长单行才按字符分页并明确坐标。 */
export function readResultPage(output: string, cursor: number) {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > output.length ||
    (cursor > 0 && /[\uDC00-\uDFFF]/.test(output[cursor] ?? "") && /[\uD800-\uDBFF]/.test(output[cursor - 1]))) {
    throw new Error("tool_result_cursor_invalid");
  }
  let end = cursor, bytes = 0;
  while (end < output.length) {
    const point = output.codePointAt(end);
    if (point === undefined) break;
    const char = String.fromCodePoint(point), size = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + size > 12 * 1024) break;
    bytes += size; end += char.length;
  }
  if (end < output.length) { const newline = output.lastIndexOf("\n", end - 1); if (newline >= cursor) end = newline + 1; }
  return { cursor, end, next_cursor: end < output.length ? end : null, text: output.slice(cursor, end),
    capture_complete: true, source_complete: "unknown", range_unit: "UTF-16", total: output.length };
}
