import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import { QueryClient } from "@tanstack/react-query";

import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import { hasMafFilterFailure, readMafRefusals, recordMafRefusal } from "../maf/maf-refusal-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import type { SessionRecoveryRecord } from "../status/session-recovery-store";
import { makeSyncEntry } from "./sync-registry";
import { SessionRunFinalizer, type SessionRunFinalizerDeps } from "./session-run-finalizer";
import { statusKey } from "./sync-types";

const workspaceId = "workspace-finalizer";
const sessionId = "session-finalizer";

function readyRun(generation: string) {
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.markAssistantCompleted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
}

let windowMock: MockHandle;

afterEach(() => windowMock.restore());

beforeEach(() => {
  windowMock = installLocalStorageMock();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

describe("SessionRunFinalizer", () => {
  test.each(["policy-blocked", "interrupted", "user-stopped", "error"])(
    "%s 结束时保留失败标记",
    async (outcome) => {
      recordMafRefusal(workspaceId, sessionId, "previous-refusal", "refusal");
      const activity = useSessionActivityStore.getState();
      const generation = "generation-failed";
      activity.beginRun(workspaceId, sessionId, generation);
      activity.markRunSubmitted(workspaceId, sessionId, generation);
      if (outcome === "policy-blocked") activity.markRunPolicyBlocked(workspaceId, sessionId);
      else if (outcome === "user-stopped") activity.markRunUserStopped(workspaceId, sessionId);
      else if (outcome === "interrupted") activity.markRunInterrupted(workspaceId, sessionId, generation);
      else {
        activity.markAssistantCompleted(workspaceId, sessionId, generation);
        activity.setError(workspaceId, sessionId, "本轮执行失败");
      }
      activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
      const finalizer = new SessionRunFinalizer({
        activity: () => useSessionActivityStore.getState(),
        getRecovery: () => null,
        clearRecovery: () => {},
        markRecoveryPolicyBlocked: () => {},
        markRecoveryStopped: () => {},
        settleStaleRun: () => {},
        finalizeOutput: async () => {},
        settleRecovery: async () => {},
        queryClient: () => new QueryClient(),
        isTracked: () => false,
        releaseRetained: () => {},
        takeRunStart: () => null,
        recordCompleted: () => {},
        now: () => 0,
      });
      await finalizer.finalize(makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }), workspaceId, sessionId);
      expect(hasMafFilterFailure(workspaceId, sessionId)).toBe(true);
    },
  );

  test("完成屏障只发布一次统一 idle", async () => {
    recordMafRefusal(workspaceId, sessionId, "previous-refusal", "refusal");
    readyRun("generation-1");
    const queryClient = new QueryClient();
    const published: string[] = [];
    const completedDurations: number[] = [];
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    entry.sessionStatusListeners.add(({ status }) => published.push(status.type));

    const deps: SessionRunFinalizerDeps = {
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {},
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => published.push("released"),
      takeRunStart: () => 100,
      recordCompleted: (durationMs) => completedDurations.push(durationMs),
      now: () => 160,
    };
    const finalizer = new SessionRunFinalizer(deps);
    const first = finalizer.finalize(entry, workspaceId, sessionId);
    const duplicate = finalizer.finalize(entry, workspaceId, sessionId);

    expect(first).not.toBeNull();
    expect(duplicate).toBe(first);
    await first;

    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).phase).toBe("idle");
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "idle" });
    expect(published).toEqual(["idle", "released"]);
    expect(completedDurations).toEqual([60]);
    expect(hasMafFilterFailure(workspaceId, sessionId)).toBe(false);
    expect(readMafRefusals(workspaceId, sessionId)).toEqual([
      { afterMessageId: "previous-refusal", kind: "refusal" },
    ]);
  });

  test("轮次结束时按 generation 上报结算，重复 finalize 不重复上报", async () => {
    readyRun("generation-1");
    const queryClient = new QueryClient();
    const settlements: { generation: string | null; outputOutcome: string }[] = [];
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {},
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      settleCompletedTurn: (params) =>
        settlements.push({ generation: params.generation, outputOutcome: params.outputOutcome }),
      now: () => 0,
    });

    await finalizer.finalize(entry, workspaceId, sessionId);
    await finalizer.finalize(entry, workspaceId, sessionId);

    expect(settlements).toEqual([{ generation: "generation-1", outputOutcome: "completed" }]);
  });

  test("异步收尾期间启动新 generation 时丢弃旧完成结果", async () => {
    recordMafRefusal(workspaceId, sessionId, "previous-refusal", "refusal");
    readyRun("generation-old");
    let releaseOutput: (() => void) | undefined;
    const outputBarrier = new Promise<void>((resolve) => {
      releaseOutput = resolve;
    });
    const queryClient = new QueryClient();
    const published: string[] = [];
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    entry.sessionStatusListeners.add(({ status }) => published.push(status.type));
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: () => outputBarrier,
      settleRecovery: async () => {},
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    const oldFinalization = finalizer.finalize(entry, workspaceId, sessionId);
    expect(oldFinalization).not.toBeNull();
    useSessionActivityStore.getState().beginRun(workspaceId, sessionId, "generation-new");
    releaseOutput?.();
    await oldFinalization;

    const current = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(current.generation).toBe("generation-new");
    expect(current.phase).toBe("preparing");
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toBeUndefined();
    expect(published).toEqual([]);
    expect(hasMafFilterFailure(workspaceId, sessionId)).toBe(true);
  });

  test("异步收尾期间同一轮恢复输出时放弃陈旧的中断结算", async () => {
    const generation = "generation-interrupted";
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.markRunSubmitted(workspaceId, sessionId, generation);
    activity.markMessageRole(workspaceId, sessionId, "assistant-message", "assistant");
    activity.markRunInterrupted(workspaceId, sessionId, generation);
    let releaseOutput: (() => void) | undefined;
    const outputBarrier = new Promise<void>((resolve) => {
      releaseOutput = resolve;
    });
    const queryClient = new QueryClient();
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: () => outputBarrier,
      settleRecovery: async () => {},
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    const finalization = finalizer.finalize(entry, workspaceId, sessionId);
    expect(finalization).not.toBeNull();
    activity.markAssistantOutput(workspaceId, sessionId, "assistant-message", {
      resumeInterruptedGeneration: generation,
    });
    releaseOutput?.();
    await finalization;

    expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
      generation,
      phase: "responding",
      engineIdle: false,
      outputOutcome: "pending",
    });
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toBeUndefined();
  });

  test("健康 active recovery 不触发网络对账，也不会复活已完成会话", async () => {
    const generation = "msg_0123456789abABCDEFGHIJKLMN";
    readyRun(generation);
    let recovery: SessionRecoveryRecord | null = {
      workspaceId,
      sessionId,
      messageId: generation,
      source: "client-stream",
      phase: "active",
      failedAttempts: 0,
      nextAttempt: 1,
      nextRetryAt: null,
      maxAttempts: 5,
      errorCategory: "network",
      pauseReason: null,
      updatedAt: 1,
    };
    let settleCalls = 0;
    const cleared: string[] = [];
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => recovery,
      clearRecovery: (_workspaceId, _sessionId, messageId) => {
        cleared.push(messageId);
        recovery = null;
      },
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {
        settleCalls += 1;
      },
      queryClient: () => new QueryClient(),
      isTracked: () => false,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    await finalizer.finalize(entry, workspaceId, sessionId);

    expect(settleCalls).toBe(0);
    expect(cleared).toEqual([generation]);
    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).phase).toBe("idle");
  });

  test("MAF 策略终止把 paused recovery 收敛为隐藏终态，不显示自动续跑提示", async () => {
    const generation = "msg_0123456789abABCDEFGHIJKLMN";
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.markRunSubmitted(workspaceId, sessionId, generation);
    activity.markRunPolicyBlocked(workspaceId, sessionId);
    activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
    let recovery: SessionRecoveryRecord | null = {
      workspaceId,
      sessionId,
      messageId: generation,
      source: "server-run",
      phase: "paused",
      failedAttempts: 0,
      nextAttempt: 1,
      nextRetryAt: null,
      maxAttempts: 5,
      errorCategory: "unknown",
      pauseReason: "interrupted",
      updatedAt: 1,
    };
    let settleCalls = 0;
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => recovery,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: (_workspaceId, _sessionId, messageId) => {
        if (recovery?.messageId === messageId) recovery = { ...recovery, phase: "policy-blocked", pauseReason: null };
      },
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {
        settleCalls += 1;
      },
      queryClient: () => new QueryClient(),
      isTracked: () => false,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    await finalizer.finalize(
      makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }),
      workspaceId,
      sessionId,
    );

    expect(settleCalls).toBe(0);
    expect(recovery?.phase).toBe("policy-blocked");
    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).phase).toBe("idle");
  });

  test("user termination keeps a stopped recovery tombstone", async () => {
    const generation = "msg_0123456789abABCDEFGHIJKLMN";
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.markRunSubmitted(workspaceId, sessionId, generation);
    activity.markRunStopping(workspaceId, sessionId, generation, "user-stopped");
    activity.markRunUserStopped(workspaceId, sessionId);
    activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
    let recovery: SessionRecoveryRecord | null = {
      workspaceId,
      sessionId,
      messageId: generation,
      source: "server-run",
      phase: "paused",
      failedAttempts: 1,
      nextAttempt: 2,
      nextRetryAt: null,
      maxAttempts: 5,
      errorCategory: "network",
      pauseReason: "interrupted",
      updatedAt: 1,
    };
    let settleCalls = 0;
    const queryClient = new QueryClient();
    queryClient.setQueryData(statusKey(workspaceId, sessionId), {
      type: "retry",
      attempt: 3,
      message: "upstream unavailable",
      next: Date.now() + 1_000,
    });
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => recovery,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: (_workspaceId, _sessionId, messageId) => {
        if (recovery?.messageId === messageId) recovery = { ...recovery, phase: "stopped", pauseReason: null };
      },
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {
        settleCalls += 1;
      },
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    await finalizer.finalize(
      makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }),
      workspaceId,
      sessionId,
    );

    expect(settleCalls).toBe(0);
    expect(recovery?.phase).toBe("stopped");
    expect(activity.getRun(workspaceId, sessionId).phase).toBe("idle");
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "idle" });
  });

  test("null-generation（external run）换代守卫：drain 期间新 run 不被旧 finalizer 劫持", async () => {
    // 不 beginRun：getRun 返回 idleSessionRun（generation null）= external run 形态。
    // P1-3：换代检查曾带 `generation &&` 前缀，null generation 全跳过——drain 期间
    // 新 run beginRun，旧 finalizer 会清新 run 的 recovery 并无条件 completeRun。
    let releaseOutput: (() => void) | undefined;
    const outputBarrier = new Promise<void>((resolve) => {
      releaseOutput = resolve;
    });
    const queryClient = new QueryClient();
    const published: string[] = [];
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    entry.sessionStatusListeners.add(({ status }) => published.push(status.type));
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: () => outputBarrier,
      settleRecovery: async () => {},
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    const staleFinalization = finalizer.finalize(entry, workspaceId, sessionId);
    expect(staleFinalization).not.toBeNull();
    useSessionActivityStore.getState().beginRun(workspaceId, sessionId, "generation-new");
    releaseOutput?.();
    await staleFinalization;

    const current = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(current.generation).toBe("generation-new");
    expect(current.phase).toBe("preparing");
    expect(published).toEqual([]);
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toBeUndefined();
  });

  test("null-generation（external run）照常结算 recovery（recovery 归属守卫保留前缀的回归封口）", async () => {
    // recovery 归属检查（recovery.messageId !== generation）刻意保留 `generation &&`
    // 前缀：external run 的 recovery.messageId 是真实 id，与 null 比较恒不等——
    // 去前缀会恒 return，external run 的 recovery 永远无法结算。
    const externalRecovery: SessionRecoveryRecord = {
      workspaceId,
      sessionId,
      messageId: "msg-external-1",
      source: "server-run",
      phase: "reconnecting",
      failedAttempts: 1,
      nextAttempt: 1,
      nextRetryAt: null,
      maxAttempts: 5,
      errorCategory: "network",
      pauseReason: null,
      updatedAt: 100,
    };
    let recovery: SessionRecoveryRecord | null = externalRecovery;
    let settleCalls = 0;
    const cleared: string[] = [];
    const queryClient = new QueryClient();
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://localhost" });
    const finalizer = new SessionRunFinalizer({
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => recovery,
      clearRecovery: () => {
        cleared.push("cleared");
        recovery = null;
      },
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {
        settleCalls += 1;
        recovery = { ...externalRecovery, phase: "reconnected" };
      },
      queryClient: () => queryClient,
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
    });

    await finalizer.finalize(entry, workspaceId, sessionId);

    expect(settleCalls).toBe(1);
    expect(cleared).toEqual(["cleared"]);
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "idle" });
  });
});

