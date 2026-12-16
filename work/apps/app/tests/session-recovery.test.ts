import { afterEach, describe, expect, test } from "bun:test";

import { getSessionRecoveryPresentation } from "../src/react-app/domains/session/status/session-recovery-bar";
import {
  getSessionRecovery,
  registerSessionRecoveryRun,
  useSessionRecoveryStore,
} from "../src/react-app/domains/session/status/session-recovery-store";
import {
  classifySessionRecoveryError,
  isSessionStreamStale,
  parseRetryAfterMs,
  recoveryRetryDelayMs,
  SESSION_RECOVERY_RETRY_DELAYS_MS,
  SESSION_STREAM_IDLE_WATCHDOG_MS,
  SESSION_STREAM_LIVE_WATCHDOG_MS,
  shouldReconcileTrackedRecovery,
} from "../src/react-app/domains/session/sync/retry-policy";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
} from "../src/react-app/domains/session/sync/session-sync";

const FIRST_MESSAGE_ID = "msg_018bcfe568001234567890ABCD";
const SECOND_MESSAGE_ID = "msg_018bcfe568011234567890ABCD";
const THIRD_MESSAGE_ID = "msg_018bcfe568011234567890ABCE";

afterEach(() => {
  useSessionRecoveryStore.getState().reset();
});

describe("session recovery run identity", () => {
  test("a newer message replaces the old run in the same session", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.schedule("workspace-a", "session-a", FIRST_MESSAGE_ID, {
      failedAttempts: 1,
      nextRetryAt: 10_000,
      errorCategory: "network",
    });

    store.registerRun("workspace-a", "session-a", SECOND_MESSAGE_ID);
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);

    expect(getSessionRecovery("workspace-a", "session-a")).toMatchObject({
      messageId: SECOND_MESSAGE_ID,
      phase: "active",
      failedAttempts: 0,
    });
  });

  test("workspace and session switches never share recovery state", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.registerRun("workspace-a", "session-b", SECOND_MESSAGE_ID);
    store.registerRun("workspace-b", "session-a", SECOND_MESSAGE_ID);

    expect(getSessionRecovery("workspace-a", "session-a")?.messageId).toBe(FIRST_MESSAGE_ID);
    expect(getSessionRecovery("workspace-a", "session-b")?.messageId).toBe(SECOND_MESSAGE_ID);
    expect(getSessionRecovery("workspace-b", "session-a")?.messageId).toBe(SECOND_MESSAGE_ID);
  });

  test("a prompt rejected before acceptance leaves no active snapshot", () => {
    const rejected = registerSessionRecoveryRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    rejected.failed();
    expect(getSessionRecovery("workspace-a", "session-a")).toBeNull();

    const accepted = registerSessionRecoveryRun("workspace-a", "session-a", SECOND_MESSAGE_ID);
    accepted.accepted();
    accepted.failed();
    expect(getSessionRecovery("workspace-a", "session-a")?.messageId).toBe(SECOND_MESSAGE_ID);
  });

  test("a server-reported exhausted run survives the final HTTP error", () => {
    const registration = registerSessionRecoveryRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    useSessionRecoveryStore.getState().markExhausted(
      "workspace-a",
      "session-a",
      FIRST_MESSAGE_ID,
      "network",
    );
    registration.failed();
    expect(getSessionRecovery("workspace-a", "session-a")?.phase).toBe("exhausted");
  });

  test("an immediate EOF after reattach cancels the success cleanup", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.markReconnected("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.schedule("workspace-a", "session-a", FIRST_MESSAGE_ID, {
      failedAttempts: 1,
      nextRetryAt: 12_000,
      errorCategory: "stream-eof",
    });

    // Simulate the stale two-second success timer firing after the new EOF.
    store.markActive("workspace-a", "session-a", FIRST_MESSAGE_ID);

    expect(getSessionRecovery("workspace-a", "session-a")).toMatchObject({
      phase: "waiting",
      messageId: FIRST_MESSAGE_ID,
      failedAttempts: 1,
      errorCategory: "stream-eof",
    });
  });

  test("a first send on the current healthy stream does not flash reconnected", () => {
    expect(shouldReconcileTrackedRecovery({
      phase: "active",
      updatedAt: 2_000,
      syncStartedAt: 1_000,
      connected: true,
    })).toBe(false);
    expect(shouldReconcileTrackedRecovery({
      phase: "active",
      updatedAt: 999,
      syncStartedAt: 1_000,
      connected: true,
    })).toBe(true);
  });

  test("keeps a successful reconnect invisible while the state settles", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.markReconnected("workspace-a", "session-a", FIRST_MESSAGE_ID);
    const recovery = getSessionRecovery("workspace-a", "session-a");
    if (!recovery) throw new Error("missing recovery record");

    expect(recovery.phase).toBe("reconnected");
    expect(getSessionRecoveryPresentation(recovery, Date.now())).toBeNull();
  });

  test("applies server retry progress only to the matching workspace and run", () => {
    const syncInput = {
      workspaceId: "workspace-a",
      baseUrl: "http://127.0.0.1:1234",
      openworkToken: "token",
    };
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "openwork.run.recovery",
        properties: {
          workspaceId: "workspace-b",
          sessionId: "session-a",
          messageId: FIRST_MESSAGE_ID,
          phase: "waiting",
          failedAttempts: 0,
          nextAttempt: 1,
          nextRetryAt: 15_000,
          maxAttempts: 5,
          errorCategory: "network",
        },
      });
      expect(getSessionRecovery("workspace-a", "session-a")?.phase).toBe("active");

      __applySessionSyncEventForTest(syncInput, {
        type: "openwork.run.recovery",
        properties: {
          workspaceId: "workspace-a",
          sessionId: "session-a",
          messageId: FIRST_MESSAGE_ID,
          phase: "waiting",
          failedAttempts: 0,
          nextAttempt: 1,
          nextRetryAt: 15_000,
          maxAttempts: 5,
          errorCategory: "network",
        },
      });
      expect(getSessionRecovery("workspace-a", "session-a")).toMatchObject({
        phase: "waiting",
        nextRetryAt: 15_000,
      });
    } finally {
      cleanup();
    }
  });
});

