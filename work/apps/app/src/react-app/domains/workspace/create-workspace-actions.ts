import {
  resolveWorkspaceListSelectedId,
  type WorkspaceList,
} from "../../../app/lib/desktop";
import { OpenworkServerError } from "../../../app/lib/openwork-server";
import { joinDefaultStoragePath } from "./default-workspace-storage";
import {
  validateWorkspaceName,
  workspaceNameFromPath,
} from "./workspace-name-validator";

/**
 * 工作空间创建动作层（两种创建模式互相独立，入口经 DI 注入外部能力，可独立单测）：
 * - createWorkspaceByLocalFolder：唤起系统文件夹选择器，文件夹名即空间名
 * - createWorkspaceInDefaultStorage：在默认存储位置下以输入名创建空间文件夹
 *
 * 失败一律返回 `{ ok: false, reason }`，不嵌套重试、不用 null 伪造成功；
 * cancelled（用户取消选择器）由调用方静默处理。
 */

export type CreateWorkspaceMode = "local-folder" | "default-storage";

export type CreateWorkspaceDeps = {
  createLocalWorkspace: (payload: {
    folderPath: string;
    name: string;
    preset: string;
  }) => Promise<WorkspaceList>;
  /** 模式 A 使用：唤起系统文件夹选择器；取消返回 null。 */
  pickDirectory?: (options?: { title?: string }) => Promise<string | null>;
  /** 模式 B 使用：解析默认存储父目录（A3：默认工作空间目录本身）。 */
  resolveDefaultStorageDir?: () => Promise<string | null>;
};

export type CreateWorkspaceSuccess = {
  ok: true;
  workspaceId: string;
  name: string;
  folderPath: string;
  list: WorkspaceList;
};

export type CreateWorkspaceFailure =
  | { ok: false; reason: "cancelled" }
  | { ok: false; reason: "invalid_name" }
  | { ok: false; reason: "no_default_storage" }
  | { ok: false; reason: "owned_by_other_account" }
  | { ok: false; reason: "shared_parent" }
  | { ok: false; reason: "create_failed"; error?: string };

export type CreateWorkspaceResult = CreateWorkspaceSuccess | CreateWorkspaceFailure;

function createdWorkspaceIdFromList(list: WorkspaceList): string {
  return resolveWorkspaceListSelectedId(list) || list.workspaces[list.workspaces.length - 1]?.id || "";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 服务端跨账号互斥错误（workdir-ownership 账本判定：目录被其他账号占用/包含/被包含）。 */
function isWorkspaceOwnedByOtherAccount(error: unknown): boolean {
  return error instanceof OpenworkServerError
    && (error.causeCode === "workspace_owned_by_other_account"
      || error.code === "workspace_owned_by_other_account");
}

/** 模式 A：选择本地文件夹创建 —— 文件夹名称即为空间名称。 */
export async function createWorkspaceByLocalFolder(
  deps: CreateWorkspaceDeps,
  options: { title?: string; preset?: string } = {},
): Promise<CreateWorkspaceResult> {
  if (!deps.pickDirectory) return { ok: false, reason: "cancelled" };
  const picked = await deps.pickDirectory({ title: options.title });
  const folderPath = (picked ?? "").trim();
  if (!folderPath) return { ok: false, reason: "cancelled" };

  const name = workspaceNameFromPath(folderPath);
  if (!name) return { ok: false, reason: "invalid_name" };

  try {
    const list = await deps.createLocalWorkspace({
      folderPath,
      name,
      preset: options.preset ?? "starter",
    });
    return {
      ok: true,
      workspaceId: createdWorkspaceIdFromList(list),
      name,
      folderPath,
      list,
    };
  } catch (error) {
    if (error instanceof OpenworkServerError && error.causeCode === "workspace_shared_parent") {
      return { ok: false, reason: "shared_parent" };
    }
    if (isWorkspaceOwnedByOtherAccount(error)) {
      return { ok: false, reason: "owned_by_other_account" };
    }
    return { ok: false, reason: "create_failed", error: describeError(error) };
  }
}

/** 模式 B：默认存储空间创建 —— 在默认存储位置下创建同名文件夹（名称校验防御性兜底）。 */
export async function createWorkspaceInDefaultStorage(
  deps: CreateWorkspaceDeps,
  options: { name: string; preset?: string; existingWorkspacePaths?: string[] },
): Promise<CreateWorkspaceResult> {
  if (!deps.resolveDefaultStorageDir) return { ok: false, reason: "no_default_storage" };
  const storageDir = await deps.resolveDefaultStorageDir();
  if (!storageDir) return { ok: false, reason: "no_default_storage" };

  const validation = validateWorkspaceName(
    options.name,
    options.existingWorkspacePaths ?? [],
    storageDir,
  );
  if (!validation.valid) return { ok: false, reason: "invalid_name" };

  const folderPath = joinDefaultStoragePath(storageDir, validation.trimmedName);
  if (!folderPath) return { ok: false, reason: "no_default_storage" };

  try {
    const list = await deps.createLocalWorkspace({
      folderPath,
      name: validation.trimmedName,
      preset: options.preset ?? "starter",
    });
    return {
      ok: true,
      workspaceId: createdWorkspaceIdFromList(list),
      name: validation.trimmedName,
      folderPath,
      list,
    };
  } catch (error) {
    if (error instanceof OpenworkServerError && error.causeCode === "workspace_shared_parent") {
      return { ok: false, reason: "shared_parent" };
    }
    if (isWorkspaceOwnedByOtherAccount(error)) {
      return { ok: false, reason: "owned_by_other_account" };
    }
    return { ok: false, reason: "create_failed", error: describeError(error) };
  }
}
