import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import { normalizeEvent } from "@/app/utils";
import { type OpencodeEvent } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import {
  classifyModelStreamTimeout,
  clearModelStreamWatch,
  pauseModelStreamWatch,
  readModelStreamWatch,
} from "../status/model-stream-watchdog";
import { emitModelStreamTimeout } from "./model-stream-timeout";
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
  recoveryRetryDelayForCategoryMs,
  shouldAnnounceDesktopInternetReconnected,
  shouldOfflinePresentationOwnRecovery,
  shouldProbeDesktopInternetForActivity,
  shouldRefreshOfflineRecoveryCountdown,
  shouldReconcileTrackedRecovery,
} from "./retry-policy";
import {
  shouldSealStaleSettlement,
  shouldSkipRecoveryReconcile,
  type RecoveryReconcileVerdict,
} from "./recovery-reconcile-guards";
import {
  classifyRunWatchdog,
  RUN_WATCHDOG_RECONCILE_AFTER_MS,
} from "./run-watchdog";
import { desktopRecoveryProgressKey } from "./desktop-offline-state";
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
import { sessionRunFinalizer } from "./session-run-finalizer";
import { createOrderedBootstrapBuffer } from "./ordered-bootstrap-buffer";
import { disposeStreamResources } from "./stream-lifecycle";
import {
  adjudicateStaleRunOutcome,
  classifyRunOutcomeFromTranscript,
} from "./turn-completion";
import {
  applyEvent,
  ensureMafController,
  isLiveStatus,
} from "./event-router";
import { requestServerRecoveryControl } from "./session-sync";
import {
  statusKey,
  createSyncRecoveryContinuity,
  type SyncRecoveryContinuity,
  type SyncEntry,
  type SyncOptions,
} from "./sync-types";
import {
  hasUnansweredHitl,
  syncClient,
} from "./sync-registry";

/** 连通性触发源事件(见 dispatch 分支注释)。 */
type SyncTriggerEvent =
  | { type: "foreground" }
  | { type: "browser-online" }
  | { type: "browser-offline" }
  | { type: "probe-tick" };

/**
 * 编排层依赖注入面（Slice 4 PR 4.3）。
 *
 * 生产缺省 = 闭包原先直接引用的全局（globalThis 定时器 / Date.now / window·document
 * 监听 / navigator.onLine / 桌面探活与平台判定），注入点只做一层引用替换，不改任何
 * 判定逻辑；测试经 __startWorkspaceSessionSyncForTest 注入 fake 时钟 / 可控事件流 /
 * fake 探活 / fake 监听，用特征测试锁定编排层现状行为。
 */
