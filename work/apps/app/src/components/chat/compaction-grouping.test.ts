import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { getCompactionProgressReason, getCompactionGroupPresentation, groupMessages, isCompactionMarker, isCompactionSummaryMessage, isMessageGroup } from "./utils";

const assistant = (id: string): UIMessage => ({
  id, role: "assistant", parts: [{ type: "text", text: "普通回复" }],
});
const summary = (id: string, completed = true): UIMessage => ({
  id, role: "assistant", parts: [{ type: "text", text: "内部摘要，禁止展示" }],
  metadata: { opencode: { summary: true, ...(completed ? { compacted: true } : {}) } },
});

describe("压缩完成事件与普通助手消息分开", () => {
  test("完成摘要有独立事件，不增加回复步骤、不吞后续回复", () => {
    const items = groupMessages([assistant("a1"), assistant("a2"), summary("s1"), assistant("a3")], "ready");
    expect(items.filter(isMessageGroup).map(g => g.messages.map(m => m.message.id))).toEqual([["a1", "a2"], ["a3"]]);
    expect(items.filter(isCompactionMarker).map(m => m.compaction.message.id)).toEqual(["s1"]);
    expect(items.filter(isMessageGroup).flatMap(g => g.messages).some(m => isCompactionSummaryMessage(m.message))).toBe(false);
  });
  test("摘要生成中不显示完成，收尾后原位出现一次完成标记", () => {
    const ongoing = groupMessages([assistant("a1"), summary("s1", false)], "streaming");
    expect(ongoing.filter(isCompactionMarker)).toHaveLength(0);
    expect(ongoing.filter(isMessageGroup).flatMap(g => g.messages).map(m => m.message.id)).toEqual(["a1"]);
    const completed = groupMessages([assistant("a1"), summary("s1")], "ready");
    expect(completed.filter(isCompactionMarker)).toHaveLength(1);
    expect(completed.filter(isMessageGroup).flatMap(g => g.messages).map(m => m.message.id)).toEqual(["a1"]);
  });
  test("连续压缩各留一个事件，没有空助手组", () => {
    const items = groupMessages([summary("s1"), summary("s2")], "ready");
    expect(items.filter(isCompactionMarker)).toHaveLength(2);
    expect(items.filter(isMessageGroup)).toHaveLength(0);
  });
  test("未压缩时分组保持原样", () => {
    const user: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "你好" }] };
    const items = groupMessages([user, assistant("a1"), assistant("a2")], "ready");
    expect(items).toHaveLength(2);
    expect(items.filter(isMessageGroup)[0].messages).toHaveLength(2);
    expect(items.filter(isCompactionMarker)).toHaveLength(0);
  });
});

test("压缩展示分组保留手动关联，自动压缩不继承之前的手动状态", () => {
  const manualRequest: UIMessage = { id: "manual-request", role: "user", parts: [{
    type: "text", text: "压缩", providerMetadata: { opencode: { manualCompaction: true } },
  }] };
  const manualSummary: UIMessage = { ...summary("manual-summary"), metadata: { opencode: { summary: true, compacted: true, compactionParentID: manualRequest.id } } };
  const autoSummary: UIMessage = { ...summary("auto-summary"), metadata: { opencode: { summary: true, compacted: true, compactionParentID: "auto-request" } } };
  const markers = groupMessages([manualRequest, manualSummary, assistant("continue"), autoSummary], "ready").filter(isCompactionMarker);
  expect(markers.map(item => item.mode)).toEqual(["manual", "auto"]);
  expect(groupMessages([assistant("a"), summary("unknown")], "ready").filter(isCompactionMarker)[0].mode).toBe("auto");
  const typed: UIMessage = { id: "typed", role: "user", parts: [{ type: "text", text: "/压缩" }] };
  const unrelated: UIMessage = { ...manualSummary, metadata: { opencode: { summary: true, compacted: true, compactionParentID: typed.id } } };
  expect(groupMessages([typed, unrelated], "ready").filter(isCompactionMarker)[0].mode).toBe("auto");
});

