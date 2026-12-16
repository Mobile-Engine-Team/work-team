import { invalidateInnerProviderIds, refreshOfficialModels } from "../auth/mobilework-client";
import { dispatchWorkspaceModelsInvalidated } from "@/app/lib/provider-events";

/** 与任务会话的 provider 查询缓存同量级：没过期就不要再打官方目录。 */
export const OFFICIAL_CATALOG_FRESH_MS = 5 * 60 * 1000;

type CatalogRefreshResult = {
  ok: boolean;
  changed?: boolean;
  skipped?: boolean;
  error?: string;
};

let lastSuccessAt = 0;
let inflight: Promise<CatalogRefreshResult> | null = null;

/** 登录刷新已经投影过。记成新鲜且无需再重载，避免进主界面立刻再打一次目录。 */
export function rememberOfficialCatalogRefresh(result: { ok: boolean }): void {
  if (!result.ok) return;
  lastSuccessAt = Date.now();
}

export function shouldFetchOfficialCatalog(
  lastSuccessAtMs: number,
  now: number,
  freshMs = OFFICIAL_CATALOG_FRESH_MS,
): boolean {
  return !(lastSuccessAtMs > 0 && now - lastSuccessAtMs < freshMs);
}

/** 投影确实变了才通知。失败或无变化不广播，避免把会话模型打回加载中。 */
export function officialCatalogChanged(result: { ok: boolean; changed?: boolean }): boolean {
  return result.ok && result.changed === true;
}

async function runRefresh(workspaceId?: string): Promise<CatalogRefreshResult> {
  const result = await refreshOfficialModels();
  const changed = officialCatalogChanged(result);
  if (result.ok) {
    lastSuccessAt = Date.now();
    // 目录投影成功 ⇒ inner 判定集合失效重取（与登录路径 prepare-login-models 同一语义）。
    // 失效只看 ok 不看 changed：进程内目录可能比渲染层缓存晚就绪，changed 比的又是
    // 落盘投影（跨进程恒为 false），只认 changed 会让旧的兜底集合活到进程结束。
    invalidateInnerProviderIds();
  }
  const targetWorkspaceId = workspaceId?.trim();
  // 投影已经写完；本机目录先更新，引擎运行时由 provider.changed 通知更新。
  if (changed) {
    dispatchWorkspaceModelsInvalidated({
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      reason: "catalog",
    });
  }
  return result;
}

/** Apply the official catalog (or its desktop fallback) before reading providers. */
export async function refreshWorkspaceModels(workspaceId?: string): Promise<CatalogRefreshResult> {
  if (inflight) return inflight;
  const pending = runRefresh(workspaceId);
  inflight = pending;
  try {
    return await pending;
  } finally {
    if (inflight === pending) inflight = null;
  }
}

export async function refreshWorkspaceModelsIfStale(workspaceId?: string): Promise<CatalogRefreshResult> {
  if (inflight) return inflight;
  if (!shouldFetchOfficialCatalog(lastSuccessAt, Date.now())) {
    return { ok: true, changed: false, skipped: true };
  }
  return refreshWorkspaceModels(workspaceId);
}
