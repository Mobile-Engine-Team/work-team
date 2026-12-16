import { describe, expect, it } from "bun:test";

import { deriveMessageTurn } from "./derive-message-turn";

const m = (id: string, role: string) => ({ id, role });

describe("deriveMessageTurn", () => {
  it("按用户消息计数：assistant 消息归属其前最近的用户轮", () => {
    const messages = [
      m("u1", "user"),
      m("a1", "assistant"),
      m("a2", "assistant"),
      m("u2", "user"),
      m("a3", "assistant"),
    ];
    expect(deriveMessageTurn(messages, "u1")).toBe(1);
    expect(deriveMessageTurn(messages, "a2")).toBe(1);
    expect(deriveMessageTurn(messages, "u2")).toBe(2);
    expect(deriveMessageTurn(messages, "a3")).toBe(2);
  });

  it("目标消息之前没有用户消息、或消息不存在时返回 0", () => {
    expect(deriveMessageTurn([m("a0", "assistant")], "a0")).toBe(0);
    expect(deriveMessageTurn([m("u1", "user")], "missing")).toBe(0);
  });
});
