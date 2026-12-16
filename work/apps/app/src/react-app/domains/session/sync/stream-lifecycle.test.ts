import { afterEach, beforeEach, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT, ModerateClient, mockTransport, parseMafModelPolicy } from "@openwork/maf-shield";
import { readMafFacets } from "@openwork/maf-shield/host-contract";
import type { OpencodeEvent } from "@/app/types";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { MafOutputController } from "../maf/session-output-gate";
import { useSessionActivityStore } from "../status/session-activity-store";
import { useSessionRecoveryStore } from "../status/session-recovery-store";
import { applyEvent, ensureMafController } from "./event-router";
import { clearTrackedSession, makeSyncEntry, trackSessionOnEntry } from "./sync-registry";
import { sessionRunFinalizer } from "./session-run-finalizer";
import { disposeStreamResources, finishSessionStream, sessionStreamScope } from "./stream-lifecycle";
import { permissionKey, transcriptKey, type SyncEntry } from "./sync-types";

const workspaceId = "stream-lifecycle";
const sessionId = "session-a";
const generation = "msg_0123456789abABCDEFGHIJKLMN";
let entry: SyncEntry;
let windowMock: MockHandle;
let nextFrame = 0;
const frames = new Map<number, FrameRequestCallback>();
const cancelled: number[] = [];
const activity = () => useSessionActivityStore.getState();
const transcript = (id = sessionId) => getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, id));
const event = (type: string, properties: OpencodeEvent["properties"]) => applyEvent(entry, workspaceId, { type, properties });
const delta = (text: string, id = sessionId, partID = "part") => event("message.part.delta", {
  sessionID: id, messageID: "assistant", partID, delta: text,
});
function seed(id = sessionId) {
  entry.trackedSessionRefs.set(id, 1);
  getReactQueryClient().setQueryData<UIMessage[]>(transcriptKey(workspaceId, id), [{
    id: "assistant", role: "assistant", parts: [{ type: "text", text: "前缀", providerMetadata: { opencode: { partId: "part" } } }],
  }]);
}
function begin(runGeneration = generation, id = sessionId) {
  activity().beginRun(workspaceId, id, runGeneration);
  activity().markRunSubmitted(workspaceId, id, runGeneration);
}
function attachMaf(client = new ModerateClient({ transport: mockTransport() })) {
  const writes: string[] = [];
  entry.mafController = new MafOutputController({
    enabled: true, mock: true, configured: false, scene: "", timeoutMs: 1000,
    failMode: "close", blockActions: { input: "block", output: "block", reasoning: "block" },
    facets: readMafFacets(() => undefined),
  }, {
    captureSession: (id) => {
      const scope = entry.streamScopes.get(id) ?? sessionStreamScope(entry, id);
      const generation = activity().getRun(workspaceId, id).generation;
      return () => scope.active && (activity().getRun(workspaceId, id).generation === generation
        || activity().getRun(workspaceId, id).phase === "idle");
    },
    writePartText: (_s, _m, _p, _r, text) => { writes.push(text); },
    abort: () => {}, resolveProviderId: () => null, isBypassed: () => false,
    onDegraded: () => {}, persistBlocked: () => {}, showNotice: () => {},
  }, parseMafModelPolicy({ officialMaf: true }), client, []);
  return { controller: entry.mafController, writes };
}

beforeEach(() => {
  frames.clear(); cancelled.length = 0;
  windowMock = installLocalStorageMock({
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: (id: number) => { cancelled.push(id); },
  });
  getReactQueryClient().clear();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
  entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.refs = 1;
  seed();
});
afterEach(() => {
  disposeStreamResources(entry);
  for (const timer of entry.retainedSessionTimers.values()) clearTimeout(timer);
  getReactQueryClient().clear();
  useSessionRecoveryStore.getState().reset();
  windowMock.restore();
});

