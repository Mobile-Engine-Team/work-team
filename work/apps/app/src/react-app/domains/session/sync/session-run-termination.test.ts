import { beforeEach, expect, test } from "bun:test";

import { useSessionActivityStore } from "../status/session-activity-store";
import { terminateSessionRun } from "./session-run-termination";

const workspaceId = "workspace-user-terminal";
const sessionId = "session-user-terminal";
const generation = "msg_0123456789abABCDEFGHIJKLMN";

function startRun() {
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "retry", attempt: 3, message: "retry", next: 0 });
  return activity;
}

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

test("confirmed user abort publishes a terminal run and awaits finalization", async () => {
  const activity = startRun();
  let statusChecks = 0;
  let finalizedOutcome = "";

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => true,
    isSessionActive: async () => {
      statusChecks += 1;
      return true;
    },
    finalize: async () => {
      const current = useSessionActivityStore.getState();
      finalizedOutcome = current.getRun(workspaceId, sessionId).outputOutcome;
      expect(current.canFinalizeRun(workspaceId, sessionId)).toBe(true);
      current.completeRun(workspaceId, sessionId, generation);
    },
  });

  expect(result).toBe("terminated");
  expect(statusChecks).toBe(0);
  expect(finalizedOutcome).toBe("user-stopped");
  expect(activity.getStatus(workspaceId, sessionId)).toBe("idle");
});

test("authoritative idle confirms a false abort response", async () => {
  startRun();
  let finalizeCalls = 0;

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => false,
    isSessionActive: async () => false,
    finalize: () => {
      finalizeCalls += 1;
    },
  });

  expect(result).toBe("terminated");
  expect(finalizeCalls).toBe(1);
  expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).outputOutcome).toBe("user-stopped");
});

test("an unconfirmed recovery stop does not publish a false terminal state", async () => {
  const activity = startRun();
  let abortStarted = false;
  let statusChecks = 0;
  let finalizeCalls = 0;

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => {
      abortStarted = true;
      return true;
    },
    confirmAuxiliaryStop: async () => {
      expect(abortStarted).toBe(true);
      return false;
    },
    isSessionActive: async () => {
      statusChecks += 1;
      return false;
    },
    finalize: () => {
      finalizeCalls += 1;
    },
  });

  expect(result).toBe("unconfirmed");
  expect(statusChecks).toBe(0);
  expect(finalizeCalls).toBe(0);
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    outputOutcome: "pending",
    terminationIntent: null,
  });
  expect(activity.getRun(workspaceId, sessionId).phase).not.toBe("stopping");
  expect(activity.getStatus(workspaceId, sessionId)).not.toBe("idle");
});

test("a confirmed recovery stop and engine abort terminate together", async () => {
  startRun();
  let auxiliaryStops = 0;

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => true,
    confirmAuxiliaryStop: async () => {
      auxiliaryStops += 1;
      return true;
    },
    isSessionActive: async () => true,
    finalize: () => {},
  });

  expect(result).toBe("terminated");
  expect(auxiliaryStops).toBe(1);
  expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).outputOutcome).toBe("user-stopped");
});

test("unconfirmed abort stays pending until realtime idle applies the user intent", async () => {
  const activity = startRun();

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: async () => {
      throw new Error("abort unavailable");
    },
    isSessionActive: async () => true,
    finalize: () => {
      throw new Error("unconfirmed termination must not finalize");
    },
  });

  expect(result).toBe("unconfirmed");
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    phase: "stopping",
    engineIdle: false,
    outputOutcome: "pending",
    terminationIntent: "user-stopped",
  });

  activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    phase: "finalizing",
    outputOutcome: "user-stopped",
  });
  expect(activity.canFinalizeRun(workspaceId, sessionId)).toBe(true);
});

test("an old abort result cannot terminate a newer generation", async () => {
  const activity = startRun();
  const nextGeneration = "msg_1123456789abABCDEFGHIJKLMN";
  let releaseAbort = (_accepted: boolean) => {};
  const abortResult = new Promise<boolean>((resolve) => {
    releaseAbort = resolve;
  });

  const termination = terminateSessionRun({
    workspaceId,
    sessionId,
    generation,
    outcome: "user-stopped",
    abort: () => abortResult,
    isSessionActive: async () => true,
    finalize: () => {
      throw new Error("stale termination must not finalize");
    },
  });
  activity.beginRun(workspaceId, sessionId, nextGeneration);
  activity.markRunSubmitted(workspaceId, sessionId, nextGeneration);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  releaseAbort(true);

  expect(await termination).toBe("stale");
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    generation: nextGeneration,
    outputOutcome: "pending",
  });
});

test("an externally started run without a generation can still be stopped", async () => {
  const activity = useSessionActivityStore.getState();
  activity.seedSessionRun(workspaceId, sessionId, { type: "busy" }, false);
  let finalizeCalls = 0;

  const result = await terminateSessionRun({
    workspaceId,
    sessionId,
    generation: null,
    outcome: "user-stopped",
    abort: async () => true,
    isSessionActive: async () => true,
    finalize: () => {
      finalizeCalls += 1;
    },
  });

  expect(result).toBe("terminated");
  expect(finalizeCalls).toBe(1);
  expect(activity.getStatus(workspaceId, sessionId)).toBe("idle");
});
