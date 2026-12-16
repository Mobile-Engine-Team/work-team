import type { OpenworkWorkspaceInfo } from "@/app/lib/openwork-server";
import type { DefaultExecutionMode } from "@/react-app/kernel/local-provider";

export function resolveDefaultNewTaskWorkspaceId(options: {
  executionMode: DefaultExecutionMode;
  workspaces: OpenworkWorkspaceInfo[];
  pinnedWorkspaceId: string;
  workspaceHealthy?: (workspaceId: string) => boolean;
}): string {
  const healthy = options.workspaceHealthy ?? (() => true);
  if (options.executionMode === "cloud") {
    const remote = options.workspaces.find(
      (workspace) => workspace.workspaceType === "remote" && healthy(workspace.id),
    );
    if (remote) return remote.id;
  }
  return options.pinnedWorkspaceId.trim();
}

export function resolveNewTaskDraftWorkspaceId(options: {
  executionMode: DefaultExecutionMode;
  workspaces: OpenworkWorkspaceInfo[];
  draftWorkspaceId: string;
  defaultWorkspaceId: string;
}): { workspaceId: string; missingRemote: boolean } {
  const hasRemote = options.workspaces.some((workspace) => workspace.workspaceType === "remote");
  const fallbackId = options.draftWorkspaceId.trim() || options.defaultWorkspaceId.trim();

  if (options.executionMode === "cloud") {
    if (!hasRemote) {
      return { workspaceId: fallbackId, missingRemote: true };
    }
    const remote = options.workspaces.find((workspace) => workspace.workspaceType === "remote");
    const draft = options.workspaces.find((workspace) => workspace.id === options.draftWorkspaceId.trim());
    if (remote && (!options.draftWorkspaceId.trim() || draft?.workspaceType !== "remote")) {
      return { workspaceId: remote.id, missingRemote: false };
    }
  }

  return {
    workspaceId: fallbackId,
    missingRemote: options.executionMode === "cloud" && !hasRemote,
  };
}

function pickAvailableWorkspaceId(
  id: string | null | undefined,
  available: ReadonlySet<string> | null,
): string | null {
  const trimmed = id?.trim() ?? "";
  if (!trimmed) return null;
  if (available && !available.has(trimmed)) return null;
  return trimmed;
}

/**
 * Workspace shown when opening the new-task homepage.
 * Per-workspace "+" / command palette pass an explicit id and win; otherwise
 * restore the last homepage selection if it still exists; else current/default.
 * When the workspace list is still empty (boot), skip membership checks so a
 * known id is not dropped.
 */
export function resolveNewTaskHomepageWorkspaceId(options: {
  explicitWorkspaceId?: string | null;
  rememberedWorkspaceId: string | null;
  currentWorkspaceId: string | null;
  defaultWorkspaceId: string;
  availableWorkspaceIds: readonly string[];
}): string {
  const ids = options.availableWorkspaceIds.flatMap((id) => {
    const trimmed = id.trim();
    return trimmed ? [trimmed] : [];
  });
  const available = ids.length > 0 ? new Set(ids) : null;
  return (
    pickAvailableWorkspaceId(options.explicitWorkspaceId, available)
    ?? pickAvailableWorkspaceId(options.rememberedWorkspaceId, available)
    ?? pickAvailableWorkspaceId(options.currentWorkspaceId, available)
    ?? pickAvailableWorkspaceId(options.defaultWorkspaceId, available)
    ?? ""
  );
}
