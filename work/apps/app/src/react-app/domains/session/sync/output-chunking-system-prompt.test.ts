import { describe, expect, test } from "bun:test";

import { mergeSystemPrompts } from "./language-system-prompt";
import { buildOutputChunkingSystemPrompt } from "./output-chunking-system-prompt";

describe("输出分块 system prompt", () => {
  test("恒定文本：两次调用字节一致且非空（KV 缓存前缀安全）", () => {
    const first = buildOutputChunkingSystemPrompt();
    expect(first.length).toBeGreaterThan(0);
    expect(buildOutputChunkingSystemPrompt()).toBe(first);
  });

  test("覆盖关键规则：分块写入、追加、JSON 截断不可恢复", () => {
    const prompt = buildOutputChunkingSystemPrompt();
    expect(prompt).toContain("分块");
    expect(prompt).toContain("追加");
    expect(prompt).toContain("截断且无法恢复");
  });

  test("拼装时紧随语言约束、先于半静态段", () => {
    const merged = mergeSystemPrompts(
      "LANG",
      buildOutputChunkingSystemPrompt(),
      "ENV",
      "PERSONALIZATION",
    );
    const chunkIndex = merged.indexOf("输出长度安全要求");
    expect(chunkIndex).toBeGreaterThan(merged.indexOf("LANG"));
    expect(chunkIndex).toBeLessThan(merged.indexOf("ENV"));
    expect(chunkIndex).toBeLessThan(merged.indexOf("PERSONALIZATION"));
  });
});