/**
 * 完成帧丢失（断流窗口无 replay）后的死锁：引擎已 idle，run 却拿不到输出终局。
 *
 * 这里锁住的是「循环门禁」被打破——canFinalizeRun 需要的终局，只有 settleOnIdle
 * 能从 transcript 算出来，而 settleOnIdle 又被 canFinalizeRun 挡在 finalizer 里。
 * 少了这道翻案，用户看到的就是跑完了还常驻「正在回复…」。
 */
describe("SessionRunFinalizer —— 引擎 idle 但终局缺失时的翻案", () => {
  function baseDeps(overrides: Partial<SessionRunFinalizerDeps> = {}): SessionRunFinalizerDeps {
    return {
      activity: () => useSessionActivityStore.getState(),
      getRecovery: () => null,
      clearRecovery: () => {},
      markRecoveryPolicyBlocked: () => {},
      markRecoveryStopped: () => {},
      settleStaleRun: () => {},
      finalizeOutput: async () => {},
      settleRecovery: async () => {},
      queryClient: () => new QueryClient(),
      isTracked: () => true,
      releaseRetained: () => {},
      takeRunStart: () => null,
      recordCompleted: () => {},
      now: () => 0,
      ...overrides,
    };
  }

  /** 完成帧从未到达：run 有 generation、引擎已 idle、outputOutcome 仍是 pending。 */
  function runStuckWithoutOutcome(generation: string) {
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.markRunSubmitted(workspaceId, sessionId, generation);
    activity.markAssistantOutput(workspaceId, sessionId);
    activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
  }

  test("结算不了时委派权威 transcript 翻案，并带上本轮 generation", () => {
    runStuckWithoutOutcome("generation-stale");
    const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    // 前提复现：这正是卡死时的状态——引擎说 idle，本地没有终局。
    expect(run.engineIdle).toBe(true);
    expect(run.outputOutcome).toBe("pending");
    expect(run.phase).toBe("responding");

    const delegated: Array<{ sessionId: string; generation: string }> = [];
    const finalizer = new SessionRunFinalizer(baseDeps({
      settleStaleRun: (_entry, id, generation) => { delegated.push({ sessionId: id, generation }); },
    }));

    const result = finalizer.finalize(
      makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }),
      workspaceId,
      sessionId,
    );

    expect(result).toBeNull();
    expect(delegated).toEqual([{ sessionId, generation: "generation-stale" }]);
  });

  test("引擎仍在跑（未 idle）时不翻案——那是合法的安静 run，不是卡死", () => {
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "generation-live");
    activity.markRunSubmitted(workspaceId, sessionId, "generation-live");
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    const delegated: string[] = [];
    const finalizer = new SessionRunFinalizer(baseDeps({
      settleStaleRun: (_entry, _id, generation) => { delegated.push(generation); },
    }));

    expect(finalizer.finalize(
      makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }),
      workspaceId,
      sessionId,
    )).toBeNull();
    expect(delegated).toEqual([]);
  });

  test("正常拿到终局时照常结算，不额外发起对账", async () => {
    readyRun("generation-healthy");
    const queryClient = new QueryClient();
    const delegated: string[] = [];
    const finalizer = new SessionRunFinalizer(baseDeps({
      queryClient: () => queryClient,
      settleStaleRun: (_entry, _id, generation) => { delegated.push(generation); },
    }));

    const task = finalizer.finalize(
      makeSyncEntry({ workspaceId, baseUrl: "http://localhost" }),
      workspaceId,
      sessionId,
    );
    expect(task).not.toBeNull();
    await task;

    expect(delegated).toEqual([]);
    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).phase).toBe("idle");
  });
});
