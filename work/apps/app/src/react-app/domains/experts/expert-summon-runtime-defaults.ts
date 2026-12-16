/**
 * 专家召唤运行时校验的默认依赖（桌面/会话 store + prompt 门禁）。
 * 与可单测的编排层分离，避免测试加载 zustand。
 *
 * 校验对象是工作区 root 上的投影产物（`<root>/.mobile-coder/` 是否暴露 primary Agent），
 * 不是某个会话子目录实例的新鲜度。实例级一致性由 reload 门禁 dispose 全部 live
 * 目录保证（见 server `resolveOpencodeReloadTargets`）；本页在 session route 之外，
 * 不应猜测「当前会话」去逐目录冷启动校验。
 *
 * 0806：必须 `mode: "prompt"`，禁止 `force`（后者会绕过 #588 busy 契约静默掐断任务）。
 */

import { createClient, unwrap } from "@/app/lib/opencode";
import {
  resolveWorkspaceEndpoint,
  workspaceOpencodeAuth,
} from "@/app/lib/workspace-endpoint";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { selectActiveWorkspace } from "@/react-app/kernel/selectors";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { requestEngineReload } from "@/react-app/kernel/engine-reload";
import {
  reloadAndVerifyAssetPrimaryAgent,
  type ExpertSummonOutcome,
  type ExpertSummonRuntimeDependencies,
} from "./expert-summon-runtime";
import { selectSummonWorkspace } from "./expert-summon-runtime-policy";

export function createExpertSummonRuntimeDependencies(): ExpertSummonRuntimeDependencies {
  return {
    resolveWorkspace: async (workspaceRoot: string) => {
      const state = useOpenworkStore.getState();
      const workspace = selectSummonWorkspace(
        selectActiveWorkspace(state),
        state.workspaces,
        workspaceRoot,
      );
      if (!workspace) {
        throw new Error("当前本地工作空间已切换，无法验证专家安装结果。");
      }
      const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
      const endpoint = resolveWorkspaceEndpoint(workspace, {
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
      });
      if (!endpoint || endpoint.isRemote) {
        throw new Error("当前本地工作空间引擎不可用，无法验证专家安装结果。");
      }
      return {
        workspaceId: endpoint.localWorkspaceId,
        opencodeBaseUrl: endpoint.opencodeBaseUrl,
        opencodeDirectory: endpoint.opencodeDirectory || workspaceRoot,
        auth: workspaceOpencodeAuth(endpoint),
        assertCurrent: endpoint.assertCurrent,
      };
    },
    listAgents: async (input) => {
      const client = createClient(input.opencodeBaseUrl, input.opencodeDirectory, input.auth, { assertCurrent: input.assertCurrent });
      return unwrap(await client.app.agents());
    },
    requestReload: (workspaceId) => requestEngineReload(workspaceId, { mode: "prompt", promptOrigin: "user", ifChanged: true }),
  };
}

/** tabs-experts / prepareAssetExpertSummon 使用的默认 verifyRuntime。 */
export async function reloadAndVerifyAssetPrimaryAgentForActiveWorkspace(
  workspaceRoot: string,
  primaryAgentId: string,
): Promise<ExpertSummonOutcome> {
  return reloadAndVerifyAssetPrimaryAgent(
    workspaceRoot,
    primaryAgentId,
    createExpertSummonRuntimeDependencies(),
  );
}
