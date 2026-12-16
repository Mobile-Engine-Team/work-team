import { beforeEach, describe, expect, test } from "bun:test";

import type { ComposerDraft } from "../src/app/types";
import { moveQueuedDraft, type QueuedDraftEntry } from "../src/react-app/domains/session/surface/queued-drafts";
import {
  getSessionQueue,
  takeQueueHead,
  useSessionQueueStore,
} from "../src/react-app/domains/session/surface/session-queue-store";

function entry(id: string): QueuedDraftEntry {
  const draft: ComposerDraft = {
    mode: "prompt",
    text: id,
    parts: [{ type: "text", text: id }],
    attachments: [],
  };
  return { id, draft };
}

describe("moveQueuedDraft", () => {
  test("moves an entry to the target position", () => {
    const result = moveQueuedDraft([entry("a"), entry("b"), entry("c")], "c", "a");

    expect(result.map((item) => item.id)).toEqual(["c", "a", "b"]);
  });

  test("keeps the existing array when either entry is missing", () => {
    const queue = [entry("a"), entry("b")];

    expect(moveQueuedDraft(queue, "missing", "a")).toBe(queue);
    expect(moveQueuedDraft(queue, "a", "missing")).toBe(queue);
  });
});

describe("useSessionQueueStore 按会话归属", () => {
  beforeEach(() => {
    useSessionQueueStore.setState({ queues: {} });
  });

  // 这条锁的是本次修复的核心：队列曾经是 SessionSurface 的局部 state，会随组件卸载
  // 消失、又会在不卸载时把 A 会话的队列带到 B 会话头上。
  test("两个会话的队列互不可见", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses-a", entry("a1"));
    store.enqueue("ws", "ses-b", entry("b1"));

    expect(getSessionQueue("ws", "ses-a").map((item) => item.id)).toEqual(["a1"]);
    expect(getSessionQueue("ws", "ses-b").map((item) => item.id)).toEqual(["b1"]);
  });

  test("同名会话在不同工作区下也彼此隔离", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws-1", "ses", entry("x"));

    expect(getSessionQueue("ws-2", "ses")).toEqual([]);
  });

  test("takeQueueHead 取走队首并保留其余顺序", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses", entry("a"));
    store.enqueue("ws", "ses", entry("b"));

    expect(takeQueueHead("ws", "ses")?.id).toBe("a");
    expect(getSessionQueue("ws", "ses").map((item) => item.id)).toEqual(["b"]);
  });

  test("takeQueueHead 在空队列上返回 null", () => {
    expect(takeQueueHead("ws", "ses")).toBeNull();
  });

  // drain 取走队首后要隔一次 React 提交才真正发送。这中间用户可能把那条删了或拖走，
  // 此时不能再盲删新的队首。
  test("读到写之间队首被换掉时不误删", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses", entry("a"));
    const head = takeQueueHead("ws", "ses");
    expect(head?.id).toBe("a");

    store.enqueue("ws", "ses", entry("b"));
    // 队首现在是 b；再取一次应当取到 b 而不是把队列清空。
    expect(takeQueueHead("ws", "ses")?.id).toBe("b");
    expect(getSessionQueue("ws", "ses")).toEqual([]);
  });

  test("unshift 把发送失败的条目放回队首", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses", entry("b"));
    store.unshift("ws", "ses", entry("a"));

    expect(getSessionQueue("ws", "ses").map((item) => item.id)).toEqual(["a", "b"]);
  });

  test("队列清空后不在表里留孤儿键", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses", entry("a"));
    store.remove("ws", "ses", "a");

    expect(Object.keys(useSessionQueueStore.getState().queues)).toEqual([]);
  });

  test("forget 丢弃该会话的整条队列", () => {
    const store = useSessionQueueStore.getState();
    store.enqueue("ws", "ses", entry("a"));
    store.enqueue("ws", "other", entry("b"));
    store.forget("ws", "ses");

    expect(getSessionQueue("ws", "ses")).toEqual([]);
    expect(getSessionQueue("ws", "other").map((item) => item.id)).toEqual(["b"]);
  });

  test("空队列返回同一个引用，避免 selector 反复触发重渲染", () => {
    expect(getSessionQueue("ws", "ses")).toBe(getSessionQueue("ws", "other"));
  });
});
