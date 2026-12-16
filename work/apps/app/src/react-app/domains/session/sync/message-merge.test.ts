import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT } from "@openwork/maf-shield";
import { mergeSnapshotIntoCachedMessages, upsertMessageByChronology } from "./message-merge";

const message = (id: string, created?: number): UIMessage => ({
  id, role: "assistant", parts: [{ type: "text", text: id, providerMetadata: { opencode: { partId: id } } }],
  ...(created === undefined ? {} : { metadata: { opencode: { created } } }),
});

test("批量插入与逐条接收相同：同时间、缺失时间、乱序、重复 ID、源序锚点", () => {
  // 确定性枚举排列和时间组合；逐条 SSE 入口作为独立的既有语义参照。
  for (let seed = 0; seed < 500; seed++) {
    const all = Array.from({ length: 9 }, (_, index) => message(`m${index}`, (seed + index) % 4 === 0 ? undefined : (seed * (index + 1)) % 5));
    const snapshot = all.filter((_, index) => (seed + index) % 3 === 0);
    if (seed % 7 === 0) snapshot.push(snapshot[0]);
    const cached = [...all.slice(seed % 9), ...all.slice(0, seed % 9)];
    if (seed % 2) cached.reverse();
    cached.push(cached[0]);
    let expected = snapshot;
    for (const row of cached) if (!expected.some(item => item.id === row.id)) expected = upsertMessageByChronology(expected, row, cached);
    expect(mergeSnapshotIntoCachedMessages(snapshot, cached).map(item => item.id)).toEqual(expected.map(item => item.id));
  }
});

test("万条历史与末尾快照线性合并，保留顺序与未变引用", () => {
  const cached = Array.from({ length: 10000 }, (_, index) => message(`m${index}`, Math.floor(index / 2)));
  const snapshot = cached.slice(-140);
  const merged = mergeSnapshotIntoCachedMessages(snapshot, cached);
  expect(merged).toEqual(cached);
  expect(merged.every((row, index) => row === cached[index])).toBe(true);
});

test("大批量合并仍保护迟到快照、终稿拒答与独立会话的同名消息", () => {
  const snapshot = message("same", 1);
  const cached = { ...snapshot, parts: [{ type: "text", text: MAF_FINAL_OUTPUT_BLOCKED_TEXT, providerMetadata: { opencode: { partId: "same" } } }] } satisfies UIMessage;
  const first = mergeSnapshotIntoCachedMessages([snapshot], [cached]);
  expect(first[0].parts[0]).toEqual(cached.parts[0]);
  expect(mergeSnapshotIntoCachedMessages([snapshot], [cached])[0]).toBe(first[0]);
  const other = message("same", 2);
  expect(mergeSnapshotIntoCachedMessages([other], [other])[0]).toBe(other);
});
