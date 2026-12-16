import { expect, test } from "bun:test";

import {
  parsePersistedSessionRecoveryRecord,
  sessionRecoveryKey,
  sessionRecoveryRecordsForPersistence,
} from "./session-recovery-store";

const workspaceId = "workspace-stopped-persistence";
const sessionId = "session-stopped-persistence";
const messageId = "msg_0123456789abABCDEFGHIJKLMN";

test("rehydrates a stopped tombstone until a newer generation replaces it", () => {
  const now = Date.now();
  const record = parsePersistedSessionRecoveryRecord({
    workspaceId,
    sessionId,
    messageId,
    source: "server-run",
    phase: "stopped",
    failedAttempts: 2,
    nextAttempt: 3,
    nextRetryAt: null,
    maxAttempts: 5,
    errorCategory: "network",
    pauseReason: null,
    updatedAt: now,
  }, now);

  expect(record).toMatchObject({ messageId, phase: "stopped" });
});

test("writes stopped tombstones to durable recovery storage", () => {
  const now = Date.now();
  const stopped = parsePersistedSessionRecoveryRecord({
    workspaceId,
    sessionId,
    messageId,
    source: "server-run",
    phase: "stopped",
    failedAttempts: 2,
    nextAttempt: 3,
    nextRetryAt: null,
    maxAttempts: 5,
    errorCategory: "network",
    pauseReason: null,
    updatedAt: now,
  }, now);
  expect(stopped).not.toBeNull();

  const persisted = sessionRecoveryRecordsForPersistence({
    [sessionRecoveryKey(workspaceId, sessionId)]: stopped!,
  });
  expect(persisted[sessionRecoveryKey(workspaceId, sessionId)]?.phase).toBe("stopped");
});
