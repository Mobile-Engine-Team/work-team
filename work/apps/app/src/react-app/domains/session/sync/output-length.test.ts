import { describe, expect, test } from "bun:test";
import type { DynamicToolUIPart } from "ai";

import {
  isOutputLengthAssistantMessage,
  isOutputLengthUIMessage,
  normalizeOutputLengthToolPart,
} from "./output-length";

describe("finish=length 输出超限归一", () => {
  test("只识别普通 assistant 的 finish=length，不接管压缩 summary", () => {
    expect(isOutputLengthAssistantMessage({ role: "assistant", finish: "length" })).toBe(true);
    expect(isOutputLengthAssistantMessage({ role: "assistant", finish: "stop" })).toBe(false);
    expect(isOutputLengthAssistantMessage({ role: "assistant", finish: "length", summary: true })).toBe(false);
  });

  test("invalid JSON 包装卡恢复原工具名并改成输出超限错误", () => {
    const invalidPart: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "invalid",
      toolCallId: "call_write_1",
      state: "output-error",
      input: {
        tool: "write",
        error: "Invalid input for tool write: JSON parsing failed: Unterminated string",
      },
      errorText: "JSON parsing failed",
    };

    expect(normalizeOutputLengthToolPart(invalidPart)).toMatchObject({
      type: "dynamic-tool",
      toolName: "write",
      state: "output-error",
      errorText: "模型输出达到长度上限，本次任务已中止。请减少单次生成内容，或改为分块写入。",
    });
  });

  test("同一 assistant 消息里已成功完成的工具不被降级", () => {
    const completedPart: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "read",
      toolCallId: "call_read_1",
      state: "output-available",
      input: { filePath: "README.md" },
      output: "ok",
    };

    expect(normalizeOutputLengthToolPart(completedPart)).toBe(completedPart);
  });
});

test("recognizes the canonical transcript marker used by late tool frames", () => {
  expect(isOutputLengthUIMessage({
    id: "assistant-length",
    role: "assistant",
    metadata: { opencode: { outputLength: true } },
    parts: [],
  })).toBe(true);
  expect(isOutputLengthUIMessage({ id: "assistant-stop", role: "assistant", parts: [] })).toBe(false);
});
