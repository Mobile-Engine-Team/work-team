import {
  resolveWorkspaceListSelectedId,
  type WorkspaceList,
} from "@/app/lib/desktop";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { normalizeDirectoryPath } from "@/app/utils";
import { resolveScratchFolderPath } from "../domains/shared/default-workspace-path";
export { resolveScratchFolderPath, type ScratchFolderPathDeps } from "../domains/shared/default-workspace-path";

/**
 * 统一的默认工作区显示名。收敛后不再有独立的「快速对话」scratch 工作区 —— 首启创建的
 * 「默认工作空间」(账号目录,isDefault:true)同时充当自动化「自动分配」与未选工作区
 * 快速任务的落点。白标:不出现引擎名。
 */
import { DEFAULT_WORKSPACE_NAME } from "@openwork/types/workspace-bootstrap";
export { DEFAULT_WORKSPACE_NAME } from "@openwork/types/workspace-bootstrap";

type WorkspaceLike = {
  id: string;
  path?: string | null;
  isDefault?: boolean;
  workspaceType?: "local" | "remote" | string | null;
};

/** 本地(非 remote)且带 isDefault 的工作区,path 非空。 */
function listLocalDefaults(workspaces: WorkspaceLike[]): WorkspaceLike[] {
  return workspaces.filter(
    (workspace) =>
      workspace.isDefault === true &&
      (workspace.workspaceType ?? "local") !== "remote" &&
      Boolean((workspace.path ?? "").trim()),
  );
}

/**
 * 解析「自动分配 / 未选工作区快速任务」应落到的工作区。收敛后:优先复用**唯一的本地默认
 * 工作区**(isDefault:true,即首启创建的「默认工作空间」),不再单独创建 scratch 工作区。
 * 仅当系统里还没有默认工作区时,才按 `resolveScratchFolderPath`(账号目录或覆盖)**兜底
 * 创建**一个 —— 名称 / 参数与 session-route 首启保持一致,避免出现第二个工作区。
 * 返回工作区 id + path;web 运行时或服务器不可达时返回 null。
 */
export async function ensureScratchWorkspace(input: {
  client: OpenworkServerClient | null;
  workspaces: WorkspaceLike[];
  scratchPref: string | null;
}): Promise<{ workspaceId: string; path: string } | null> {
  const localDefaults = listLocalDefaults(input.workspaces);
  // 唯一默认:直接复用,不必解析路径(热路径,automation 每次都会走)。
  if (localDefaults.length === 1) {
    return { workspaceId: localDefaults[0].id, path: (localDefaults[0].path ?? "").trim() };
  }

  const path = await resolveScratchFolderPath(input.scratchPref);
  if (!path) {
    // web / 无文件系统 home:有默认就用第一个,否则没法建。
    return localDefaults[0]
      ? { workspaceId: localDefaults[0].id, path: (localDefaults[0].path ?? "").trim() }
      : null;
  }

  const normalized = normalizeDirectoryPath(path);
  // 历史遗留多个默认时,优先选收敛落点(~/MobileWork 或覆盖)对应的那个;否则任一默认。
  const preferredDefault =
    localDefaults.find((workspace) => normalizeDirectoryPath(workspace.path ?? "") === normalized) ??
    localDefaults[0];
  if (preferredDefault) {
    return { workspaceId: preferredDefault.id, path: (preferredDefault.path ?? "").trim() };
  }

  const existingByPath = input.workspaces.find(
    (workspace) => normalizeDirectoryPath(workspace.path ?? "") === normalized,
  );
  if (existingByPath) return { workspaceId: existingByPath.id, path };

  if (!input.client) return null;
  const list: WorkspaceList = await input.client.createLocalWorkspace({
    folderPath: path,
    name: DEFAULT_WORKSPACE_NAME,
    preset: "starter",
    isDefault: true,
  });
  const workspaceId =
    resolveWorkspaceListSelectedId(list) ||
    list.workspaces.find((workspace) => normalizeDirectoryPath(workspace.path ?? "") === normalized)?.id ||
    list.workspaces[list.workspaces.length - 1]?.id ||
    "";
  if (!workspaceId) return null;
  return { workspaceId, path };
}