const replayUser = (id: string, created: number, text = '继续读取'): UIMessage => ({
  id, role: 'user', parts: [{ type: 'text', text }], metadata: { opencode: { created } },
});
const replayRequest: UIMessage = {
  id: 'auto-overflow', role: 'user', parts: [{ type: 'data-compaction', data: { auto: true, overflow: true } }],
};
const replaySummary: UIMessage = {
  ...summary('replay-summary'),
  metadata: { opencode: { summary: true, compacted: true, compactionParentID: replayRequest.id, completed: 2000 } },
};
const visibleUsers = (messages: UIMessage[]) => groupMessages(messages, 'ready').flatMap(item =>
  'message' in item && item.message.role === 'user' ? [item.message.id] : []);

test('超限自动压缩后紧随的重放气泡隐藏，保留原消息、完成分隔线和后续回复', () => {
  const messages = [replayUser('original', 1000), replayRequest, replaySummary, replayUser('replay', 2004), assistant('continued')];
  const before = JSON.stringify(messages);
  expect(visibleUsers(messages)).toEqual(['original']);
  expect(groupMessages(messages, 'ready').filter(isCompactionMarker)).toHaveLength(1);
  expect(groupMessages(messages, 'ready').filter(isMessageGroup).flatMap(group => group.messages.map(item => item.message.id))).toEqual(['continued']);
  expect(JSON.stringify(messages)).toBe(before);
  expect(visibleUsers(JSON.parse(before))).toEqual(['original']);
});

test('用户正常重发、排队消息、内容不同以及缺失关联均不隐藏', () => {
  const original = replayUser('original', 1000);
  expect(visibleUsers([original, replayUser('repeat', 1001)])).toEqual(['original', 'repeat']);
  expect(visibleUsers([original, replayRequest, replaySummary, replayUser('later', 4000)])).toEqual(['original', 'later']);
  expect(visibleUsers([original, replayRequest, replaySummary, replayUser('queued', 1900)])).toEqual(['original', 'queued']);
  expect(visibleUsers([original, replayRequest, replaySummary, replayUser('different', 2004, '新任务')])).toEqual(['original', 'different']);
  expect(visibleUsers([original, replaySummary, replayUser('unlinked', 2004)])).toEqual(['original', 'unlinked']);
  expect(visibleUsers([replayRequest, replaySummary, replayUser('no-source', 2004)])).toEqual(['no-source']);
  expect(visibleUsers([original, replayRequest, summary('pending', false), replayUser('pending', 2004)])).toEqual(['original', 'pending']);
  expect(visibleUsers([original, replayRequest, replaySummary, assistant('reply'), replayUser('after-reply', 2004)])).toEqual(['original', 'after-reply']);
});

test('附件不同或非超限压缩不隐藏；连续超限压缩仍保留最初用户消息', () => {
  const original = replayUser('original', 1000);
  const attached: UIMessage = { ...replayUser('attached', 2004), parts: [{ type: 'text', text: '继续读取' }, { type: 'file', url: 'file:///new.txt', mediaType: 'text/plain' }] };
  expect(visibleUsers([original, replayRequest, replaySummary, attached])).toEqual(['original', 'attached']);
  const normalRequest: UIMessage = { ...replayRequest, parts: [{ type: 'data-compaction', data: { auto: true, overflow: false } }] };
  expect(visibleUsers([original, normalRequest, replaySummary, replayUser('normal', 2004)])).toEqual(['original', 'normal']);
  expect(visibleUsers([original, replayRequest, replaySummary, replayUser('replay', 2004), replayRequest, replaySummary, replayUser('replay2', 2005)])).toEqual(['original']);
});


test('自动压缩续接只保留首段任务头部，压缩前工具段不显示空消息', () => {
  const messages = [replayUser('original', 1000), assistant('tools'), replayRequest, replaySummary, replayUser('replay', 2004), assistant('continued'), summary('second'), assistant('continued2')];
  const items = groupMessages(messages, 'ready');
  const presentation = items.flatMap((item, index) => isMessageGroup(item) ? [getCompactionGroupPresentation(items, index)] : []);
  expect(presentation).toEqual([
    { continuation: false, precedesAutoCompaction: true },
    { continuation: true, precedesAutoCompaction: true },
    { continuation: true, precedesAutoCompaction: false },
  ]);
  expect(items.filter(isCompactionMarker)).toHaveLength(2);
});

