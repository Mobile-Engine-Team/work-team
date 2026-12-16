import path from "node:path";

// 必须与 runtime.mjs 的 normalizeWorkspaceKey 完全一致(全平台小写 + 反斜杠归一)。
// 登记键经 normalizeWorkspaceKey 写入(恒小写),若此处仅在 win32 小写,则 mac/Linux
// 上目标路径含任何大写字母(~/Desktop、~/Documents 等)就永不匹配,导致「只能同步到
// 已登记的本地工作空间」在非 Windows 平台原样重现。
function normalizedPath(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  return path.resolve(value.trim()).replace(/\\/g, "/").toLowerCase();
}

export function isManagedLocalWorkspacePath(projectDir, workspacePaths) {
  const target = normalizedPath(projectDir);
  return Boolean(target && workspacePaths.some((workspacePath) => normalizedPath(workspacePath) === target));
}
