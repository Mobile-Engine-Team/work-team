import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import type { OpencodeAuth } from "@/app/lib/opencode";
import type { SessionRecoveryRecord } from "../status/session-recovery-store";
import type { MafOutputController } from "../maf/session-output-gate";
import type { StreamScope } from "./stream-lifecycle";
import type { ExecutionIdentity } from "@/app/lib/execution-identity";

export type SyncOptions = {
  /** 本机登记 id 是所有会话业务状态的归属。 */
  workspaceId: string;
  /** 远端 API 的 id 仅用于解释服务端事件；SDK URL 已由端点解析器挂载。 */
  serverWorkspaceId?: string;
  assertCurrent?: () => void;
  baseUrl: string;
  opencodeAuth?: OpencodeAuth;
  executionIdentity?: ExecutionIdentity;
  onSessionUpdated?: (update: { sessionId: string; info: Record<string, unknown> }) => void;
  onSessionStatus?: (update: { sessionId: string; status: SessionStatus }) => void;
};

export type PendingDelta = {
  sessionId: string;
  messageId: string;
  partId: string;
  reasoning: boolean;
  delta: string;
};

/** 工具参数流式增量（session.next.tool.input.delta），按 callID 聚合后写入对应工具卡。 */
export type PendingToolInputDelta = {
  scope: StreamScope;
  sessionId: string;
  callId: string;
  delta: string;
};

export type OutputLengthTermination = {
  assistantMessageId: string;
  generation: string | null;
};

export type SyncEntry = {
  /** 业务引用归属独立于可替换的 SSE、客户端和审核缓冲。 */
  business: SyncBusinessState;
  transportKey: string;
  localTransportRoot: string | null;
  replaced: boolean;
  needsReconnectReconcile: boolean;
  input: SyncOptions;
  refs: number;
  dispose: () => void;
  trackedSessionRefs: Map<string, number>;
  retainedSessionTimers: Map<string, ReturnType<typeof setTimeout>>;
  /**
   * 因收到未答复 HITL 请求而主动 track 的会话 → 其释放函数。
   *
   * 权限/提问等待期 opencode 会发 session.idle，于是这类会话不在路由的「活跃会话」里、
   * 不被 track。若摄入侧也要求 track 就形成死循环：不 track 就不收请求，不收请求就永远
   * 没有理由 track —— 审批卡永远不出现，任务静默死锁。故收到请求时由同步层自己 track，
   * 答复后（且该会话再无未答复请求时）释放。
   */
  hitlSessionReleases: Map<string, () => void>;
  sessionUpdatedListeners: Set<NonNullable<SyncOptions["onSessionUpdated"]>>;
  sessionStatusListeners: Set<NonNullable<SyncOptions["onSessionStatus"]>>;
  disposed: boolean;
  streamScopes: Map<string, StreamScope>;
  // Coalesce rapid-fire delta events from the SSE stream into one cache
  // commit per animation frame. Without this, a long response produces a
  // setQueryData per token; each triggers a full transcript re-render
  // (~27ms on large sessions) which starves the main thread and looks to
  // the user like the app "freezes after 2 words."
  deltaFlushBuffer: Array<PendingDelta & { scope: StreamScope }>;
  // 与 deltaFlushBuffer 同一合帧节奏的工具参数增量缓冲（见
  // session.next.tool.input.delta 处理）；与文本 delta 共用
  // 同一可取消调度。
  toolInputDeltaFlushBuffer: PendingToolInputDelta[];
  cancelDeltaFlush: (() => void) | null;
  flushDeltasNow: (() => void) | null;
  /**
   * finish=length 已终止的会话。保留到下一 generation，用于压住 abort 后迟到的
   * retry/busy/AbortError，避免同一截断工具调用再次进入 agent loop。
   */
  outputLengthTerminations: Map<string, OutputLengthTermination>;
  // MAF 输出合规门控（默认关；仅当配置启用+输出面开时创建）。null 时行为与接入前完全一致。
  mafController: MafOutputController | null;
  /** Resolves once MAF is installed or confirmed disabled for this sync. */
  mafControllerReady: Promise<void> | null;
  /** 解绑 MAF 配置刷新监听（随 sync entry 一起销毁）。 */
  mafPolicyUnsubscribe: (() => void) | null;
  mafIdentityUnsubscribe: (() => void) | null;
  recoveryController: SyncRecoveryController | null;
  /**
   * 桌面(Windows)离线子状态 —— per-entry。
   *
   * 原先是模块级的 Set/Map,靠 workspaceId 字符串在多工作区之间隔离,是上一轮补丁的
   * 权宜之计:语义上它本就属于单个 sync entry(一个工作区一条 SSE 流一套探活状态)。
   * 挂在 entry 上的另一个好处是 applyEvent 已经接收 entry,event-router 无需再 import
   * 模块级共享状态就能读到同一份。
   */
  desktopOffline: DesktopOfflineEntryState;
};

