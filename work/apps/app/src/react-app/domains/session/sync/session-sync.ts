import type { UIMessage } from "ai";
import { createExecutionRequestScope } from "@/app/lib/execution-request";
import type { SessionStatus, Todo } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import { normalizeEvent } from "@/app/utils";
import { type OpencodeEvent } from "@/app/types";
import {
  parseDynamicToolUIPart,
  parseStructuredOutputUIPart,
  STRUCTURED_OUTPUT_TOOL,
} from "./parse-tool-parts";
import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import { rememberPendingSessionTitle } from "../status/pending-session-title-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import { captureIdentityGuard } from "@/app/lib/execution-identity";
import {
  getSessionRecovery,
  isSessionRecoveryHaltedRun,
  isSessionRecoverySuppressedPhase,
  SESSION_RECOVERY_MAX_ATTEMPTS,
  useSessionRecoveryStore,
  type SessionRecoveryErrorCategory,
  type SessionRecoveryRecord,
} from "../status/session-recovery-store";
import {
  classifySessionRecoveryError,
  desktopInternetProbeFailureThreshold,
  desktopInternetProbeIntervalMs,
  desktopInternetReconnectedPresentationMs,
  desktopOfflineRecoveryRetryMs,
  isConfirmedDesktopInternetDisconnect,
  isSessionStreamStale,
  planReconnectReconcile,
  recoveryRetryDelayForCategoryMs,
  shouldAnnounceDesktopInternetReconnected,
  shouldProbeDesktopInternetForActivity,
  shouldReconcileTrackedRecovery,
} from "./retry-policy";
import { resetRetryNetworkCheck, retryNetworkCheckKey } from "./retry-network-check";
// 兼容既有外部引用（测试等）：重试/恢复纯策略统一收敛到 retry-policy.ts。
export {
  isConfirmedDesktopInternetDisconnect,
  recoveryRetryDelayForCategoryMs,
  shouldAnnounceDesktopInternetReconnected,
  shouldHoldServerRecoveryReconnectProgress,
  shouldProbeDesktopInternetForActivity,
} from "./retry-policy";
import {
  createOptimisticUserMessage,
  removeOptimisticUserMessages,
} from "./optimistic-user-message";
import {
  shouldSealStaleSettlement,
  shouldSkipRecoveryReconcile,
  type RecoveryReconcileVerdict,
} from "./recovery-reconcile-guards";
import {
  classifyRunWatchdog,
  RUN_WATCHDOG_RECONCILE_AFTER_MS,
} from "./run-watchdog";
import { upsertMessageByChronology } from "./message-merge";
import { abortSessionSafe, revertSession } from "@/app/lib/opencode-session";
import { reportAbortMark } from "@/app/lib/desktop";
import { loadSessionAbortMark } from "../status/abort-mark-store";
import { markSessionAbortReason, clearSessionAbortReason } from "../status/session-abort-reason";
import { unwrap } from "@/app/lib/opencode";
import { registerSessionDirectory } from "@/app/lib/session-directory-registry";
import { t } from "../../../../i18n";
import { MafOutputController } from "../maf/session-output-gate";
import { isMafStreamEnabled, loadMafConfig, probeMafConnection, publishMafSessionDegraded } from "../maf/maf-runtime";
import { useMafConnectionStore } from "../maf/maf-connection-store";
import {
  idleStatus,
  statusKey,
  todoKey,
  transcriptKey,
  type SyncEntry,
  type SyncOptions,
} from "./sync-types";
// cache key 纯函数统一收敛到 sync-types.ts；此处 re-export 保持既有外部引用可用。
export {
  permissionKey,
  questionKey,
  statusKey,
  todoKey,
  transcriptKey,
} from "./sync-types";