test('新用户消息、手动压缩和缺少前段回复均保留任务头部', () => {
  const manual: UIMessage = { id: 'manual', role: 'user', parts: [{ type: 'text', text: '压缩', providerMetadata: { opencode: { manualCompaction: true } } }] };
  const manualSummary: UIMessage = { ...summary('manual-summary'), metadata: { opencode: { summary: true, compacted: true, compactionParentID: 'manual' } } };
  for (const messages of [
    [assistant('first'), summary('auto'), replayUser('new', 5000), assistant('next')],
    [assistant('first'), manual, manualSummary, assistant('next')],
    [summary('auto'), assistant('next')],
  ]) {
    const items = groupMessages(messages, 'ready');
    expect(getCompactionGroupPresentation(items, items.length - 1).continuation).toBe(false);
  }
});

test("手动压缩请求仅从展示分组隐藏，普通同名文本和原始数据保留", () => {
  const manual: UIMessage = { id: "manual", role: "user", parts: [{
    type: "text", text: "压缩", providerMetadata: { opencode: { manualCompaction: true } },
  }] };
  const typed: UIMessage = { id: "typed", role: "user", parts: [{ type: "text", text: "压缩" }] };
  const messages = [typed, assistant("a"), manual, summary("pending", false)];
  const original = structuredClone(messages);
  const items = groupMessages(messages, "streaming");
  expect(items.flatMap(item => ("message" in item ? [item.message.id] : []))).toEqual(["typed"]);
  expect(items.filter(isCompactionMarker)).toHaveLength(0);
  expect(messages).toEqual(original);
});


describe("压缩开始事件缺失时仍按摘要事实展示进行态", () => {
  test("自动摘要在生成时展示压缩，完成后恢复普通活动提示", () => {
    expect(getCompactionProgressReason([assistant("a"), summary("s", false)], true)).toBe("auto");
    expect(getCompactionProgressReason([assistant("a"), summary("s")], true)).toBeNull();
    expect(getCompactionProgressReason([summary("s"), assistant("continued")], true)).toBeNull();
  });
  test("停止、失败或历史未完成摘要不能冒充当前压缩", () => {
    const pending = summary("s", false);
    expect(getCompactionProgressReason([pending], false)).toBeNull();
    expect(getCompactionProgressReason([pending, { id: "new", role: "user", parts: [] }], true)).toBeNull();
    for (const terminal of [{ errorName: "AbortError" }, { completed: 500 }, { finish: "error" }]) {
      expect(getCompactionProgressReason([{ ...pending, metadata: { opencode: { summary: true, ...terminal } } }], true)).toBeNull();
    }
  });
  test("手动关联与已有压缩态保留原展示方式", () => {
    const request: UIMessage = { id: "manual", role: "user", parts: [{ type: "text", text: "压缩", providerMetadata: { opencode: { manualCompaction: true } } }] };
    const pending = { ...summary("s", false), metadata: { opencode: { summary: true, compactionParentID: request.id } } };
    expect(getCompactionProgressReason([request, pending], true)).toBe("manual");
    expect(getCompactionProgressReason([], false, "manual")).toBe("manual");
    expect(getCompactionProgressReason([], true, "auto")).toBe("auto");
  });
});

test("失败或未产出摘要的手动压缩仍隔断自动压缩续接分组", () => {
  const manual: UIMessage = { id: "manual-failed", role: "user", parts: [{ type: "text", text: "/压缩", providerMetadata: { opencode: { manualCompaction: true } } }] };
  for (const between of [[], [summary("pending", false)]]) {
    const messages = [assistant("a"), summary("auto"), manual, ...between, assistant("b")];
    const before = structuredClone(messages);
    const items = groupMessages(messages, "ready");
    expect(getCompactionGroupPresentation(items, items.length - 1).continuation).toBe(false);
    expect(items.some(item => "message" in item && item.message.id === manual.id)).toBe(false);
    expect(messages).toEqual(before);
  }
});
