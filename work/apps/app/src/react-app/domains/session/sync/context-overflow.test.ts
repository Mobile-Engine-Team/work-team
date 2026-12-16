import { describe, expect, test } from "bun:test";

import { isContextOverflowError, isRecoverableSessionConnectionError } from "./retry-policy";

// 上下文超限走的是「引擎压缩后重跑」而不是「本轮失败」。判据错在哪一侧都有代价：
// 漏判 → 转录里留一条永不撤销的错误气泡 + task_run_errored 被压缩污染；
// 误判 → 真正的失败被吞掉，会话卡在「压缩中」直到下一次 run 结束。
describe("isContextOverflowError", () => {
  test("认得各家上游的超限措辞", () => {
    for (const message of [
      "Context overflow: session exceeds model context limit",
      "prompt is too long: 210000 tokens > 204800 maximum",
      "Prompt too long",
      "This model's maximum context length is 65536 tokens",
      "context_length_exceeded",
      "Please reduce the length of the messages",
    ]) {
      expect(isContextOverflowError(message)).toBe(true);
    }
  });

  test("不把别的失败误判成超限", () => {
    for (const message of [
      "fetch failed",
      "socket hang up",
      "429 Too Many Requests",
      "maximum retries exceeded", // 有 maximum 没 tokens
      "tokens per minute rate limit", // 有 tokens 没 maximum
      "Invalid API key",
      "AbortError: The operation was aborted",
    ]) {
      expect(isContextOverflowError(message)).toBe(false);
    }
  });

  // 两类判据在 event-router 里是相邻的 early-return，处置完全不同（重连续跑 vs
  // 压缩重跑），任何一条消息都不该同时命中。
  test("与可恢复连接错误互不重叠", () => {
    for (const message of [
      "fetch failed",
      "econnreset",
      "tls handshake timeout",
      "bad gateway",
    ]) {
      expect(isRecoverableSessionConnectionError(message)).toBe(true);
      expect(isContextOverflowError(message)).toBe(false);
    }
  });
});
