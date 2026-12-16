import { beforeEach, expect, test } from "bun:test";

import { getReactQueryClient } from "../../../infra/query-client";
import type { OpencodeEvent } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import {
  getSessionRecovery,
  isSessionRecoveryHaltedRun,
  useSessionRecoveryStore,
} from "../status/session-recovery-store";
import { deriveSessionRuntimePresentation } from "../surface/session-runtime-state";
import { applyEvent } from "./event-router";
import { sessionRunFinalizer } from "./session-run-finalizer";
import { makeSyncEntry } from "./sync-registry";

const workspaceId = "workspace-interrupted-settlement";
const sessionId = "session-interrupted-settlement";
const generation = "msg_0123456789abABCDEFGHIJKLMN";

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
  getReactQueryClient().clear();
});

function startRun() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.markMessageRole(workspaceId, sessionId, generation, "user");
  activity.markMessageRole(workspaceId, sessionId, "msg_assistant", "assistant");
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, generation);
  return entry;
}

async function settleInterruptedRun(entry: ReturnType<typeof startRun>) {
  entry.recoveryController = {
    onSessionTracked: () => {},
    retryNow: async () => {},
    forceRetry: async () => false,
    stop: async () => false,
    settleOnIdle: async () => false,
    settleStaleRun: () => {},
  };
  const activity = useSessionActivityStore.getState();
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");
  activity.markRunInterrupted(workspaceId, sessionId, generation);
  await sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
}

/** 本轮的一个新可见输出帧。 */
const textDelta: OpencodeEvent = {
  type: "message.part.updated",
  properties: {
    part: {
      id: "prt_1",
      type: "text",
      sessionID: sessionId,
      messageID: "msg_assistant",
      text: "继续写",
    },
  },
};

test("本轮又有可见输出时，撤销陈旧的「执行已中断」判定", () => {
  const entry = startRun();
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");
  expect(isSessionRecoveryHaltedRun(getSessionRecovery(workspaceId, sessionId))).toBe(true);

  applyEvent(entry, workspaceId, textDelta);

  const recovery = getSessionRecovery(workspaceId, sessionId);
  expect(recovery?.phase).toBe("active");
  expect(recovery?.pauseReason).toBe(null);
  expect(isSessionRecoveryHaltedRun(recovery)).toBe(false);
});

test("权限等待的暂停不会被输出撤销（它本来就不是中断）", () => {
  const entry = startRun();
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "permission");

  applyEvent(entry, workspaceId, textDelta);

  const recovery = getSessionRecovery(workspaceId, sessionId);
  expect(recovery?.phase).toBe("paused");
  expect(recovery?.pauseReason).toBe("permission");
});

test("策略拦截的墓碑不会被输出复活", () => {
  const entry = startRun();
  useSessionRecoveryStore.getState().markPolicyBlocked(workspaceId, sessionId, generation);

  applyEvent(entry, workspaceId, textDelta);

  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");
});

test("中断终态让 run 可结算，且呈现不再是运行中", () => {
  startRun();
  const activity = useSessionActivityStore.getState();
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");

  // settleHaltedRuns 在 session-sync 里做的正是这一步：把恢复的终局判定翻译成
  // run 的输出终态，否则 run 永远停在 pending、结算不了。
  activity.markRunInterrupted(workspaceId, sessionId, generation);

  expect(activity.canFinalizeRun(workspaceId, sessionId)).toBe(true);
  expect(deriveSessionRuntimePresentation({
    activityStatus: activity.getStatus(workspaceId, sessionId),
    liveStatus: { type: "idle" },
    sending: false,
    recovery: getSessionRecovery(workspaceId, sessionId),
  })).toEqual({
    activityRunning: false,
    chatStreaming: false,
    threadStatus: "ready",
  });
});

test("陈旧的中断判定不会终止已经换代的新一轮", () => {
  startRun();
  const activity = useSessionActivityStore.getState();
  activity.markRunInterrupted(workspaceId, sessionId, "msg_9999999999abABCDEFGHIJKLMN");

  expect(activity.getRun(workspaceId, sessionId).outputOutcome).toBe("pending");
  expect(activity.canFinalizeRun(workspaceId, sessionId)).toBe(false);
});

test("用户消息的回声不算助手输出，不能拿它撤销中断判定", () => {
  const entry = startRun();
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");

  applyEvent(entry, workspaceId, {
    type: "message.part.updated",
    properties: {
      part: {
        id: "prt_user",
        type: "text",
        sessionID: sessionId,
        messageID: generation,
        text: "我刚发的那句话",
      },
    },
  } as OpencodeEvent);

  const recovery = getSessionRecovery(workspaceId, sessionId);
  expect(recovery?.phase).toBe("paused");
  expect(recovery?.pauseReason).toBe("interrupted");
});

test("中断已结算为 idle 后，本轮新输出仍会撤销误判并恢复同一 generation", async () => {
  const entry = startRun();
  const activity = useSessionActivityStore.getState();
  await settleInterruptedRun(entry);
  expect(activity.getRun(workspaceId, sessionId).phase).toBe("idle");

  applyEvent(entry, workspaceId, textDelta);

  expect(getSessionRecovery(workspaceId, sessionId)).toMatchObject({
    phase: "active",
    pauseReason: null,
  });
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    generation,
    phase: "responding",
    engineIdle: false,
    outputOutcome: "pending",
  });
});

test("中断已结算为 idle 后，用户消息回声不能恢复本轮", async () => {
  const entry = startRun();
  const activity = useSessionActivityStore.getState();
  await settleInterruptedRun(entry);

  const userEcho: OpencodeEvent = {
    type: "message.part.updated",
    properties: {
      part: {
        id: "prt_user_after_idle",
        type: "text",
        sessionID: sessionId,
        messageID: generation,
        text: "用户消息回声",
      },
    },
  };
  applyEvent(entry, workspaceId, userEcho);

  expect(getSessionRecovery(workspaceId, sessionId)).toMatchObject({
    phase: "paused",
    pauseReason: "interrupted",
  });
  expect(activity.getRun(workspaceId, sessionId).phase).toBe("idle");
});
