export const DEFAULT_WORKSPACE_NAME: "默认工作空间";
export type DefaultWorkspaceBootstrap = {
  state: "pending" | "completed" | "suppressed";
};
export type DefaultWorkspaceBootstrapResult = {
  outcome: "created" | "existing" | "skipped";
  workspaceId: string | null;
  state: "completed" | "suppressed";
};
export function parseDefaultWorkspaceBootstrap(value: unknown): DefaultWorkspaceBootstrap;
