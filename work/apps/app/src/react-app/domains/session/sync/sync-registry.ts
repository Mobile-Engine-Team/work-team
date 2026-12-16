import { sandboxPendingKey, type SandboxPending } from "../sandbox-state";
import { getReactQueryClient } from "../../../infra/query-client";
import { createClient } from "@/app/lib/opencode";
import type { PendingPermission, PendingQuestion } from "@/app/types";
import { disposeStreamResources, releaseSessionStream } from "./stream-lifecycle";
import {
  permissionKey,
  questionKey,
  type SyncEntry,
  type SyncBusinessState,
  createSyncRecoveryContinuity,
  type SyncOptions,
} from "./sync-types";

import { getIdentitySnapshot, getRuntimeConnectionSnapshot, subscribeIdentityRevocation, subscribeRuntimeConnectionSnapshot, localRuntimeAuthorityFor, currentLocalRuntimeAuthority, assertExecutionIdentityCurrent } from "@/app/lib/execution-identity";
import { sameExecutionIdentity } from "@openwork/types/execution-identity";
import { subscribeWorkspaceRegistrations } from "@/app/lib/workspace-registration";

export const syncs = new Map<string, SyncEntry>();
const transportFactories = new WeakMap<SyncBusinessState, (entry: SyncEntry) => () => void>();
export const retainedSessionTtlMs = 10 * 60_000;
export const idleRetainedSessionTtlMs = 10_000;

function scopedInput(input: SyncOptions): SyncOptions {
  const identity = input.executionIdentity ?? getIdentitySnapshot().identity;
  return identity ? { ...input, executionIdentity: identity } : input;
}

export function syncKey(input: SyncOptions) {
  const identity = input.executionIdentity ?? getIdentitySnapshot().identity;
  return JSON.stringify([identity?.accountId, identity?.authSessionId, identity?.identityGeneration, input.workspaceId]);
}

function transportKey(input: SyncOptions) {
  const runtime = localRuntimeAuthorityFor(input.baseUrl) ? getRuntimeConnectionSnapshot() : null;
  return JSON.stringify([input.baseUrl, input.opencodeAuth, runtime?.serverRevision, runtime?.engineRevision]);
}

export function currentWorkspaceSync(workspaceId: string): SyncEntry | null {
  const entry = workspaceSyncLeaseOwner(workspaceId);
  return entry && !entry.disposed ? entry : null;
}

/** 业务订阅可在传输暂停期间加入，不能把暂时无连接当作订阅不存在。 */
export function workspaceSyncLeaseOwner(workspaceId: string): SyncEntry | null {
  const entry = syncs.get(syncKey({ workspaceId, baseUrl: "" }));
  return entry && !entry.business.disposed ? entry : null;
}

export function syncClient(input: SyncOptions) {
  return createClient(input.baseUrl, undefined, input.opencodeAuth, { expectedIdentity: input.executionIdentity, assertCurrent: input.assertCurrent });
}

function suspendTransport(entry: SyncEntry): void {
  if (entry.disposed) return;
  entry.flushDeltasNow?.();
  for (const [sessionId, scope] of entry.streamScopes) {
    entry.business.suspendedScopes.set(sessionId, { generation: scope.generation, phase: scope.phase });
  }
  entry.replaced = true;
  disposeStreamResources(entry);
  entry.dispose();
}

function replaceTransport(input: SyncOptions, previous: SyncEntry | undefined, start: (entry: SyncEntry) => () => void): SyncEntry {
  if (previous) suspendTransport(previous);
  const entry = makeSyncEntry(input, previous?.business, false);
  for (const [sessionId, scope] of entry.business.suspendedScopes) {
    entry.streamScopes.set(sessionId, { ...scope, active: true });
  }
  entry.business.suspendedScopes.clear();
  entry.business.current = entry;
  entry.needsReconnectReconcile = Boolean(previous);
  transportFactories.set(entry.business, start);
  syncs.set(entry.business.key, entry);
  entry.dispose = start(entry);
  return entry;
}

