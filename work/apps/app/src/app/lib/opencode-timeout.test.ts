import { describe, expect, test } from "bun:test";

import { resolveRequestTimeoutMs } from "./opencode";

/**
 * 引擎请求超时预算的分流规则（SSOT）：冷目录实例的 catalog 首读（`/agent` 15s、`/provider` 22s
 * 实测）必须比默认 10s 宽，否则客户端超时会取消引擎侧的构建、下一次重试又从零算起，
 * 「准备任务」会永久转圈（2026-09-18 桌面实测）。会话长跑/OAuth/MCP 授权各有自己的预算。
 */

const DEFAULT = 10_000;

describe("resolveRequestTimeoutMs", () => {
  test("冷实例 catalog 读给更宽的预算（首读慢一次，之后命中引擎缓存）", () => {
    for (const url of [
      "http://127.0.0.1:1/agent",
      "http://127.0.0.1:1/agent?directory=%2Fws",
      "http://127.0.0.1:1/provider",
      "http://127.0.0.1:1/provider?directory=%2Fws",
      "/workspace/ws_1/opencode/agent",
      "/workspace/ws_1/opencode/provider",
      "/workspace/ws_1/opencode/mcp",
      "/workspace/ws_1/opencode/skill",
      "/workspace/ws_1/opencode/command",
    ]) {
      expect(resolveRequestTimeoutMs(url, DEFAULT)).toBe(60_000);
    }
  });

  test("普通读与写入仍用默认预算（不放宽整条链路）", () => {
    for (const url of [
      "/workspace/ws_1/opencode/session",
      "/workspace/ws_1/opencode/session/status",
      "/workspace/ws_1/opencode/config",
      "/workspace/ws_1/opencode/global/health",
      "/agentic",             // 前缀相同但不是一个端点
      "/provider/openai",     // provider 子路径不是一个 catalog 读端点
    ]) {
      expect(resolveRequestTimeoutMs(url, DEFAULT)).toBe(DEFAULT);
    }
  });

  test("会话长跑与消息读保持既有规则（不被 catalog 规则抢先命中）", () => {
    expect(resolveRequestTimeoutMs("/session/ses_1/prompt_async", DEFAULT)).toBe(0);
    expect(resolveRequestTimeoutMs("/session/ses_1/command", DEFAULT)).toBe(0);
    expect(resolveRequestTimeoutMs("/session/ses_1/message", DEFAULT)).toBe(3 * 60_000);
  });

  test("OAuth / MCP 授权预算不被覆盖", () => {
    expect(resolveRequestTimeoutMs("/provider/oauth/authorize", DEFAULT)).toBe(5 * 60_000);
    expect(resolveRequestTimeoutMs("/mcp/github/auth", DEFAULT)).toBe(90_000);
    expect(resolveRequestTimeoutMs("/mcp/auth/callback", DEFAULT)).toBe(5 * 60_000);
  });
});
