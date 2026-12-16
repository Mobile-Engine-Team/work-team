import { createClient, unwrap } from "@/app/lib/opencode";
import { setRuntimeAvailabilityRecorder } from "@/app/lib/runtime-availability";
import { workspaceOpencodeAuth, type ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { withTimeout } from "@/app/lib/with-timeout";

import { WorkspaceAvailabilityStore } from "./workspace-availability-store";

export {
  nextAvailabilityStatus,
  type RuntimeAvailabilityStatus,
} from "./workspace-availability-machine";
export {
  WorkspaceAvailabilityStore,
  type AvailabilityListener,
  type ProbeExecutor,
  type WorkspaceAvailabilitySnapshot,
  type WorkspaceAvailabilityTransition,
} from "./workspace-availability-store";
export { refetchErroredWorkspaceRuntimeQueries } from "./refetch-errored-queries";

type AvailabilityGlobal = typeof globalThis & {
  __owWorkspaceAvailability?: WorkspaceAvailabilityStore;
};

/**
 * 可用性 store 单例（与 infra/query-client.ts 的 getReactQueryClient 同款挂载）。
 * 首次取用时安装传输层记录器——此后两个 fetch choke point 的全部请求成败
 * 自动喂养状态机（见 app/lib/runtime-availability.ts）。
 */
export function getWorkspaceAvailability(): WorkspaceAvailabilityStore {
  const target = globalThis as AvailabilityGlobal;
  if (target.__owWorkspaceAvailability) return target.__owWorkspaceAvailability;
  const store = new WorkspaceAvailabilityStore();
  setRuntimeAvailabilityRecorder((outcome) => store.record(outcome));
  target.__owWorkspaceAvailability = store;
  return store;
}

const PROBE_TIMEOUT_MS = 8_000;

/**
 * 引擎端点探活：一次 /global/health（带 8s 硬超时，沿用旧 3651 探活的封顶值）。
 * 请求走 createClient 的记录链路，成功即自动驱动 degraded→reachable。
 *
 * 不用 config.get：它带目录，会为一次探活初始化目录实例（实测见 packages/engine/COLD-READ.md）。
 * /global/health 反映引擎进程本身，与目录无关。
 */
export async function probeEngineEndpoint(endpoint: ResolvedWorkspaceEndpoint): Promise<void> {
  const baseUrl = endpoint.opencodeBaseUrl.trim();
  if (!baseUrl) throw new Error("probe endpoint missing opencodeBaseUrl");
  const client = createClient(baseUrl, endpoint.opencodeDirectory || undefined, workspaceOpencodeAuth(endpoint), { assertCurrent: endpoint.assertCurrent });
  unwrap(
    await withTimeout(
      client.global.health(),
      PROBE_TIMEOUT_MS,
      "workspace-availability-probe",
    ),
  );
}