/** 每次获取拥有独立释放资格；旧页面释放只能扣除自己的引用。 */
export function acquireWorkspaceSync(rawInput: SyncOptions, start: (entry: SyncEntry) => () => void): () => void {
  rawInput.assertCurrent?.();
  let input = scopedInput(rawInput);
  if (input.executionIdentity) assertExecutionIdentityCurrent(input.executionIdentity);
  const key = syncKey(input);
  let entry = syncs.get(key);
  const authority = entry?.localTransportRoot ? currentLocalRuntimeAuthority() : localRuntimeAuthorityFor(input.baseUrl);
  if (authority?.token) input = { ...input,
    ...(entry?.localTransportRoot ? {
      baseUrl: authority.baseUrl.replace(/\/+$/, "") + entry.input.baseUrl.slice(entry.localTransportRoot.length),
    } : {}),
    opencodeAuth: { mode: "openwork", token: authority.token } };
  // 主管进程过渡状态期间只取得业务引用；旧连接已停，不能消耗恢复预算重连旧端点。
  const suspended = entry?.localTransportRoot && (!authority?.engineReady || !authority.token);
  if (entry && suspended) suspendTransport(entry);
  else if (!entry || entry.disposed || entry.transportKey !== transportKey(input)) {
    entry = replaceTransport(input, entry, start);
  }
  const business = entry.business;
  business.refs++;
  // 每个 owner 的包装函数独立，两个调用方共用同一回调也可分别释放。
  const updated = input.onSessionUpdated;
  const status = input.onSessionStatus;
  const updatedListener = updated ? (value: Parameters<typeof updated>[0]) => updated(value) : null;
  const statusListener = status ? (value: Parameters<typeof status>[0]) => status(value) : null;
  if (updatedListener) business.sessionUpdatedListeners.add(updatedListener);
  if (statusListener) business.sessionStatusListeners.add(statusListener);
  syncs.delete(key);
  syncs.set(key, entry);
  evictIdleRetainedWorkspaceSyncs();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (business.disposed) return;
    if (updatedListener) business.sessionUpdatedListeners.delete(updatedListener);
    if (statusListener) business.sessionStatusListeners.delete(statusListener);
    business.refs--;
    const current = business.current;
    if (!current) return;
    if (business.refs <= 0 && business.retainedSessionTimers.size === 0 && business.trackedSessionRefs.size === 0) {
      disposeWorkspaceSync(key, current);
    } else evictIdleRetainedWorkspaceSyncs();
  };
}

subscribeWorkspaceRegistrations(() => {
  for (const entry of syncs.values()) {
    try { entry.input.assertCurrent?.(); }
    catch { suspendTransport(entry); }
  }
});

subscribeIdentityRevocation(() => {
  for (const [key, entry] of syncs) {
    entry.refs = 0;
    disposeWorkspaceSync(key, entry, true);
  }
}, "owners");

subscribeRuntimeConnectionSnapshot(() => {
  const identity = getIdentitySnapshot().identity;
  if (!identity) return;
  const authority = currentLocalRuntimeAuthority();
  for (const entry of syncs.values()) {
    if (!entry.localTransportRoot || !sameExecutionIdentity(entry.input.executionIdentity, identity)) continue;
    try { entry.input.assertCurrent?.(); }
    catch { suspendTransport(entry); continue; }
    if (!authority?.engineReady || !authority.token) {
      suspendTransport(entry);
      continue;
    }
    const start = transportFactories.get(entry.business);
    if (!start) continue;
    const input: SyncOptions = {
      ...entry.input,
      baseUrl: authority.baseUrl.replace(/\/+$/, "") + entry.input.baseUrl.slice(entry.localTransportRoot.length),
      opencodeAuth: { mode: "openwork", token: authority.token },
    };
    if (entry.disposed || entry.transportKey !== transportKey(input)) replaceTransport(input, entry, start);
  }
});

// Pending HITL (permission/question) requests are server-authoritative blocking
// state: the running tool call is parked on a server-side Deferred until the user
// replies. The cache entry IS the approval card the user clicks. GC-ing it here
// (or shortening its retention) silently drops that card, so the user can never
// answer and the run is stranded "处理中" forever. Treat an unanswered request as
// a reason to keep the session — and its SSE stream — alive.
//
// 全库唯一判据（原 turn-completion 侧的 HITL 缓存判定副本已合一于此），两类调用方
// 读同一事实：GC/保活路径（clearTrackedSession / releaseRetainedSessionSoon /
// event-router.releaseHitlSessionTrackingIfSettled）与结算/裁决路径
// （session-sync.reconcileRecovery / settleOnIdle / settleStaleRun）——结算侧同理，
// HITL 等待期的 session.idle 是合法暂停，判 interrupted 之前必须先查这里。
export function hasUnansweredHitl(workspaceId: string, sessionId: string): boolean {
  const queryClient = getReactQueryClient();
  if (queryClient.getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, sessionId))?.length) return true;
  const permissions = queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId));
  if (permissions && permissions.length > 0) return true;
  const questions = queryClient.getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId));
  return Boolean(questions && questions.length > 0);
}

