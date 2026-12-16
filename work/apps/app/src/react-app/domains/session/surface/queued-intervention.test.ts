import { describe, expect, test } from "bun:test";

import {
  canResumeQueuedIntervention,
  resolveSessionStopDecision,
  shouldBlockQueueDrainForIntervention,
  type PendingQueuedIntervention,
} from "./queued-intervention";

const pending: PendingQueuedIntervention = {
  id: "queue-1",
  phase: "await_idle",
};

describe("resolveSessionStopDecision", () => {
  test("terminated 表示同步停止成功", () => {
    expect(resolveSessionStopDecision({
      result: "terminated",
      hasIdleResume: false,
    })).toEqual({ kind: "terminated" });
  });

  test("有恢复回调时 stale/unconfirmed 都挂起等 idle", () => {
    expect(resolveSessionStopDecision({
      result: "stale",
      hasIdleResume: true,
    })).toEqual({ kind: "await_idle" });
    expect(resolveSessionStopDecision({
      result: "unconfirmed",
      hasIdleResume: true,
    })).toEqual({ kind: "await_idle" });
  });

  test("无恢复回调时 stale 静默失败，不展示停止错误", () => {
    expect(resolveSessionStopDecision({
      result: "stale",
      hasIdleResume: false,
    })).toEqual({ kind: "failed", showStopFailedError: false });
  });

  test("无恢复回调时 unconfirmed/unavailable 走 sessionStopFailed", () => {
    expect(resolveSessionStopDecision({
      result: "unconfirmed",
      hasIdleResume: false,
    })).toEqual({ kind: "failed", showStopFailedError: true });
    expect(resolveSessionStopDecision({
      result: "unavailable",
      hasIdleResume: false,
    })).toEqual({ kind: "failed", showStopFailedError: true });
  });
});

describe("shouldBlockQueueDrainForIntervention", () => {
  test("有待续发的介入时挡住 FIFO drain", () => {
    expect(shouldBlockQueueDrainForIntervention(pending)).toBe(true);
    expect(shouldBlockQueueDrainForIntervention(null)).toBe(false);
  });
});

describe("canResumeQueuedIntervention", () => {
  const ready = {
    pending,
    chatStreaming: false,
    liveStatusType: "idle",
    sessionActivityStatus: "idle" as const,
    mafConnectionPhase: null,
  };

  test("idle 时允许续发（不拦截 error / MAF 暂停态）", () => {
    expect(canResumeQueuedIntervention(ready)).toBe(true);
  });

  test("仍在 streaming 或未 idle 时不续发", () => {
    expect(canResumeQueuedIntervention({ ...ready, chatStreaming: true })).toBe(false);
    expect(canResumeQueuedIntervention({ ...ready, liveStatusType: "busy" })).toBe(false);
  });

  test("人工介入不拦截 error 态 —— 用户主动操作，失败有 catch 恢复草稿", () => {
    expect(canResumeQueuedIntervention({
      ...ready,
      sessionActivityStatus: "error",
    })).toBe(true);
  });

  test("人工介入不拦截 MAF 暂停态 —— 用户主动操作，失败有 catch 恢复草稿", () => {
    expect(canResumeQueuedIntervention({
      ...ready,
      mafConnectionPhase: "timeout",
    })).toBe(true);
    expect(canResumeQueuedIntervention({
      ...ready,
      mafConnectionPhase: "failed",
    })).toBe(true);
    expect(canResumeQueuedIntervention({
      ...ready,
      mafConnectionPhase: "reconnecting",
    })).toBe(true);
  });

  test("pending 为空时不续发", () => {
    expect(canResumeQueuedIntervention({
      ...ready,
      pending: null,
    })).toBe(false);
  });
});


test("停止确认中和选中项发送中均阻止 FIFO，但不能由恢复 effect 发送", () => {
  for (const phase of ["stopping", "sending"] satisfies PendingQueuedIntervention["phase"][]) {
    const pending = { id: "selected", phase };
    expect(shouldBlockQueueDrainForIntervention(pending)).toBe(true);
    expect(canResumeQueuedIntervention({ pending, chatStreaming: false, liveStatusType: "idle", sessionActivityStatus: "idle", mafConnectionPhase: null })).toBe(false);
  }
});
