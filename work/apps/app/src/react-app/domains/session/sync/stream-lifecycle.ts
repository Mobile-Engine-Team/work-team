import { useSessionActivityStore } from "../status/session-activity-store";
import { isTrackedSession, type SyncEntry } from "./sync-types";

/** 只记录缓冲的所有权；运行结局仍由 SessionRunState / SessionRunFinalizer 判定。 */
export type StreamScope = { generation: string | null; active: boolean; phase: "open" | "draining" | "closed" };

export function sessionStreamScope(entry: SyncEntry, sessionId: string): StreamScope {
  const run = useSessionActivityStore.getState().getRun(entry.input.workspaceId, sessionId);
  // 全局状态事件也会覆盖未订阅会话；只为实际订阅分配可保留资源。
  if (!isTrackedSession(entry, sessionId)) return { generation: run.generation, active: !entry.disposed, phase: "open" };
  const previous = entry.streamScopes.get(sessionId);
  if (previous && (run.phase === "idle" || (previous.generation === run.generation
    && (previous.phase === "open" || run.outputOutcome !== "pending" || run.terminationIntent !== null)))) return previous;
  if (previous) releaseSessionStream(entry, sessionId);
  const scope: StreamScope = { generation: run.generation, active: !entry.disposed, phase: "open" };
  entry.streamScopes.set(sessionId, scope);
  return scope;
}

export function cancelDeltaFlush(entry: SyncEntry): void {
  entry.cancelDeltaFlush?.();
  entry.cancelDeltaFlush = null;
  entry.flushDeltasNow = null;
}

/** 释放前先使在途回调失效；其他会话的待提交增量继续保留。 */
export function releaseSessionStream(entry: SyncEntry, sessionId: string): void {
  const scope = entry.streamScopes.get(sessionId);
  if (scope) scope.active = false;
  entry.streamScopes.delete(sessionId);
  entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(item => item.sessionId !== sessionId);
  entry.toolInputDeltaFlushBuffer = entry.toolInputDeltaFlushBuffer.filter(item => item.sessionId !== sessionId);
  if (!entry.deltaFlushBuffer.length && !entry.toolInputDeltaFlushBuffer.length) cancelDeltaFlush(entry);
  entry.mafController?.releaseSession(sessionId);
}

/** 正式结算后仅保留轻量封口，阻止同一轮迟到增量重新分配缓冲。退订时连同封口释放。 */
export function closeSessionStream(entry: SyncEntry, sessionId: string, scope: StreamScope): void {
  if (!scope.active || entry.streamScopes.get(sessionId) !== scope) return;
  releaseSessionStream(entry, sessionId);
  entry.streamScopes.set(sessionId, { generation: scope.generation, active: true, phase: "closed" });
}

export function beginStreamFinalization(entry: SyncEntry, sessionId: string): StreamScope {
  entry.flushDeltasNow?.();
  const scope = sessionStreamScope(entry, sessionId);
  scope.phase = "draining";
  return scope;
}

/** 明确失败也要先等待审核尾巴；它只释放资源，不改写错误或恢复状态。 */
export async function finishSessionStream(entry: SyncEntry, sessionId: string): Promise<void> {
  if (!isTrackedSession(entry, sessionId)) return;
  const scope = beginStreamFinalization(entry, sessionId);
  await entry.mafController?.finalizeSession(sessionId);
  if (entry.disposed || !scope.active) return;
  const run = useSessionActivityStore.getState().getRun(entry.input.workspaceId, sessionId);
  if (run.phase !== "idle" && run.generation !== scope.generation) {
    if (entry.streamScopes.get(sessionId) === scope) releaseSessionStream(entry, sessionId);
    return;
  }
  closeSessionStream(entry, sessionId, scope);
}

export function disposeStreamResources(entry: SyncEntry): void {
  entry.disposed = true;
  cancelDeltaFlush(entry);
  entry.deltaFlushBuffer = [];
  entry.toolInputDeltaFlushBuffer = [];
  for (const scope of entry.streamScopes.values()) scope.active = false;
  entry.streamScopes.clear();
  entry.mafController?.dispose();
  entry.mafPolicyUnsubscribe?.();
  entry.mafPolicyUnsubscribe = null;
  entry.mafIdentityUnsubscribe?.();
  entry.mafIdentityUnsubscribe = null;
}
