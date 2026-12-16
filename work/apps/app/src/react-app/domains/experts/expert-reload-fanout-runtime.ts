/**
 * 工作区 reload fan-out 的生产依赖接线（renderer 侧）：工作区清单取自
 * useOpenworkStore，defer reload 走 requestEngineReload(mode:"defer")。
 * 与 expert-reload-fanout.ts 分离，保证纯逻辑可在 bun test 下无
 * kernel/zustand 依赖地单测（同 expert-uninstall-runtime.ts 的分层）。
 */

import { requestEngineReload } from "../../kernel/engine-reload";
import { useOpenworkStore } from "../../kernel/store";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { deferReloadAllWorkspaces, type ExpertReloadFanoutDeps } from "./expert-reload-fanout";

/** 生产依赖：全量工作区清单 + defer reload（busy 入队 idle 补做）。 */
export function expertReloadFanoutRuntimeDeps(): ExpertReloadFanoutDeps {
  return {
    listWorkspaces: () => useOpenworkStore.getState().workspaces,
    reloadDeferred: (workspaceId) => {
      void requestEngineReload(workspaceId, { mode: "defer", ifChanged: true });
    },
  };
}

/**
 * 全局 agents 池变化后，对全部工作区 defer reload。
 * `exceptWorkspaceId` 跳过当前发起工作区（其 reload 已由发起链路的
 * prompt 门禁处理）。
 */
export function deferExpertPoolReloadAllWorkspaces(exceptWorkspaceId?: string): void {
  deferReloadAllWorkspaces(expertReloadFanoutRuntimeDeps(), exceptWorkspaceId);
}

/**
 * 召唤链路用：排除当前活动工作区（其 reload 已由 verifyRuntime 的
 * prompt 门禁处理），其余工作区 idle 后补 reload 拾取池变化。
 */
export function deferExpertPoolReloadExceptActiveWorkspace(): void {
  const state = useOpenworkStore.getState();
  deferReloadAllWorkspaces(expertReloadFanoutRuntimeDeps(), selectActiveWorkspace(state)?.id);
}