test("声明丢失的普通增量不持有原文，权威累计帧到达后正文完整", () => {
  for (let i = 0; i < 100; i++) delta("x".repeat(4096), sessionId, "unknown");
  entry.flushDeltasNow?.();
  expect(entry.deltaFlushBuffer).toEqual([]);
  expect(transcript()?.[0]?.parts).toHaveLength(1);
  event("message.part.updated", { part: {
    id: "unknown", type: "reasoning", text: "完整思考", sessionID: sessionId, messageID: "assistant",
  } });
  expect(transcript()?.[0]?.parts[1]).toMatchObject({ type: "reasoning", text: "完整思考" });
});

test.each(["completed", "user-stopped", "interrupted"])("%s 收尾先提交尾部，取消帧并拒绝迟到增量", async outcome => {
  begin();
  delta("尾部");
  const staleFrame = [...frames.values()][0]!;
  if (outcome === "completed") activity().markAssistantCompleted(workspaceId, sessionId, generation);
  else if (outcome === "user-stopped") activity().markRunUserStopped(workspaceId, sessionId);
  else activity().markRunInterrupted(workspaceId, sessionId, generation);
  activity().setRunStatus(workspaceId, sessionId, { type: "idle" });
  await sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀尾部" });
  expect(entry.deltaFlushBuffer).toEqual([]);
  expect(entry.cancelDeltaFlush).toBeNull();
  expect(cancelled).toHaveLength(1);
  delta("迟到"); staleFrame(0);
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀尾部" });
  expect(entry.deltaFlushBuffer).toEqual([]);
});

test("普通失败同样提交已收到的尾部并释放缓冲", async () => {
  begin(); delta("尾部");
  event("session.error", { sessionID: sessionId, error: { name: "UnknownError", data: { message: "provider exploded" } } });
  await Promise.resolve();
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀尾部" });
  expect(entry.deltaFlushBuffer).toEqual([]);
  delta("迟到");
  expect(entry.deltaFlushBuffer).toEqual([]);
});

test("最后引用退订后的保留期继续输出，实际回收只释放目标会话", () => {
  entry.trackedSessionRefs.clear();
  const release = trackSessionOnEntry(entry.input, entry, sessionId);
  seed("session-b");
  release(); release();
  delta("A"); delta("B", "session-b");
  clearTrackedSession(entry.input, entry, sessionId);
  entry.flushDeltasNow?.();
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀" });
  expect(transcript("session-b")?.[0]?.parts[0]).toMatchObject({ text: "前缀B" });
  expect(entry.streamScopes.has(sessionId)).toBe(false);
  expect(entry.retainedSessionTimers.has(sessionId)).toBe(false);
});

test("删除清理文本、工具与门控，旧引用释放及回调不能复活会话", () => {
  const release = trackSessionOnEntry(entry.input, entry, sessionId);
  delta("尾部");
  event("session.next.tool.input.delta", { sessionID: sessionId, assistantMessageID: "assistant", callID: "call", delta: "{" });
  const staleFrame = [...frames.values()][0]!;
  event("session.deleted", { sessionID: sessionId });
  release(); delta("迟到"); staleFrame(0);
  expect(entry.streamScopes.size).toBe(0);
  expect(entry.deltaFlushBuffer).toEqual([]);
  expect(entry.toolInputDeltaFlushBuffer).toEqual([]);
  expect(entry.retainedSessionTimers.size).toBe(0);
  expect(transcript()).toBeUndefined();
});

test("销毁后的旧帧和新事件不能重建已移除的缓存", async () => {
  delta("尾部");
  const staleFrame = [...frames.values()][0]!;
  disposeStreamResources(entry);
  getReactQueryClient().clear();
  staleFrame(0); delta("迟到");
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(transcript()).toBeUndefined();
  expect(entry.streamScopes.size).toBe(0);
  expect(entry.cancelDeltaFlush).toBeNull();
  expect(entry.deltaFlushBuffer).toEqual([]);
});

test("排帧后切入后台仍由定时兜底提交，迟到帧不会重复追加", async () => {
  delta("尾部");
  const staleFrame = [...frames.values()][0]!;
  await new Promise(resolve => setTimeout(resolve, 70));
  staleFrame(0);
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀尾部" });
  expect(entry.cancelDeltaFlush).toBeNull();
});

