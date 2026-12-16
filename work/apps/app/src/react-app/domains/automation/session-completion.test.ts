import { expect, test } from "bun:test";
import { waitForSessionCompletion, type SessionCompletionClient } from "./session-completion";

const client: SessionCompletionClient = { session: {
  messages: async () => ({ data: [{ info: { id: "m", role: "assistant", time: { completed: 1 } }, parts: [{ type: "text", text: "done" }] }] }),
  status: async () => ({ data: {} }),
} };
test("沙箱待审批一直等待，不因停滞结束，审批过后按完成收口", async () => {
  let tick = 0, calls = 0, stopped = 0, awaiting = 0, cleared = 0, pending = true;
  const result = await waitForSessionCompletion({ client, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 100,
    now: () => tick, sleep: async () => { tick += 1_000; if (tick > 5_000) pending = false; }, stopSession: async () => { stopped++; },
    pendingSandboxApproval: async () => { calls++; return pending; },
    onAwaitingUser: () => { awaiting++; },
    onAwaitingUserCleared: () => { cleared++; },
  });
  expect(result).toEqual({ reason: "completed", text: "done", error: null });
  expect(stopped).toBe(0);
  expect(awaiting).toBe(1);
  expect(cleared).toBe(1);
  expect(calls).toBeGreaterThan(1);
});
test("审批查询失败不能当作没有审批，即使消息显示完成也停止并报错", async () => {
  let tick = 0, stopped = 0;
  const result = await waitForSessionCompletion({ client, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 100,
    now: () => tick, sleep: async () => { tick++; }, stopSession: async () => { stopped++; },
    pendingSandboxApproval: async () => { throw new Error("snapshot unavailable"); },
  });
  expect(result.reason).toBe("error");
  expect(result.error).toBeInstanceOf(Error);
  expect(stopped).toBe(1);
  expect(tick).toBe(1);
});
test("没有沙箱审批时按完成回执收口，不误判失败", async () => {
  let tick = 0;
  const result = await waitForSessionCompletion({ client, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 100,
    now: () => tick, sleep: async () => { tick++; }, pendingSandboxApproval: async () => false,
  });
  expect(result).toEqual({ reason: "completed", text: "done", error: null });
});

const historyMessage = {
  info: { id: "old", role: "assistant", time: { completed: 1 } },
  parts: [{ type: "text", text: "old-run" }],
};

test("复用会话：基线之前的历史完成消息不算本次完成", async () => {
  let tick = 0;
  const historyOnly: SessionCompletionClient = { session: {
    messages: async () => ({ data: [historyMessage] }),
    status: async () => ({ data: {} }),
  } };
  const result = await waitForSessionCompletion({
    client: historyOnly, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 5,
    baselineMessageCount: 1, now: () => tick, sleep: async () => { tick += 1; },
  });
  expect(result.reason).toBe("stalled");
  expect(result.text).toBe("");
});

test("复用会话：基线之后的新回答正常收口，摘要取本次文本", async () => {
  let tick = 0;
  let visible = [historyMessage];
  const fresh = {
    info: { id: "new", role: "assistant", time: { completed: 2 } },
    parts: [{ type: "text", text: "new-run" }],
  };
  const growing: SessionCompletionClient = { session: {
    messages: async () => ({ data: visible }),
    status: async () => ({ data: {} }),
  } };
  const result = await waitForSessionCompletion({
    client: growing, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 1000,
    baselineMessageCount: 1, now: () => tick,
    sleep: async () => { tick += 1; if (tick === 2) visible = [historyMessage, fresh]; },
  });
  expect(result).toEqual({ reason: "completed", text: "new-run", error: null });
});

test("被新一轮取代：立即中止并判本次失败", async () => {
  let stopped = 0;
  const idle: SessionCompletionClient = { session: {
    messages: async () => ({ data: [] }),
    status: async () => ({ data: {} }),
  } };
  const result = await waitForSessionCompletion({
    client: idle, sessionId: "s", sessionDirectory: "D:/w", pollMs: 1, idleMs: 1000,
    shouldStop: () => true,
    stopSession: async () => { stopped += 1; },
    sleep: async () => {},
  });
  expect(stopped).toBe(1);
  expect(result.reason).toBe("error");
  expect(result.error).toBeTruthy();
});