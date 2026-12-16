import { expect, test } from "bun:test";
import { waitForSessionCompletion, type CompletionMessage } from "./session-completion";

function answer(text: string, summary = false): CompletionMessage {
  return { info: { id: text, role: "assistant", finish: "stop", summary, time: { completed: 1 } }, parts: [{ type: "text", text }] };
}

test.each(["permission", "question"])("工具仍在运行时识别 %s，等待用户处理且不因停滞结束", async kind => {
  let polls = 0;
  let pending = true;
  let awaiting = 0;
  let cleared = 0;
  const result = await waitForSessionCompletion({
    client: {
      session: {
        messages: async () => ({ data: pending
          ? [{ info: { id: "tool", role: "assistant", time: { created: 1 } }, parts: [{ type: "tool" }] }]
          : [answer("完成")] }),
        status: async () => ({ data: { task: { type: "idle" } } }),
      },
      permission: { list: async () => ({ data: pending && kind === "permission" ? [{ sessionID: "task" }] : [] }) },
      question: { list: async () => ({ data: pending && kind === "question" ? [{ sessionID: "task" }] : [] }) },
    },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 3,
    sleep: async () => {
      polls += 1;
      if (polls >= 5) pending = false;
    },
    now: () => polls,
    stopSession: async () => { throw new Error("等待人工处理时不应停止"); },
    onAwaitingUser: () => { awaiting += 1; },
    onAwaitingUserCleared: () => { cleared += 1; },
  });
  expect(result.reason).toBe("completed");
  expect(result.text).toBe("完成");
  expect(awaiting).toBe(1);
  expect(cleared).toBe(1);
  expect(polls).toBeGreaterThanOrEqual(6);
});

test.each(["permission", "question"])("%s 不可读打断连续完成确认", async kind => {
  let polls = 0;
  const pending = async () => {
    if (polls === 2) throw new Error("无法读取待确认事项");
    return { data: [] };
  };
  const result = await waitForSessionCompletion({
    client: {
      session: { messages: async () => ({ data: [answer("完成")] }), status: async () => ({ data: {} }) },
      [kind]: { list: pending },
    },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => { polls++; }, now: () => polls,
  });
  expect(result.reason).toBe("completed");
  expect(polls).toBe(4);
});

test("其他会话的待确认事项不阻止当前自动化完成", async () => {
  const result = await waitForSessionCompletion({
    client: {
      session: { messages: async () => ({ data: [answer("完成")] }), status: async () => ({ data: {} }) },
      permission: { list: async () => ({ data: [{ sessionID: "other" }] }) },
      question: { list: async () => ({ data: [{ sessionID: "other" }] }) },
    },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => {}, now: () => 1,
  });
  expect(result.reason).toBe("completed");
});

test("已完成的中间回复不能在引擎仍运行时提前结束自动化", async () => {
  let polls = 0;
  const result = await waitForSessionCompletion({
    client: { session: {
      messages: async () => ({ data: [answer(++polls <= 2 ? "中间结果" : "最终结果")] }),
      status: async (): ReturnType<SessionCompletionClient["session"]["status"]> => ({ data: polls <= 2 ? { task: { type: "busy" } } : {} }),
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => {}, now: () => polls,
  });
  expect(result).toEqual({ text: "最终结果", error: null, reason: "completed" });
  expect(polls).toBe(4);
});

test("消息读取失败打断连续完成确认，不能把失败前后两份快照拼成完成", async () => {
  let polls = 0;
  await waitForSessionCompletion({
    client: { session: {
      messages: async () => { if (++polls === 2) throw new Error("断连"); return { data: [answer("完成")] }; },
      status: async () => ({ data: {} }),
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => {}, now: () => polls,
  });
  expect(polls).toBe(4);
});

test("压缩摘要不是任务最终结果，继续等后续助手回复", async () => {
  let polls = 0;
  const result = await waitForSessionCompletion({
    client: { session: {
      messages: async () => ({ data: [++polls <= 2 ? answer("压缩摘要", true) : answer("业务结果")] }),
      status: async () => ({ data: {} }),
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => {}, now: () => polls,
  });
  expect(result.text).toBe("业务结果");
  expect(polls).toBe(4);
});

test("引擎状态不可读时，旧完成消息不能代替本次运行已结束的证据", async () => {
  let polls = 0;
  let stopped = 0;
  const result = await waitForSessionCompletion({
    client: { session: {
      messages: async () => { polls++; return { data: [answer("旧结果")] }; },
      status: async () => { throw new Error("引擎不可读"); },
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 2,
    sleep: async () => {}, now: () => polls,
    stopSession: async () => { stopped++; },
  });
  expect(result.reason).toBe("stalled");
  expect(stopped).toBe(1);
});

test("同一回复内容仍变化时继续确认；状态读取失败也打断确认", async () => {
  let polls = 0;
  const result = await waitForSessionCompletion({
    client: { session: {
      messages: async () => {
        const message = answer(++polls === 1 ? "未写完" : "完整结果");
        message.info.id = "same-message";
        return { data: [message] };
      },
      status: async () => { if (polls === 3) throw new Error("断连"); return { data: {} }; },
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 100,
    sleep: async () => {}, now: () => polls,
  });
  expect(result).toEqual({ text: "完整结果", error: null, reason: "completed" });
  expect(polls).toBe(5);
});

test("压缩后停滞时保留业务回复，不能把摘要作为运行结果", async () => {
  let polls = 0;
  const result = await waitForSessionCompletion({
    client: { session: {
      messages: async () => { polls++; return { data: [answer("业务进度"), answer("内部压缩内容", true)] }; },
      status: async () => ({ data: {} }),
    } },
    sessionId: "task", sessionDirectory: "workspace", pollMs: 0, idleMs: 2,
    sleep: async () => {}, now: () => polls,
  });
  expect(result).toEqual({ text: "业务进度", error: null, reason: "stalled" });
});
