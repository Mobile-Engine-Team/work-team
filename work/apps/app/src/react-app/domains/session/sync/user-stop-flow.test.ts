import { interventionAbortFromSnapshot } from "./intervention-abort-attribution";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { AssistantMessage } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import { installLocalStorageMock } from "@/test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { clearSessionAbortReason, forgetStoppedTurns, isSessionIntervention, readInterventionTurns, markSessionAbortReason } from "../status/session-abort-reason";
import { useSessionActivityStore } from "../status/session-activity-store";
import { opencodeMessageMetadata } from "./opencode-message-metadata";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { messagesToUIMessages, parseSessionFailureMetadata } from "./usechat-adapter";

const workspaceId = "ws-user-stop-flow";
const sessionId = "ses-user-stop-flow";
const generation = "msg-user-stop-flow";
const info: AssistantMessage = {
  id: "assistant-user-stop-flow", role: "assistant", sessionID: sessionId,
  parentID: generation, time: { created: 10, completed: 20 },
  agent: "build", mode: "build", modelID: "model", providerID: "provider",
  path: { cwd: "/workspace", root: "/workspace" }, cost: 0,
  tokens: { input: 1, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
  error: { name: "MessageAbortedError", data: { message: "Aborted" } },
};
function failure(messages: UIMessage[]) {
  return messages.flatMap(message => message.parts).flatMap(part => {
    if (part.type !== "text") return [];
    const metadata = parseSessionFailureMetadata(part.providerMetadata?.sessionFailure);
    return metadata ? [metadata] : [];
  })[0];
}
let restoreFetch: (() => void) | undefined;
let restoreStorage: (() => void) | undefined;
afterEach(() => { restoreFetch?.(); restoreFetch = undefined; restoreStorage?.(); });
beforeEach(() => {
  restoreStorage = installLocalStorageMock().restore;
  clearSessionAbortReason(workspaceId, sessionId);
  getReactQueryClient().clear();
});

test("人工介入的主动停止跨下一轮和快照重建保留归因，不污染其他轮次", () => {
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  clearSessionAbortReason(workspaceId, sessionId);
  const snapshot = [{ info, parts: [] }];
  expect(failure(messagesToUIMessages(snapshot, { workspaceId }))?.abortReason).toBe("user-stop");
  expect(failure(messagesToUIMessages(snapshot, { workspaceId }))?.intervened).toBe(true);
  expect(failure(messagesToUIMessages([{ info: { ...info, parentID: "another-turn" }, parts: [] }], { workspaceId }))?.identity).toBe("sessionInterrupted");
  expect(failure(messagesToUIMessages(snapshot, { workspaceId: "another-workspace" }))?.identity).toBe("sessionInterrupted");
  forgetStoppedTurns(workspaceId, sessionId);
  expect(readInterventionTurns(workspaceId, sessionId).includes(generation)).toBe(false);
});

test("主动停止的重复实时事件不标记会话报错，快照与实时归因一致", () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  for (let i = 0; i < 2; i++) {
    applyEvent(entry, workspaceId, { type: "session.error", properties: { sessionID: sessionId, error: info.error } });
  }
  expect(activity.getSessionError(workspaceId, sessionId)).toBeNull();
  expect(failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])?.identity).toBe("sessionUserStopped");
});

test("普通停止重复投递的中止事件不会把卡片覆盖成执行已中断", () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  useSessionActivityStore.getState().beginRun(workspaceId, sessionId, generation);
  // 普通停止只记原因、不带介入手势；引擎对同一次停止会重复发 session.error。
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation });
  for (let i = 0; i < 2; i++) {
    applyEvent(entry, workspaceId, { type: "session.error", properties: { sessionID: sessionId, error: info.error } });
  }
  const metadata = failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
  expect(metadata?.identity).toBe("sessionUserStopped");
  expect(metadata?.abortReason).toBe("user-stop");
});

test("用户主动停止的轮次在快照重建后仍保留 A1，不回落成执行已中断", () => {
  // 切换任务或重新打开后内存中的中止原因已清，只剩按轮次持久化的用户停止账本。
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation });
  clearSessionAbortReason(workspaceId, sessionId);

  const metadata = failure(messagesToUIMessages([{ info, parts: [] }], { workspaceId }));
  expect(metadata?.identity).toBe("sessionUserStopped");
  expect(metadata?.abortReason).toBe("user-stop");
  expect(metadata?.intervened).toBeUndefined();
});

test("普通停止保留原来的报错状态和中止卡，不登记人工介入", async () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation });
  expect(readInterventionTurns(workspaceId, sessionId).includes(generation)).toBe(false);
  applyEvent(entry, workspaceId, { type: "session.error", properties: { sessionID: sessionId, error: info.error } });
  await Bun.sleep(30);
  expect(activity.getSessionError(workspaceId, sessionId)).not.toBeNull();
  const metadata = failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? []);
  expect(metadata?.identity).toBe("sessionUserStopped");
  expect(metadata?.intervened).toBeUndefined();
  const snapshot = failure(messagesToUIMessages([{ info, parts: [] }], { workspaceId }));
  expect(snapshot?.identity).toBe("sessionUserStopped");
  expect(snapshot?.intervened).toBeUndefined();
});


test("轮次身份缺失仍保留介入手势，但不写入虚构轮次", () => {
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation: null, intervention: true });
  expect(isSessionIntervention(workspaceId, sessionId, null)).toBe(true);
  expect(isSessionIntervention(workspaceId, sessionId, "next-run")).toBe(false);
  expect(readInterventionTurns(workspaceId, sessionId)).toEqual([]);
});