export type SyncBusinessState = Pick<SyncEntry,
  "refs" | "trackedSessionRefs" | "retainedSessionTimers" | "hitlSessionReleases"
  | "sessionUpdatedListeners" | "sessionStatusListeners" | "outputLengthTerminations" | "desktopOffline"
> & {
  key: string;
  current: SyncEntry | null;
  disposed: boolean;
  recovery: SyncRecoveryContinuity;
  suspendedScopes: Map<string, Pick<StreamScope, "generation" | "phase">>;
};

/** 连接换代不能重新获得恢复预算，不能重置业务计时与封口。 */
export type SyncRecoveryContinuity = {
  startedAt: number | null;
  failedAttempts: number;
  internetReachable: boolean | null;
  failedInternetProbes: number;
  lastEventAt: number | null;
  lastErrorCategory: SessionRecoveryRecord["errorCategory"];
  pendingDisconnectReason: SessionRecoveryRecord["errorCategory"] | null;
  retryDeadline: { nextAt: number | null };
  recovering: Map<string, string>;
  sessionActivityAt: Map<string, number>;
  watchdogConfirmedAliveAt: Map<string, number>;
  watchdogReconcileAt: Map<string, number>;
  staleSettlementDone: Set<string>;
};

export function createSyncRecoveryContinuity(): SyncRecoveryContinuity {
  return {
    startedAt: null, failedAttempts: 0, internetReachable: null, failedInternetProbes: 0, lastEventAt: null, lastErrorCategory: "network",
    pendingDisconnectReason: null, retryDeadline: { nextAt: null }, recovering: new Map(),
    sessionActivityAt: new Map(), watchdogConfirmedAliveAt: new Map(), watchdogReconcileAt: new Map(),
    staleSettlementDone: new Set(),
  };
}

/** 见 SyncEntry.desktopOffline。 */
export type DesktopOfflineEntryState = {
  /** 探活已确认断网(本地 SSE 仍连着,只切呈现)。 */
  offlineConfirmed: boolean;
  /**
   * 「刚恢复联网」的呈现保护窗口:`${workspaceId}:${sessionId}:${messageId}` → 截止时间。
   * 已确认断网期间服务端 recovery progress 不得覆盖离线卡片,故需要这个 hold。
   */
  recoveryProgressHoldUntil: Map<string, number>;
};

export type SyncRecoveryController = {
  onSessionTracked: (sessionId: string) => void;
  retryNow: (sessionId: string) => Promise<void>;
  forceRetry: (recovery: Pick<SessionRecoveryRecord, "sessionId" | "messageId" | "source">) => Promise<boolean>;
  stop: (sessionId: string) => Promise<boolean>;
  /**
   * logical run 进入 finalizing 时对 recovery 记录做权威结算（finalizeSessionRun 调用）：
   * completed → markReconnected；assistant 未完成 → paused/interrupted；
   * pending 权限/提问 → 维持原语义直接 clear；离线确认期不结算。
   */
  settleOnIdle: (sessionId: string, messageId: string) => Promise<boolean>;
  /**
   * 引擎已报 idle，但本地 run 拿不到输出终局（完成帧丢失 / parentID 不匹配 /
   * 被过滤）时的翻案入口：拉一次权威 transcript 派生结局并回灌 run 状态机。
   *
   * 没有它，`canFinalizeSessionRun` 需要的正是它本可以算出来的那个事实，
   * finalizer 与 settleOnIdle 互相等待，run 永远停在 pending。
   * 按 (sessionId, generation) 单飞，一次 idle 只对账一次，不是自重试循环。
   */
  settleStaleRun: (sessionId: string, generation: string) => void;
};

export const idleStatus: SessionStatus = { type: "idle" };

export const transcriptKey = (workspaceId: string, sessionId: string) =>
  ["react-session-transcript", workspaceId, sessionId] as const;
export const statusKey = (workspaceId: string, sessionId: string) =>
  ["react-session-status", workspaceId, sessionId] as const;
export const todoKey = (workspaceId: string, sessionId: string) =>
  ["react-session-todos", workspaceId, sessionId] as const;
export const permissionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-permissions", workspaceId, sessionId] as const;
export const questionKey = (workspaceId: string, sessionId: string) =>
  ["react-session-questions", workspaceId, sessionId] as const;

export function isTrackedSession(entry: SyncEntry, sessionId: string) {
  return !entry.disposed && ((entry.trackedSessionRefs.get(sessionId) ?? 0) > 0 || entry.retainedSessionTimers.has(sessionId));
}
