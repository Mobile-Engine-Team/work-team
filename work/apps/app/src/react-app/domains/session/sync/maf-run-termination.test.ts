import { beforeEach, expect, test } from "bun:test";

import { useSessionActivityStore } from "../status/session-activity-store";
import { terminateMafSessionRun } from "./maf-run-termination";

const workspaceId = "workspace-maf-terminal";
const sessionId = "session-maf-terminal";

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

test("服务端确认 MAF abort 后提交 output terminal，并通过同一完成屏障回到 idle", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  let abortSettled = false;
  let finalizeCalls = 0;

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => {
      abortSettled = true;
      return true;
    },
    isSessionActive: async () => {
      throw new Error("abort 已确认时不应查询 status");
    },
    finalize: () => {
      finalizeCalls += 1;
      const current = useSessionActivityStore.getState();
      expect(abortSettled).toBe(true);
      expect(current.canFinalizeRun(workspaceId, sessionId)).toBe(true);
      current.completeRun(workspaceId, sessionId, generation);
    },
  });

  expect(result).toBe("terminated");
  expect(finalizeCalls).toBe(1);
  expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("idle");
});

test("abort 未确认但权威 status 已 idle 时仍可安全完成", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  let statusChecks = 0;
  let finalizeCalls = 0;

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => false,
    isSessionActive: async () => {
      statusChecks += 1;
      return false;
    },
    finalize: () => {
      finalizeCalls += 1;
    },
  });

  expect(result).toBe("terminated");
  expect(statusChecks).toBe(1);
  expect(finalizeCalls).toBe(1);
  expect(useSessionActivityStore.getState().canFinalizeRun(workspaceId, sessionId)).toBe(true);
});

test("abort 失败且服务端仍 active 时保持 stopping，不发布假 idle", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  let finalizeCalls = 0;

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => {
      throw new Error("abort unavailable");
    },
    isSessionActive: async () => true,
    confirmDelaysMs: [],
    finalize: () => {
      finalizeCalls += 1;
    },
  });

  const current = useSessionActivityStore.getState();
  expect(result).toBe("unconfirmed");
  expect(finalizeCalls).toBe(0);
  expect(current.getRun(workspaceId, sessionId).phase).toBe("stopping");
  expect(current.getRun(workspaceId, sessionId).outputOutcome).toBe("pending");
  // 正在停止不是「还没有输出」：它不能再顶起「正在思考…」动画。
  expect(current.getStatus(workspaceId, sessionId)).toBe("responding");

  current.setRunStatus(workspaceId, sessionId, { type: "idle" });
  expect(current.canFinalizeRun(workspaceId, sessionId)).toBe(true);
});

test("abort 与 status 都不可达时保持 stopping，不把未知状态当成 idle", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => {
      throw new Error("abort timeout");
    },
    isSessionActive: async () => {
      throw new Error("status timeout");
    },
    confirmDelaysMs: [],
    finalize: () => {
      throw new Error("未确认停止时不应 finalize");
    },
  });

  const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
  expect(result).toBe("unconfirmed");
  expect(run.phase).toBe("stopping");
  expect(run.engineIdle).toBe(false);
  expect(run.outputOutcome).toBe("pending");
});

test("旧 generation 的 MAF abort 返回时不终止同会话的新一轮", async () => {
  const oldGeneration = "msg_0123456789abABCDEFGHIJKLMN";
  const newGeneration = "msg_abcdef012345NOPQRSTUVWXYZ0";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, oldGeneration);
  activity.markRunSubmitted(workspaceId, sessionId, oldGeneration);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  let releaseAbort = (_accepted: boolean) => {};
  const abortSettled = new Promise<boolean>((resolve) => {
    releaseAbort = resolve;
  });
  let finalizeCalls = 0;

  const termination = terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation: oldGeneration,
    abort: () => abortSettled,
    isSessionActive: async () => true,
    finalize: () => {
      finalizeCalls += 1;
    },
  });
  activity.beginRun(workspaceId, sessionId, newGeneration);
  activity.markRunSubmitted(workspaceId, sessionId, newGeneration);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  releaseAbort(true);
  const result = await termination;

  const current = useSessionActivityStore.getState();
  expect(result).toBe("stale");
  expect(finalizeCalls).toBe(0);
  expect(current.getRun(workspaceId, sessionId).generation).toBe(newGeneration);
  expect(current.getStatus(workspaceId, sessionId)).toBe("thinking");
});

test("引擎晚一步翻到 idle 时，有界确认仍能确认停止", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  let statusChecks = 0;
  let finalizeCalls = 0;
  let unconfirmed = 0;

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => false,
    // 引擎收下了 abort，但状态要过一会儿才翻——一次查不到不代表没停。
    isSessionActive: async () => {
      statusChecks += 1;
      return statusChecks < 3;
    },
    confirmDelaysMs: [0, 0, 0],
    sleep: async () => {},
    finalize: () => {
      finalizeCalls += 1;
    },
    onStopUnconfirmed: () => {
      unconfirmed += 1;
    },
  });

  expect(result).toBe("terminated");
  expect(statusChecks).toBe(3);
  expect(finalizeCalls).toBe(1);
  expect(unconfirmed).toBe(0);
});

test("有界确认全部失败时给出可观测出口，且仍不伪造完成", async () => {
  const generation = "msg_0123456789abABCDEFGHIJKLMN";
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  const unconfirmedFor: string[] = [];

  const result = await terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => false,
    isSessionActive: async () => true,
    confirmDelaysMs: [0, 0],
    sleep: async () => {},
    finalize: () => {
      throw new Error("未确认停止时不应 finalize");
    },
    onStopUnconfirmed: (runGeneration) => {
      unconfirmedFor.push(runGeneration);
    },
  });

  const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
  expect(result).toBe("unconfirmed");
  expect(unconfirmedFor).toEqual([generation]);
  // 出口是「让用户拿到处置手段」，不是「假装跑完了」：输出终局仍然悬空。
  expect(run.outputOutcome).toBe("pending");
  expect(run.engineIdle).toBe(false);
});
