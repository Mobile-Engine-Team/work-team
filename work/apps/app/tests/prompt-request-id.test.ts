import { describe, expect, test } from "bun:test";

import {
  createPromptMessageId,
  createPromptPartId,
  withStablePromptIds,
} from "../src/react-app/domains/session/sync/prompt-request-id";

describe("prompt request ids", () => {
  test("matches OpenCode prefixes and length", () => {
    expect(createPromptMessageId(1_700_000_000_000)).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(createPromptPartId(1_700_000_000_000)).toMatch(/^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  });

  test("is monotonic when multiple ids are created in one millisecond", () => {
    const first = createPromptMessageId(1_700_000_000_001);
    const second = createPromptMessageId(1_700_000_000_001);
    expect(second > first).toBe(true);
  });

  test("assigns a stable id to the user message and every part", () => {
    const request = withStablePromptIds([
      { type: "text", text: "hello" },
      { type: "file", mime: "text/plain", url: "data:text/plain,hello" },
    ]);

    expect(request.messageID).toStartWith("msg_");
    expect(request.parts.map((part) => part.id)).toHaveLength(2);
    expect(request.parts.every((part) => part.id.startsWith("prt_"))).toBe(true);
    expect(request.parts[0]?.text).toBe("hello");
  });
});
