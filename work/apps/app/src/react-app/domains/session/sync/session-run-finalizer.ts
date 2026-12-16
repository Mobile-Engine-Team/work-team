import type { QueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import type { Todo } from "@opencode-ai/sdk/v2/client";

import { captureAnalyticsEvent, takeTaskRunStart } from "@/app/lib/analytics";
import { getReactQueryClient } from "../../../infra/query-client";
import { clearMafFilterFailure } from "../maf/maf-refusal-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import type { SessionRunOutputOutcome } from "../status/session-run-machine";
import {
  getSessionRecovery,
  useSessionRecoveryStore,
  type SessionRecoveryRecord,
} from "../status/session-recovery-store";
import { settleCompletedTurn } from "../usage/turn-points";
import { hasUnansweredHitl, isTrackedSession, releaseRetainedSessionSoon } from "./sync-registry";
import { beginStreamFinalization, closeSessionStream } from "./stream-lifecycle";
import { idleStatus, statusKey, todoKey, transcriptKey, type SyncEntry } from "./sync-types";
import { sweepOrphanToolInputPlaceholders } from "./tool-input-placeholders";

type SessionActivityState = ReturnType<typeof useSessionActivityStore.getState>;

export type SessionRunFinalizerDeps = {
  activity: () => SessionActivityState;
  getRecovery: (workspaceId: string, sessionId: string) => SessionRecoveryRecord | null;
  clearRecovery: (workspaceId: string, sessionId: string, messageId: string) => void;
  markRecoveryPolicyBlocked: (workspaceId: string, sessionId: string, messageId: string) => void;
  markRecoveryStopped: (workspaceId: string, sessionId: string, messageId: string) => void;
  finalizeOutput: (entry: SyncEntry, sessionId: string) => Promise<void>;
  /** 引擎已 idle 但结局缺失时，委派 sync engine 用权威 transcript 翻案。 */
  settleStaleRun: (entry: SyncEntry, sessionId: string, generation: string) => void;
  settleRecovery: (
    entry: SyncEntry,
    workspaceId: string,
    sessionId: string,
    recovery: SessionRecoveryRecord,
  ) => Promise<void>;
  queryClient: () => QueryClient;
  isTracked: (entry: SyncEntry, sessionId: string) => boolean;
  releaseRetained: (entry: SyncEntry, sessionId: string) => void;
  takeRunStart: (sessionId: string) => number | null;
  recordCompleted: (durationMs: number) => void;
  /**
   * 轮次结束结算（接口 4 → 接口 3）：上报 success/fail，成功轮随后取积分。
   * 测试可省略；缺省不结算。
   */
  settleCompletedTurn?: (params: {
    workspaceId: string;
    sessionId: string;
    generation: string;
    outputOutcome: SessionRunOutputOutcome;
  }) => void;
  now: () => number;
};

const defaultDeps: SessionRunFinalizerDeps = {
  activity: () => useSessionActivityStore.getState(),
  getRecovery: getSessionRecovery,
  clearRecovery: (workspaceId, sessionId, messageId) => {
    useSessionRecoveryStore.getState().clear(workspaceId, sessionId, messageId);
  },
  markRecoveryPolicyBlocked: (workspaceId, sessionId, messageId) => {
    useSessionRecoveryStore.getState().markPolicyBlocked(workspaceId, sessionId, messageId);
  },
  markRecoveryStopped: (workspaceId, sessionId, messageId) => {
    useSessionRecoveryStore.getState().stop(workspaceId, sessionId, messageId);
  },
  finalizeOutput: async (entry, sessionId) => {
    if (entry.mafController?.active()) await entry.mafController.finalizeSession(sessionId);
  },
  settleStaleRun: (entry, sessionId, generation) => {
    entry.recoveryController?.settleStaleRun(sessionId, generation);
  },
  settleRecovery: async (entry, workspaceId, sessionId, recovery) => {
    if (entry.recoveryController) {
      await entry.recoveryController.settleOnIdle(sessionId, recovery.messageId);
      return;
    }
    useSessionRecoveryStore.getState().clear(workspaceId, sessionId, recovery.messageId);
  },
  queryClient: getReactQueryClient,
  isTracked: isTrackedSession,
  releaseRetained: (entry, sessionId) => releaseRetainedSessionSoon(entry.input, entry, sessionId),
  takeRunStart: takeTaskRunStart,
  recordCompleted: (durationMs) => captureAnalyticsEvent("task_run_completed", { duration_ms: durationMs }),
  settleCompletedTurn: (params) => settleCompletedTurn(params),
  now: Date.now,
};

function recoveryIsTerminal(recovery: SessionRecoveryRecord | null): boolean {
  return recovery === null
    || recovery.phase === "reconnected"
    || recovery.phase === "policy-blocked"
    || recovery.phase === "paused"
    || recovery.phase === "exhausted"
    || recovery.phase === "fatal"
    || recovery.phase === "stopped";
}

/** Coordinates the completion barrier for one logical prompt generation. */
export class SessionRunFinalizer {
  private readonly finalizations = new WeakMap<SyncEntry, Map<string, Promise<void>>>();

  constructor(private readonly deps: SessionRunFinalizerDeps = defaultDeps) {}

  finalize(entry: SyncEntry, workspaceId: string, sessionId: string): Promise<void> | null {
    if (entry.disposed || hasUnansweredHitl(workspaceId, sessionId)) return null;
    const activity = this.deps.activity();
    const run = activity.getRun(workspaceId, sessionId);
    if (run.generation !== null && !activity.canFinalizeRun(workspaceId, sessionId)) {
      // 引擎已 idle 却拿不到输出终局 = 那条完成帧不会再来了（丢在断流窗口 /
      // parentID 不匹配 / 被判否）。此前这里直接 return null，于是 run 永远停在
      // pending：canFinalizeRun 永假 → finalizer 永不执行 → settleOnIdle 永远
      // 够不着，而它正是唯一能从 transcript 算出这个事实的人（循环门禁）。
      // finalize 是结算的唯一入口，翻案触发挂在这里，三个调用点自动覆盖。
      if (run.engineIdle) this.deps.settleStaleRun(entry, sessionId, run.generation);
      return null;
    }
    const key = `${workspaceId}:${sessionId}:${run.generation ?? "external"}`;
    let finalizations = this.finalizations.get(entry);
    if (!finalizations) {
      finalizations = new Map();
      this.finalizations.set(entry, finalizations);
    }
    const existing = finalizations.get(key);
    if (existing) return existing;
    if (run.generation) activity.markRunFinalizing(workspaceId, sessionId, run.generation);

    const task = this.complete(entry, workspaceId, sessionId, run.generation).finally(() => {
      finalizations.delete(key);
    });
    finalizations.set(key, task);
    return task;
  }

  private async complete(
    entry: SyncEntry,
    workspaceId: string,
    sessionId: string,
    generation: string | null,
  ): Promise<void> {
    const scope = beginStreamFinalization(entry, sessionId);
    await this.deps.finalizeOutput(entry, sessionId);
    if (entry.disposed || !scope.active) return;

    // Output finalization is asynchronous. A newer prompt may have started
    // while MAF was draining; an old finalizer must not touch its recovery.
    let currentActivity = this.deps.activity();
    let currentRun = currentActivity.getRun(workspaceId, sessionId);
    // 换代检查对 null generation（external run）同样生效：drain/settle 期间新 run
    // 已 beginRun 时 currentRun.generation 非 null，与 null 不等即返回——防劫持（P1-3）。
    // 其余守卫（canFinalizeRun / recovery 归属）刻意保留 `generation &&` 前缀：
    // canFinalizeSessionRun 对 null generation 恒 false，去前缀会误挡 external run 结算；
    // recovery.messageId 与 null 比较恒不等，去前缀会恒 return（见 fix-record）。
    if (currentRun.generation !== generation) return;
    if (generation && !currentActivity.canFinalizeRun(workspaceId, sessionId)) return;

    const recovery = this.deps.getRecovery(workspaceId, sessionId);
    if (recovery) {
      if (generation && recovery.messageId !== generation) return;
      if (currentRun.outputOutcome === "policy-blocked") {
        // A deliberate policy stop is terminal, not a failed replay. Keep a
        // hidden tombstone until the next generation so late recovery events
        // cannot resurrect the warning bar after this run reached idle.
        this.deps.markRecoveryPolicyBlocked(workspaceId, sessionId, recovery.messageId);
      } else if (currentRun.outputOutcome === "user-stopped" || recovery.phase === "stopped") {
        // Keep a hidden stopped tombstone for this generation so delayed
        // recovery progress cannot resurrect a run the user explicitly ended.
        this.deps.markRecoveryStopped(workspaceId, sessionId, recovery.messageId);
      } else if (recovery.phase === "active") {
        // `active` is the healthy run tracker registered for every real prompt,
        // not evidence of a disconnect. The run machine already observed both
        // terminal facts, so a network reconciliation here can only race with
        // the just-emitted idle and resurrect a completed session as busy.
        this.deps.clearRecovery(workspaceId, sessionId, recovery.messageId);
      } else {
        await this.deps.settleRecovery(entry, workspaceId, sessionId, recovery);
        if (entry.disposed || !scope.active) return;
        const settled = this.deps.getRecovery(workspaceId, sessionId);
        if (!recoveryIsTerminal(settled)) return;
        if (settled?.phase === "reconnected" || settled?.phase === "stopped") {
          this.deps.clearRecovery(workspaceId, sessionId, settled.messageId);
        }
      }
    }

    if (entry.disposed || !scope.active) return;
    currentActivity = this.deps.activity();
    currentRun = currentActivity.getRun(workspaceId, sessionId);
    // 与上方同一换代检查（null generation 也生效）；其余守卫保留 `generation &&` 前缀。
    if (currentRun.generation !== generation) return;
    if (generation && !currentActivity.canFinalizeRun(workspaceId, sessionId)) return;
    closeSessionStream(entry, sessionId, scope);
    // 本轮彻底结束（通过全部换代与 HITL 门禁）才结算：上报 success/fail，
    // 成功轮随后取积分。注册先于 completeRun，尾部统计行挂载时能等到这份结果。
    // external run（无 generation）没有轮次 id 可报，跳过。
    if (generation) {
      this.deps.settleCompletedTurn?.({
        workspaceId,
        sessionId,
        generation,
        outputOutcome: currentRun.outputOutcome,
      });
    }
    // 新一轮确认成功后才清侧栏的历史拦截标记；保留拒答气泡与当前连接暂停态。
    if (generation && currentRun.outputOutcome === "completed"
      && currentActivity.statusesByWorkspaceId[workspaceId]?.[sessionId] !== "error") {
      clearMafFilterFailure(workspaceId, sessionId);
    }
    currentActivity.completeRun(workspaceId, sessionId, generation ?? undefined);

    const queryClient = this.deps.queryClient();
    const tracked = this.deps.isTracked(entry, sessionId);
    if (tracked) {
      queryClient.setQueryData(statusKey(workspaceId, sessionId), idleStatus);
      queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
        sweepOrphanToolInputPlaceholders(current),
      );
      // 任务结束后，将仍为 in_progress 的待办标记为 cancelled，
      // 避免待办面板继续显示「进行中」（服务端在 idle 后不会再推 todo.updated）。
      queryClient.setQueryData<Todo[]>(todoKey(workspaceId, sessionId), (current = []) =>
        current.map((todo) =>
          todo.status === "in_progress" ? { ...todo, status: "cancelled" } : todo,
        ),
      );
    }
    const runStartedAt = this.deps.takeRunStart(sessionId);
    if (runStartedAt !== null) this.deps.recordCompleted(this.deps.now() - runStartedAt);
    for (const listener of entry.sessionStatusListeners) listener({ sessionId, status: idleStatus });
    if (tracked) this.deps.releaseRetained(entry, sessionId);
  }
}

export const sessionRunFinalizer = new SessionRunFinalizer();