test("服务端新轮次未清理会话标记时，真实中断不能继承旧介入", async () => {
  mockSnapshot(false, true);
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, "next-run");
  applyEvent(entry, workspaceId, { type: "session.error", properties: { sessionID: sessionId, error: info.error } });
  await Bun.sleep(30);
  expect(activity.getSessionError(workspaceId, sessionId)).not.toBeNull();
  expect(failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])?.identity).toBe("sessionInterrupted");
  expect(failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])?.intervened).toBeUndefined();
});

test("续跑用户帧迁移轮次后，人工介入与助手 parentID 匹配", () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, "msg-001");
  applyEvent(entry, workspaceId, { type: "message.updated", properties: { info: {
    id: "msg-002", role: "user", sessionID: sessionId, time: { created: 11 },
  } } });
  const continuedGeneration = activity.getRun(workspaceId, sessionId).generation;
  expect(continuedGeneration).toBe("msg-002");
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation: continuedGeneration, intervention: true });
  expect(failure(messagesToUIMessages([{ info: { ...info, parentID: "msg-002" }, parts: [] }], { workspaceId }))?.intervened).toBe(true);
});

test("同一快照的多个中止消息只读取一次介入账本", () => {
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  const read = spyOn(window.localStorage, "getItem");
  try {
    const messages = messagesToUIMessages([
      { info, parts: [] },
      { info: { ...info, id: "another-assistant" }, parts: [] },
    ], { workspaceId });
    expect(failure(messages)?.intervened).toBe(true);
    expect(read.mock.calls.filter(([key]) => key.startsWith("mobilework.intervention-turns.")).length).toBe(1);
  } finally {
    read.mockRestore();
  }
});


test("无 window 环境写入和清理归因不产生存储异常", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Reflect.deleteProperty(globalThis, "window");
  const warning = spyOn(console, "warn");
  try {
    markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
    expect(isSessionIntervention(workspaceId, sessionId, generation)).toBe(true);
    expect(readInterventionTurns(workspaceId, sessionId)).toEqual([]);
    forgetStoppedTurns(workspaceId, sessionId);
    expect(warning).not.toHaveBeenCalled();
  } finally {
    warning.mockRestore();
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
  }
});


test("介入停止结算清空 generation 后，重复中止事件不能覆盖同一助手消息的归因", async () => {
  mockSnapshot(false);
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  getReactQueryClient().setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [
    { id: generation, role: "user", parts: [{ type: "text", text: "长任务" }] },
    { id: info.id, role: "assistant", parts: [{ type: "text", text: "已生成内容" }], metadata: opencodeMessageMetadata(info) },
  ]);
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  const event = { type: "session.error", properties: { sessionID: sessionId, error: info.error } };
  applyEvent(entry, workspaceId, event);
  activity.markRunUserStopped(workspaceId, sessionId);
  activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
  activity.completeRun(workspaceId, sessionId, generation);
  expect(activity.getRun(workspaceId, sessionId).generation).toBeNull();
  clearSessionAbortReason(workspaceId, sessionId);
  applyEvent(entry, workspaceId, event);
  await Bun.sleep(30);
  expect(activity.getSessionError(workspaceId, sessionId)).toBeNull();
  const messages = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
  expect(failure(messages)?.intervened).toBe(true);
  expect(messages.filter(message => message.id.startsWith("session-error:")).length).toBe(1);

  // 新用户消息尚未拿到助手输出，也不能借用上一条助手消息隐藏本轮真实中断。
  restoreFetch?.();
  mockSnapshot(false, true);
  getReactQueryClient().setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [
    ...messages, { id: "next-user", role: "user", parts: [{ type: "text", text: "新任务" }] },
  ]);
  applyEvent(entry, workspaceId, event);
  await Bun.sleep(30);
  expect(activity.getSessionError(workspaceId, sessionId)).not.toBeNull();
});


function mockSnapshot(busy: boolean, nextUser = busy) {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = input instanceof Request ? input.url : String(input);
    return Response.json(url.includes("/status") ? { [sessionId]: { type: busy ? "busy" : "idle" } } : [
      { info: { id: generation, role: "user" }, parts: [] }, { info, parts: [] },
      ...(nextUser ? [{ info: { id: "next-user", role: "user" }, parts: [] }] : []),
    ]);
  });
  restoreFetch = () => fetch.mockRestore();
}

test("补充消息已运行且 generation 为空时，迟到中止经对账归到旧助手", async () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.removeSession(workspaceId, sessionId);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  expect(activity.getRun(workspaceId, sessionId).generation).toBeNull();
  markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation, intervention: true });
  clearSessionAbortReason(workspaceId, sessionId);
  getReactQueryClient().setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [
    { id: generation, role: "user", parts: [] },
    { id: info.id, role: "assistant", parts: [], metadata: opencodeMessageMetadata(info) },
    { id: "next-user", role: "user", parts: [] },
  ]);
  mockSnapshot(true);
  applyEvent(entry, workspaceId, { type: "session.error", properties: { sessionID: sessionId, error: info.error } });
  await Bun.sleep(30);
  expect(activity.getSessionError(workspaceId, sessionId)).toBeNull();
  expect(activity.getRun(workspaceId, sessionId).phase).toBe("running");
  expect(failure(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [])?.intervened).toBe(true);
});


test("服务端新助手真实中断不能被历史介入遮蔽", () => {
  expect(interventionAbortFromSnapshot([
    { info }, { info: { ...info, id: "new-assistant", parentID: "next-user" } },
  ], { type: "busy" }, [generation])).toBeNull();
});

test("服务端对账无中止事实时保留未知中断，不猜成介入", () => {
  const { error, ...completed } = info;
  expect(interventionAbortFromSnapshot([{ info: completed }], { type: "busy" }, [generation])).toBeNull();
});
