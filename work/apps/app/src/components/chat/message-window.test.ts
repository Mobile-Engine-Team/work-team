import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { createMessageGrouper, groupMessages } from "./utils";
import { messageWindowRange } from "./virtual-message-list";
import { createMessageViewState } from "./message-view-state";

const user = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });
const assistant = (id: string): UIMessage => ({ ...user(id), role: "assistant" });

test("流式尾部变化保留历史组引用；插入、删除、回退与全量分组一致", () => {
  const group = createMessageGrouper();
  let messages = [user("u1"), assistant("a1"), user("u2"), assistant("a2")];
  const first = group(messages);
  messages = [...messages.slice(0, -1), { ...messages.at(-1)!, parts: [{ type: "text", text: "新增输出" }] }];
  expect(group(messages)[1]).toBe(first[1]);
  for (const next of [messages, [user("older"), ...messages], messages.slice(0, 2), [], messages.filter(row => row.id !== "u2")]) {
    expect(group(next)).toEqual(groupMessages(next, "ready"));
  }
});

test("手动与自动压缩、进行中摘要更新都保留全量分组语义", () => {
  const group = createMessageGrouper();
  const manual: UIMessage = { ...user("manual"), parts: [{ type: "text", text: "整理", providerMetadata: { opencode: { manualCompaction: true } } }] };
  const summary: UIMessage = { ...assistant("summary"), metadata: { opencode: { summary: true, compactionParentID: "manual" } } };
  const initial = [user("u"), assistant("a"), manual, summary];
  const complete = { ...summary, metadata: { opencode: { summary: true, compacted: true, compactionParentID: "manual" } } };
  for (const messages of [initial, [...initial.slice(0, -1), complete], [...initial.slice(0, -1), complete, assistant("continue")]]) {
    expect(group(messages)).toEqual(groupMessages(messages, "streaming"));
  }
});

test("万行列表的默认挂载数量有界，当前回复和焦点行保活", () => {
  const range = { startIndex: 400, endIndex: 410, count: 10000, overscan: 5 };
  const indices = messageWindowRange(range, [9998, 9999, 22]);
  expect(indices).toHaveLength(24);
  expect(indices).toContain(9999);
  expect(indices).toContain(22);
  expect(indices).not.toContain(0);
  expect(messageWindowRange(range, [-1, 10000])).toHaveLength(21);
});

test("跨行选择期间保留锚点至视窗区间，清除选择后释放", () => {
  const range = { startIndex: 80, endIndex: 90, count: 100, overscan: 5 };
  expect(messageWindowRange(range, [99], [30, 40])).toContain(30);
  expect(messageWindowRange(range, [99], [30, 40])).toContain(60);
  expect(messageWindowRange(range, [99])).not.toContain(30);
});

test("行的展开态不依赖组件订阅寿命，各行互不串用", () => {
  const first = createMessageViewState();
  const second = createMessageViewState();
  let updates = 0;
  const unsubscribe = first.subscribe(() => updates++);
  first.set("process", true);
  unsubscribe();
  expect(first.get("process", false)).toBe(true);
  expect(second.get("process", false)).toBe(false);
  first.set("process", false);
  expect(updates).toBe(1);
});
