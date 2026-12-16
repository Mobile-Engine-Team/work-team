import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { ContextUsage } from "../../auth/mobilework-client";

/** 从同一工作区、同一会话的查询缓存继承最后有效读数，不另建统计状态。 */
export function lastContextUsage(client: QueryClient, workspaceId: string, sessionId: string): ContextUsage | undefined {
  return client.getQueryCache().findAll({ queryKey: ["session-context-usage", workspaceId, sessionId] })
    .filter(query => query.state.data != null)
    .reverse()
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .map(query => client.getQueryData<ContextUsage>(query.queryKey))[0];
}

export function contextUsageQueryOptions(client: QueryClient, workspaceId: string, sessionId: string, refresh: string | null, read: () => Promise<ContextUsage | null>) {
  const previous = () => lastContextUsage(client, workspaceId, sessionId);
  return queryOptions({
    queryKey: ["session-context-usage", workspaceId, sessionId, refresh],
    queryFn: async () => await read() ?? previous() ?? null,
    initialData: previous,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}
