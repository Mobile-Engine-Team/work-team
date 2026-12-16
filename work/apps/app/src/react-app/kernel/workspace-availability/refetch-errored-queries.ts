import type { QueryClient } from "@tanstack/react-query";

import { engineEndpointKey } from "@/app/lib/runtime-availability";
import { PROVIDER_LIST_QUERY_ROOT } from "@/react-app/domains/connections/provider-list-query";
import { SESSION_SKILL_DISPLAY_STATE_QUERY_KEY } from "@/react-app/domains/shared/skill-display-query";
import { SERVER_CAPABILITIES_QUERY_ROOT } from "@/react-app/domains/session/surface/server-capabilities-query";/**
 * 工作区运行时恢复后，重拉该工作区 scope 内仍停留在 error 的运行时查询。
 *
 * 只动 error 态（设计 §4 持有者3 的兜底）：正常数据的缓存寿命语义不变。
 * 覆盖三条曾「错误锁死」的键：capabilities / skill-display-state / provider-list。
 */
export async function refetchErroredWorkspaceRuntimeQueries(input: {
  queryClient: QueryClient;
  workspaceId: string;
  engineEndpointKey: string;
}): Promise<void> {
  await input.queryClient.refetchQueries({
    type: "all",
    predicate: (query) => {
      if (query.state.status !== "error") return false;
      const key = query.queryKey;
      if (
        key[0] === SERVER_CAPABILITIES_QUERY_ROOT &&
        key[1] === input.workspaceId
      ) {
        return true;
      }
      if (
        key[0] === SESSION_SKILL_DISPLAY_STATE_QUERY_KEY &&
        key[1] === input.workspaceId
      ) {
        return true;
      }
      if (key[0] === PROVIDER_LIST_QUERY_ROOT[0]) {
        return (
          engineEndpointKey({
            baseUrl: String(key[1] ?? ""),
            directory: key[2] == null ? null : String(key[2]),
          }) === input.engineEndpointKey
        );
      }
      return false;
    },
  });
}