export { isTrackedSession } from "./sync-types";

export function clearTrackedSession(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  // Never GC a session that still has an unanswered approval/question — keep it
  // retained (and the stream connected) so the user can still reply and the
  // `permission.replied` event can clear the card. Re-check on the next sweep.
  if (entry.business.disposed || entry.business.current !== entry) return;
  if (hasUnansweredHitl(input.workspaceId, sessionId)) {
    retainSession(input, entry, sessionId);
    return;
  }
  entry.trackedSessionRefs.delete(sessionId);
  const retainedTimer = entry.retainedSessionTimers.get(sessionId);
  if (retainedTimer) clearTimeout(retainedTimer);
  entry.retainedSessionTimers.delete(sessionId);
  releaseSessionStream(entry, sessionId);
  const queryClient = getReactQueryClient();
  queryClient.removeQueries({ queryKey: permissionKey(input.workspaceId, sessionId), exact: true });
  if (entry.refs <= 0 && entry.retainedSessionTimers.size === 0) {
    disposeWorkspaceSync(entry.business.key, entry);
  }
}

export function retainSession(input: SyncOptions, entry: SyncEntry, sessionId: string, ttlMs = retainedSessionTtlMs) {
  if (entry.business.disposed || entry.business.current !== entry) return;
  const existing = entry.retainedSessionTimers.get(sessionId);
  if (existing) clearTimeout(existing);
  const business = entry.business;
  const timer = setTimeout(() => {
    const current = business.current;
    if (!business.disposed && current && business.retainedSessionTimers.get(sessionId) === timer) {
      clearTrackedSession(current.input, current, sessionId);
    }
  }, ttlMs);
  business.retainedSessionTimers.set(sessionId, timer);
}

/**
 * 给会话加一次 track 引用，返回释放函数。
 *
 * 与 session-sync 的 trackWorkspaceSessionSync 同语义，但直接收 entry —— event-router
 * 不能反向 import session-sync（后者已 import 前者，会成环）。这里是两边共同依赖的公共层。
 */
export function trackSessionOnEntry(input: SyncOptions, entry: SyncEntry, sessionId: string): () => void {
  const normalized = sessionId?.trim() ?? "";
  if (!normalized || entry.business.disposed) return () => {};

  const retainedTimer = entry.retainedSessionTimers.get(normalized);
  if (retainedTimer) {
    clearTimeout(retainedTimer);
    entry.retainedSessionTimers.delete(normalized);
  }
  entry.trackedSessionRefs.set(normalized, (entry.trackedSessionRefs.get(normalized) ?? 0) + 1);
  entry.recoveryController?.onSessionTracked(normalized);

  const business = entry.business;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const entry = business.current;
    if (business.disposed || !entry || !entry.trackedSessionRefs.has(normalized)) return;
    const current = entry.trackedSessionRefs.get(normalized) ?? 0;
    if (current <= 1) {
      entry.trackedSessionRefs.delete(normalized);
      retainSession(entry.input, entry, normalized);
      return;
    }
    entry.trackedSessionRefs.set(normalized, current - 1);
  };
}

export function disposeWorkspaceSync(key: string, entry: SyncEntry, force = false) {
  if (entry.business.current !== entry) return;
  if (!force && (entry.refs > 0 || entry.trackedSessionRefs.size > 0 || entry.retainedSessionTimers.size > 0)) return;
  entry.business.disposed = true;
  entry.business.current = null;
  for (const timer of entry.retainedSessionTimers.values()) clearTimeout(timer);
  entry.retainedSessionTimers.clear();
  // entry 已销毁，这些释放闭包指向的 refs 也随之作废；留着只会是悬空引用。
  entry.hitlSessionReleases.clear();
  disposeStreamResources(entry);
  entry.dispose();
  if (syncs.get(key) === entry) syncs.delete(key);
}

