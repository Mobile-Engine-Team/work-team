/**
 * 模型选择的服务端同步：渲染层在对话窗口选择的工作区模型 / 全局默认模型，经
 * PUT /workspace/:id/runtime-model 与 PUT /runtime-model/default 写入服务端
 * runtime 配置，供服务端后台任务读取。
 *
 * 全部 fire-and-forget：同步失败（服务端未就绪/断网）不影响本地选择，
 * 下一次变更会带上最新值重试。
 */
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { captureExecutionIdentity, captureIdentityGuard } from "@/app/lib/execution-identity";
import { createExecutionRequestScope } from "@/app/lib/execution-request";
import { captureWorkspaceRegistrationById } from "@/app/lib/workspace-registration";
import { isDesktopRuntime } from "@/app/utils";

import type { ModelRef } from "../../app/types";
import { formatModelRef } from "../../app/utils";

async function putRuntimeModel(path: string, model: ModelRef | null, workspaceId?: string): Promise<void> {
  const assertCurrent = workspaceId === undefined
    ? captureIdentityGuard()
    : captureWorkspaceRegistrationById(workspaceId);
  assertCurrent();
  const expectedIdentity = isDesktopRuntime() ? captureExecutionIdentity() : undefined;
  const connection = await resolveOpenworkConnection(expectedIdentity ? { expectedIdentity } : undefined);
  assertCurrent();
  if (!connection.normalizedBaseUrl) return;
  const scope = createExecutionRequestScope(connection.normalizedBaseUrl, expectedIdentity);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (connection.resolvedToken) headers.Authorization = `Bearer ${connection.resolvedToken}`;
  if (connection.resolvedHostToken) headers["X-OpenWork-Host-Token"] = connection.resolvedHostToken;
  const init: RequestInit = {
    method: "PUT",
    headers,
    body: JSON.stringify({ model: model ? formatModelRef(model) : null }),
    signal: AbortSignal.timeout(10_000),
  };
  const response = await fetch(`${connection.normalizedBaseUrl}${path}`, scope ? scope.request(init) : init);
  assertCurrent();
  scope?.assertCurrent();
  if (!response.ok) throw new Error(`runtime-model sync failed: ${response.status}`);
}

/** 同步某工作区已选模型（null = 清除）。 */
export function syncWorkspaceRuntimeModel(workspaceId: string, model: ModelRef | null): void {
  void putRuntimeModel(`/workspace/${encodeURIComponent(workspaceId)}/runtime-model`, model, workspaceId).catch((error: unknown) => {
    console.warn("[model] 工作区模型同步服务端失败:", error);
  });
}

/** 同步全局默认模型（null = 清除）。 */
export function syncDefaultRuntimeModel(model: ModelRef | null): void {
  void putRuntimeModel("/runtime-model/default", model).catch((error: unknown) => {
    console.warn("[model] 默认模型同步服务端失败:", error);
  });
}