test("换代使旧增量失效，新一轮仍正常输出", () => {
  begin("old"); delta("旧尾部");
  begin("new");
  entry.flushDeltasNow?.();
  delta("新尾部"); entry.flushDeltasNow?.();
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀新尾部" });
});

test("审批期间 idle 不结束门控，退订回收也不丢审批", async () => {
  begin(); delta("等待前输出");
  event("permission.asked", { id: "permission", sessionID: sessionId, permission: "write", patterns: ["*"], metadata: {}, always: [] });
  event("session.idle", { sessionID: sessionId });
  await Promise.resolve();
  clearTrackedSession(entry.input, entry, sessionId);
  expect(entry.streamScopes.get(sessionId)?.phase).toBe("open");
  expect(getReactQueryClient().getQueryData<unknown[]>(permissionKey(workspaceId, sessionId))).toHaveLength(1);
  entry.flushDeltasNow?.();
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀等待前输出" });
});

test("误判中断后同代真实输出仍能恢复", async () => {
  begin(); delta("A");
  useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, generation);
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");
  activity().markRunInterrupted(workspaceId, sessionId, generation);
  await sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
  // 模拟恢复控制面仍确认 paused/interrupted；仅这条权威记录允许同代翻案。
  useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, generation);
  useSessionRecoveryStore.getState().markPaused(workspaceId, sessionId, generation, "interrupted");
  delta("恢复"); entry.flushDeltasNow?.();
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "前缀A恢复" });
  expect(activity().getRun(workspaceId, sessionId).outputOutcome).toBe("pending");
});

test("完成等待审核尾部，退订或换代后旧审核不可回写或清理新缓冲", async () => {
  begin("old");
  let resolveRequest: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { resolveRequest = resolve; });
  const base = mockTransport();
  const { controller, writes } = attachMaf(new ModerateClient({ transport: { async moderate(request) {
    await barrier;
    return base.moderate(request);
  } } }));
  controller.handleCumulative(sessionId, "assistant", "part", false, "已收尾部", false);
  await Promise.resolve();
  const finished = finishSessionStream(entry, sessionId);
  expect(entry.streamScopes.get(sessionId)?.phase).toBe("draining");
  begin("new");
  resolveRequest?.(); await finished;
  expect(writes).toEqual([]);
  expect(sessionStreamScope(entry, sessionId).generation).toBe("new");
  expect(sessionStreamScope(entry, sessionId).phase).toBe("open");
});

test("完成会揭示审核通过的尾部，随后释放所有门控原文", async () => {
  begin();
  const { controller, writes } = attachMaf();
  controller.handleCumulative(sessionId, "assistant", "part", false, "审核尾部", false);
  await finishSessionStream(entry, sessionId);
  expect(writes.at(-1)).toBe("审核尾部");
  // 通过公开行为验证释放：同 id 在新轮次按新基线建门控，不复用旧累计正文。
  begin("next"); sessionStreamScope(entry, sessionId);
  controller.handleCumulative(sessionId, "assistant", "part", false, "新", true);
  await controller.finalizeSession(sessionId);
  expect(writes.at(-1)).toBe("新");
});

test("销毁后同工作区重建同步器，旧收尾单飞不会劫持新同步器", async () => {
  begin();
  let release: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const base = mockTransport();
  const { controller } = attachMaf(new ModerateClient({ transport: {
    async moderate(request) { await barrier; return base.moderate(request); },
  } }));
  controller.handleCumulative(sessionId, "assistant", "part", false, "尾部", true);
  activity().markAssistantCompleted(workspaceId, sessionId, generation);
  activity().setRunStatus(workspaceId, sessionId, { type: "idle" });
  const oldTask = sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
  disposeStreamResources(entry);
  entry = makeSyncEntry(entry.input);
  seed();
  const newTask = sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
  expect(newTask).not.toBe(oldTask);
  await newTask;
  expect(activity().getRun(workspaceId, sessionId).phase).toBe("idle");
  release?.(); await oldTask;
});

test("未订阅会话的全局 idle 不分配可保留缓冲", async () => {
  for (let i = 0; i < 100; i++) event("session.idle", { sessionID: `untracked-${i}` });
  await Promise.resolve(); await Promise.resolve();
  expect(entry.streamScopes.size).toBe(0);
});

