/**
 * 引擎「写文件」工具的结构化事实（opencode 引擎多版本共用口径，唯一出处）。
 *
 * 使用方：result-file-finalizer（交付文件收集；上报插件的原
 * acceptedLines/rejectedLines 新建行数统计已随字段改恒 0 移除）。字段形态以
 * 引擎 1.16.2 / 1.18.x 实测为准（随包 1.16.2 write 工具：metadata
 * {diagnostics, filepath, exists}，exists=写前是否存在；edit 工具：
 * metadata.filediff {file, patch, before, after, additions, deletions}；
 * apply_patch：metadata.files[] {type, filePath, additions, deletions}）。
 * 引擎升级需复验。
 */

/** 写文件工具族：write=整文件写入（可新建/覆盖）；edit=原地编辑；patch=多文件补丁。 */
export type EngineFileWriteToolKind = "write" | "edit" | "patch";

/** 归一工具名（trim + 小写）→ 写文件工具族。 */
const ENGINE_FILE_WRITE_TOOL_KINDS: Readonly<
  Record<string, EngineFileWriteToolKind>
> = {
  write: "write",
  write_file: "write",
  edit: "edit",
  edit_file: "edit",
  apply_patch: "patch",
  patch: "patch",
};

/** 工具名归一后查写文件工具族；非写文件工具（或非字符串）返回 null。 */
export function engineFileWriteToolKind(tool: unknown): EngineFileWriteToolKind | null {
  if (typeof tool !== "string") return null;
  return ENGINE_FILE_WRITE_TOOL_KINDS[tool.trim().toLowerCase()] ?? null;
}

/** 写文件工具 input 里路径字段的出现序（引擎多版本形态差异，逐个尝试）。 */
export const ENGINE_FILE_WRITE_PATH_FIELDS: readonly string[] = [
  "filePath",
  "filepath",
  "file_path",
  "path",
];

/** 按字段序取 input 里第一个非空字符串路径；没有则空串。 */
export function engineFileWriteInputPath(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  for (const field of ENGINE_FILE_WRITE_PATH_FIELDS) {
    const value = Reflect.get(input, field);
    if (typeof value !== "string") continue;
    const path = value.trim();
    if (path) return path;
  }
  return "";
}
