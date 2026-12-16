import { QueryClient } from "@tanstack/react-query";
import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";

import { isTransientRequestFailure } from "@/app/lib/runtime-availability";

type QueryClientGlobal = typeof globalThis & {
  __owReactQueryClient?: QueryClient;
};

subscribeIdentityRevocation(() => {
  const queryClient = (globalThis as QueryClientGlobal).__owReactQueryClient;
  if (!queryClient) return;
  void queryClient.cancelQueries();
  queryClient.clear();
});

/**
 * React Query 的瞬态重试谓词（§2.9 框架层透明重试量级）：仅传输层瞬时故障重试，
 * 上限 3 次；HTTP 业务错误一次都不重（§2.6）。判定来自 runtime-availability SSOT。
 */
export function transientRequestRetry(failureCount: number, error: unknown): boolean {
  return failureCount < 3 && isTransientRequestFailure(error);
}

export function getReactQueryClient(): QueryClient {
  const target = globalThis as QueryClientGlobal;
  if (target.__owReactQueryClient) return target.__owReactQueryClient;
  const queryClient = new QueryClient();

  for (const queryKey of [
    ["react-session-transcript"],
    ["react-session-status"],
  ] as const) {
    queryClient.setQueryDefaults(queryKey, { gcTime: 15_000 });
  }

  // 待办列表 / 权限弹窗 / 提问卡片均通过 useQueryCacheState 被动订阅读取（不注册
  // observer），又只由 SSE / 快照喂养、没有可重新拉取的 queryFn。React Query 的
  // scheduleGc 只在 query 构造时排定一次、setData 不会重置它，所以 15s gcTime 会在
  // 数据首次出现 ~15s 后、于 0 个 observer 时把整条缓存回收，导致"过一会儿待办/
  // 权限弹窗/提问卡片消失"。这类纯事件溯源、体积又小的缓存不该被回收——一旦回收便
  // 无 observer 触发重拉、数据彻底丢失。
  queryClient.setQueryDefaults(["react-session-todos"], { gcTime: Infinity });
  queryClient.setQueryDefaults(["react-session-permissions"], { gcTime: Infinity });
  queryClient.setQueryDefaults(["react-session-questions"], { gcTime: Infinity });

  target.__owReactQueryClient = queryClient;
  return target.__owReactQueryClient;
}
