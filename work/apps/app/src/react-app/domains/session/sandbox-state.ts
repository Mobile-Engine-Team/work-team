import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { unwrap } from "@/app/lib/opencode";
import type { Client } from "@/app/types";
import { registerSessionDirectory, resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import { registerSessionParent } from "@/app/lib/session-parent-registry";
import type { SandboxSnapshot, SandboxStatus } from "@/app/lib/engine-sandbox";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { resolveRootSessionId } from "@/app/lib/session-parent-registry";
import { useSessionActivityStore } from "./status/session-activity-store";
export const sandboxSnapshotKey = (workspaceId: string, sessionId: string) => ["sandbox-snapshot", workspaceId, sessionId];
export const sandboxPendingKey = (workspaceId: string, sessionId: string) => ["sandbox-pending", workspaceId, sessionId];
export type SandboxPending = SandboxSnapshot["pending"][number] & { sessionID: string; instanceId: string };
/** 根会话取消不保证停止独立子会话；已恢复的待批子会话必须分别停止。 */
export async function stopSandboxSessions(client: Client, workspaceId: string | undefined, sessionId: string, directory?: string) {
  const pending = workspaceId ? getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, sessionId)) ?? [] : [];
  const ids = new Set([sessionId, ...pending.map(item => item.sessionID)]);
  const results = await Promise.allSettled([...ids].map(async id => {
    const cwd = workspaceId ? resolveSessionDirectory(workspaceId, id) : undefined;
    if (!unwrap(await client.session.abort({ sessionID: id, directory: cwd ?? (id === sessionId ? directory : undefined) }))) {
      throw new Error("会话停止未确认");
    }
  }));
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
export function applySandboxSnapshot(workspaceId: string, snapshot: SandboxSnapshot) {
  const scope = sandboxScopes.get(workspaceId);
  if (scope && (!scope.effective || scope.instanceId !== snapshot.instanceId)) return snapshot;
  const cache = getReactQueryClient();
  const key = sandboxSnapshotKey(workspaceId, snapshot.sessionID);
  const previous = cache.getQueryData<SandboxSnapshot>(key);
  if (previous?.instanceId === snapshot.instanceId && previous.revision > snapshot.revision) return previous;
  const root = resolveRootSessionId(workspaceId, snapshot.sessionID);
  const pendingKey = sandboxPendingKey(workspaceId, root);
  const old = cache.getQueryData<SandboxPending[]>(pendingKey) ?? [];
  const next = [...old.filter(p => p.sessionID !== snapshot.sessionID && p.instanceId === snapshot.instanceId), ...snapshot.pending.map(p => ({ ...p, sessionID: snapshot.sessionID, instanceId: snapshot.instanceId }))];
  const activity = useSessionActivityStore.getState();
  cache.setQueryData(key, snapshot);
  cache.setQueryData(pendingKey, next);
  const remaining = activity.recordsByWorkspaceId[workspaceId]?.[root]?.waitingPermissionIds.filter(id => !id.startsWith("sandbox:")) ?? [];
  activity.replaceWaitingRequests(workspaceId, root, "permission", [...remaining, ...next.map(item => `sandbox:${item.approvalId}`)]);
  return snapshot;
}

/** 重新打开页面时不能只等事件：恢复子会话仍在等待的审批。 */
export async function refreshSandboxSessionTree(client: Client, workspaceId: string, sessionId: string, directory?: string) {
  const visited = new Set<string>();
  async function visit(id: string, cwd: string | undefined, depth: number): Promise<SandboxSnapshot> {
    if (depth > 32 || visited.has(id)) throw new Error("沙箱会话父子关系异常，无法安全恢复审批");
    visited.add(id);
    const snapshot = applySandboxSnapshot(workspaceId, await client.sandbox.snapshot(id, cwd));
    const children = unwrap(await client.session.children({ sessionID: id, directory: cwd }));
    await Promise.all(children.map(child => {
      registerSessionParent(workspaceId, child.id, id);
      registerSessionDirectory(workspaceId, child.id, child.directory);
      return visit(child.id, child.directory, depth + 1);
    }));
    return snapshot;
  }
  return visit(sessionId, directory, 0);
}

// 每工作区的沙箱实例与生效值：快照既可能来自事件（事件路径拿不到带端点的查询键），
// 也可能来自查询，两者的代次判据必须一致，故在此存一份最小事实，由 reconcileSandboxStatus 独占写入。
const sandboxScopes = new Map<string, { instanceId: string | null; effective: boolean }>();
/** 只在服务端确认代次/生效值后清理，组件卸载不会丢失仍有效的审批。 */
export function reconcileSandboxStatus(workspaceId: string, status: SandboxStatus | null) {
  const previous = sandboxScopes.get(workspaceId);
  const scope = { instanceId: status?.instanceId ?? null, effective: status?.supported === true && status.effective };
  if (previous?.instanceId === scope.instanceId && previous.effective === scope.effective) return;
  sandboxScopes.set(workspaceId, scope);
  const cache = getReactQueryClient();
  for (const [, pending] of cache.getQueriesData<SandboxPending[]>({ queryKey: ["sandbox-pending", workspaceId] })) {
    for (const item of pending ?? []) useSessionActivityStore.getState().clearWaitingRequest(workspaceId, "permission", `sandbox:${item.approvalId}`);
  }
  cache.removeQueries({ queryKey: ["sandbox-pending", workspaceId] });
  cache.removeQueries({ queryKey: ["sandbox-snapshot", workspaceId] });
  cache.removeQueries({ queryKey: ["sandbox-recovery", workspaceId] });
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  sandboxScopes.clear();
});
