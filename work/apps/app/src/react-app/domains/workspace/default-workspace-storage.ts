/**
 * 默认存储位置（A3 语义）的唯一判定入口：
 * 新工作空间创建在「默认工作空间目录」之下（`<默认工作空间.path>/<名称>`）。
 *
 * 路径解析只认 server 列表里 isDefault 的本地工作空间；接线层可通过
 * `resolveScratchFolderPathFallback` 注入 shell 的 `resolveScratchFolderPath`
 * 作兜底（domains 不得直接 import shell，故由调用方注入）。
 */

export type DefaultWorkspaceLike = {
  id: string;
  path?: string | null;
  isDefault?: boolean;
  workspaceType?: "local" | "remote" | string | null;
};

/** 拼接默认存储目录与工作空间名（同步纯函数，供校验与创建共用）。 */
export function joinDefaultStoragePath(storageDir: string, name: string): string {
  const dir = String(storageDir ?? "").trim().replace(/[\\/]+$/, "");
  const trimmedName = String(name ?? "").trim();
  if (!dir || !trimmedName) return "";
  const separator = dir.includes("\\") ? "\\" : "/";
  return `${dir}${separator}${trimmedName}`;
}

/** 列表中 isDefault 的本地工作空间目录（保持 server 列表顺序，取第一个命中）。 */
export function defaultWorkspaceDirFromList(
  workspaces: DefaultWorkspaceLike[],
): string | null {
  for (const workspace of workspaces) {
    if (workspace.isDefault !== true) continue;
    if ((workspace.workspaceType ?? "local") === "remote") continue;
    const workspacePath = String(workspace.path ?? "").trim();
    if (workspacePath) return workspacePath;
  }
  return null;
}

/** 解析默认存储父目录：列表优先，fallback 兜底；均不可得返回 null（入口应禁用）。 */
export async function resolveDefaultStorageDir(input: {
  workspaces: DefaultWorkspaceLike[];
  resolveScratchFolderPathFallback?: () => Promise<string | null>;
}): Promise<string | null> {
  const fromList = defaultWorkspaceDirFromList(input.workspaces);
  if (fromList) return fromList;
  if (!input.resolveScratchFolderPathFallback) return null;
  try {
    return (await input.resolveScratchFolderPathFallback()) || null;
  } catch {
    return null;
  }
}