export function releaseRetainedSessionSoon(input: SyncOptions, entry: SyncEntry, sessionId: string) {
  if (!entry.retainedSessionTimers.has(sessionId)) return;
  // A run can report idle/non-live while blocked waiting on a permission. Don't
  // fast-track GC of a session whose approval card is still up — that would drop
  // it within ~10s and strand the tool call.
  if (hasUnansweredHitl(input.workspaceId, sessionId)) return;
  retainSession(input, entry, sessionId, idleRetainedSessionTtlMs);
}

/**
 * 空闲保留（refs=0、仅靠 retained 会话续命）的 workspace sync entry 数量上限。
 *
 * 每个 entry 持一条到本地 server 的 SSE 连接；Chromium 对同一 host 的
 * HTTP/1.1 连接池默认只有 6 个（另有全局事件流与当前工作区各占 1 条）。
 * 多工作区快速切换后若无上限，存活 SSE 会占满连接池，渲染层其余请求全部
 * 无限排队（2026-09-04 CDP 实测：20 次快切 × 7 工作区即触发）。超限时按
 * LRU 驱逐最旧的空闲 entry——活跃（refs>0）会话不受影响；被驱逐的 retained
 * 会话在用户切回时经快照对账恢复（HITL 未答复的会话永不驱逐，见上）。
 */
export const maxIdleRetainedWorkspaceSyncs = 3;

export function evictIdleRetainedWorkspaceSyncs() {
  const idleRetained: Array<[string, SyncEntry]> = [];
  for (const [key, entry] of syncs) {
    if (entry.refs <= 0 && entry.trackedSessionRefs.size === 0 && entry.retainedSessionTimers.size > 0) idleRetained.push([key, entry]);
  }
  const excess = idleRetained.length - maxIdleRetainedWorkspaceSyncs;
  if (excess <= 0) return;
  for (const [, entry] of idleRetained.slice(0, excess)) {
    for (const sessionId of [...entry.retainedSessionTimers.keys()]) {
      // clearTrackedSession 内部对未答复 HITL 的会话自动续留，不会丢审批卡。
      clearTrackedSession(entry.input, entry, sessionId);
    }
  }
}

export function makeSyncEntry(rawInput: SyncOptions, existing?: SyncBusinessState, initialOwner = true): SyncEntry {
  const input = scopedInput(rawInput);
  const business: SyncBusinessState = existing ?? {
    key: syncKey(input), current: null, disposed: false, refs: initialOwner ? 1 : 0,
    trackedSessionRefs: new Map(), retainedSessionTimers: new Map(), hitlSessionReleases: new Map(),
    sessionUpdatedListeners: new Set(initialOwner && input.onSessionUpdated ? [input.onSessionUpdated] : []),
    sessionStatusListeners: new Set(initialOwner && input.onSessionStatus ? [input.onSessionStatus] : []),
    outputLengthTerminations: new Map(),
    desktopOffline: { offlineConfirmed: false, recoveryProgressHoldUntil: new Map() },
    recovery: createSyncRecoveryContinuity(), suspendedScopes: new Map(),
  };
  const entry: SyncEntry = {
    input, business, transportKey: transportKey(input), replaced: false, needsReconnectReconcile: false,
    localTransportRoot: localRuntimeAuthorityFor(input.baseUrl)?.baseUrl.replace(/\/+$/, "") ?? null,
    get refs() { return business.refs; },
    set refs(value) { business.refs = value; },
    trackedSessionRefs: business.trackedSessionRefs,
    retainedSessionTimers: business.retainedSessionTimers,
    hitlSessionReleases: business.hitlSessionReleases,
    sessionUpdatedListeners: business.sessionUpdatedListeners,
    sessionStatusListeners: business.sessionStatusListeners,
    outputLengthTerminations: business.outputLengthTerminations,
    desktopOffline: business.desktopOffline,
    dispose: () => {}, disposed: false, streamScopes: new Map(),
    deltaFlushBuffer: [], toolInputDeltaFlushBuffer: [], cancelDeltaFlush: null, flushDeltasNow: null,
    mafController: null, mafControllerReady: null, mafPolicyUnsubscribe: null, mafIdentityUnsubscribe: null,
    recoveryController: null,
  };
  if (!existing) business.current = entry;
  return entry;
}
