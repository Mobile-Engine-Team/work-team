import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import type { UIMessage } from "ai";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT, ModerateClient, mockTransport, parseMafModelPolicy } from "@openwork/maf-shield";
import { readMafFacets } from "@openwork/maf-shield/host-contract";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import type { MafConfig } from "../maf/maf-runtime";
import { MafOutputController } from "../maf/session-output-gate";
import { applyMafBlockedParts, recordMafBlockedPart } from "../maf/maf-refusal-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import { beginSessionRun } from "../status/session-run-machine";
import { getSessionRecovery, useSessionRecoveryStore } from "../status/session-recovery-store";
import { consumeMafSelfAbort } from "../maf/maf-connection-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { reconcileTranscriptMessages } from "./transcript-reconcile";
import { gateActiveRunSnapshot } from "./snapshot-output-gate";

installLocalStorageMock();
const workspaceId = "maf-final-output";
const sessionId = "ses-maf-final";
const messageId = "msg_0123456789abFinalAssistant";
const generation = "msg_0123456789abFinalUser00000";
const partId = "prt-final";
const original = "已经流式展示的较长回答".repeat(6);
const refusal = MAF_FINAL_OUTPUT_BLOCKED_TEXT;
let restoreFetch: (() => void) | undefined;
const config: MafConfig = { enabled: true, mock: true, configured: false, scene: "", timeoutMs: 1000,
  failMode: "close", blockActions: { input: "block", output: "block", reasoning: "block" },
  facets: readMafFacets(() => undefined) };
const message = (text: string): UIMessage => ({ id: messageId, role: "assistant", parts: [{
  type: "text", text, state: "done", providerMetadata: { opencode: { partId } },
}] });
function controller(client = new ModerateClient({ transport: mockTransport() })) {
  const written: string[] = [];
  const instance = new MafOutputController(config, {
    writePartText: (_s, _m, _p, _r, text) => { written.push(text); },
    abort: () => { throw new Error("不应拦截终稿拒答"); },
    resolveProviderId: () => null, isBypassed: () => false,
    onDegraded: () => { throw new Error("不应因废弃的请求进入降级"); },
    persistBlocked: () => {}, showNotice: () => {},
  }, parseMafModelPolicy({ officialMaf: true }), client, []);
  return { instance, written };
}

beforeEach(() => {
  getReactQueryClient().clear();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
  consumeMafSelfAbort(workspaceId, sessionId);
  window.localStorage.clear();
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
});

test.each([false, true])("终稿拦截独立于流式门控，停止本轮且只请求一次取消（消息壳迟到：%s）", async shellLate => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, generation);
  let acknowledge: (() => void) | undefined;
  const cancelled = new Promise<void>(resolve => { acknowledge = resolve; });
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => {
    const request = input instanceof Request ? input : new Request(input);
    requests.push(`${request.method} ${new URL(request.url).pathname}`);
    await cancelled;
    return Response.json(true);
  });
  restoreFetch = () => fetch.mockRestore();
  const shell = () => applyEvent(entry, workspaceId, { type: "message.updated", properties: { info: {
    id: messageId, role: "assistant", sessionID: sessionId, parentID: generation, time: { created: 1 },
  } } });
  const blocked = () => applyEvent(entry, workspaceId, { type: "message.part.updated", properties: { part: {
    id: partId, type: "text", sessionID: sessionId, messageID: messageId, text: refusal, time: { start: 1, end: 2 },
  } } });
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [message(original)]);
  if (!shellLate) shell();
  blocked();
  if (shellLate) shell();
  blocked();
  expect(entry.mafController).toBeNull();
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({ phase: "stopping", terminationIntent: "policy-blocked", engineIdle: false });
  expect(consumeMafSelfAbort(workspaceId, sessionId)).toBe(true);
  acknowledge?.();
  await delay(30);
  expect(requests).toEqual([`POST /session/${sessionId}/abort`]);
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({ phase: "idle" });
  expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");
  blocked();
  await delay(10);
  expect(requests).toHaveLength(1);
  expect(activity.getRun(workspaceId, sessionId).phase).toBe("idle");
  expect(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId))?.find(m => m.id === messageId)?.parts[0]).toMatchObject({ text: refusal });
});

