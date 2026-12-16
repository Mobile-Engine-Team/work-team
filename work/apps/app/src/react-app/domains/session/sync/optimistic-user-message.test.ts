import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";

import {
  createOptimisticUserMessage,
  isOptimisticUserPart,
  removeOptimisticUserMessages,
} from "./optimistic-user-message";

/**
 * 乐观用户消息回收（P0-2 回归封口）：只按 part 上的 `optimisticUserPart` 标记回收，
 * 不认消息 id 形态。背景：常规发送路径乐观消息用稳定 `msg_` id，旧的「按合成 id 过滤」
 * 对它是 no-op，发送失败后幽灵气泡永驻（CDP 复现见审查报告 §12 E6）。
 */

function realUserMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: "user",
    parts: [{ type: "text", text, state: "done" }],
  } as UIMessage;
}

describe("removeOptimisticUserMessages", () => {
  it("稳定 msg_ id 的乐观消息按标记回收（发送失败路径的核心回归）", () => {
    const optimistic = createOptimisticUserMessage("ses_1", "你好", "msg_stable_1");
    expect(optimistic).not.toBeNull();
    expect(optimistic!.id).toBe("msg_stable_1");
    const messages = [realUserMessage("msg_prev", "上一轮"), optimistic!];
    const next = removeOptimisticUserMessages(messages);
    expect(next.map((m) => m.id)).toEqual(["msg_prev"]);
  });

  it("合成 id 的乐观消息（shell/command 模式，无稳定 id）同样回收", () => {
    const optimistic = createOptimisticUserMessage("ses_1", "ls 一下")!;
    expect(optimistic.id).toBe("__openwork_optimistic_user__:ses_1");
    const next = removeOptimisticUserMessages([optimistic]);
    expect(next).toEqual([]);
  });

  it("真实回显的同 id 消息（无标记）不受影响", () => {
    const real = realUserMessage("msg_stable_1", "你好");
    const next = removeOptimisticUserMessages([real]);
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("msg_stable_1");
  });

  it("连续两条乐观消息一次清净（seed 预清理场景）", () => {
    const first = createOptimisticUserMessage("ses_1", "第一条", "msg_a")!;
    const second = createOptimisticUserMessage("ses_1", "第二条", "msg_b")!;
    const next = removeOptimisticUserMessages([first, realUserMessage("msg_keep", "留着"), second]);
    expect(next.map((m) => m.id)).toEqual(["msg_keep"]);
  });

  it("普通 assistant/无标记 user 消息混合列表只摘标记消息", () => {
    const optimistic = createOptimisticUserMessage("ses_1", "待发", "msg_c")!;
    const assistant = {
      id: "msg_asst",
      role: "assistant",
      parts: [{ type: "text", text: "回复", state: "done" }],
    } as UIMessage;
    const next = removeOptimisticUserMessages([optimistic, assistant, realUserMessage("msg_u", "真实")]);
    expect(next.map((m) => m.id)).toEqual(["msg_asst", "msg_u"]);
  });
});

describe("isOptimisticUserPart", () => {
  it("标记 part 识别为乐观；普通 text part / 非 text part 不识别", () => {
    const optimistic = createOptimisticUserMessage("ses_1", "hi")!;
    expect(isOptimisticUserPart(optimistic.parts[0])).toBe(true);
    expect(isOptimisticUserPart(realUserMessage("m", "hi").parts[0])).toBe(false);
    expect(isOptimisticUserPart({ type: "reasoning", text: "想" } as UIMessage["parts"][number])).toBe(false);
  });
});
