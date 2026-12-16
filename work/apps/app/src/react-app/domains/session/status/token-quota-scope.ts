/**
 * Token 配额管控范围 SSOT。
 *
 * 口径：设置 → 模型里用户自建（`models.json`，`builtin !== true`）的 provider
 * 不纳入 remainTokenPoint 预检与 exceeded 软闸（网关 429 已不触发拦截，无需豁免）。
 * provider id 与 ModelConfig.id 一一对应（见 model-projection）。
 *
 * 未知 / 空 provider → 仍受管控（与 MAF「未知仍送检」同向，避免漏计平台模型）。
 */

import { listModelsWithState } from "@/react-app/domains/auth/mobilework-client";
import { captureIdentityGuard, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

const CACHE_TTL_MS = 30_000;

let userModelIdsCache: { at: number; ids: ReadonlySet<string> } | null = null;
let cacheRevision = 0;

/** 从模型列表抽出用户自建 provider id（纯函数，供单测）。 */
export function collectUserModelProviderIds(
  models: ReadonlyArray<{ id: string; builtin?: boolean }>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const model of models) {
    if (model.builtin === true) continue;
    const id = model.id.trim();
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * 该 provider 是否纳入 Token 配额管控。
 * @param userModelIds 用户自建模型 id 集合（`builtin !== true`）
 */
export function isTokenQuotaManagedProvider(
  providerId: string | null | undefined,
  userModelIds: ReadonlySet<string>,
): boolean {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) return true;
  return !userModelIds.has(id);
}

export type LoadUserModelProviderIdsDeps = {
  listModels?: () => Promise<{ models: ReadonlyArray<{ id: string; builtin?: boolean }> }>;
};

/** 读 models 台账并缓存用户自建 id；设置页保存后经 invalidate 即时失效。 */
export async function loadUserModelProviderIds(
  deps: LoadUserModelProviderIdsDeps = {},
): Promise<ReadonlySet<string>> {
  const assertCurrent = captureIdentityGuard();
  const revision = cacheRevision;
  if (userModelIdsCache && Date.now() - userModelIdsCache.at < CACHE_TTL_MS) {
    return userModelIdsCache.ids;
  }
  const listModels = deps.listModels ?? listModelsWithState;
  try {
    const state = await listModels();
    assertCurrent();
    const ids = collectUserModelProviderIds(state.models);
    if (revision === cacheRevision) userModelIdsCache = { at: Date.now(), ids };
    return ids;
  } catch {
    assertCurrent();
    // 读失败：保持管控（空集 → 全当受管），但不写入 TTL 缓存，
    // 避免短暂 IPC/读盘失败把自建模型连续误判为受管。
    return new Set<string>();
  }
}

export function invalidateUserModelProviderIdsCache(): void {
  cacheRevision++;
  userModelIdsCache = null;
}

subscribeIdentityRevocation(invalidateUserModelProviderIdsCache);

export type IsTokenQuotaManagedDeps = LoadUserModelProviderIdsDeps & {
  loadUserModelIds?: () => Promise<ReadonlySet<string>>;
};

/** 异步判定：当前选中的 provider 是否受配额管控。 */
export async function isTokenQuotaManagedProviderAsync(
  providerId: string | null | undefined,
  deps: IsTokenQuotaManagedDeps = {},
): Promise<boolean> {
  const loadIds = deps.loadUserModelIds
    ?? (() => loadUserModelProviderIds({ listModels: deps.listModels }));
  const userModelIds = await loadIds();
  return isTokenQuotaManagedProvider(providerId, userModelIds);
}

/** Test helper. */
export function _resetUserModelProviderIdsCacheForTests(): void {
  userModelIdsCache = null;
}