test.each([
  { name: "取消回执在途时换轮", idleFirst: false, accepted: true },
  { name: "引擎空闲先于取消回执，随后换轮", idleFirst: true, accepted: true },
  { name: "取消失败回执迟到时已换轮", idleFirst: false, accepted: false },
])("$name，旧拒答和旧回执都不能停止新一轮", async ({ idleFirst, accepted }) => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  const recovery = useSessionRecoveryStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  recovery.registerRun(workspaceId, sessionId, generation);
  let notifyRequested: (() => void) | undefined;
  let acknowledgeReply: (() => void) | undefined;
  const requested = new Promise<void>(resolve => { notifyRequested = resolve; });
  const reply = new Promise<void>(resolve => { acknowledgeReply = resolve; });
  const requests: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => {
    const request = input instanceof Request ? input : new Request(input);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path.endsWith("/abort")) {
      notifyRequested?.();
      await reply;
      return Response.json(accepted);
    }
    expect(path).toBe("/session/status");
    return Response.json({ [sessionId]: { type: "busy" } });
  });
  restoreFetch = () => fetch.mockRestore();
  const shell = () => applyEvent(entry, workspaceId, { type: "message.updated", properties: { info: {
    id: messageId, role: "assistant", sessionID: sessionId, parentID: generation, time: { created: 1 },
  } } });
  const blocked = () => applyEvent(entry, workspaceId, { type: "message.part.updated", properties: { part: {
    id: partId, type: "text", sessionID: sessionId, messageID: messageId, text: refusal, time: { start: 1, end: 2 },
  } } });
  shell();
  blocked();
  await requested;
  if (idleFirst) {
    applyEvent(entry, workspaceId, { type: "session.status", properties: { sessionID: sessionId, status: { type: "idle" } } });
    await delay(10);
    expect(activity.getRun(workspaceId, sessionId).phase).toBe("idle");
    expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("policy-blocked");
  }
  const nextGeneration = "msg_abcdef012345NextUser000000";
  activity.beginRun(workspaceId, sessionId, nextGeneration);
  activity.markRunSubmitted(workspaceId, sessionId, nextGeneration);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  recovery.registerRun(workspaceId, sessionId, nextGeneration);
  shell();
  blocked();
  acknowledgeReply?.();
  await delay(30);
  expect(requests.filter(request => request.startsWith("POST "))).toEqual([`POST /session/${sessionId}/abort`]);
  expect(activity.getRun(workspaceId, sessionId)).toMatchObject({
    generation: nextGeneration, engineIdle: false, terminationIntent: null, outputOutcome: "pending",
  });
  expect(getSessionRecovery(workspaceId, sessionId)).toMatchObject({ messageId: nextGeneration, phase: "active" });
});