describe("session recovery retry timing", () => {
  test("uses five bounded exponential retries", () => {
    expect(SESSION_RECOVERY_RETRY_DELAYS_MS).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
    expect(SESSION_RECOVERY_RETRY_DELAYS_MS.map((_, index) => recoveryRetryDelayMs(index, null)))
      .toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
    expect(recoveryRetryDelayMs(5, null)).toBeNull();
    expect(recoveryRetryDelayMs(2, 7_500)).toBe(7_500);
  });

  test("computes countdown from absolute nextRetryAt after a wake", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-a", FIRST_MESSAGE_ID);
    store.schedule("workspace-a", "session-a", FIRST_MESSAGE_ID, {
      failedAttempts: 1,
      nextRetryAt: 15_000,
      errorCategory: "network",
    });
    const recovery = getSessionRecovery("workspace-a", "session-a");
    if (!recovery) throw new Error("missing recovery record");

    expect(getSessionRecoveryPresentation(recovery, 10_000)?.params.seconds).toBe(5);
    expect(getSessionRecoveryPresentation(recovery, 14_200)?.params.seconds).toBe(1);
    expect(getSessionRecoveryPresentation(recovery, 20_000)?.params.seconds).toBe(0);
  });

  test("run-stalled exhausted shows stalled copy instead of retry-count copy", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun("workspace-a", "session-b", SECOND_MESSAGE_ID);
    store.markExhausted("workspace-a", "session-b", SECOND_MESSAGE_ID, "run-stalled");
    const stalled = getSessionRecovery("workspace-a", "session-b");
    if (!stalled) throw new Error("missing stalled record");
    const presentation = getSessionRecoveryPresentation(stalled, Date.now());
    expect(presentation?.messageKey).toBe("session.recovery.stalled");
    expect(presentation?.params).toEqual({});
    expect(presentation?.canRetry).toBe(true);
    expect(presentation?.canEnd).toBe(true);

    store.registerRun("workspace-a", "session-c", THIRD_MESSAGE_ID);
    store.markExhausted("workspace-a", "session-c", THIRD_MESSAGE_ID, "network");
    const network = getSessionRecovery("workspace-a", "session-c");
    if (!network) throw new Error("missing network record");
    expect(getSessionRecoveryPresentation(network, Date.now())?.messageKey).toBe("session.recovery.exhausted");
  });

  test("uses the 300 second idle watchdog with and without a live run", () => {
    expect(SESSION_STREAM_IDLE_WATCHDOG_MS).toBe(300_000);
    expect(SESSION_STREAM_LIVE_WATCHDOG_MS).toBe(300_000);
    expect(isSessionStreamStale({ lastEventAt: 1_000, now: 300_999, hasLiveRun: true })).toBe(false);
    expect(isSessionStreamStale({ lastEventAt: 1_000, now: 301_000, hasLiveRun: true })).toBe(true);
    expect(isSessionStreamStale({ lastEventAt: 1_000, now: 300_999, hasLiveRun: false })).toBe(false);
    expect(isSessionStreamStale({ lastEventAt: 1_000, now: 301_000, hasLiveRun: false })).toBe(true);
  });

  test("honors Retry-After and classifies fatal errors", () => {
    expect(parseRetryAfterMs("3", 0)).toBe(3_000);
    expect(classifySessionRecoveryError(
      { response: new Response(null, { status: 429, headers: { "Retry-After": "2" } }) },
    )).toEqual({ category: "network", retryable: true, retryAfterMs: 2_000 });
    expect(classifySessionRecoveryError({ status: 401 })).toMatchObject({
      category: "auth",
      retryable: false,
    });
    expect(classifySessionRecoveryError(new TypeError("offline"), { online: false })).toMatchObject({
      category: "offline",
      retryable: true,
    });
  });
});
