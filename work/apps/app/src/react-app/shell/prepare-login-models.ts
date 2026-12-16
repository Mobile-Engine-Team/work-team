import { withTimeout } from "@/app/lib/with-timeout";
import { invalidateInnerProviderIds, refreshOfficialModels } from "../domains/auth/mobilework-client";
import { rememberOfficialCatalogRefresh } from "../domains/shared/refresh-workspace-models";
import { dispatchWorkspaceModelsInvalidated } from "@/app/lib/provider-events";

const REFRESH_TIMEOUT_MS = 30_000;

export function createLoginModelPreparation(deps: {
  refresh: typeof refreshOfficialModels;
}) {
  return async (): Promise<void> => {
    try {
      const result = await withTimeout(deps.refresh(), REFRESH_TIMEOUT_MS, "refreshOfficialModels");
      rememberOfficialCatalogRefresh(result);
      // 目录投影成功 ⇒ inner 判定集合失效重取（与 runRefresh 的 changed 分支同一语义）。
      // 失效只看 ok 不看 changed：登录前目录不可用，渲染层可能已缓存过兜底集合
      // （staleTime 无穷，不失效就整段会话不再自纠——内部模型轮会被误判成外部
      // 模型，结算与展示一并跳过）；而 changed 比对的是主进程上一次投影，盖不住
      // 这条跨登录态的漂移。
      if (result.ok) invalidateInnerProviderIds();
      console.info("[models] login catalog prepared", { ok: result.ok, changed: result.changed });
      if (result.ok && result.changed) dispatchWorkspaceModelsInvalidated({ reason: "catalog" });
    } catch (error) {
      console.warn("[models] login catalog preparation failed", error);
    }
  };
}


export const prepareLoginModels = createLoginModelPreparation({ refresh: refreshOfficialModels });