test.each([
  { name: "上一轮的迟到拒答", role: "assistant", parentID: "old-user", text: refusal, end: 2 },
  { name: "用户输入同一句话", role: "user", parentID: generation, text: refusal, end: 2 },
  { name: "还没完成的文本片段", role: "assistant", parentID: generation, text: refusal, end: undefined },
  { name: "缺失轮次归属", role: "assistant", parentID: undefined, text: refusal, end: 2 },
  { name: "正常文本引用拒答话术", role: "assistant", parentID: generation, text: `提示为：${refusal}`, end: 2 },
  { name: "审核连接失败提示", role: "assistant", parentID: generation, text: "安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。", end: 2 },
])("$name 不按当前轮的内容拦截终止", async ({ role, parentID, text, end }) => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(true));
  restoreFetch = () => fetch.mockRestore();
  applyEvent(entry, workspaceId, { type: "message.updated", properties: { info: {
    id: messageId, sessionID: sessionId, role, parentID, time: { created: 1 },
  } } });
  applyEvent(entry, workspaceId, { type: "message.part.updated", properties: { part: {
    id: partId, messageID: messageId, sessionID: sessionId, type: "text", text, time: { start: 1, end },
  } } });
  await Promise.resolve();
  expect(activity.getRun(workspaceId, sessionId).terminationIntent).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("终稿拒答覆盖已展示前缀，在途审核和迟到原文不能恢复它", async () => {
  let resolveRequest: (() => void) | undefined;
  const base = mockTransport();
  const { instance, written } = controller(new ModerateClient({ transport: { async moderate(request) {
    await new Promise<void>(resolve => { resolveRequest = resolve; });
    return base.moderate(request);
  } } }));
  expect(instance.handleCumulative(sessionId, messageId, partId, false, original, false)).toBe("");
  await Promise.resolve();
  expect(resolveRequest).toBeDefined();
  const settled = instance.finalizeSession(sessionId);
  expect(instance.handleCumulative(sessionId, messageId, partId, false, refusal, true)).toBe(refusal);
  resolveRequest?.();
  await settled;
  expect(written).toEqual([]);
  expect(instance.handleCumulative(sessionId, messageId, partId, false, original, false)).toBe(refusal);
  expect(instance.handleDelta(sessionId, partId, "迟到增量")).toBe(true);
  await instance.finalizeSession(sessionId);
  expect(written).toEqual([]);
  instance.dispose();
});

test.each([false, true])("终帧在 run 仍活跃时替换较长正文（流式门控：%s）", async (streamEnabled) => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  const { instance } = controller();
  if (streamEnabled) {
    entry.mafController = instance;
    instance.handleCumulative(sessionId, messageId, partId, false, original, false);
    await instance.finalizeSession(sessionId);
  }
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [message(original)]);
  applyEvent(entry, workspaceId, { type: "message.part.updated", properties: { part: {
    type: "text", id: partId, sessionID: sessionId, messageID: messageId, text: refusal, time: { start: 1, end: 2 },
  } } });
  const messages = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId));
  expect(messages?.find(m => m.id === messageId)?.parts[0]).toMatchObject({ text: refusal });
  instance.dispose();
});

test("终稿拒答快照与缓存双向合并，不被旧原文或流式截断记录覆盖", () => {
  recordMafBlockedPart(workspaceId, sessionId, { messageId, partId, reasoning: false, revealedLength: 0 });
  for (const { current, snapshot } of [{ current: original, snapshot: refusal }, { current: refusal, snapshot: original }]) {
    const reconciled = reconcileTranscriptMessages({ currentMessages: [message(current)],
      snapshotMessages: [message(snapshot)], reason: "snapshot" });
    expect(applyMafBlockedParts(workspaceId, sessionId, reconciled)).toEqual([message(refusal)]);
  }
});

test("消息尚未完成但文本 part 已结束的快照能展示终稿拒答", () => {
  const { instance } = controller();
  instance.handleCumulative(sessionId, messageId, partId, false, original, false);
  const messages = gateActiveRunSnapshot({ controller: instance, sessionId, run: beginSessionRun(generation),
    rawMessages: [{ info: { id: messageId, role: "assistant", sessionID: sessionId, parentID: generation,
      time: { created: 1 }, agent: "build", mode: "build", modelID: "fixture", providerID: "fixture",
      path: { cwd: "/workspace", root: "/workspace" }, cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
      parts: [{ type: "text", id: partId, messageID: messageId, sessionID: sessionId, text: refusal, time: { start: 1, end: 2 } }] }],
    uiMessages: [message(refusal)],
  });
  expect(messages[0]?.parts[0]).toMatchObject({ text: refusal });
  instance.dispose();
});