export type SessionSyncEngineDeps = {
  /** 当前毫秒时间戳（生产 = Date.now）。 */
  now: () => number;
  setTimeout: (handler: () => void, timeoutMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  setInterval: (handler: () => void, intervalMs: number) => ReturnType<typeof setInterval>;
  clearInterval: (handle: ReturnType<typeof setInterval>) => void;
  /** 桌面端公网探活（生产走 Electron invoke；不可用时返回 null）。 */
  probeDesktopInternetReachability: () => Promise<boolean | null>;
  /** 平台判定（生产 = Electron windows 桌面端）。 */
  isWindowsDesktop: () => boolean;
  /**
   * online/offline/focus/visibilitychange 监听的安装与拆除。
   * 生产缺省在 window 缺失时静默跳过（与原 `typeof window` 守卫等价）。
   */
  addConnectivityListener: (target: "window" | "document", type: string, handler: () => void) => void;
  removeConnectivityListener: (target: "window" | "document", type: string, handler: () => void) => void;
  /** document.visibilityState（handleVisibility 用）。 */
  visibilityState: () => string;
  /** navigator.onLine（连接故障分类用；无 navigator 时按在线处理）。 */
  isBrowserOnline: () => boolean;
  /**
   * SSE 订阅（生产缺省 = `client.event.subscribe`；client 在 startSync 内由 input
   * 派生，故缺省在连接构造处就地解析而不进缺省表）。测试注入可控 async-iterable。
   */
  subscribe?: SseConnectionSubscribe;
};

/**
 * session-sync entry 不存在时 backing object 的 offlineState 默认值。
 */
function defaultOfflineState(): { offlineConfirmed: boolean; recoveryProgressHoldUntil: Map<string, number> } {
  return { offlineConfirmed: false, recoveryProgressHoldUntil: new Map() };
}

/**
 * SyncEngine — 会话同步引擎状态机主体。
 *
 * 收编了原先 `startSync` 闭包内的所有可变状态、内部函数、子模块和生命周期。
 * 状态机结构对标 PRD `session-sync-engine-state-machine.md` 步骤 5。
 */
export class SyncEngine {
  // =========================================================================
  // 注入依赖
  // =========================================================================
  private readonly deps: SessionSyncEngineDeps;
  private readonly input: SyncOptions;
  private readonly entry: SyncEntry | undefined;
  private readonly controller: AbortController;
  private readonly syncStartedAt: number;
  private readonly continuity: SyncRecoveryContinuity;
  private readonly client: ReturnType<typeof syncClient>;
  private readonly recoveryStore: ReturnType<typeof useSessionRecoveryStore.getState>;

  // =========================================================================
  // 子模块（已提取为独立模块）
  // =========================================================================
  private readonly retrySchedule: RetryScheduler;
  private readonly sseConnection: SseConnection;
  private readonly reconciler: SessionReconciler;
  private readonly mafBootstrap: ReturnType<typeof createOrderedBootstrapBuffer<OpencodeEvent>>;

  // =========================================================================
  // 闭包变量 → 实例字段
  // =========================================================================
  private disposed = false;
  private desktopOfflineRetryInFlight = false;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private internetProbeTimer: ReturnType<typeof setInterval> | null = null;
  private internetProbeInFlight = false;
  private get internetReachable() { return this.continuity.internetReachable; }
  private set internetReachable(value: boolean | null) { this.continuity.internetReachable = value; }
  private get failedInternetProbes() { return this.continuity.failedInternetProbes; }
  private set failedInternetProbes(value: number) { this.continuity.failedInternetProbes = value; }
  private connected = false;
  private get failedAttempts() { return this.continuity.failedAttempts; }
  private set failedAttempts(value: number) { this.continuity.failedAttempts = value; }
  private get lastEventAt() { return this.continuity.lastEventAt ?? this.syncStartedAt; }
  private set lastEventAt(value: number) { this.continuity.lastEventAt = value; }
  private get lastErrorCategory() { return this.continuity.lastErrorCategory; }
  private set lastErrorCategory(value: SessionRecoveryErrorCategory) { this.continuity.lastErrorCategory = value; }
  private get pendingDisconnectReason() { return this.continuity.pendingDisconnectReason; }
  private set pendingDisconnectReason(value: SessionRecoveryErrorCategory | null) { this.continuity.pendingDisconnectReason = value; }

  // =========================================================================
  // 相位追踪（迁移表埋点，Slice 4 PR 4.5）
  // =========================================================================
  private connectionPhase: SyncConnectionState = "disconnected";
  private retryPhase: SyncRetryState = "idle";
  private readonly offlineState: { offlineConfirmed: boolean; recoveryProgressHoldUntil: Map<string, number> };
  private offlinePhase: SyncDesktopOfflineState = "unknown";
  private probePhase: SyncProbeState = "stopped";
  private readonly watchdogPhases = new Map<string, SyncWatchdogState>();

  // =========================================================================
  // Session 粒度状态
  // =========================================================================
  private get sessionActivityAt() { return this.continuity.sessionActivityAt; }
  private get watchdogConfirmedAliveAt() { return this.continuity.watchdogConfirmedAliveAt; }
  private get watchdogReconcileAt() { return this.continuity.watchdogReconcileAt; }
  private readonly watchdogInFlight = new Set<string>();
  private readonly pendingReconcileTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly staleSettlementInFlight = new Set<string>();
  private get staleSettlementDone() { return this.continuity.staleSettlementDone; }

  // =========================================================================
  // 监听器引用（稳定引用用于解绑）
  // =========================================================================
  private readonly onForeground = () => { this.dispatch({ type: "foreground" }); };
  private readonly onBrowserOnline = () => { this.dispatch({ type: "browser-online" }); };
  private readonly onBrowserOffline = () => { this.dispatch({ type: "browser-offline" }); };
  private readonly handleVisibility = () => {
    if (this.deps.visibilityState() === "visible") this.onForeground();
  };
  private readonly _unsubscribeRecoveryStore: () => void;

  // =========================================================================
  // 构造函数
  // =========================================================================
  constructor(
    deps: SessionSyncEngineDeps,
    input: SyncOptions,
    entry: SyncEntry | undefined,
  ) {
    this.deps = deps;
    this.input = input;
    this.entry = entry;

    this.continuity = entry?.business.recovery ?? createSyncRecoveryContinuity();
    this.continuity.startedAt ??= deps.now();
    this.syncStartedAt = this.continuity.startedAt;
    this.client = syncClient(input);
    this.controller = new AbortController();
    this.recoveryStore = useSessionRecoveryStore.getState();

    this.retrySchedule = new RetryScheduler({
      setTimeout: (handler, timeoutMs) => deps.setTimeout(handler, timeoutMs),
      clearTimeout: (handle) => deps.clearTimeout(handle),
      now: () => deps.now(),
    }, this.continuity.retryDeadline);

    this.offlineState = entry?.desktopOffline ?? defaultOfflineState();
    this.continuity.lastEventAt ??= deps.now();

    // Reconciler
    this.reconciler = new SessionReconciler({
      workspaceId: input.workspaceId,
      client: this.client,
      isDisposed: () => this.disposed,
      trackedSessionIds: () => this.trackedSessionIds(),
      offlinePresentationOwnsRecovery: () => this.offlinePresentationOwnsRecovery(),
      onMarkReconnected: (sessionId, messageId) => {
        this.withRecoveryPhaseReport(sessionId, () => {
          this.recoveryStore.markReconnected(input.workspaceId, sessionId, messageId);
        });
      },
      onSessionMissing: (sessionId) => {
        this.applyNormalizedEvent({ type: "session.deleted", properties: { sessionID: sessionId } });
      },
      reconcileRecovery: async (sessionId, messageId, onReadFailure) => {
        // 业务裁决 withheld 可能是墓碑、HITL 等待或延迟复核；只有读取失败需要重新对账。
        let readCompleted = true;
        await this.reconcileRecovery(sessionId, messageId, (completed) => { readCompleted = completed; }, onReadFailure);
        return readCompleted;
      },
      prepareMafController: async () => {
        if (!entry) return { controller: null, gateRequired: false };
        await ensureMafController(entry, input.workspaceId);
        return { controller: entry.mafController, gateRequired: entry.mafController?.active() === true };
      },
    }, this.continuity.recovering);

    // MAF bootstrap
    this.mafBootstrap = createOrderedBootstrapBuffer<OpencodeEvent>(this.applyNormalizedEvent);

    // SSE connection
    this.sseConnection = new SseConnection({
      // SDK 内部重连不会再次触发 onOpen，因而漏掉断流窗口的正文和审批快照。
      // 订阅只尝试一次；断流统一交由本引擎的 RetryScheduler 与对账流程处理。
      subscribe: deps.subscribe ?? ((signal) => this.client.event.subscribe(undefined, { signal, sseMaxRetryAttempts: 1 })),
      isDisposed: () => this.disposed || this.controller.signal.aborted,
      onOpen: async (attempt) => {
        // 已收到的增量先落入缓存，再以快照校准；旧 rAF 不得在快照之后重复追加。
        this.entry?.flushDeltasNow?.();
        this.connected = true;
        this.transitionConnection("connected");
        this.retrySchedule.clearOnConnected();
        this.transitionRetry("idle");
        this.desktopOfflineRetryInFlight = false;
        this.lastEventAt = this.deps.now();
        if (entry?.needsReconnectReconcile || attempt > 0 || this.recoveringSessionsSize > 0) {
          let failure: unknown;
          const completed = await this.reconciler.reconcileAfterReconnect((error) => { failure ??= error; });
          if (!completed && !this.disposed) throw failure ?? new Error("会话快照暂不可用，等待连接恢复后重新核对");
        }
        if (this.disposed) return;
        if (entry?.needsReconnectReconcile) {
          entry.needsReconnectReconcile = false;
          for (const [sessionId, scope] of entry.streamScopes) {
            if (scope.phase === "draining") void sessionRunFinalizer.finalize(entry, input.workspaceId, sessionId);
          }
        }
        this.failedAttempts = 0;
      },
      onEvent: (raw) => {
        this.lastEventAt = this.deps.now();
        const event = normalizeEvent(raw);
        if (!event || !this.entry) return;
        this.mafBootstrap.push(event);
      },
      onClose: ({ error, attempt, aborted, eof, superseded }) => {
        if (eof) {
          if (this.disposed || this.controller.signal.aborted || superseded) {
            this.reportConnectionStasis();
            return;
          }
          const reason = this.pendingDisconnectReason;
          this.pendingDisconnectReason = null;
          this.handleConnectionFailure(error, attempt, reason ?? "stream-eof");
          return;
        }
        if (this.deps.isWindowsDesktop() && this.lastErrorCategory === "offline" && aborted) {
          this.desktopOfflineRetryInFlight = false;
          this.reportConnectionStasis();
          return;
        }
        this.desktopOfflineRetryInFlight = false;
        if (this.disposed || this.controller.signal.aborted || superseded) {
          this.reportConnectionStasis();
          return;
        }
        const reason = this.pendingDisconnectReason;
        this.pendingDisconnectReason = null;
        this.handleConnectionFailure(error, attempt, reason ?? undefined);
      },
    });

    // Recovery store subscription
    this._unsubscribeRecoveryStore = useSessionRecoveryStore.subscribe(() => {
      this.settleHaltedRuns();
    });
  }

  // =========================================================================
  // recoveringSessions 代理（包裹 reconciler，保持与闭包相同的接口）
  // =========================================================================
  private get recoveringSessionsSize(): number {
    return this.reconciler.size;
  }
  private recoveringSessionsGet(sessionId: string): string | undefined {
    return this.reconciler.get(sessionId);
  }
  private recoveringSessionsSet(sessionId: string, messageId: string): void {
    this.reconciler.remember(sessionId, messageId);
  }
  private recoveringSessionsDelete(sessionId: string): void {
    this.reconciler.forget(sessionId);
  }

  // =========================================================================
  // 相位追踪辅助方法
  // =========================================================================
  private transitionConnection(to: SyncConnectionState): void {
    reportSyncTransition("connection", this.connectionPhase, to);
    this.connectionPhase = to;
  }
  private reportConnectionStasis(): void {
    reportSyncTransition("connection", this.connectionPhase, this.connectionPhase);
  }
  private transitionRetry(to: SyncRetryState): void {
    reportSyncTransition("retry", this.retryPhase, to);
    this.retryPhase = to;
  }
  private transitionOffline(to: SyncDesktopOfflineState): void {
    reportSyncTransition("desktop-offline", this.offlinePhase, to);
    this.offlinePhase = to;
  }
  private transitionProbe(to: SyncProbeState): void {
    reportSyncTransition("probe", this.probePhase, to);
    this.probePhase = to;
  }
  private reportWatchdog(sessionId: string, to: SyncWatchdogState): void {
    const from = this.watchdogPhases.get(sessionId) ?? "healthy";
    reportSyncTransition("watchdog", from, to);
    this.watchdogPhases.set(sessionId, to);
  }
  private withRecoveryPhaseReport(sessionId: string, write: () => void): void {
    const from = getSessionRecovery(this.input.workspaceId, sessionId)?.phase ?? "none";
    write();
    reportSyncTransition("recovery-phase", from, getSessionRecovery(this.input.workspaceId, sessionId)?.phase ?? "none");
  }
  private reportRecoveringWrite(sessionId: string, to: SyncRecoveringState): void {
    reportSyncTransition("recovering", this.recoveringSessionsGet(sessionId) ? "present" : "absent", to);
  }

  // =========================================================================
  // 事件应用（MAF bootstrap 回调）
  // =========================================================================
  private applyNormalizedEvent = (event: OpencodeEvent): void => {
    if (this.disposed) return;
    const eventProps = event.properties as {
      sessionID?: unknown;
      info?: { sessionID?: unknown };
      part?: { sessionID?: unknown };
    } | undefined;
    const eventSessionId = typeof eventProps?.sessionID === "string"
      ? eventProps.sessionID
      : typeof eventProps?.info?.sessionID === "string"
        ? eventProps.info.sessionID
        : typeof eventProps?.part?.sessionID === "string"
          ? eventProps.part.sessionID
          : null;
    if (eventSessionId) this.sessionActivityAt.set(eventSessionId, this.deps.now());
    if (this.entry) applyEvent(this.entry, this.input.workspaceId, event);
  };

  // =========================================================================
  // 辅助函数
  // =========================================================================
  private trackedSessionIds(): string[] {
    if (!this.entry) return [];
    return [...new Set([
      ...Array.from(this.entry.trackedSessionRefs).filter(([, refs]) => refs > 0).map(([sessionId]) => sessionId),
      ...this.entry.retainedSessionTimers.keys(),
    ])];
  }

  private sessionStatus(sessionId: string): SessionStatus | undefined {
    return getReactQueryClient().getQueryData<SessionStatus>(statusKey(this.input.workspaceId, sessionId));
  }

  private anyTrackedSessionLive(): boolean {
    return this.trackedSessionIds().some((sessionId) => isLiveStatus(this.sessionStatus(sessionId)));
  }

  private anyTrackedSessionRunning(): boolean {
    return this.trackedSessionIds().some((sessionId) =>
      shouldProbeDesktopInternetForActivity(
        useSessionActivityStore.getState().getStatus(this.input.workspaceId, sessionId),
      )
    );
  }

  // =========================================================================
  // recoverSessions 迭代辅助（用于 markFatal / markExhausted / 等）
  // =========================================================================
  private collectRecoveringSessions(): void {
    this.reconciler.collect();
  }

  // =========================================================================
  // 恢复对账
  // =========================================================================
  private async reconcileRecovery(sessionId: string, messageId: string, onRead?: (completed: boolean) => void, onReadFailure?: (error: unknown) => void): Promise<RecoveryReconcileVerdict> {
    // 离线呈现拥有记录时（离线确认且引擎连接也断了）不对账：此时对账只会呈现一个
    // 「中途被打断」的状态，而服务端重试本就会解决它。连接健康时公网误报不得压住
    // 对账（shouldOfflinePresentationOwnRecovery 注释）。
    if (this.offlinePresentationOwnsRecovery()) return "withheld";
    // suppressed（stopped / policy-blocked 墓碑）相位：不裁决、不 retry-now、不封盘——
    // 用户停止/策略终止是终局事实，迟到事件不得翻案（P1-1）。
    if (shouldSkipRecoveryReconcile(getSessionRecovery(this.input.workspaceId, sessionId), messageId)) return "withheld";
    const result = await this.reconciler.reconcileSession(sessionId, messageId, onReadFailure);
    onRead?.(result !== null || this.disposed || !this.trackedSessionIds().includes(sessionId));
    const current = getSessionRecovery(this.input.workspaceId, sessionId);
    if (!result || !current || current.messageId !== messageId) return "withheld";
    if (result.status.type === "idle") {
      const targetMessage = result.targetMessage
        ?? result.messages.find((message) => message.info.id === messageId)
        ?? null;
      // 回合结局判定收敛到 turn-completion.ts（唯一事实源），与 settleOnIdle 同一公式。
      const outcome = classifyRunOutcomeFromTranscript(result.messages, messageId);
      if (outcome === "completed") {
        this.adoptCompletedRun(sessionId, messageId);
        this.reconciler.markReconnected(sessionId, messageId);
        return "terminal";
      }
      if (targetMessage) {
        if (outcome === "no-output") {
          const serverResult = await requestServerRecoveryControl(this.input, current, "retry-now", fetch, true);
          if (this.disposed) return "withheld";
          if (serverResult === "accepted") {
            this.withRecoveryPhaseReport(sessionId, () => {
              this.recoveryStore.markServerControlled(this.input.workspaceId, sessionId, messageId);
            });
            return "terminal";
          }
        }
        // 权限/提问等待期 opencode 也会发 session.idle：那是合法暂停不是中断。
        // reconcileSession 返回前已用 refreshPendingHitlRequests 刷新过这两个缓存，
        // 有 pending HITL 时保持记录原状，由 HITL 流程自己驱动后续。
        if (hasUnansweredHitl(this.input.workspaceId, sessionId)) return "withheld";
        await this.markInterruptedAfterOutputDrain(sessionId, messageId);
        return "terminal";
      }
      const observed = {
        phase: current.phase,
        source: current.source,
        updatedAt: current.updatedAt,
        nextRetryAt: current.nextRetryAt,
      };
      // A prompt retry can be waiting in the OpenWork proxy while OpenCode is
      // still idle and has not created the stable message. Give the cached SSE
      // progress frame time to arrive before asking the server to resume it.
      const reconcileTimer = this.deps.setTimeout(() => {
        this.pendingReconcileTimers.delete(reconcileTimer);
        // dispose 后不再发 retry-now / 不再 markInterrupted（有意的生命周期收紧）：
        // dispose 清理负责取消，此守卫挡竞态下已排入队列的回调（双保险）。
        if (this.disposed || this.controller.signal.aborted) return;
        void (async () => {
          const latest = getSessionRecovery(this.input.workspaceId, sessionId);
          if (
            latest?.messageId === messageId
            && latest.phase === observed.phase
            && latest.source === observed.source
            && latest.updatedAt === observed.updatedAt
            && latest.nextRetryAt === observed.nextRetryAt
          ) {
            const serverResult = await requestServerRecoveryControl(this.input, latest, "retry-now", fetch, true);
            if (this.disposed) return;
            if (serverResult === "accepted") {
              this.withRecoveryPhaseReport(sessionId, () => {
                this.recoveryStore.markServerControlled(this.input.workspaceId, sessionId, messageId);
              });
            } else {
              // The prompt was accepted earlier, but the server no longer has a
              // replay envelope (restart, TTL, or size cap). Never turn that into
              // a fake success or reconstruct the prompt from persisted UI state.
              await this.markInterruptedAfterOutputDrain(sessionId, messageId);
            }
          }
        })();
      }, 2_000);
      this.pendingReconcileTimers.add(reconcileTimer);
      return "withheld";
    }
    this.reconciler.markReconnected(sessionId, messageId);
    return "continuing";
  }

  // =========================================================================
  // 启动
  // =========================================================================
  start(): () => void {
    // MAF bootstrap
    const entry = this.entry;
    if (entry) {
      void ensureMafController(entry, this.input.workspaceId).then(() => {
        if (this.disposed) return;
        this.mafBootstrap.release();
      });
    } else {
      this.mafBootstrap.release();
    }

    // Start SSE connection
    this.transitionConnection("connecting");
    const deadline = this.retrySchedule.nextRetryAt;
    if (deadline !== null) {
      this.retrySchedule.schedule(Math.max(0, deadline - this.deps.now()), () => this.beginRetry());
      this.transitionRetry("scheduled");
    } else void this.connect();

    // Windows internet probe
    if (this.deps.isWindowsDesktop()) {
      this.internetProbeTimer = this.deps.setInterval(() => { this.dispatch({ type: "probe-tick" }); }, desktopInternetProbeIntervalMs);
      this.transitionProbe("running");
    }

    // Run watchdog (10s)
    this.watchdogTimer = this.deps.setInterval(() => {
      const tickAt = this.deps.now();
      for (const sessionId of this.trackedSessionIds()) {
        this.runWatchdogCheck(sessionId, tickAt);
        this.modelStreamWatchdogCheck(sessionId, tickAt);
      }
      if (this.disposed || this.controller.signal.aborted || this.retrySchedule.pending) return;
      if (!this.sseConnection.hasActiveController()) return;
      this.abortIfStreamStale(tickAt);
    }, 10_000);

    // Connectivity listeners
    this.deps.addConnectivityListener("window", "online", this.onBrowserOnline);
    this.deps.addConnectivityListener("window", "offline", this.onBrowserOffline);
    this.deps.addConnectivityListener("window", "focus", this.onForeground);
    this.deps.addConnectivityListener("document", "visibilitychange", this.handleVisibility);

    // Install recoveryController on entry
    if (entry) {
      entry.recoveryController = {
        onSessionTracked: (sessionId) => this.onSessionTracked(sessionId),
        retryNow: (sessionId) => this.retryNow(sessionId),
        forceRetry: (recovery) => this.forceRetry(recovery),
        stop: (sessionId) => this.stopRecovery(sessionId),
        settleOnIdle: (sessionId, messageId) => this.settleOnIdle(sessionId, messageId),
        settleStaleRun: (sessionId, generation) => this.settleStaleRun(sessionId, generation),
      };
    }

    return () => {
      this.disposed = true;
      if (entry) disposeStreamResources(entry);
      this.mafBootstrap.dispose();
      if (!entry?.replaced) this.offlineState.offlineConfirmed = false;
      this.transitionOffline("unknown");
      this.retrySchedule.dispose();
      for (const timer of this.pendingReconcileTimers) this.deps.clearTimeout(timer);
      this.pendingReconcileTimers.clear();
      this.transitionRetry("idle");
      if (this.watchdogTimer) this.deps.clearInterval(this.watchdogTimer);
      if (this.internetProbeTimer) {
        this.deps.clearInterval(this.internetProbeTimer);
        this.transitionProbe("stopped");
      }
      this.deps.removeConnectivityListener("window", "online", this.onBrowserOnline);
      this.deps.removeConnectivityListener("window", "offline", this.onBrowserOffline);
      this.deps.removeConnectivityListener("window", "focus", this.onForeground);
      this.deps.removeConnectivityListener("document", "visibilitychange", this.handleVisibility);
      this._unsubscribeRecoveryStore();
      if (entry) entry.recoveryController = null;
      this.sseConnection.dispose();
      this.transitionConnection("disconnected");
      this.controller.abort();
    };
  }

  // =========================================================================
  // 连接生命周期
  // =========================================================================
  private async connect(attempt = 0): Promise<void> {
    await this.sseConnection.open(attempt);
  }

  private beginRetry(): void {
    if (this.disposed || this.controller.signal.aborted) return;
    // 已有健康连接时重试毫无意义——引擎重启/网络抖动后，陈旧的重试定时器可能在
    // 重连成功后仍触发 beginRetry，若不加这道闸，会再起一条 SSE 流，同一事件被
    // 应用两次（渲染层出现逐 token 重复）。
    if (this.connected && this.sseConnection.hasActiveController()) return;
    const isDesktopOfflineRecovery = this.deps.isWindowsDesktop() && this.lastErrorCategory === "offline";
    if (isDesktopOfflineRecovery && this.desktopOfflineRetryInFlight) return;
    if (isDesktopOfflineRecovery) this.desktopOfflineRetryInFlight = true;
    this.retrySchedule.consumeForFire();
    this.transitionRetry("firing");
    const attempt = this.failedAttempts + 1;
    this.collectRecoveringSessions();
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.markAttempt(this.input.workspaceId, sessionId, messageId, attempt, this.lastErrorCategory);
      });
    }
    this.transitionConnection("connecting");
    void this.connect(attempt);
  }

  private scheduleRetry(retryAfterMs: number | null, immediate = false): void {
    if (this.disposed || this.controller.signal.aborted || this.retrySchedule.pending) return;
    this.collectRecoveringSessions();
    const delayMs = immediate
      ? 0
      : recoveryRetryDelayForCategoryMs(
        this.lastErrorCategory,
        this.failedAttempts,
        retryAfterMs,
        this.deps.isWindowsDesktop() && this.internetReachable !== null,
      );
    if (delayMs === null || this.failedAttempts >= SESSION_RECOVERY_MAX_ATTEMPTS) {
      this.transitionRetry("exhausted");
      this.markExhausted();
      return;
    }
    const scheduledAt = this.deps.now() + delayMs;
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.schedule(this.input.workspaceId, sessionId, messageId, {
          failedAttempts: this.failedAttempts,
          nextRetryAt: scheduledAt,
          errorCategory: this.lastErrorCategory,
        });
      });
    }
    this.retrySchedule.schedule(delayMs, () => this.beginRetry());
    this.transitionRetry("scheduled");
  }

  private handleConnectionFailure(
    error: unknown,
    attempt: number,
    reason?: SessionRecoveryErrorCategory,
  ): void {
    this.connected = false;
    this.transitionConnection("disconnected");
    if (attempt > 0) this.failedAttempts = Math.max(this.failedAttempts, attempt);
    else if (!this.entry?.needsReconnectReconcile) this.failedAttempts = 0;
    const classification = classifySessionRecoveryError(error, {
      online: this.deps.isBrowserOnline(),
      reason,
    });
    this.lastErrorCategory = classification.category;
    if (!classification.retryable) {
      this.transitionRetry("fatal");
      this.markFatal(classification.category);
      return;
    }
    this.scheduleRetry(classification.retryAfterMs);
  }

  // =========================================================================
  // 触发源
  // =========================================================================
  private dispatch(event: SyncTriggerEvent): void {
    if (this.disposed || this.controller.signal.aborted) {
      reportSyncTransition("trigger", "idle", "dropped");
      return;
    }
    reportSyncTransition("trigger", "idle", event.type);
    switch (event.type) {
      case "foreground":
        this.resumeConnection();
        return;
      case "browser-online":
        this.handleOnline();
        return;
      case "browser-offline":
        this.handleOffline();
        return;
      case "probe-tick":
        void this.runInternetProbe();
        return;
    }
  }

  private handleOnline(): void {
    if (!this.deps.isWindowsDesktop()) {
      this.retryServerRecoveriesAfterOutage();
      this.resumeConnection();
      return;
    }
    if (this.internetReachable === false) {
      void (async () => {
        const reachable = await this.deps.probeDesktopInternetReachability();
        // A null result means an older desktop main process; in that case the
        // browser's online event remains the compatibility signal.
        if (reachable === false || this.disposed || this.controller.signal.aborted) return;
        this.internetReachable = reachable;
        this.transitionOffline("reachable");
        this.failedInternetProbes = 0;
        this.applyInternetRestored();
      })();
    } else {
      this.retryServerRecoveriesAfterOutage();
    }
    this.resumeConnection();
  }

  private handleOffline(): void {
    if (this.disposed || this.controller.signal.aborted) return;
    if (!this.deps.isWindowsDesktop()) {
      this.lastErrorCategory = "offline";
      this.pendingDisconnectReason = "offline";
      this.collectRecoveringSessions();
      if (this.sseConnection.hasActiveController()) {
        this.transitionConnection("draining");
        this.sseConnection.abort();
        return;
      }
      if (!this.retrySchedule.pending) this.scheduleRetry(null);
      return;
    }
    this.internetReachable = false;
    this.failedInternetProbes = desktopInternetProbeFailureThreshold;
    this.lastErrorCategory = "offline";
    this.offlineState.offlineConfirmed = true;
    this.transitionOffline("confirmed");
    // The local SSE stream (127.0.0.1) does not depend on the internet, so a
    // confirmed outage only flips the recovery presentation; the stream and
    // any in-flight run stay connected.
    this.markDesktopOfflineWaiting();
  }

  private async runInternetProbe(): Promise<void> {
    if (this.disposed || this.controller.signal.aborted || this.internetProbeInFlight) return;
    // Once an outage is confirmed the probe keeps running even with no active
    // run: the browser's online event is unreliable on Windows, so the probe
    // is the signal that brings the recovery UI back.
    if (!this.anyTrackedSessionRunning() && this.internetReachable !== false && !this.offlineState.offlineConfirmed) {
      this.failedInternetProbes = 0;
      return;
    }
    this.internetProbeInFlight = true;
    this.transitionProbe("in-flight");
    try {
      const reachable = await this.deps.probeDesktopInternetReachability();
      if (this.disposed || this.controller.signal.aborted) return;
      if (reachable === null) return;
      if (reachable) {
        const wasOffline = this.internetReachable === false || this.offlineState.offlineConfirmed;
        this.internetReachable = true;
        this.transitionOffline("reachable");
        this.failedInternetProbes = 0;
        if (!wasOffline) return;
        this.applyInternetRestored();
        return;
      }
      this.failedInternetProbes += 1;
      if (!isConfirmedDesktopInternetDisconnect(this.failedInternetProbes)) {
        // 未达确认阈值的连败 = suspect；已确认断网时维持 confirmed 不迁移（刻意）。
        if (this.offlinePhase !== "confirmed") this.transitionOffline("suspect");
        return;
      }
      if (this.internetReachable === false) {
        // Already offline: refresh the countdown so the card does not stall
        // at "0s" while the outage continues.
        this.markDesktopOfflineWaiting();
        return;
      }
      this.internetReachable = false;
      this.transitionOffline("confirmed");
      this.handleOffline();
    } finally {
      this.internetProbeInFlight = false;
      if (!this.disposed) this.transitionProbe("running");
    }
  }

  private resumeConnection(): void {
    if (this.disposed || this.controller.signal.aborted) return;
    for (const sessionId of this.trackedSessionIds()) this.onSessionTracked(sessionId);
    if (this.connected) {
      this.abortIfStreamStale(this.deps.now());
      return;
    }
    if (this.retrySchedule.takeIfDue()) this.beginRetry();
  }

  private applyInternetRestored(): void {
    this.failedAttempts = 0;
    this.offlineState.offlineConfirmed = false;
    if (!this.connected && !this.sseConnection.hasActiveController()) this.beginRetry();
    this.retryServerRecoveriesAfterOutage();
    this.announceDesktopInternetReconnected();
  }

  private abortIfStreamStale(nowMs: number): boolean {
    if (!isSessionStreamStale({
      lastEventAt: this.lastEventAt,
      now: nowMs,
      hasLiveRun: this.anyTrackedSessionLive(),
    })) return false;
    this.pendingDisconnectReason = "idle-timeout";
    // draining 埋点随 4.4 的转移合一收进此处：两个调用点（resumeConnection /
    // 看门狗尾部）的观测语义不变——stale 判定通过 → connection → draining。
    this.transitionConnection("draining");
    this.sseConnection.abort();
    return true;
  }

  // =========================================================================
  // 恢复控制
  // =========================================================================
  private async retryNow(sessionId: string): Promise<void> {
    const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
    if (!recovery || isSessionRecoverySuppressedPhase(recovery.phase)) return;
    const serverResult = await requestServerRecoveryControl(this.input, recovery, "retry-now");
    if (this.disposed) return;
    if (serverResult === "accepted" || serverResult === "failed") return;
    this.reportRecoveringWrite(sessionId, "present");
    this.recoveringSessionsSet(sessionId, recovery.messageId);
    if (this.connected) {
      await this.reconcileRecovery(sessionId, recovery.messageId);
      return;
    }
    this.retrySchedule.cancelKeepingDeadline();
    if (recovery.phase === "exhausted" || recovery.phase === "fatal") this.failedAttempts = 0;
    this.beginRetry();
  }

  private async forceRetry(
    recovery: Pick<SessionRecoveryRecord, "sessionId" | "messageId" | "source">,
  ): Promise<boolean> {
    const current = getSessionRecovery(this.input.workspaceId, recovery.sessionId);
    if (current && current.messageId !== recovery.messageId) return false;
    if (!current || current.phase === "stopped") {
      this.withRecoveryPhaseReport(recovery.sessionId, () => {
        this.recoveryStore.clear(this.input.workspaceId, recovery.sessionId, current?.messageId);
      });
      this.withRecoveryPhaseReport(recovery.sessionId, () => {
        this.recoveryStore.registerRun(this.input.workspaceId, recovery.sessionId, recovery.messageId);
      });
    }
    this.withRecoveryPhaseReport(recovery.sessionId, () => {
      this.recoveryStore.markServerControlled(this.input.workspaceId, recovery.sessionId, recovery.messageId);
    });
    const serverResult = await requestServerRecoveryControl(this.input, recovery, "force-retry", fetch, true);
    if (this.disposed) return false;
    if (serverResult === "accepted") return true;
    await this.markInterruptedAfterOutputDrain(recovery.sessionId, recovery.messageId);
    return false;
  }

  private async stopRecovery(sessionId: string): Promise<boolean> {
    const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
    if (!recovery) return false;
    const serverResult = await requestServerRecoveryControl(this.input, recovery, "stop", fetch, true);
    if (this.disposed) return false;
    if (serverResult === "failed") return false;
    this.reportRecoveringWrite(sessionId, "absent");
    this.recoveringSessionsDelete(sessionId);
    this.withRecoveryPhaseReport(sessionId, () => {
      this.recoveryStore.stop(this.input.workspaceId, sessionId, recovery.messageId);
    });
    return true;
  }

  private onSessionTracked(sessionId: string): void {
    const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
    if (!recovery || isSessionRecoverySuppressedPhase(recovery.phase)) return;
    if (this.connected) {
      if (this.offlineState.offlineConfirmed) return;
      if (
        recovery.source === "server-run"
        && recovery.updatedAt >= this.syncStartedAt
        && (
          recovery.phase === "waiting"
          || recovery.phase === "reconnecting"
          || recovery.phase === "exhausted"
        )
      ) {
        return;
      }
      if (!shouldReconcileTrackedRecovery({
        phase: recovery.phase,
        updatedAt: recovery.updatedAt,
        syncStartedAt: this.syncStartedAt,
        connected: this.connected,
      })) return;
      void this.reconcileRecovery(sessionId, recovery.messageId);
      return;
    }
    this.reportRecoveringWrite(sessionId, "present");
    this.recoveringSessionsSet(sessionId, recovery.messageId);
    if (this.retrySchedule.pending && this.retrySchedule.nextRetryAt !== null && recovery.phase === "active") {
      // getter 窄化不进闭包，先取一次值（与原实现读取次数一致）。
      const inheritedNextRetryAt = this.retrySchedule.nextRetryAt;
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.schedule(this.input.workspaceId, sessionId, recovery.messageId, {
          failedAttempts: this.failedAttempts,
          nextRetryAt: inheritedNextRetryAt,
          errorCategory: this.lastErrorCategory,
        });
      });
      return;
    }
    if (!this.retrySchedule.pending && recovery.phase === "active") {
      if (!this.entry?.needsReconnectReconcile) this.failedAttempts = 0;
      this.scheduleRetry(null, true);
    }
  }

  private async settleOnIdle(sessionId: string, messageId: string): Promise<boolean> {
    // 引擎刚推了 idle。离线呈现拥有记录时不结算（与 reconcileRecovery 开头同一口径）。
    if (this.offlinePresentationOwnsRecovery()) return false;
    // suppressed 墓碑相位：记录是终局事实，不结算、不清除（P1-1）。
    if (shouldSkipRecoveryReconcile(getSessionRecovery(this.input.workspaceId, sessionId), messageId)) return false;
    // 权限/提问等待期的 idle 是合法暂停：维持 applyIdle 原有语义，清掉记录，
    // 后续由 HITL 流程自己驱动（不经过 interrupted 呈现）。
    if (hasUnansweredHitl(this.input.workspaceId, sessionId)) {
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.clear(this.input.workspaceId, sessionId, messageId);
      });
      return false;
    }
    // 其余一律走与重连对账相同的权威结算：completed → markReconnected；
    // 未完成 → paused/interrupted。布尔口径保持原义（continuing/terminal 即 true）。
    const verdict = await this.reconcileRecovery(sessionId, messageId);
    return verdict !== "withheld";
  }

  /**
   * 引擎已 idle，但本地 run 拿不到输出终局时的唯一翻案入口。
   *
   * 触发它的前提本身就说明「那条完成帧不会再来了」——丢在断流窗口里（SSE 无
   * replay）、parentID 不匹配、或被 `isCompletedAssistantMessage` 判否。此时唯一
   * 还持有事实的是权威 transcript，所以拉一次快照按同一公式派生结局。
   *
   * 每个 generation 只在拿到终局裁决时封盘一次（completed 回灌 / 僵尸 turn 判
   * interrupted），不是自重试循环：引擎不可达时对账返回 null、HITL 等待期属合法
   * 暂停，两者都不算裁决完成，不标记已裁决；引擎不可达另由看门狗的 exhausted
   * 路径兜底。
   */
  settleStaleRun(sessionId: string, generation: string): void {
    // 已确认断网且引擎连接也断了时离线呈现优先（与 reconcileRecovery / reconcileAfterReconnect 同口径）。
    if (this.offlinePresentationOwnsRecovery()) return;
    const key = `${sessionId}:${generation}`;
    if (this.staleSettlementInFlight.has(key) || this.staleSettlementDone.has(key)) return;
    this.staleSettlementInFlight.add(key);
    reportSyncTransition("stale-settlement", "open", "in-flight");
    void (async () => {
      try {
        const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
        // 有本轮 recovery 记录：走完整结算，HITL 守卫与服务端重放协商都在里面。
        if (recovery?.messageId === generation) {
          // suppressed 墓碑相位：不裁决、不 retry-now、不封盘（P1-1）。
          if (shouldSkipRecoveryReconcile(recovery, generation)) return;
          const verdict = await this.reconcileRecovery(sessionId, generation);
          // 只在拿到终局裁决时封盘；continuing（run 仍在进行）与 withheld（未裁决：
          // 引擎不可达 / HITL 合法暂停 / 等待延迟复核）允许后续再次进入翻案。
          if (shouldSealStaleSettlement(verdict)) this.staleSettlementDone.add(key);
          return;
        }
        // 无记录（自动化等非 UI 发送路径）：只派生结局回灌 run 状态机，不碰 recovery。
        // 裁决表收敛在 turn-completion.adjudicateStaleRunOutcome（唯一判据）：
        // completed 回灌；HITL 等待期不裁决不封盘；其余为僵尸 turn 判 interrupted。
        const result = await this.reconciler.reconcileSession(sessionId, generation);
        if (!result || result.status.type !== "idle") return;
        const verdict = adjudicateStaleRunOutcome(
          classifyRunOutcomeFromTranscript(result.messages, generation),
          hasUnansweredHitl(this.input.workspaceId, sessionId),
        );
        if (verdict === "withhold") return;
        // 拿到终局裁决才算裁决完成，可以封盘；此前这里对 unfinished 只封盘不动作，
        // run 永远停在 pending（「正在回复…」常驻）。
        this.staleSettlementDone.add(key);
        if (verdict === "completed") {
          this.adoptCompletedRun(sessionId, generation);
          return;
        }
        useSessionActivityStore.getState().markRunInterrupted(this.input.workspaceId, sessionId, generation);
        if (this.entry) void sessionRunFinalizer.finalize(this.entry, this.input.workspaceId, sessionId);
      } finally {
        this.staleSettlementInFlight.delete(key);
        // 拿到终局裁决才封盘（sealed）；withheld/异常未封盘回 open，允许再次进入（刻意）。
        reportSyncTransition("stale-settlement", "in-flight", this.staleSettlementDone.has(key) ? "sealed" : "open");
        // sync entry 生命周期内 generation 数量有限，仍加一道软上限防止长会话堆积。
        if (this.staleSettlementDone.size > 512) {
          this.staleSettlementDone.clear();
          reportSyncTransition("stale-settlement", "sealed", "open");
        }
      }
    })();
  }

  // =========================================================================
  // 离线
  // =========================================================================
  private markDesktopOfflineWaiting(): void {
    this.collectRecoveringSessions();
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      // 只刷新「已在真实重试中」的记录；健康运行 / 已重连 / 已耗尽一律不翻
      //（shouldRefreshOfflineRecoveryCountdown 注释）——否则内网环境公网探活误报
      // 会给每个正常任务挂「连接已断开」卡，且倒计时永远停在「10 秒后第 1/5 次」。
      if (!shouldRefreshOfflineRecoveryCountdown(getSessionRecovery(this.input.workspaceId, sessionId)?.phase)) continue;
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.schedule(this.input.workspaceId, sessionId, messageId, {
          failedAttempts: 0,
          nextRetryAt: this.deps.now() + desktopOfflineRecoveryRetryMs,
          errorCategory: "offline",
        });
      });
    }
  }

  private retryServerRecoveriesAfterOutage(): void {
    for (const sessionId of this.trackedSessionIds()) {
      const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
      if (
        recovery?.source === "server-run"
        && (recovery.phase === "waiting" || recovery.phase === "exhausted")
      ) {
        void this.retryNow(sessionId);
      }
    }
  }

  private announceDesktopInternetReconnected(): void {
    if (!shouldAnnounceDesktopInternetReconnected(this.lastErrorCategory)) return;
    this.collectRecoveringSessions();
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      this.offlineState.recoveryProgressHoldUntil.set(
        desktopRecoveryProgressKey(this.input.workspaceId, sessionId, messageId),
        this.deps.now() + desktopInternetReconnectedPresentationMs,
      );
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.markReconnected(this.input.workspaceId, sessionId, messageId);
      });
    }
  }

  private markFatal(category: SessionRecoveryErrorCategory): void {
    this.collectRecoveringSessions();
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.markFatal(this.input.workspaceId, sessionId, messageId, category);
      });
    }
  }

  private markExhausted(): void {
    this.collectRecoveringSessions();
    for (const [sessionId, messageId] of this.reconciler.entries()) {
      this.withRecoveryPhaseReport(sessionId, () => {
        this.recoveryStore.markExhausted(this.input.workspaceId, sessionId, messageId, this.lastErrorCategory);
      });
    }
  }

  // =========================================================================
  // 辅助判定
  // =========================================================================
  /**
   * 离线呈现是否拥有恢复记录的裁决权。公网状态只在引擎连接也断了时才压住对账/
   * 结算（纯判定收敛到 retry-policy.shouldOfflinePresentationOwnRecovery）。
   */
  private offlinePresentationOwnsRecovery(): boolean {
    return shouldOfflinePresentationOwnRecovery({
      offlineConfirmed: this.offlineState.offlineConfirmed,
      hasActiveConnection: this.sseConnection.hasActiveController(),
    });
  }

  private adoptCompletedRun(sessionId: string, generation: string): void {
    const activity = useSessionActivityStore.getState();
    const run = activity.getRun(this.input.workspaceId, sessionId);
    if (run.generation !== generation) return;
    activity.markAssistantCompleted(this.input.workspaceId, sessionId, generation);
    if (this.entry) void sessionRunFinalizer.finalize(this.entry, this.input.workspaceId, sessionId);
  }

  /**
   * 判定「本轮已中断」前先排空输出门控。
   *
   * 中断判定的依据是引擎侧事实（status idle + 最后一条 assistant 未完成），而门控
   * 揭示是渲染侧时间线：暂扣的尾巴还没上屏时就挂出「执行已中断」，用户看到的就是
   * 「正文还在往外冒字，下面已经说这轮断了」。正常收尾路径（session-run-finalizer）
   * 本就先排空再结算，重连/前台化这两条对账路径此前绕过了那道屏障。
   *
   * 排空即 finalize：门控此后丢弃该 part 的迟到增量。这与「引擎已 idle」的前提一致，
   * 也与 finalizer 在正常收尾时的处置完全相同。
   */
  private async markInterruptedAfterOutputDrain(sessionId: string, messageId: string): Promise<void> {
    if (this.disposed) return;
    const maf = this.entry?.mafController;
    if (maf?.active()) {
      try {
        await maf.finalizeSession(sessionId);
      } catch {
        // 排空失败不该挡住结算——横幅晚出比不出更糟。
      }
      if (this.disposed) return;
      // 排空期间可能已经换了一轮或被别的路径结算掉。
      const latest = getSessionRecovery(this.input.workspaceId, sessionId);
      if (!latest || latest.messageId !== messageId) return;
    }
    this.withRecoveryPhaseReport(sessionId, () => {
      this.recoveryStore.markPaused(this.input.workspaceId, sessionId, messageId, "interrupted");
    });
  }

  /**
   * 把恢复流程的终局判定接进 run 生命周期。
   *
   * 恢复记录有近十个写入点（重连对账、idle 结算、看门狗、服务端 run 事件…），逐个
   * 去调 run 状态机必然漏一个；这里改为**观察结果状态**：只要记录落到「已中断且不会
   * 自动续跑」，就给对应 generation 一个 interrupted 输出终态并触发结算。没有这一步，
   * 中断的 run 会永远停在 outputOutcome=pending，`canFinalizeRun` 永假 —— 屏幕上
   * 「正在思考…」与「执行已中断」横幅同屏矛盾，会话也不会被释放。
   */
  private settleHaltedRuns(): void {
    const activity = useSessionActivityStore.getState();
    for (const sessionId of this.trackedSessionIds()) {
      const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
      if (!recovery || !isSessionRecoveryHaltedRun(recovery)) continue;
      const run = activity.getRun(this.input.workspaceId, sessionId);
      if (run.generation !== recovery.messageId || run.outputOutcome !== "pending") continue;
      activity.markRunInterrupted(this.input.workspaceId, sessionId, recovery.messageId);
      if (this.entry) void sessionRunFinalizer.finalize(this.entry, this.input.workspaceId, sessionId);
    }
  }

  // =========================================================================
  // 看门狗
  // =========================================================================
  private runWatchdogCheck(sessionId: string, now: number): void {
    if (this.watchdogInFlight.has(sessionId)) return;
    if (!isLiveStatus(this.sessionStatus(sessionId))) return;
    // 无 recovery 记录的 run 不是 UI 发送路径发起的（如自动化任务）——其完成
    // 判定自治（session-completion 轮询），看门狗不干预，更不能误置 idle
    // （会让 isWorkspaceBusy 变 false 放行进 defer 的引擎重载，打断后台 run）。
    const recovery = getSessionRecovery(this.input.workspaceId, sessionId);
    if (!recovery) return;
    if (recovery.phase !== "active" && recovery.phase !== "waiting" && recovery.phase !== "reconnecting" && recovery.phase !== "reconnected") return;
    const signOfLife = Math.max(
      this.sessionActivityAt.get(sessionId) ?? 0,
      recovery.updatedAt,
      this.watchdogConfirmedAliveAt.get(sessionId) ?? 0,
    );
    const verdict = classifyRunWatchdog({ lastSignOfLifeAt: signOfLife, now });
    if (verdict.kind === "healthy") {
      this.reportWatchdog(sessionId, "healthy");
      return;
    }
    const lastReconcile = this.watchdogReconcileAt.get(sessionId) ?? 0;
    if (now - lastReconcile < RUN_WATCHDOG_RECONCILE_AFTER_MS) return;
    this.watchdogReconcileAt.set(sessionId, now);
    this.watchdogInFlight.add(sessionId);
    // 30s 档与 90s 档在此都只进入「对账中」：30s 只节流不标记，90s 且引擎也不应答
    // 才在下方转 stalled（刻意两级制）。
    this.reportWatchdog(sessionId, "reconcile");
    void this.reconciler.reconcileSession(sessionId)
      .then((result) => {
        if (this.disposed) return;
        if (result === null) {
          // 引擎也不应答：只有过了 stalled 阈值才标记，30s 仅记一次失败对账。
          if (verdict.kind === "stalled") {
            this.reportWatchdog(sessionId, "stalled");
            this.withRecoveryPhaseReport(sessionId, () => {
              useSessionRecoveryStore.getState().markExhausted(this.input.workspaceId, sessionId, recovery.messageId, "run-stalled");
            });
          }
          return;
        }
        // 「引擎应答」不等于「引擎在跑」。此前只要对账拿得到结果就刷新生命迹象，
        // 于是引擎明明已经 idle、UI 却卡在 responding 的 run 会被一次次判成健康，
        // 永远等不到救援。引擎自报 idle 时改为交给权威结算翻案。
        if (result.status.type === "idle") {
          const run = useSessionActivityStore.getState().getRun(this.input.workspaceId, sessionId);
          if (run.generation) this.settleStaleRun(sessionId, run.generation);
          return;
        }
        this.watchdogConfirmedAliveAt.set(sessionId, this.deps.now());
        this.reportWatchdog(sessionId, "healthy");
      })
      .finally(() => {
        this.watchdogInFlight.delete(sessionId);
      });
  }

  /**
   * 模型流看门狗（SRS 4.2.5 T1/T2）：T1 180 秒无首个输出、T2 5 分钟无新输出。
   * 只对 UI 发送路径（有 recovery 记录）生效；等待权限/提问、压缩、断流重连、
   * 引擎重试与工具执行期间暂停。
   *
   * 注意不能用「引擎 status 是否 busy」判存活：等待权限应答时引擎会先报 idle
   * （工具停在服务端 Deferred 上），按 busy 判会把正在等待的询问直接清掉计时。
   */
  private modelStreamWatchdogCheck(sessionId: string, now: number): void {
    const workspaceId = this.input.workspaceId;
    const watch = readModelStreamWatch(workspaceId, sessionId);
    if (!watch) return;
    const activity = useSessionActivityStore.getState();
    if (activity.getRun(workspaceId, sessionId).generation !== watch.generation) {
      clearModelStreamWatch(workspaceId, sessionId);
      return;
    }
    const status = activity.getStatus(workspaceId, sessionId);
    if (status === "waiting" || status === "compacting") {
      pauseModelStreamWatch(workspaceId, sessionId, now);
      return;
    }
    const recovery = getSessionRecovery(workspaceId, sessionId);
    if (!recovery) {
      clearModelStreamWatch(workspaceId, sessionId);
      return;
    }
    // 断流重连是客户端连接问题，不是模型沉默；恢复期间不给用户报模型超时。
    if (recovery.phase === "reconnecting") {
      pauseModelStreamWatch(workspaceId, sessionId, now);
      return;
    }
    // 引擎正在重试时由重试上限（5 次）收口，不再叠加 T1/T2，避免同一轮两张终态卡。
    if (this.sessionStatus(sessionId)?.type === "retry") {
      pauseModelStreamWatch(workspaceId, sessionId, now);
      return;
    }
    const kind = classifyModelStreamTimeout({
      requestStartedAt: watch.requestStartedAt,
      firstOutputAt: watch.firstOutputAt,
      lastActivityAt: watch.lastActivityAt,
      activeToolCount: watch.activeToolCount,
      now,
    });
    if (!kind || !this.entry) return;
    emitModelStreamTimeout(this.entry, workspaceId, sessionId, watch.generation, kind);
  }
}
