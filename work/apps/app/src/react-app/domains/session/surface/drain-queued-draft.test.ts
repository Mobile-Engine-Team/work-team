import { beforeEach, describe, expect, test } from "bun:test";
import { useSessionActivityStore } from "../status/session-activity-store";
import { canDrainQueuedDraft, drainQueuedDraft } from "./drain-queued-draft";
import { resolveDrainWait } from "./drain-wait";
import type { QueuedDraftEntry } from "./queued-drafts";
import { getSessionQueue, takeQueueHead, takeQueuedDraft, useSessionQueueStore } from "./session-queue-store";

function entry(id: string): QueuedDraftEntry {
  return { id, draft: { mode: "prompt", text: id, parts: [{ type: "text", text: id }], attachments: [] } };
}

const queue = () => getSessionQueue("ws", "ses");
const restore = (draft: QueuedDraftEntry) => useSessionQueueStore.getState().unshift("ws", "ses", draft);
const errorActive = () => useSessionActivityStore.getState().recordsByWorkspaceId.ws?.ses?.errorActive ?? false;
function takeHead() {
  const head = takeQueueHead("ws", "ses");
  if (!head) throw new Error("测试队列不能为空");
  return head;
}

describe("队列提交与执行结果分离", () => {
  beforeEach(() => {
    useSessionQueueStore.setState({ queues: {} });
    useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
    useSessionQueueStore.getState().enqueue("ws", "ses", entry("农历"));
    useSessionQueueStore.getState().enqueue("ws", "ses", entry("天气"));
  });

  test("第一条已提交后执行报错：不回队、不等关闭错误，第二条只发送一次", async () => {
    const sent: string[] = [];
    const deps = {
      isCurrent: () => true,
      send: async (draft: QueuedDraftEntry["draft"]): Promise<"sent"> => {
        sent.push(draft.text);
        useSessionActivityStore.getState().beginRun("ws", "ses", `msg_${draft.text}`);
        return "sent";
      },
      restore,
      waitUntilSettled: async () => {
        expect(resolveDrainWait(useSessionActivityStore.getState().getRun("ws", "ses"))).toBe("wait");
        useSessionActivityStore.getState().setError("ws", "ses", "执行中断");
        expect(resolveDrainWait(useSessionActivityStore.getState().getRun("ws", "ses"))).toBe("done");
      },
    };
    expect(await drainQueuedDraft(takeHead(), deps)).toBe(true);
    expect(queue().map(item => item.id)).toEqual(["天气"]);
    expect(errorActive()).toBe(true);
    expect(canDrainQueuedDraft(queue()[0], errorActive())).toBe(true);
    expect(await drainQueuedDraft(takeHead(), deps)).toBe(true);
    expect(sent).toEqual(["农历", "天气"]);
    expect(queue()).toEqual([]);
  });

  test("提交失败保留完整草稿并暂停；关闭错误后才允许再提交", async () => {
    const head = takeHead();
    expect(await drainQueuedDraft(head, {
      isCurrent: () => true,
      send: async () => {
        useSessionActivityStore.getState().setError("ws", "ses", "配置校验失败");
        throw new Error("配置校验失败");
      },
      restore,
      waitUntilSettled: async () => { throw new Error("提交失败不得等待 run"); },
    })).toBe(false);
    expect(queue().map(item => item.id)).toEqual(["农历", "天气"]);
    expect(queue()[0].draft).toBe(head.draft);
    expect(canDrainQueuedDraft(queue()[0], errorActive())).toBe(false);
    useSessionActivityStore.getState().clearError("ws", "ses");
    expect(canDrainQueuedDraft(queue()[0], errorActive())).toBe(true);
  });

  test("余额拦截仍归还队首，不继续消耗队列", async () => {
    expect(await drainQueuedDraft(takeHead(), {
      isCurrent: () => true, send: async () => "blocked", restore,
      waitUntilSettled: async () => { throw new Error("未提交不得等待 run"); },
    })).toBe(false);
    expect(queue().map(item => item.id)).toEqual(["农历", "天气"]);
    expect(queue()[0].submissionFailed).toBeUndefined();
  });

  test("发送前切走会话：不发送且归还原队首", async () => {
    expect(await drainQueuedDraft(takeHead(), {
      isCurrent: () => false,
      send: async () => { throw new Error("已作废的发送不应触发"); },
      restore, waitUntilSettled: async () => {},
    })).toBe(false);
    expect(queue().map(item => item.id)).toEqual(["农历", "天气"]);
    expect(queue()[0].submissionFailed).toBeUndefined();
  });

  test("提交期间切走后才失败：草稿仍归还原会话，不能丢失", async () => {
    let current = true;
    expect(await drainQueuedDraft(takeHead(), {
      isCurrent: () => current,
      send: async () => { current = false; throw new Error("连接失败"); },
      restore, waitUntilSettled: async () => {},
    })).toBe(false);
    expect(queue().map(item => item.id)).toEqual(["农历", "天气"]);
    expect(queue()[0].submissionFailed).toBe(true);
  });

  test("提交成功后切走：不将已提交消息回队，也不驱动旧组件发送下一条", async () => {
    let current = true;
    expect(await drainQueuedDraft(takeHead(), {
      isCurrent: () => current, send: async () => "sent", restore,
      waitUntilSettled: async () => { current = false; },
    })).toBe(false);
    expect(queue().map(item => item.id)).toEqual(["天气"]);
  });

  test("提交后 MAF 接管恢复、结束等待：队列不保留第二份重发入口", async () => {
    expect(await drainQueuedDraft(takeHead(), {
      isCurrent: () => true, send: async () => "sent", restore,
      waitUntilSettled: async () => {},
    })).toBe(true);
    expect(queue().map(item => item.id)).toEqual(["天气"]);
  });
});


test("选中非队首 B 先取走且只可认领一次，A 留给后续 FIFO", () => {
  useSessionQueueStore.setState({ queues: {} });
  useSessionQueueStore.getState().enqueue("ws", "ses", entry("A"));
  useSessionQueueStore.getState().enqueue("ws", "ses", entry("B"));
  expect(takeQueuedDraft("ws", "ses", "B")?.id).toBe("B");
  expect(takeQueuedDraft("ws", "ses", "B")).toBeNull();
  expect(takeQueueHead("ws", "ses")?.id).toBe("A");
  expect(takeQueueHead("ws", "ses")).toBeNull();
});

test("自然结束的 FIFO 已取走选中项时，人工介入不能再认领旧闭包消息", () => {
  useSessionQueueStore.setState({ queues: {} });
  useSessionQueueStore.getState().enqueue("ws", "ses", entry("same"));
  expect(takeQueueHead("ws", "ses")?.id).toBe("same");
  expect(takeQueuedDraft("ws", "ses", "same")).toBeNull();
});