import {
  acquireWorkspaceSync,
  currentWorkspaceSync,
  workspaceSyncLeaseOwner,
  trackSessionOnEntry,
  disposeWorkspaceSync,
  evictIdleRetainedWorkspaceSyncs,
  hasUnansweredHitl,
  isTrackedSession,
  makeSyncEntry,
  retainSession,
  syncClient,
  syncKey,
  syncs,
} from "./sync-registry";
import {
  desktopRecoveryProgressKey,
  isWindowsDesktop,
  probeDesktopInternetReachability,
} from "./desktop-offline-state";
import { SseConnection, type SseConnectionSubscribe } from "./connection";
import { RetryScheduler } from "./retry-scheduler";
import {
  reportSyncTransition,
  type SyncConnectionState,
  type SyncDesktopOfflineState,
  type SyncProbeState,
  type SyncRecoveringState,
  type SyncRetryState,
  type SyncWatchdogState,
} from "./sync-transition-table";
import { SessionReconciler } from "./reconciler";
import { SyncEngine } from "./sync-engine";
import { sessionRunFinalizer } from "./session-run-finalizer";
import { createOrderedBootstrapBuffer } from "./ordered-bootstrap-buffer";
import { refreshPendingHitlRequests } from "./hitl-snapshot";
import { ensurePermissionAutoResolverStarted } from "../permission-auto-resolver";
import { ensureSandboxAutoSettleStarted } from "../sandbox-auto-settle";
import {
  adjudicateStaleRunOutcome,
  classifyRunOutcomeFromTranscript,
} from "./turn-completion";
// HITL 快照读写收敛到 hitl-snapshot.ts；此处 re-export 保持既有外部引用可用。
export {
  refreshPendingHitlRequests,
  seedPermissionState,
  seedQuestionState,
} from "./hitl-snapshot";
import {
  applyEvent,
  ensureMafController,
  isLiveStatus,
} from "./event-router";
import { ingestCanonicalSnapshot } from "./canonical-snapshot-ingestor";
import {
  terminateSessionRun,
  type SessionRunTerminationResult,
} from "./session-run-termination";
// 事件路由收敛到 event-router.ts；此处 re-export 保持既有外部引用可用。
export { coalescePendingDeltas } from "./event-router";

// SessionSyncEngineDeps 与 SyncEngine 已收敛到 sync-engine.ts（PRD 步骤 5）。
// 此处 re-export 保持既有外部引用（测试等）可用。
import type { SessionSyncEngineDeps } from "./sync-engine";
export type { SessionSyncEngineDeps } from "./sync-engine";

type ServerRecoveryControlAction = "retry-now" | "force-retry" | "stop";
type ServerRecoveryControlResult = "accepted" | "not-found" | "unsupported" | "failed";

