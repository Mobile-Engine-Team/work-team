import { describe, expect, it } from "bun:test";
import type { DynamicToolUIPart, UIMessage } from "ai";

import { getAssistantRenderGroups, groupMessages, isMessageGroup } from "./utils";

const assistant = (id: string, text: string): UIMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
  metadata: { opencode: { created: 1 } },
}) as UIMessage;

const summary = (id: string): UIMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "## Goal\n…internal template…" }],
  metadata: { opencode: { created: 2, summary: true, compacted: true } },
}) as UIMessage;

const user = (id: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text: "hi" }],
}) as UIMessage;

const dynamicToolPart = (toolName: string, toolCallId: string): DynamicToolUIPart => ({
  type: "dynamic-tool",
  toolName,
  toolCallId,
  state: "output-available",
  input: {},
  output: null,
});

describe("groupMessages 压缩事件分组", () => {
  it("完成摘要隔开前后助手分组", () => {
    const items = groupMessages(
      [user("u1"), assistant("a1", "before"), summary("s1"), assistant("a2", "after")],
      "ready",
    );

    const groups = items.filter(isMessageGroup);
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.messages.map(entry => entry.message.id))).toEqual([["a1"], ["a2"]]);
  });

  it("外层迭代遇到完成摘要保留压缩事件", () => {
    const items = groupMessages([summary("s1"), assistant("a1", "one")], "ready");

    expect(items).toHaveLength(2);
    const groups = items.filter(isMessageGroup);
    expect(groups).toHaveLength(1);
    expect(groups[0].messages.map((entry) => entry.message.id)).toEqual(["a1"]);
  });

  it("连续 summary 后没有 assistant 消息时不产出空分组", () => {
    const items = groupMessages([user("u1"), summary("s1"), summary("s2")], "ready");

    expect(items).toHaveLength(3);
    expect(items.filter(isMessageGroup)).toHaveLength(0);
  });
});

describe("getAssistantRenderGroups 过滤 todowrite 工具调用", () => {
  it("todowrite 动态工具 part 不产出渲染组，其他工具正常保留", () => {
    const groups = getAssistantRenderGroups(
      [
        { type: "text", text: "先看一下" },
        dynamicToolPart("todowrite", "call-todo"),
        dynamicToolPart("webfetch", "call-fetch"),
      ],
      false,
    );

    expect(groups.map((group) => group.kind)).toEqual(["text", "tool"]);
    const toolGroup = groups[1];
    if (toolGroup.kind !== "tool") {
      throw new Error("expected tool group");
    }
    expect(toolGroup.part.toolCallId).toBe("call-fetch");
  });

  it("整条 assistant 消息只有 todowrite 时产出空渲染组", () => {
    const groups = getAssistantRenderGroups([dynamicToolPart("todowrite", "call-todo")], false);
    expect(groups).toHaveLength(0);
  });
});

const reasoningPart = (
  text: string,
  partId: string | null,
  state: "streaming" | "done" = "done",
): UIMessage["parts"][number] => ({
  type: "reasoning",
  text,
  state,
  ...(partId ? { providerMetadata: { opencode: { partId } } } : {}),
});

describe("getAssistantRenderGroups 多次深度思考", () => {
  it("同一次思考的连续碎片拼成一段", () => {
    const groups = getAssistantRenderGroups(
      [reasoningPart("先看", "reason-1"), reasoningPart("目录", "reason-1", "streaming")],
      true,
    );
    expect(groups).toEqual([
      { kind: "reasoning", text: "先看目录", isStreaming: true, partId: "reason-1" },
    ]);
  });

  it("另一次思考单独成段，空正文不画出标题", () => {
    const groups = getAssistantRenderGroups(
      [
        reasoningPart("第一次", "reason-1"),
        dynamicToolPart("todowrite", "call-todo"),
        reasoningPart("   ", "reason-2"),
        reasoningPart("第二次", "reason-2", "streaming"),
      ],
      true,
    );
    expect(groups.map((group) => group.kind === "reasoning" ? group.text : group.kind)).toEqual([
      "第一次",
      "第二次",
    ]);
  });

  it("没有 part id 的相邻碎片仍拼成一段", () => {
    const groups = getAssistantRenderGroups(
      [reasoningPart("甲", null), reasoningPart("乙", null)],
      true,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: "reasoning", text: "甲乙" });
  });

  it("工具或正文隔开后，即使标识相同也新开一段", () => {
    const groups = getAssistantRenderGroups(
      [
        reasoningPart("第一次", "reason-1"),
        dynamicToolPart("bash", "call-bash"),
        { type: "text", text: "中间正文" },
        reasoningPart("第二次", "reason-1", "streaming"),
      ],
      true,
    );
    expect(groups.map((group) => (group.kind === "reasoning" ? group.text : group.kind))).toEqual([
      "第一次",
      "tool",
      "text",
      "第二次",
    ]);
  });
});
