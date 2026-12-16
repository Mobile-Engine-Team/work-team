/**
 * 专家召唤运行时校验的纯策略（无 store / SDK 依赖）。
 * 对齐 0806 `requestEngineReload` 返回的 `{ reloaded, deferred }` 契约
 *（见 docs/designs/expert-summon-busy-reload-prompt.md）。
 */

export type AgentLike = {
  name?: string;
  mode?: string;
};

/** 与 kernel/engine-reload `EngineReloadResult` 同形，避免本文件依赖 store。 */
export type ExpertSummonReloadResult = {
  reloaded: boolean;
  deferred: boolean;
  /** 用户在门禁弹窗点了「取消」：本次不重载、也不排队，召唤必须中止。 */
  cancelled?: boolean;
};

export type SummonWorkspaceLike = {
  id?: string;
  path?: string;
  workspaceType?: "local" | "remote";
};

/**
 * 召唤后校验要定位的本地工作区：优先当前激活的工作区，取不到则按 workspaceRoot
 * 匹配本地工作区。与召唤入口 `resolveActiveWorkspaceRoot` 的兜底口径对齐——从会话
 * 之外的专家市场召唤时 `activeWorkspaceId` 尚未建立，只认 active 会把本次召唤
 * 误判成「工作空间已切换」而失败。
 */
export function selectSummonWorkspace<T extends SummonWorkspaceLike>(
  active: T | null | undefined,
  workspaces: readonly T[],
  workspaceRoot: string,
): T | null {
  const root = workspaceRoot.trim();
  if (active?.workspaceType === "local" && active.path?.trim() === root) return active;
  return (
    workspaces.find(
      (workspace) => workspace.workspaceType === "local" && workspace.path?.trim() === root,
    ) ?? null
  );
}

/** 引擎 agents 列表是否已暴露可直接交互的指定主 Agent。 */
export function hasInteractiveAgent(agents: readonly AgentLike[], primaryAgentId: string): boolean {
  const id = primaryAgentId.trim();
  if (!id) return false;
  return agents.some(
    (agent) => agent.name === id && (agent.mode === "primary" || agent.mode === "all"),
  );
}

/**
 * reload 后是否仍可视为校验通过：
 * - live 已读回主 Agent → 通过
 * - 门禁返回 deferred（idle 后自动补重载）→ 通过（不把召唤判失败）
 * - 用户取消 → 不通过（由调用方抛 EngineReloadCancelledError 中止召唤）
 * - 已 reload 但仍无 Agent、或 reload 失败 → 不通过
 */
export function shouldAcceptPendingEngineRefresh(input: {
  agentVisibleAfterReload: boolean;
  reload: ExpertSummonReloadResult;
}): boolean {
  if (input.agentVisibleAfterReload) return true;
  if (input.reload.cancelled) return false;
  return input.reload.deferred;
}
