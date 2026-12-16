/**
 * openwork-server 能力查询的缓存键 SSOT：会话面查询（session-surface）与
 * 可用性恢复重拉（kernel/workspace-availability/refetch-errored-queries）共用，
 * 避免 key 字面量在消费方漂移。
 */
export const SERVER_CAPABILITIES_QUERY_ROOT = "openwork-server-capabilities" as const;

export function serverCapabilitiesQueryKey(workspaceId: string) {
  return [SERVER_CAPABILITIES_QUERY_ROOT, workspaceId] as const;
}
