import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { ApiError } from "./errors.js";
import { formatTaskDirTimestamp } from "./session-subdir-map.js";
import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";
import type { WorkspaceInfo } from "./types.js";

export type AutomationWorkspaceRequest = {
  accountId: string;
  jobId: string;
  name: string;
  rootPath?: string;
  workspaceId?: string;
  useDefaultWorkspace?: boolean;
  executionWorkspaceId?: string;
  createdAt?: number;
};

/** New jobs only. Missing job layout versions keep the legacy runner path. */
export async function resolveAutomationWorkspace(
  request: AutomationWorkspaceRequest,
  workspaces: WorkspaceInfo[],
  createWorkspace: (input: { path: string; name: string; automationKey: string }) => Promise<WorkspaceInfo>,
): Promise<{ workspace: WorkspaceInfo; autoWorkspaceId?: string }> {
  const automationKey = createHash("sha256")
    .update(JSON.stringify([request.accountId, request.jobId, request.workspaceId ?? ""])).digest("hex");
  const pinnedId = request.executionWorkspaceId;
  const pinned = pinnedId ? workspaces.find((workspace) => workspace.id === pinnedId) : undefined;
  if (pinnedId && !pinned) {
    throw new ApiError(404, "workspace_not_found", "自动化原工作空间不存在，请恢复原工作空间后重试");
  }
  // Registry ownership also recovers a successful allocation whose job patch was interrupted.
  const owned = workspaces.find((workspace) => workspace.automationKey === automationKey);
  const existing = pinned ?? owned;
  if (existing) return {
    workspace: existing,
    ...(existing.automationKey === automationKey ? { autoWorkspaceId: existing.id } : {}),
  };

  const bound = request.workspaceId ? workspaces.find((workspace) => workspace.id === request.workspaceId) : undefined;
  if (request.workspaceId && !bound && !request.useDefaultWorkspace) {
    throw new ApiError(404, "workspace_not_found", "自动化选择的工作空间不存在");
  }
  const useDefaultWorkspace = request.useDefaultWorkspace ?? (bound?.isDefault && (bound.workspaceType ?? "local") === "local");
  if (bound && !useDefaultWorkspace) return { workspace: bound };

  const rootPath = workspaces.find((workspace) => workspace.isDefault && (workspace.workspaceType ?? "local") === "local")?.path
    ?? request.rootPath;
  if (!rootPath || !isAbsolute(rootPath)) {
    throw new ApiError(400, "invalid_payload", "请先在设置中选择默认工作目录");
  }
  mkdirSync(rootPath, { recursive: true });
  const base = `automation-${formatTaskDirTimestamp(new Date(request.createdAt ?? Date.now()))}`;
  let folderPath = join(rootPath, base);
  // Atomic reservation: same-second jobs/accounts never share an artifact directory.
  for (let suffix = 2; ; suffix++) {
    try {
      mkdirSync(folderPath);
      break;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      folderPath = join(rootPath, `${base}-${suffix}`);
    }
  }
  // Exclude the reserved workspace from parent session scans, including while seeding
  // dependencies or if initialization fails before the registry is written. The marker
  // file is the scan boundary (bare `.opencode` no longer is — expert workflows write
  // `.opencode/scripts` into session dirs); registerLocalWorkspace's ensureWorkspaceFiles
  // re-writes it idempotently once the entry reaches the registry.
  writeFileSync(
    mobileworkWorkspaceMarkerPath(folderPath),
    JSON.stringify({ version: 1, createdAt: Date.now(), automation: true }, null, 2) + "\n",
    "utf8",
  );
  const workspace = await createWorkspace({ path: folderPath, name: request.name, automationKey });
  return { workspace, autoWorkspaceId: workspace.id };
}
