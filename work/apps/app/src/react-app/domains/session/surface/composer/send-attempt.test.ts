import { describe, expect, test } from "bun:test";
import {
  advanceSendAttemptPhase,
  acceptSendAttempt,
  assertSendAttemptActive,
  attachSendAttemptSession,
  cancelSendAttempt,
  failSendAttempt,
  isSendAttemptActive,
  SendAttemptCancelled,
  type SendAttempt,
} from "./send-attempt";
import type { ComposerDraft } from "@/app/types";

const draft: ComposerDraft = { mode: "prompt", parts: [], attachments: [], text: "你好" };

function attempt(overrides: Partial<SendAttempt> = {}): SendAttempt {
  return {
    id: "attempt-1",
    kind: "first-send",
    scope: "scope",
    status: "active",
    phase: "preparing",
    draft,
    model: null,
    sessionId: null,
    error: null,
    clearedDraftRevision: null,
    ...overrides,
  };
}

describe("SendAttempt 状态机", () => {
  test("阶段只能前进，回退与重复推进都是 no-op", () => {
    const created = attachSendAttemptSession(attempt(), "session-1");
    const initializing = advanceSendAttemptPhase(created, "initializing");
    expect(initializing.phase).toBe("initializing");
    expect(advanceSendAttemptPhase(initializing, "preparing")).toBe(initializing);
    expect(advanceSendAttemptPhase(initializing, "initializing")).toBe(initializing);
    expect(advanceSendAttemptPhase(initializing, "dispatching").phase).toBe("dispatching");
  });

  test("会话内/队列发送不参与首发阶段推进", () => {
    const sessionSend = attempt({ kind: "session-send", phase: "dispatching" });
    expect(advanceSendAttemptPhase(sessionSend, "preparing")).toBe(sessionSend);
  });

  test("终态不可再转移，且不再 active", () => {
    const failed = failSendAttempt(attempt(), new Error("boom"));
    expect(failed.status).toBe("failed");
    expect(isSendAttemptActive(failed)).toBe(false);
    expect(acceptSendAttempt(failed)).toBe(failed);
    expect(cancelSendAttempt(failed)).toBe(failed);
    expect(failSendAttempt(failed, new Error("again"))).toBe(failed);
  });

  test("accepted/cancelled 后边界断言抛 SendAttemptCancelled", () => {
    expect(() => assertSendAttemptActive(cancelSendAttempt(attempt()), "attempt-1")).toThrow(SendAttemptCancelled);
    expect(() => assertSendAttemptActive(attempt({ id: "other" }), "attempt-1")).toThrow(SendAttemptCancelled);
    expect(() => assertSendAttemptActive(null, "attempt-1")).toThrow(SendAttemptCancelled);
    expect(() => assertSendAttemptActive(attempt(), "attempt-1")).not.toThrow();
  });

  test("转移不修改输入对象", () => {
    const original = attempt();
    const snapshot = structuredClone(original);
    failSendAttempt(original, new Error("boom"));
    attachSendAttemptSession(original, "session-2");
    expect(original).toEqual(snapshot);
  });
});
