import { findBestOwningWorkspaceRoot, scopedRootsMatch } from "@/app/lib/session-scope";

export function resolveAutomationSourceWorkspace<T extends { path: string }>(
  sourceDirectory: string,
  workspaces: readonly T[],
): T | undefined {
  const root = findBestOwningWorkspaceRoot(sourceDirectory, workspaces.map(workspace => workspace.path));
  return root ? workspaces.find(workspace => scopedRootsMatch(workspace.path, root)) : undefined;
}
