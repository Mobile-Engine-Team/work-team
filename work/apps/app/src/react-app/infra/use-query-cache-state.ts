import { useCallback, useSyncExternalStore } from "react";
import { notifyManager, type QueryClient, type QueryKey } from "@tanstack/react-query";

/** 被动读取事件缓存；不创建查询观察器，不改变请求或缓存回收规则。 */
export function useQueryCacheState<T>(client: QueryClient, key: QueryKey | null, fallback: T): T {
  const cache = client.getQueryCache();
  const subscribe = useCallback(
    (notify: () => void) => cache.subscribe(notifyManager.batchCalls(notify)),
    [cache],
  );
  const snapshot = useCallback(() => key ? client.getQueryData<T>(key) ?? fallback : fallback, [client, key, fallback]);
  const serverSnapshot = useCallback(() => fallback, [fallback]);
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
