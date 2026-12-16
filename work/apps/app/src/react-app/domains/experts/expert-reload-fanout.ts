/**
 * 全局 agents 池变化（召唤 install / my-experts sync / 卸载）后的工作区 reload
 * fan-out 纯逻辑（依赖注入便于 bun test 单测）。
 *
 * 池是用户级目录，任何变化对所有工作区的引擎生效：统一对每个工作区
 * `requestEngineReload(mode:"defer")`（busy 入队、idle 后由 deferred runner 补做，
 * 幂等可排队）。生产接线见 expert-reload-fanout-runtime.ts。
 */

export type ExpertReloadFanoutDeps = {
  listWorkspaces: () => ReadonlyArray<{ id: string }>;
  /** 逐工作区 defer reload（busy 时入队 idle 后补做）。 */
  reloadDeferred: (workspaceId: string) => void;
};

/**
 * 对全部工作区 defer reload；`exceptWorkspaceId` 跳过——其 reload 已由发起链路
 * 处理（召唤/prepare 的 prompt 门禁）。返回实际触发的工作区 id（便于测试断言）。
 */
export function deferReloadAllWorkspaces(
  deps: ExpertReloadFanoutDeps,
  exceptWorkspaceId?: string,
): string[] {
  const exclude = exceptWorkspaceId?.trim() ?? "";
  const triggered: string[] = [];
  for (const workspace of deps.listWorkspaces()) {
    const id = workspace.id.trim();
    if (!id || id === exclude) continue;
    deps.reloadDeferred(id);
    triggered.push(id);
  }
  return triggered;
}
