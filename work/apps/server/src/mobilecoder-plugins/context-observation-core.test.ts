import { expect, test } from "bun:test";
import { createContextObservation } from "./context-observation-core.js";

test("分类元数据随实际调用传给本机代理，保留既有追踪头", () => {
  const observer = createContextObservation();
  observer.config({ mcp: { "办公连接器": {}, "browser-agent": {} } });
  const output: { headers: Record<string, string> } = { headers: { traceparent: "trace" } };
  observer.headers({ sessionID: "s", agent: "团队负责人", message: { id: "u" } }, output);
  expect(output.headers.traceparent).toBe("trace");
  expect(output.headers["x-session-id"]).toBe("s");
  expect(output.headers["x-msg-id"]).toBe("u");
  expect(decodeURIComponent(output.headers["x-mw-context-agent"])).toBe("团队负责人");
  expect(JSON.parse(decodeURIComponent(output.headers["x-mw-context-mcp"]))).toEqual(["办公连接器", "browser-agent"]);
  observer.config({});
  observer.headers({ sessionID: "child", agent: "compaction" }, output);
  expect(decodeURIComponent(output.headers["x-mw-context-mcp"])).toBe("[]");
  expect(output.headers["x-session-id"]).toBe("child");
});

function observeSession(
  observer: ReturnType<typeof createContextObservation>,
  type: "session.created" | "session.updated" | "session.deleted",
  info: Record<string, unknown>,
): void {
  observer.event({ event: { type, properties: { info } } });
}

function observeUserMessage(
  observer: ReturnType<typeof createContextObservation>,
  sessionID: string,
  messageID: string,
): void {
  observer.event({
    event: { type: "message.updated", properties: { info: { id: messageID, sessionID, role: "user" } } },
  });
}

function observeAssistantMessage(
  observer: ReturnType<typeof createContextObservation>,
  sessionID: string,
  messageID: string,
  parentID: string,
): void {
  observer.event({
    event: {
      type: "message.updated",
      properties: { info: { id: messageID, sessionID, role: "assistant", parentID } },
    },
  });
}

function observeTaskPart(
  observer: ReturnType<typeof createContextObservation>,
  sessionID: string,
  messageID: string,
  childSessionID: string,
): void {
  observer.event({
    event: {
      type: "message.part.updated",
      properties: {
        part: {
          id: `prt_${messageID}`,
          sessionID,
          messageID,
          type: "tool",
          tool: "task",
          state: { status: "running", input: {}, metadata: { sessionId: childSessionID }, time: { start: 1 } },
        },
      },
    },
  });
}

function headersFor(
  observer: ReturnType<typeof createContextObservation>,
  sessionID: string,
  message?: { id?: string; system?: string },
): Record<string, string> {
  const output = { headers: {} as Record<string, string> };
  observer.headers({ sessionID, agent: "build", message }, output);
  return output.headers;
}

test("引擎运行时 agent 是 Agent.Info 对象：归一成 agent id 再编码", () => {
  const observer = createContextObservation();
  const output = { headers: {} as Record<string, string> };
  observer.headers(
    { sessionID: "s", agent: { id: "title", name: "标题" }, message: { id: "u" } },
    output,
  );
  expect(decodeURIComponent(output.headers["x-mw-context-agent"])).toBe("title");
});

test("子代理请求的 x-msg-id 取父会话当前轮用户消息 id，本会话轮锚单独保留", () => {
  const observer = createContextObservation();
  observeSession(observer, "session.created", { id: "root" });
  observeUserMessage(observer, "root", "msg_root_turn");
  observeSession(observer, "session.created", { id: "child", parentID: "root" });

  const headers = headersFor(observer, "child", { id: "msg_child_turn" });
  expect(headers["x-msg-id"]).toBe("msg_root_turn");
  expect(headers["x-mw-own-msg-id"]).toBe("msg_child_turn");
});

test("无 task 委派链接时回退父会话最近一条用户消息；孙会话取直接父会话", () => {
  const observer = createContextObservation();
  observeSession(observer, "session.created", { id: "root" });
  observeUserMessage(observer, "root", "msg_root_old");
  observeUserMessage(observer, "root", "msg_root_new");
  observeSession(observer, "session.created", { id: "child", parentID: "root" });
  observeUserMessage(observer, "child", "msg_child_turn");
  observeSession(observer, "session.created", { id: "grandchild", parentID: "child" });

  expect(headersFor(observer, "child", { id: "msg_child_step" })["x-msg-id"]).toBe("msg_root_new");
  expect(headersFor(observer, "grandchild", { id: "msg_grand_turn" })["x-msg-id"]).toBe("msg_child_turn");
});

test("父会话排队新消息时，子代理仍用 task 委派链接的父轮", () => {
  const observer = createContextObservation();
  observeSession(observer, "session.created", { id: "root" });
  observeUserMessage(observer, "root", "msg_root_turn");
  observeSession(observer, "session.created", { id: "child", parentID: "root" });
  // 委派发生在 root 的第一轮：task part 挂在 assistant 消息 a1 上，a1 的
  // parentID 就是轮锚 msg_root_turn。
  observeAssistantMessage(observer, "root", "msg_a1", "msg_root_turn");
  observeTaskPart(observer, "root", "msg_a1", "child");
  // 子代理运行期间父会话又收到一条排队消息：不能把子代理 token 串到新轮。
  observeUserMessage(observer, "root", "msg_root_next");

  const headers = headersFor(observer, "child", { id: "msg_child_step" });
  expect(headers["x-msg-id"]).toBe("msg_root_turn");
  expect(headers["x-mw-parent-msg-id"]).toBe("msg_root_turn");
  expect(headers["x-mw-own-msg-id"]).toBe("msg_child_step");
});

test("主会话仍用本次请求自己的用户消息 id", () => {
  const observer = createContextObservation();
  observeSession(observer, "session.created", { id: "root" });
  observeUserMessage(observer, "root", "msg_root_turn");

  const headers = headersFor(observer, "root", { id: "msg_root_turn" });
  expect(headers["x-msg-id"]).toBe("msg_root_turn");
  expect(headers["x-mw-own-msg-id"]).toBe("msg_root_turn");
});

test("内部会话标记随 metadata 注入本机代理头；会话删除后映射清空", () => {
  const observer = createContextObservation();
  observeSession(observer, "session.created", {
    id: "memory",
    metadata: { "mobilework.internal": "memory" },
  });
  expect(headersFor(observer, "memory", { id: "msg_mem" })["x-mw-context-internal"]).toBe("memory");

  observeSession(observer, "session.created", { id: "child", parentID: "root" });
  observeUserMessage(observer, "root", "msg_root_turn");
  expect(headersFor(observer, "child", { id: "msg_child" })["x-msg-id"]).toBe("msg_root_turn");
  observeSession(observer, "session.deleted", { id: "child" });
  expect(headersFor(observer, "child", { id: "msg_child" })["x-msg-id"]).toBe("msg_child");
});

test("会话状态丢失时，记忆整理提示词前缀作为请求级兜底", () => {
  const observer = createContextObservation();
  const headers = headersFor(observer, "memory-after-reload", {
    id: "msg_mem",
    system: "你是 MobileWork 的「对话记忆」整理器。基于【已有记忆】与【新增对话】，",
  });
  expect(headers["x-mw-context-internal"]).toBe("memory");
});
