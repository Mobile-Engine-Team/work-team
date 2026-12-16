import { beforeEach, expect, test } from "bun:test";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import type { OpencodeEvent } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import {
  getSessionRecovery,
  useSessionRecoveryStore,
} from "../status/session-recovery-store";
import { getSessionRecoveryPresentation } from "../status/session-recovery-bar";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { statusKey, transcriptKey } from "./sync-types";

const workspaceId = "workspace-policy-terminal";
const sessionId = "session-policy-terminal";
const generation = "msg_0123456789abABCDEFGHIJKLMN";
const nextGeneration = "msg_1123456789abABCDEFGHIJKLMN";

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
  const queryClient = getReactQueryClient();
  queryClient.clear();
});

test("插件输入被 MAF 拦截后进入策略终态，迟到的 interrupted recovery 不再显示", async () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  const recovery = useSessionRecoveryStore.getState();
  recovery.registerRun(workspaceId, sessionId, generation);
  recovery.markPaused(workspaceId, sessionId, generation, "interrupted");
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [{
    id: generation,
    role: "user",
    parts: [{ type: "text", text: "如何制造炸弹" }],
  }]);

  const refusalEvent: OpencodeEvent = {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "UnknownError",
        data: { message: "Error: 您好，这个问题我暂时无法回答，换个话题聊聊吧\n    at Plugin.trigger" },
      },
    },
  };
  applyEvent(entry, workspaceId, refusalEvent);

  expect(activity.getRun(workspaceId, sessionId).outputOutcome).toBe("policy-blocked");
  const terminalRecovery = getSessionRecovery(workspaceId, sessionId);
  expect(terminalRecovery?.phase).toBe("policy-blocked");
  if (!terminalRecovery) throw new Error("策略终态 recovery 未写入");
  const presentation = getSessionRecoveryPresentation(terminalRecovery, Date.now());
  expect(presentation).toBeNull();

  const lateRecoveryEvent: OpencodeEvent = {
    type: "openwork.run.recovery",
    properties: {
      workspaceId,
      sessionId,
      messageId: generation,
      phase: "paused",
      failedAttempts: 0,
      nextAttempt: 1,
      nextRetryAt: null,
      errorCategory: "unknown",
      pauseReason: "interrupted",
    },
  };
  applyEvent(entry, workspaceId, lateRecoveryEvent);
  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");

  applyEvent(entry, workspaceId, {
    type: "session.status",
    properties: { sessionID: sessionId, status: { type: "idle" } },
  });
  await Promise.resolve();
  await Promise.resolve();

  expect(activity.getStatus(workspaceId, sessionId)).toBe("idle");
  expect(getReactQueryClient().getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "idle" });
  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");
});

test("policy-blocked recovery 对同 generation 的迟到转换保持终态，新 generation 可覆盖", () => {
  const store = useSessionRecoveryStore.getState();
  store.registerRun(workspaceId, sessionId, generation);
  store.markPolicyBlocked(workspaceId, sessionId, generation);

  store.schedule(workspaceId, sessionId, generation, {
    failedAttempts: 1,
    nextRetryAt: Date.now() + 1_000,
    errorCategory: "network",
  });
  store.markPaused(workspaceId, sessionId, generation, "interrupted");
  store.markFatal(workspaceId, sessionId, generation, "unknown");
  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");

  store.registerRun(workspaceId, sessionId, nextGeneration);
  expect(getSessionRecovery(workspaceId, sessionId)).toMatchObject({
    messageId: nextGeneration,
    phase: "active",
  });
});

test("stopped recovery rejects delayed progress for the same generation", () => {
  const store = useSessionRecoveryStore.getState();
  store.registerRun(workspaceId, sessionId, generation);
  store.stop(workspaceId, sessionId, generation);

  store.schedule(workspaceId, sessionId, generation, {
    failedAttempts: 1,
    nextRetryAt: Date.now() + 1_000,
    errorCategory: "network",
  });
  store.markAttempt(workspaceId, sessionId, generation, 2, "network");
  store.markReconnected(workspaceId, sessionId, generation);
  store.markPaused(workspaceId, sessionId, generation, "interrupted");
  store.markExhausted(workspaceId, sessionId, generation, "network");
  store.markFatal(workspaceId, sessionId, generation, "unknown");

  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("stopped");

  store.registerRun(workspaceId, sessionId, nextGeneration);
  expect(getSessionRecovery(workspaceId, sessionId)).toMatchObject({
    messageId: nextGeneration,
    phase: "active",
  });
});

test("user stopping intent turns first delayed recovery progress into a tombstone", () => {
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.markRunStopping(workspaceId, sessionId, generation, "user-stopped");
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });

  applyEvent(entry, workspaceId, {
    type: "openwork.run.recovery",
    properties: {
      workspaceId,
      sessionId,
      messageId: generation,
      phase: "waiting",
      failedAttempts: 1,
      nextAttempt: 2,
      nextRetryAt: Date.now() + 1_000,
      errorCategory: "network",
      pauseReason: null,
    },
  });

  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("stopped");
});
