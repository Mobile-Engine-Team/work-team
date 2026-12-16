import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { waitForSessionCompletion, type SessionCompletionClient } from "../src/react-app/domains/automation/session-completion";
import { automationPreparationNeedsReload } from "../src/react-app/domains/automation/automation-preparation";
import { MAX_SESSION_RETRY_ATTEMPTS } from "../src/react-app/domains/session/sync/retry-policy";

const automationRunnerSource = readFileSync(
  join(import.meta.dir, "../src/react-app/domains/automation/automation-runner.ts"),
  "utf8",
);

function assistantMessage(input: {
  id: string;
  text?: string;
  completed?: number;
  error?: unknown;
  finish?: string;
}) {
  return {
    info: {
      id: input.id,
      role: "assistant",
      time: input.completed === undefined ? undefined : { completed: input.completed },
      error: input.error,
      finish: input.finish,
    },
    parts: input.text ? [{ type: "text", text: input.text }] : [],
  };
}

describe("waitForSessionCompletion", () => {
  test("continuation text never includes a previous recovery chain", async () => {
    const messages = ["old", "current"].flatMap((name) => [
      { info: { id: `${name}-a`, role: "assistant", parentID: name, finish: "length", time: { completed: 1 },
        outputLengthRecovery: { state: "continued", rootMessageId: name, continuationMessageId: `${name}-next` } },
        parts: [{ type: "text", text: `${name} first` }] },
      { info: { id: `${name}-b`, role: "assistant", parentID: `${name}-next`, finish: "stop", time: { completed: 2 } },
        parts: [{ type: "text", text: `${name} last` }] },
    ]);
    const result = await waitForSessionCompletion({
      client: { session: { messages: async () => ({ data: messages }), status: async () => ({ data: {} }) } },
      sessionId: "ses_1", sessionDirectory: "/tmp", pollMs: 0, idleMs: 100,
      sleep: async () => {}, now: () => 1,
    });
    expect(result.text).toBe("current first\ncurrent last");
  });
  test("waits through output recovery and returns all text segments", async () => {
    const first = { info: { id: "a1", role: "assistant", parentID: "u1", finish: "length", time: { completed: 10 },
      outputLengthRecovery: { state: "continued", rootMessageId: "u1", continuationMessageId: "u2" } },
      parts: [{ type: "text", text: "first" }] };
    const last = { info: { id: "a2", role: "assistant", parentID: "u2", finish: "stop", time: { completed: 20 } },
      parts: [{ type: "text", text: "second" }] };
    let reads = 0;
    const result = await waitForSessionCompletion({
      client: { session: { messages: async () => ({ data: ++reads < 4 ? [first] : [first, last] }),
        status: async (): ReturnType<SessionCompletionClient["session"]["status"]> => ({ data: reads < 4 ? { ses_1: { type: "busy" } } : {} }) } },
      sessionId: "ses_1", sessionDirectory: "/tmp", pollMs: 0, idleMs: 100,
      sleep: async () => {}, now: () => reads,
    });
    expect(reads).toBe(5);
    expect(result).toEqual({ text: "first\nsecond", error: null, reason: "completed" });
  });
  test("exhausted output recovery reports error immediately instead of timing out", async () => {
    const result = await waitForSessionCompletion({
      client: { session: { messages: async () => ({ data: [{ info: { id: "a1", role: "assistant", finish: "length",
        time: { completed: 10 }, outputLengthRecovery: { state: "failed", rootMessageId: "u1", reason: "budget-exhausted" } }, parts: [] }] }),
        status: async () => ({ data: {} }) } },
      sessionId: "ses_1", sessionDirectory: "/tmp", pollMs: 0, idleMs: 100,
      sleep: async () => {}, now: () => 1,
    });
    expect(result.reason).toBe("error");
    expect(result.error).toBeInstanceOf(Error);
    if (!(result.error instanceof Error)) throw new Error("expected presentation error");
    expect(result.error.message).toContain("MW204015002");
  });
  test("keeps the run alive while a permission is pending, then completes after the user answers", async () => {
    let polls = 0;
    let stopCalls = 0;
    let pending = true;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({
            data: pending
              ? [assistantMessage({ id: "msg_tool", text: "partial", finish: "tool-calls" })]
              : [assistantMessage({ id: "msg_done", text: "done", completed: 10, finish: "stop" })],
          }),
          status: async () => ({ data: { ses_permission: { type: "idle" } } }),
        },
        permission: { list: async () => ({ data: pending ? [{ sessionID: "ses_permission" }] : [] }) },
        question: { list: async () => ({ data: [] }) },
      },
      sessionId: "ses_permission", sessionDirectory: "/tmp", pollMs: 0, idleMs: 3,
      sleep: async () => {
        polls += 1;
        if (polls >= 5) pending = false;
      },
      now: () => polls,
      stopSession: async () => { stopCalls += 1; },
    });
    expect(result.reason).toBe("completed");
    expect(result.text).toBe("done");
    expect(stopCalls).toBe(0);
    expect(polls).toBeGreaterThanOrEqual(6);
  });
  test("cancelled output recovery settles completed on the first poll without idling", async () => {
    let polls = 0;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => {
            polls += 1;
            return { data: [{ info: { id: "a1", role: "assistant", parentID: "u1", finish: "length", time: { completed: 10 },
              outputLengthRecovery: { state: "cancelled", rootMessageId: "u1", reason: "user-stopped" } },
              parts: [{ type: "text", text: "partial saved" }] }] };
          },
          status: async () => ({ data: {} }),
        },
      },
      sessionId: "ses_1", sessionDirectory: "/tmp", pollMs: 0, idleMs: 100_000,
      sleep: async () => {}, now: () => polls,
    });
    expect(polls).toBe(1);
    expect(result).toEqual({ text: "partial saved", error: null, reason: "completed" });
  });
  test("waits for a stable completed assistant turn before returning", async () => {
    const snapshots = [
      [assistantMessage({ id: "msg_1", text: "still working" })],
      [assistantMessage({ id: "msg_1", text: "done", completed: 100 })],
      [assistantMessage({ id: "msg_1", text: "done", completed: 100 })],
    ];
    let reads = 0;
    let now = 0;

    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({ data: snapshots[Math.min(reads++, snapshots.length - 1)] }),
          status: async () => ({ data: {} }),
        },
      },
      sessionId: "ses_1",
      sessionDirectory: "C:/automation/run-1",
      pollMs: 0,
      idleMs: 10_000,
      sleep: async () => {
        now += 1;
      },
      now: () => now,
    });

    expect(reads).toBe(3);
    expect(result).toEqual({ text: "done", error: null, reason: "completed" });
  });

  test("returns a failed result when the final assistant turn has an error", async () => {
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({
            data: [assistantMessage({ id: "msg_1", text: "partial", error: { name: "ProviderError" } })],
          }),
          status: async () => ({ data: {} }),
        },
      },
      sessionId: "ses_1",
      sessionDirectory: "C:/automation/run-1",
      pollMs: 0,
      idleMs: 10_000,
      sleep: async () => undefined,
      now: () => 1,
    });

    expect(result).toEqual({
      text: "partial",
      error: { name: "ProviderError" },
      reason: "error",
    });
  });

  test("keeps waiting when the target session is busy despite no new main-session messages", async () => {
    const snapshots = [
      [assistantMessage({ id: "msg_1", text: "waiting for subtask" })],
      [assistantMessage({ id: "msg_1", text: "waiting for subtask" })],
      [assistantMessage({ id: "msg_1", text: "done", completed: 100 })],
      [assistantMessage({ id: "msg_1", text: "done", completed: 100 })],
    ];
    let reads = 0;
    let statusReads = 0;
    let statusDirectory = "";
    let now = 0;

    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({ data: snapshots[Math.min(reads++, snapshots.length - 1)] }),
          status: async (input): ReturnType<SessionCompletionClient["session"]["status"]> => {
            statusReads += 1;
            statusDirectory = input.directory;
            return { data: reads < 3 ? { ses_busy: { type: "busy" } } : {} };
          },
        },
      },
      sessionId: "ses_busy",
      sessionDirectory: "C:/automation/run-busy",
      pollMs: 0,
      idleMs: 2,
      sleep: async () => {
        now += 3;
      },
      now: () => now,
    });

    expect(result).toEqual({ text: "done", error: null, reason: "completed" });
    expect(statusReads).toBe(4);
    expect(statusDirectory).toBe("C:/automation/run-busy");
  });

  test("keeps waiting when the target session is retrying", async () => {
    let reads = 0;
    let now = 0;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({
            data: reads++ < 2
              ? []
              : [assistantMessage({ id: "msg_1", text: "recovered", completed: 100 })],
          }),
          status: async (): ReturnType<SessionCompletionClient["session"]["status"]> => ({ data: reads < 3 ? { ses_retry: { type: "retry" } } : {} }),
        },
      },
      sessionId: "ses_retry",
      sessionDirectory: "C:/automation/run-retry",
      pollMs: 0,
      idleMs: 2,
      sleep: async () => {
        now += 3;
      },
      now: () => now,
    });

    expect(result).toEqual({ text: "recovered", error: null, reason: "completed" });
  });

  test("stops the engine session before returning stalled when its status is idle", async () => {
    let now = 0;
    let stopCalls = 0;
    let statusReads = 0;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({ data: [] }),
          status: async () => {
            statusReads += 1;
            return { data: { ses_stalled: { type: "idle" } } };
          },
        },
      },
      sessionId: "ses_stalled",
      sessionDirectory: "C:/automation/run-stalled",
      pollMs: 0,
      idleMs: 2,
      sleep: async () => {
        now += 3;
      },
      now: () => now,
      stopSession: async () => {
        stopCalls += 1;
      },
    });

    expect(result.reason).toBe("stalled");
    expect(stopCalls).toBe(1);
    expect(statusReads).toBe(2);
  });

  test("returns stalled when the engine status cannot be read", async () => {
    let now = 0;
    let stopCalls = 0;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({ data: [] }),
          status: async () => {
            throw new Error("engine unavailable");
          },
        },
      },
      sessionId: "ses_unavailable",
      sessionDirectory: "C:/automation/run-unavailable",
      pollMs: 0,
      idleMs: 2,
      sleep: async () => {
        now += 3;
      },
      now: () => now,
      stopSession: async () => {
        stopCalls += 1;
      },
    });

    expect(result.reason).toBe("stalled");
    expect(stopCalls).toBe(1);
  });

  test.each([MAX_SESSION_RETRY_ATTEMPTS, MAX_SESSION_RETRY_ATTEMPTS + 1, 9, 10, 11, 16])("后台快照发现重试 %i 次时中止，不依赖页面事件", async (attempt) => {
    let stopCalls = 0;
    const result = await waitForSessionCompletion({
      client: { session: {
        messages: async () => ({ data: [assistantMessage({ id: "m", text: "未完成" })] }),
        status: async () => ({ data: { memory: { type: "retry", attempt } } }),
      } },
      sessionId: "memory", sessionDirectory: "workspace", pollMs: 0, idleMs: 180000,
      sleep: async () => {}, now: () => 0,
      stopSession: async () => { stopCalls += 1; },
    });
    expect(stopCalls).toBe(1);
    expect(result.reason).toBe("error");
    expect(result.text).toBe("未完成");
    expect(result.error).toBeInstanceOf(Error);
    if (!(result.error instanceof Error)) throw new Error("expected error");
    expect(result.error.message).toContain("MW103050002");
  });

  test("持续生成超过 30 分钟仍完成，其他会话重试耗尽不会误中止目标", async () => {
    let now = 0;
    let stopCalls = 0;
    const result = await waitForSessionCompletion({
      client: { session: {
        messages: async () => ({ data: [assistantMessage({ id: "m", text: now > 1_800_000 ? "最终结果" : `进展 ${now}`,
          completed: now > 1_800_000 ? 1_800_001 : undefined })] }),
        status: async () => ({ data: { target: { type: now > 1_800_000 ? "idle" : "busy" }, other: { type: "retry", attempt: MAX_SESSION_RETRY_ATTEMPTS } } }),
      } },
      sessionId: "target", sessionDirectory: "workspace", pollMs: 1500, idleMs: 180000,
      sleep: async (ms) => { now += ms; }, now: () => now,
      stopSession: async () => { stopCalls += 1; },
    });
    expect(now).toBeGreaterThan(1_800_000);
    expect(result.reason).toBe("completed");
    expect(stopCalls).toBe(0);
  });

  test("未达统一重试上限和长工具等待可恢复，最终错误与用户停止直接返回", async () => {
    for (const error of [undefined, { name: "MessageAbortedError" }, { name: "APIError" }]) {
      let polls = 0;
      let stopped = false;
      const result = await waitForSessionCompletion({
        client: { session: {
          messages: async () => ({ data: ++polls < 4 ? [] : [assistantMessage({ id: "m", text: "完成", completed: 1, error })] }),
          status: async () => ({ data: { target: polls === 1 ? { type: "retry", attempt: MAX_SESSION_RETRY_ATTEMPTS - 1 } : { type: polls < 4 ? "busy" : "idle" } } }),
        } },
        sessionId: "target", sessionDirectory: "workspace", pollMs: 200000, idleMs: 180000,
        sleep: async () => {}, now: () => polls * 200000,
        stopSession: async () => { stopped = true; },
      });
      expect(result.reason).toBe(error ? "error" : "completed");
      expect(stopped).toBe(false);
    }
  });

  test("preserves the stalled result when stopping the engine session fails", async () => {
    let now = 0;
    const result = await waitForSessionCompletion({
      client: {
        session: {
          messages: async () => ({ data: [] }),
          status: async () => ({ data: { ses_stalled: { type: "idle" } } }),
        },
      },
      sessionId: "ses_stalled",
      sessionDirectory: "C:/automation/run-stalled",
      pollMs: 0,
      idleMs: 2,
      sleep: async () => {
        now += 3;
      },
      now: () => now,
      stopSession: async () => {
        throw new Error("session already stopped");
      },
    });

    expect(result.reason).toBe("stalled");
  });
});

