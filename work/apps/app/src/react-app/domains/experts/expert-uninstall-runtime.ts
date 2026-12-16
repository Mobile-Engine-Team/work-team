/**
 * 专家卸载的生产依赖接线（renderer 侧）：busy 判据、工作区清单、会话绑定、
 * IPC 与 defer reload 的真实实现。与 expert-uninstall.ts 分离，保证纯逻辑
 * 可在 bun test 下无 kernel/zustand 依赖地单测。
 */

import { resolveWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { uninstallExpertPackage } from "../auth/mobilework-client";
import { isWorkspaceBusy } from "../../kernel/engine-reload";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { useOpenworkStore } from "../../kernel/store";
import { listSessionExpertBindings } from "./expert-manager-session";
import { expertReloadFanoutRuntimeDeps } from "./expert-reload-fanout-runtime";
import type { ExpertUninstallDeps } from "./expert-uninstall";

/**
 * 清上报映射（agentId → assetId）。映射是全装一份、不按工作区分区，所以任何一个
 * 可达 endpoint 都是同一份数据；这里取当前活动工作区的 endpoint 只是为了拿到
 * baseUrl/token。拿不到 endpoint 就跳过——调用方按尽力而为处理。
 */
async function clearReportExpertMeta(agentIds: string[]): Promise<void> {
  const workspace = selectActiveWorkspace(useOpenworkStore.getState());
  if (!workspace) return;
  const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
  const endpoint = resolveWorkspaceEndpoint(workspace, {
    baseUrl: normalizedBaseUrl,
    token: resolvedToken,
  });
  if (!endpoint) return;
  await endpoint.client.clearExpertMeta(agentIds);
}

export function defaultExpertUninstallDeps(): ExpertUninstallDeps {
  return {
    listWorkspaces: () => useOpenworkStore.getState().workspaces,
    isWorkspaceBusy,
    listBindings: listSessionExpertBindings,
    uninstall: uninstallExpertPackage,
    reloadDeferred: expertReloadFanoutRuntimeDeps().reloadDeferred,
    clearReportExpertMeta,
  };
}