test.each([false, true])("门控释放后终稿拒答不会被旧累计帧恢复（启用审核：%s）", async enabled => {
  begin();
  if (enabled) attachMaf();
  event("message.part.updated", { part: { id: "part", type: "text", text: MAF_FINAL_OUTPUT_BLOCKED_TEXT,
    sessionID: sessionId, messageID: "assistant", time: { start: 1, end: 2 } } });
  await finishSessionStream(entry, sessionId);
  event("message.part.updated", { part: { id: "part", type: "text", text: "不应恢复的原文",
    sessionID: sessionId, messageID: "assistant", time: { start: 1, end: 2 } } });
  await finishSessionStream(entry, sessionId);
  expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: MAF_FINAL_OUTPUT_BLOCKED_TEXT });
});

test("配置请求在销毁后返回，不安装审核控制器或监听", async () => {
  let resolveConfig: ((value: unknown) => void) | undefined;
  const config = new Promise<unknown>(resolve => { resolveConfig = resolve; });
  const installed: string[] = [];
  const bridge = installLocalStorageMock({
    __MOBILEWORK__: { invoke: (action: string) => action === "maf:config" ? config : Promise.resolve({ models: [] }) },
    addEventListener: (event: string) => { installed.push(event); }, removeEventListener: () => {},
  });
  try {
    const ready = ensureMafController(entry, workspaceId);
    disposeStreamResources(entry);
    resolveConfig?.({ enabled: true, mock: true, facets: readMafFacets(() => undefined) });
    await ready;
    expect(entry.mafController).toBeNull();
    expect(installed).toEqual([]);
    expect(entry.mafPolicyUnsubscribe).toBeNull();
    expect(entry.mafIdentityUnsubscribe).toBeNull();
  } finally { bridge.restore(); }
});

test("审核收尾中到达累计终帧和新 part：全部审完后统一结算，不抢先释放", async () => {
  begin();
  let release: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const base = mockTransport();
  const { controller, writes } = attachMaf(new ModerateClient({ transport: {
    async moderate(request) { await barrier; return base.moderate(request); },
  } }));
  controller.handleCumulative(sessionId, "assistant", "part", false, "前缀", false);
  activity().markAssistantCompleted(workspaceId, sessionId, generation);
  activity().setRunStatus(workspaceId, sessionId, { type: "idle" });
  const finished = sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
  await Promise.resolve();
  for (const [id, text] of [["part", "前缀补齐"], ["late-part", "最后一段"]]) {
    event("message.part.updated", { part: { id, type: "text", text,
      sessionID: sessionId, messageID: "assistant", time: { start: 1, end: 2 } } });
  }
  expect(entry.streamScopes.get(sessionId)?.phase).toBe("draining");
  release?.(); await finished;
  expect(writes).toContain("前缀补齐");
  expect(writes).toContain("最后一段");
  expect(activity().getRun(workspaceId, sessionId).phase).toBe("idle");
  expect(entry.streamScopes.get(sessionId)?.phase).toBe("closed");
});

test("失败归零运行身份后，真实审核控制器仍揭示已收到的安全尾部", async () => {
  const bridge = installLocalStorageMock({
    __MOBILEWORK__: { invoke: async (action: string) => action === "maf:config"
      ? { enabled: true, mock: true, facets: readMafFacets(() => undefined) } : { models: [] } },
    addEventListener: () => {}, removeEventListener: () => {},
  });
  try {
    await ensureMafController(entry, workspaceId);
    expect(entry.mafController).not.toBeNull();
    begin();
    event("message.part.updated", { part: { id: "part", type: "text", text: "审核安全尾部",
      sessionID: sessionId, messageID: "assistant" } });
    event("session.error", { sessionID: sessionId, error: { name: "UnknownError", data: { message: "provider exploded" } } });
    await finishSessionStream(entry, sessionId);
    expect(transcript()?.[0]?.parts[0]).toMatchObject({ text: "审核安全尾部" });
    expect(entry.streamScopes.get(sessionId)?.phase).toBe("closed");
  } finally { disposeStreamResources(entry); bridge.restore(); }
});
