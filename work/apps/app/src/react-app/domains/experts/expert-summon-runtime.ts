/**
 * 专家资产召唤的运行时校验编排（依赖可注入，便于单测）。
 * 默认绑定见 expert-summon-runtime-defaults.ts；不在本文件 import store。
 *
 * 基线：0806（含 #588 统一 reload 门禁）。召唤不得再使用 mode:"force"。
 */

import type { WorkspaceOpencodeAuth } from "@/app/lib/workspace-endpoint";
import { EngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import {
  hasInteractiveAgent,
  shouldAcceptPendingEngineRefresh,
  type AgentLike,
  type ExpertSummonReloadResult,
} from "./expert-summon-runtime-policy";

export type { AgentLike, ExpertSummonReloadResult } from "./expert-summon-runtime-policy";
export { hasInteractiveAgent, shouldAcceptPendingEngineRefresh } from "./expert-summon-runtime-policy";

/** 校验结果：`deferred` = 投影已在磁盘、引擎只能等空闲后重载（调用方据此标「未生效」）。 */
export type ExpertSummonOutcome = {
  deferred: boolean;
};

export type ExpertSummonRuntimeDependencies = {
  resolveWorkspace: (workspaceRoot: string) => Promise<{
    workspaceId: string;
    opencodeBaseUrl: string;
    opencodeDirectory: string;
    auth: WorkspaceOpencodeAuth | undefined;
    assertCurrent?: () => void;
  }>;
  listAgents: (input: {
    opencodeBaseUrl: string;
    opencodeDirectory: string;
    auth: WorkspaceOpencodeAuth | undefined;
    assertCurrent?: () => void;
  }) => Promise<AgentLike[]>;
  /** 必须走 `requestEngineReload(..., { mode: "prompt" })`，返回其结果。 */
  requestReload: (workspaceId: string) => Promise<ExpertSummonReloadResult>;
};

/**
 * 校验工作区引擎能读到指定主 Agent。优先软校验；缺省时经 prompt 门禁刷新。
 * deferred（idle 后自动重载）不抛错——投影已在磁盘，live 由 idle 重载或发送前准备补齐。
 * 用户在弹窗点「取消」则抛 EngineReloadCancelledError，由召唤入口中止整个流程。
 *
 * 返回值告诉调用方「引擎是否还没拾取」：软校验通过 = 已生效，deferred = 未生效。
 *
 * `opts.requireReload`：调用方已确认池内容变化（my-experts sync action ≠ unchanged /
 * revision 前移）时跳过软校验直接走门禁 reload——agent 名字可见不代表内容新鲜。
 */
export async function reloadAndVerifyAssetPrimaryAgent(
  workspaceRoot: string,
  primaryAgentId: string,
  dependencies: ExpertSummonRuntimeDependencies,
  opts?: { requireReload?: boolean },
): Promise<ExpertSummonOutcome> {
  const id = primaryAgentId.trim();
  if (!id) throw new Error("专家投影缺少主 Agent，无法完成校验。");

  const workspace = await dependencies.resolveWorkspace(workspaceRoot.trim());
  const listInput = {
    opencodeBaseUrl: workspace.opencodeBaseUrl,
    opencodeDirectory: workspace.opencodeDirectory,
    auth: workspace.auth,
    assertCurrent: workspace.assertCurrent,
  };

  if (!opts?.requireReload && hasInteractiveAgent(await dependencies.listAgents(listInput), id)) {
    return { deferred: false };
  }

  workspace.assertCurrent?.();
  const reload = await dependencies.requestReload(workspace.workspaceId);
  // 取消时直接中止：既不再读引擎，也不能像 deferred 那样"当作会补上"继续召唤。
  if (reload.cancelled) {
    throw new EngineReloadCancelledError("已取消重新加载引擎，本次召唤未完成。");
  }
  const agentVisibleAfterReload = hasInteractiveAgent(await dependencies.listAgents(listInput), id);
  if (shouldAcceptPendingEngineRefresh({ agentVisibleAfterReload, reload })) {
    // 走到这里只有两种可能：reload 后已读回（已生效），或门禁返回 deferred（未生效）。
    return { deferred: !agentVisibleAfterReload };
  }

  if (!reload.reloaded) {
    throw new Error("专家投影已保存，但引擎 reload 未成功。");
  }
  throw new Error(`专家投影已保存，但 reload 后未读回主 Agent：${id}`);
}