export function buildServerRecoveryControlUrl(
  baseUrl: string,
  sessionId: string,
  messageId: string,
  action: ServerRecoveryControlAction,
): string | null {
  try {
    const url = new URL(baseUrl);
    const pathname = url.pathname.replace(/\/+$/, "");
    if (!pathname.endsWith("/opencode")) return null;
    url.pathname = `${pathname.slice(0, -"/opencode".length)}/run-recovery/${encodeURIComponent(sessionId)}/${encodeURIComponent(messageId)}/${action}`;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function requestServerRecoveryControl(
  input: Pick<SyncOptions, "baseUrl" | "opencodeAuth" | "executionIdentity"> & { openworkToken?: string },
  recovery: Pick<SessionRecoveryRecord, "sessionId" | "messageId" | "source">,
  action: ServerRecoveryControlAction,
  request: typeof fetch = fetch,
  allowClientStream = false,
): Promise<ServerRecoveryControlResult> {
  if (recovery.source !== "server-run" && !allowClientStream) return "unsupported";
  const url = buildServerRecoveryControlUrl(input.baseUrl, recovery.sessionId, recovery.messageId, action);
  if (!url) return "unsupported";
  const openworkToken = input.openworkToken?.trim()
    || (input.opencodeAuth?.mode === "openwork" ? input.opencodeAuth.token?.trim() ?? "" : "");
  try {
    const scope = createExecutionRequestScope(input.baseUrl, input.executionIdentity, "engine");
    const init: RequestInit = {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${openworkToken}`,
      },
    };
    const response = await request(url, scope ? scope.request(init) : init);
    scope?.assertCurrent();
    if (response.ok) return "accepted";
    if (response.status === 404) return "not-found";
    return "failed";
  } catch {
    return "failed";
  }
}

export function seedOptimisticUserMessage(
  workspaceId: string,
  sessionId: string,
  text: string,
  messageId?: string,
  options?: { markBusy?: boolean },
) {
  const message = createOptimisticUserMessage(sessionId, text, messageId);
  if (!message) return;
  // 新一轮开始：上一轮没被消费掉的中止原因/已呈现标记不能继承到这一轮。
  clearSessionAbortReason(workspaceId, sessionId);
  rememberPendingSessionTitle(sessionId, text);
  const queryClient = getReactQueryClient();
  const key = transcriptKey(workspaceId, sessionId);
  queryClient.setQueryData<UIMessage[]>(key, (current = []) =>
    upsertMessageByChronology(removeOptimisticUserMessages(current), message),
  );
  // The bubble may be shown while skill application is waiting for idle.
  // Only register a run after that admission barrier, otherwise it blocks itself.
  if (options?.markBusy === false) return;
  const busyStatus: SessionStatus = { type: "busy" };
  queryClient.setQueryData(statusKey(workspaceId, sessionId), busyStatus);
  if (messageId?.trim()) {
    useSessionActivityStore.getState().beginRun(workspaceId, sessionId, messageId);
  } else {
    useSessionActivityStore.getState().setRunStatus(workspaceId, sessionId, busyStatus);
  }
}

/** 发送失败时移除乐观气泡（成功时由真实 user 消息回显/快照对账自动回收，见 event-router）。 */
export function clearOptimisticUserMessage(workspaceId: string, sessionId: string) {
  const queryClient = getReactQueryClient();
  queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
    removeOptimisticUserMessages(current),
  );
}

function startSync(input: SyncOptions, engineDeps?: Partial<SessionSyncEngineDeps>, ownedEntry?: SyncEntry) {
  // 编排层依赖注入面（SessionSyncEngineDeps）：缺省实现与原先直接引用的全局逐字
  // 等价，注入点只做引用替换；测试经 __startWorkspaceSessionSyncForTest 注入 fake。
  // 注意缺省值的箭头包裹不可省:Blink 里把 window.setTimeout/clearTimeout 以裸引用
  // 传出后再以其它 receiver 调用会抛 "Illegal invocation"。
  const deps: SessionSyncEngineDeps = {
    now: engineDeps?.now ?? (() => Date.now()),
    setTimeout: engineDeps?.setTimeout ?? ((handler, timeoutMs) => setTimeout(handler, timeoutMs)),
    clearTimeout: engineDeps?.clearTimeout ?? ((handle) => clearTimeout(handle)),
    setInterval: engineDeps?.setInterval ?? ((handler, intervalMs) => setInterval(handler, intervalMs)),
    clearInterval: engineDeps?.clearInterval ?? ((handle) => clearInterval(handle)),
    probeDesktopInternetReachability: engineDeps?.probeDesktopInternetReachability ?? probeDesktopInternetReachability,
    isWindowsDesktop: engineDeps?.isWindowsDesktop ?? isWindowsDesktop,
    addConnectivityListener: engineDeps?.addConnectivityListener ?? ((target, type, handler) => {
      if (typeof window === "undefined") return;
      (target === "window" ? window : document).addEventListener(type, handler);
    }),
    removeConnectivityListener: engineDeps?.removeConnectivityListener ?? ((target, type, handler) => {
      if (typeof window === "undefined") return;
      (target === "window" ? window : document).removeEventListener(type, handler);
    }),
    visibilityState: engineDeps?.visibilityState ?? (() => document.visibilityState),
    isBrowserOnline: engineDeps?.isBrowserOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine)),
    subscribe: engineDeps?.subscribe,
  };
  const entry = ownedEntry ?? syncs.get(syncKey(input));

  const engine = new SyncEngine(deps, input, entry);
  return engine.start();
}

export function ensureWorkspaceSessionSync(input: SyncOptions) {
  // 工作区级「镜像命中 → 后台 reply once」订阅(幂等单例):pending 权限缓存的任何
  // 写入(asked 事件 / 快照重播种)都触发对应会话的自动放行,不论该会话是否被选中。
  ensurePermissionAutoResolverStarted();
  // 工作区级「完全访问档 → 沙箱审批按 trustOnce 结算」订阅(幂等单例,同款触发面):
  // 待批沙箱快照的任何写入都触发结算,覆盖未打开的会话(自动化作业、切走的会话)。
  ensureSandboxAutoSettleStarted();
  return acquireWorkspaceSync(input, (entry) => startSync(entry.input, undefined, entry));
}

export function snapshotRevertMessageId(session: OpenworkSessionSnapshot["session"]): string | null {
  const revert = Reflect.get(session, "revert");
  if (!revert || typeof revert !== "object") return null;
  const messageId = Reflect.get(revert, "messageID");
  return typeof messageId === "string" ? messageId : null;
}

export async function seedSessionState(
  workspaceId: string,
  snapshot: OpenworkSessionSnapshot,
  options?: { runGenerationAtReadStart?: string | null },
) {
  const entry = currentWorkspaceSync(workspaceId);
  const queryClient = getReactQueryClient();
  const runGenerationAtReadStart = options?.runGenerationAtReadStart !== undefined
    ? options.runGenerationAtReadStart
    : useSessionActivityStore.getState().getRun(workspaceId, snapshot.session.id).generation;
  const maf = await readyMafControllerFor(workspaceId);
  if (entry && (entry.disposed || currentWorkspaceSync(workspaceId) !== entry)) return;
  registerSessionDirectory(workspaceId, snapshot.session.id, snapshot.session.directory);
  ingestCanonicalSnapshot({
    queryClient,
    workspaceId,
    sessionId: snapshot.session.id,
    status: snapshot.status,
    rawMessages: snapshot.messages,
    mafController: maf.controller,
    mafGateRequired: maf.gateRequired,
    runGenerationAtReadStart,
    removeOptimisticWhenRenderable: true,
    revertMessageId: snapshotRevertMessageId(snapshot.session),
  });

  // 同 todo.updated：快照里的空 todos 不覆盖已加载的非空待办列表。
  queryClient.setQueryData<Todo[]>(todoKey(workspaceId, snapshot.session.id), (current) =>
    snapshot.todos.length === 0 && (current?.length ?? 0) > 0 ? (current ?? []) : snapshot.todos,
  );
}

export function trackWorkspaceSessionSync(input: SyncOptions, sessionId: string | null | undefined) {
  const normalizedSessionId = sessionId?.trim() ?? "";
  if (!normalizedSessionId) return () => {};

  const entry = syncs.get(syncKey(input));
  if (!entry) return () => {};

  return trackSessionOnEntry(entry.input, entry, normalizedSessionId);
}

export function trackWorkspaceSessionsSync(input: SyncOptions, sessionIds: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const releases = sessionIds.flatMap((sessionId) => {
    const id = sessionId?.trim() ?? "";
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [trackWorkspaceSessionSync(input, id)];
  });
  return () => {
    for (const release of releases) release();
  };
}

/** 找到承载某工作区的同步条目（每个工作区至多一个门控控制器）。 */
function mafControllerFor(workspaceId: string): MafOutputController | null {
  return currentWorkspaceSync(workspaceId)?.mafController ?? null;
}

type ReadyMafController = {
  controller: MafOutputController | null;
  gateRequired: boolean;
};

async function readyMafControllerFor(workspaceId: string): Promise<ReadyMafController> {
  const entry = currentWorkspaceSync(workspaceId);
  if (entry) {
    await ensureMafController(entry, workspaceId);
    return { controller: entry.mafController, gateRequired: entry.mafController?.active() === true };
  }
  const config = await loadMafConfig();
  return {
    controller: null,
    gateRequired: isMafStreamEnabled(config),
  };
}

function syncEntryFor(workspaceId: string): SyncEntry | null {
  return currentWorkspaceSync(workspaceId);
}

/** 手动恢复仍属于原会话的一轮操作；等待期间换号、换连接或开始新轮次都使它失效。 */
function captureMafAction(workspaceId: string, sessionId: string): () => void {
  const identityCurrent = captureIdentityGuard();
  const entry = syncEntryFor(workspaceId);
  const generation = useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation;
  return () => {
    identityCurrent();
    if (syncEntryFor(workspaceId) !== entry
      || useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation !== generation) {
      throw new Error("会话运行已变化，请重新操作");
    }
  };
}

/**
 * 「重新连接」MAF。探活用的就是配置里的 MAF_TIMEOUT_MS（默认 10s），所以「10 秒没连上
 * 就算失败」由传输层的超时天然保证，这里不另设计时器。
 *
 * 连上了 → 撤销本轮已回复内容并重新回答（revert 到本轮的**用户**消息：连它一起撤掉，
 * 再由 resend 原样重发，转录里才不会多出一条重复的用户消息）。
 * 仍没连上 → 转 failed，状态栏改提供「关闭校验 / 结束本次任务」。
 */
export async function reconnectWorkspaceMaf(
  workspaceId: string,
  sessionId: string,
  resend: (text: string) => void,
): Promise<void> {
  const assertCurrent = captureMafAction(workspaceId, sessionId);
  const store = useMafConnectionStore.getState();
  const controller = mafControllerFor(workspaceId);

  store.setPhase(workspaceId, sessionId, "reconnecting");
  // 输出门控未装配（或已重建）时没有 controller 可探活——此时按当前配置现装
  // client 探活，口径与 controller.probe 一致。
  const ok = controller
    ? await controller.probe().catch(() => false)
    : await loadMafConfig().then(probeMafConnection).catch(() => false);
  assertCurrent();
  if (!ok) {
    store.setPhase(workspaceId, sessionId, "failed");
    return;
  }

  store.clearPhase(workspaceId, sessionId);
  const text = await revertLastUserTurnForResend(workspaceId, sessionId);
  assertCurrent();
  if (text) resend(text);
}

function userMessageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is Extract<UIMessage["parts"][number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/**
 * 撤销本轮已回复内容，返回该重发的提示词原文。
 *
 * revert 撤到本轮的**用户**消息（连它一起撤掉），调用方再原样重发，转录里才不会多出
 * 一条重复的用户消息。提示词必须在 revert 之前取出——revert 之后它就不在转录里了。
 * MAF 暂停恢复与「重试多次仍失败 → 重新发送」共用这一条路径。
 */
export async function revertLastUserTurnForResend(workspaceId: string, sessionId: string): Promise<string | null> {
  const assertCurrent = captureMafAction(workspaceId, sessionId);
  const entry = syncEntryFor(workspaceId);
  if (!entry) return null;
  const messages = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  if (!lastUser) return null;
  const text = userMessageText(lastUser);
  if (!text.trim()) return null;
  try {
    await revertSession(syncClient(entry.input), sessionId, lastUser.id);
  } catch {
    // revert 失败不阻断重答：用户要的是一个答案，最坏也就是转录里多留一条重复的
    // 用户消息和那半截被中断的回答。
  }
  assertCurrent();
  return text;
}

/**
 * 「关闭校验」：本会话后续不再送检（仅本会话、仅本次运行，重开应用即恢复），
 * 并撤销本轮那半截被中断的回答、重新回答一次——否则用户确认担责之后，问题依然
 * 挂在那里没有答案。
 *
 * 顺序要紧：必须先 bypass 再重发。反过来的话，重发的这一轮又会被门控拦下、再次
 * 暂停，用户就困在「关闭校验 → 又超时 → 再关闭校验」的循环里。
 *
 * bypass 只落在渲染层内存；引擎插件在另一进程，四个送检面靠同一份跨进程日志
 * 同步（publishMafSessionDegraded → maf-session-degrade.ndjson），否则重发的
 * 输入会在插件侧再次 fail-close。
 */
export async function disableMafForSession(
  workspaceId: string,
  sessionId: string,
  resend: (text: string) => void,
): Promise<void> {
  const assertCurrent = captureMafAction(workspaceId, sessionId);
  useMafConnectionStore.getState().bypass(workspaceId, sessionId);
  publishMafSessionDegraded(sessionId);
  const text = await revertLastUserTurnForResend(workspaceId, sessionId);
  assertCurrent();
  if (text) resend(text);
}

/** 「结束本次任务」：停掉本轮生成并收起状态栏。 */
export async function endMafPausedTask(workspaceId: string, sessionId: string): Promise<void> {
  useMafConnectionStore.getState().clearPhase(workspaceId, sessionId);
  const entry = syncEntryFor(workspaceId);
  if (!entry) return;
  await abortSessionSafe(syncClient(entry.input), sessionId);
}

export async function retryWorkspaceSessionRecovery(workspaceId: string, sessionId: string): Promise<void> {
  await currentWorkspaceSync(workspaceId)?.recoveryController?.retryNow(sessionId);
}

export async function stopWorkspaceSessionRecovery(workspaceId: string, sessionId: string): Promise<boolean> {
  return currentWorkspaceSync(workspaceId)?.recoveryController?.stop(sessionId) ?? false;
}

export async function terminateWorkspaceSessionRun(
  workspaceId: string,
  sessionId: string,
  intervention = false,
  /** 用户手势发起（停止按钮/重试条/队列介入）为真；权限等待超时等内部终止为假。 */
  userInitiated = true,
): Promise<SessionRunTerminationResult | "unavailable"> {
  const entry = syncEntryFor(workspaceId);
  if (!entry) return "unavailable";

  const activity = useSessionActivityStore.getState();
  const generation = activity.getRun(workspaceId, sessionId).generation;
  const recovery = getSessionRecovery(workspaceId, sessionId);
  if (recovery) {
    // Install the tombstone synchronously before any network request so a
    // delayed recovery event cannot restart the run during termination.
    useSessionRecoveryStore.getState().stop(workspaceId, sessionId, recovery.messageId);
  }

  const client = syncClient(entry.input);
  // 本轮是用户主动停止：异常卡片据此显示 A1「用户已取消」而不是 A4「执行已中断」。
  // 用户手势发起的停止同时把轮次写进持久化账本，切换任务后快照重建仍能还原 A1。
  markSessionAbortReason(
    workspaceId,
    sessionId,
    "user-stop",
    userInitiated ? { generation, intervention } : { intervention },
  );
  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => {
      // 数据上报：用户停止先写中止标记并等回执，再中止引擎，
      // 插件据此把该轮 qaStatus 判为 stop 而非 timeout。写标记失败不阻断
      // 停止（该轮归 timeout，丢失窗口为显式接受）。
      if (!(await reportAbortMark(sessionId))) {
        console.warn("[mobilework-report] abort-mark write failed; run reports as timeout");
      } else {
        // 界面与插件同一判据：标记已落盘，把渲染层缓存刷成「用户停止」，
        // 该轮状态行才会显示「执行停止」。fire-and-forget：不给 abort 添延迟
        // （开关关闭时写标记是 no-op，读回来是 null，与平台一致归 timeout）。
        void loadSessionAbortMark(workspaceId, sessionId);
      }
      return unwrap(await client.session.abort({ sessionID: sessionId }));
    },
    confirmAuxiliaryStop: recovery
      ? async () => entry.recoveryController?.stop(sessionId) ?? false
      : undefined,
    isSessionActive: async () => {
      const statuses = unwrap(await client.session.status());
      return isLiveStatus(statuses[sessionId]);
    },
    finalize: async () => {
      const finalization = sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
      if (finalization) await finalization;
    },
  });

  if (result === "terminated") {
    useSessionActivityStore.getState().clearRetryNetworkGate(workspaceId, sessionId);
    resetRetryNetworkCheck(retryNetworkCheckKey(workspaceId, sessionId));
  }
  return result;
}

export async function forceRetryWorkspaceSessionRecovery(
  workspaceId: string,
  recovery: Pick<SessionRecoveryRecord, "sessionId" | "messageId" | "source">,
): Promise<boolean> {
  return currentWorkspaceSync(workspaceId)?.recoveryController?.forceRetry(recovery) ?? false;
}

/**
 * Like {@link trackWorkspaceSessionSync} but locates the live workspace sync
 * entry by `workspaceId` alone, so callers that only know the workspace id (and
 * not the exact baseUrl/token the entry was keyed with) can still register a
 * session for live updates. Used by the sub-session viewer to stream a child
 * session's transcript. No-ops if no workspace sync is active yet.
 */
export function trackWorkspaceSessionSyncByWorkspace(
  workspaceId: string,
  sessionId: string | null | undefined,
): () => void {
  const normalizedSessionId = sessionId?.trim() ?? "";
  if (!normalizedSessionId) return () => {};
  const entry = workspaceSyncLeaseOwner(workspaceId);
  return entry ? trackSessionOnEntry(entry.input, entry, normalizedSessionId) : () => {};
}

export function __createWorkspaceSessionSyncForTest(input: SyncOptions) {
  const key = syncKey(input);
  syncs.set(key, makeSyncEntry(input));
  return () => {
    const entry = syncs.get(key);
    if (entry) {
      for (const timer of entry.retainedSessionTimers.values()) clearTimeout(timer);
    }
    syncs.delete(key);
  };
}

/**
 * 编排层特征测试口（Slice 4 PR 4.3）：与 __createWorkspaceSessionSyncForTest 只建裸
 * entry 不同，这里走**真** startSync（subscribe/定时器/探活/监听全部经 deps 注入），
 * 返回 entry（可断言 recoveryController 安装、desktopOffline 呈现态、trackedSessionRefs）
 * 与完整 dispose。fake 时钟 / 可控事件流 / fake 探活由测试侧 harness 构造后作为
 * deps 传入，本口只负责接线，不携带任何测试替身实现。
 */
export function __startWorkspaceSessionSyncForTest(
  input: SyncOptions,
  deps?: Partial<SessionSyncEngineDeps>,
) {
  const key = syncKey(input);
  const entry = makeSyncEntry(input);
  syncs.set(key, entry);
  entry.dispose = startSync(input, deps);
  return {
    entry,
    dispose: () => __disposeWorkspaceSessionSyncForTest(input),
  };
}

export function __hasWorkspaceSessionSyncForTest(input: SyncOptions) {
  return syncs.has(syncKey(input));
}

export function __disposeWorkspaceSessionSyncForTest(input: SyncOptions) {
  const key = syncKey(input);
  const entry = syncs.get(key);
  if (!entry) return;
  entry.refs = 0;
  disposeWorkspaceSync(key, entry, true);
}

export function __applySessionSyncEventForTest(input: SyncOptions, event: OpencodeEvent) {
  const entry = syncs.get(syncKey(input));
  if (!entry) return;
  applyEvent(entry, input.workspaceId, event);
}

/** 该会话当前是否被 track（含 retained 宽限期）—— 用于断言 HITL 保活行为。 */
export function __isSessionTrackedForTest(input: SyncOptions, sessionId: string) {
  const entry = syncs.get(syncKey(input));
  return entry ? isTrackedSession(entry, sessionId) : false;
}

/** 因未答复 HITL 而主动保活的会话数 —— 用于断言重复 asked 不叠加引用。 */
export function __hitlRetainedCountForTest(input: SyncOptions) {
  return syncs.get(syncKey(input))?.hitlSessionReleases.size ?? 0;
}