describe("automation preparation reload policy", () => {
  test("an already registered per-prompt model does not require reload", () => {
    expect(automationPreparationNeedsReload({
      connectorRegistered: false,
      expertInstalled: false,
    })).toBe(false);
  });

  test("real runtime configuration changes still require reload", () => {
    expect(automationPreparationNeedsReload({
      connectorRegistered: true,
      expertInstalled: false,
    })).toBe(true);
  });
});

describe("automation session title", () => {
  test("档位随建会话落库，已建会话先登记归属再继续", () => {
    const created = automationRunnerSource.indexOf("const sessionId = created.id;");
    const recorded = automationRunnerSource.indexOf("sesId = sessionId;", created);
    const linked = automationRunnerSource.indexOf("await linkAutomationJobSession(", created);
    const mirror = automationRunnerSource.indexOf("setSessionPermissionMode(", created);
    expect(created).toBeGreaterThan(-1);
    expect(recorded).toBeGreaterThan(created);
    expect(linked).toBeGreaterThan(recorded);
    // 完全访问档位随 session.create 的 permission 一并写入（沙箱会话同口径，不再有可失败的
    // 单写），所以「建了会话却没落档位」的半成品不会出现；规则集镜像随后按新建会话 id 播种，
    // 未打开的作业会话据此判档并自动结算沙箱审批。
    expect(automationRunnerSource).toMatch(
      /job\.fullAccess \? \{ permission: sessionFullAccessRuleset\(\) \} : \{\}/,
    );
    expect(mirror).toBeGreaterThan(created);
  });
  test("uses the automation task name instead of an engine-generated title", () => {
    expect(automationRunnerSource).toMatch(
      /client\.session\.create\(\{[\s\S]*?directory,[\s\S]*?title: job\.name,/,
    );
  });
});
