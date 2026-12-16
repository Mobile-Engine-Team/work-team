import { normalizeDirectoryPath } from "../../../app/utils";
import { joinDefaultStoragePath } from "./default-workspace-storage";

/**
 * 工作空间名称校验 SSOT：
 * - 非空
 * - 不含文件系统非法字符 `\ / : * ? " < > |`（含 `.` / `..` 保留名）
 * - 在默认存储位置下不与已登记工作空间路径重复
 *
 * 「从文件夹路径提取名称」也收敛在此（此前 folderNameFromPath 在
 * session-route-workspaces / settings-route 两处复制）。
 */

export type WorkspaceNameValidationError =
  | "empty"
  | "invalid_chars"
  | "duplicate_in_default_storage";

export type ValidWorkspaceName = { valid: true; trimmedName: string };
export type InvalidWorkspaceName = { valid: false; error: WorkspaceNameValidationError };
export type WorkspaceNameValidation = ValidWorkspaceName | InvalidWorkspaceName;

const INVALID_WORKSPACE_NAME_CHARS = /[\\/:*?"<>|]/;

/** 从本地文件夹路径提取默认工作空间名（取末段，兼容 \ 与 / 分隔符）。 */
export function workspaceNameFromPath(folderPath: string): string {
  const normalized = String(folderPath ?? "").trim().replace(/[\\/]+$/, "");
  const lastSeparator = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  return lastSeparator >= 0 ? normalized.slice(lastSeparator + 1) : normalized;
}

/**
 * 校验工作空间名称。`existingWorkspacePaths` 为已登记工作空间 path 列表，
 * `storageDir` 为默认存储父目录（重名按归一化后的完整路径比对）。
 */
export function validateWorkspaceName(
  name: string,
  existingWorkspacePaths: string[],
  storageDir: string,
): WorkspaceNameValidation {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return { valid: false, error: "empty" };
  if (INVALID_WORKSPACE_NAME_CHARS.test(trimmed) || trimmed === "." || trimmed === "..") {
    return { valid: false, error: "invalid_chars" };
  }
  const candidate = normalizeDirectoryPath(joinDefaultStoragePath(storageDir, trimmed));
  if (candidate && existingWorkspacePaths.some((path) => normalizeDirectoryPath(path) === candidate)) {
    return { valid: false, error: "duplicate_in_default_storage" };
  }
  return { valid: true, trimmedName: trimmed };
}
