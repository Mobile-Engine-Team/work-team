import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import {
  advanceToolInputPlaceholderMetadata,
  isToolInputStreamingPlaceholder,
  settleToolInputPlaceholderMetadata,
  toolInputPlaceholderMetadata,
  STREAMING_INPUT_PREVIEW_CHARS,
} from "./tool-input-placeholders";

const RAW = '{"filePath":"story.md","content":"第一段\\n第二段"}';

describe("工具参数流式占位的载荷", () => {
  test("MB 级参数只保留有界头尾，门控仍不保留任何原文", () => {
    const raw = '{"filePath":"story.md","content":"' + "正文🙂".repeat(300000) + '"}';
    const initial = advanceToolInputPlaceholderMetadata(toolInputPlaceholderMetadata(false, "large"), raw);
    expect(initial.streamingInput).toBe(raw.slice(-STREAMING_INPUT_PREVIEW_CHARS));
    expect(initial.streamingInputPrefix).toBe(raw.slice(0, STREAMING_INPUT_PREVIEW_CHARS));
    expect(JSON.stringify(initial).length).toBeLessThan(3000);
    const next = advanceToolInputPlaceholderMetadata(initial, "尾部更新");
    expect(next.streamingInput).toBe((raw + "尾部更新").slice(-STREAMING_INPUT_PREVIEW_CHARS));
    expect(next.streamingInputPrefix).toBe(initial.streamingInputPrefix);
    expect(settleToolInputPlaceholderMetadata(initial, raw).streamingInput).toBe(initial.streamingInput);
    const gated = advanceToolInputPlaceholderMetadata(toolInputPlaceholderMetadata(true, "large"), raw);
    expect(gated.streamingInput).toBeUndefined();
    expect(gated.streamingInputPrefix).toBeUndefined();
    expect(gated.streamingInputChars).toBe(Array.from(raw).length);
  });
  test("未过门控时保留参数原文，供卡片滚动预览", () => {
    let metadata = toolInputPlaceholderMetadata(false, "call-1");
    metadata = advanceToolInputPlaceholderMetadata(metadata, '{"filePath":"sto');
    metadata = advanceToolInputPlaceholderMetadata(metadata, 'ry.md"');

    expect(metadata.streamingInput).toBe('{"filePath":"story.md"');
    expect(metadata.streamingInputChars).toBeUndefined();
    expect(settleToolInputPlaceholderMetadata(metadata, RAW).streamingInput).toBe(RAW);
  });

  test("门控生效时只累计字数，未审原文一个字都不进转录", () => {
    // 送检发生在引擎侧 tool.execute.before（参数齐全、即将执行那一刻），
    // 而这些增量在参数生成期间就到了。原文若进了缓存，就等于已经上屏。
    let metadata = toolInputPlaceholderMetadata(true, "call-1");
    metadata = advanceToolInputPlaceholderMetadata(metadata, "第一段");
    metadata = advanceToolInputPlaceholderMetadata(metadata, "第二段!");

    expect(metadata.streamingInputChars).toBe(7);
    expect(metadata.streamingInput).toBeUndefined();
    expect(JSON.stringify(metadata)).not.toContain("第一段");

    const settled = settleToolInputPlaceholderMetadata(metadata, RAW);
    expect(settled.streamingInputChars).toBe(Array.from(RAW).length);
    expect(settled.streamingInput).toBeUndefined();
  });

  test("字数按码点计，emoji 不算两个字", () => {
    const metadata = advanceToolInputPlaceholderMetadata(
      toolInputPlaceholderMetadata(true, "call-1"),
      "🙂🙂",
    );
    expect(metadata.streamingInputChars).toBe(2);
  });

  test("两种载荷都算流式占位（否则门控态的卡片清扫不到）", () => {
    type PlaceholderMetadata = ReturnType<typeof toolInputPlaceholderMetadata>;
    const placeholder = (metadata: PlaceholderMetadata): UIMessage["parts"][number] => ({
      type: "dynamic-tool",
      toolName: "write",
      toolCallId: "call-1",
      state: "input-streaming",
      input: {},
      callProviderMetadata: { opencode: metadata },
    });

    expect(isToolInputStreamingPlaceholder(placeholder(toolInputPlaceholderMetadata(false, "call-1")))).toBe(true);
    expect(isToolInputStreamingPlaceholder(placeholder(toolInputPlaceholderMetadata(true, "call-1")))).toBe(true);
    expect(isToolInputStreamingPlaceholder(placeholder({ partId: "call-1" }))).toBe(false);
  });
});
