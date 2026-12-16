import { afterEach, describe, expect, test } from "bun:test";

import {
  beginConversationMemoryRun,
  endConversationMemoryRun,
  isConversationMemoryRunning,
  resetConversationMemoryRunsForTests,
  withConversationMemoryRun,
} from "./conversation-memory-runs";

afterEach(() => {
  resetConversationMemoryRunsForTests();
});

describe("对话记忆整理的在途标记", () => {
  test("计数嵌套，归零才清除", () => {
    beginConversationMemoryRun("ws_a");
    beginConversationMemoryRun("ws_a");
    expect(isConversationMemoryRunning("ws_a")).toBe(true);
    endConversationMemoryRun("ws_a");
    expect(isConversationMemoryRunning("ws_a")).toBe(true);
    endConversationMemoryRun("ws_a");
    expect(isConversationMemoryRunning("ws_a")).toBe(false);
  });

  test("按工作区隔离；空 id 视作不在跑", () => {
    beginConversationMemoryRun("ws_a");
    expect(isConversationMemoryRunning("ws_b")).toBe(false);
    expect(isConversationMemoryRunning("")).toBe(false);
  });

  test("withConversationMemoryRun：生成期间标记在，结束（含抛错）后清掉", async () => {
    let duringRun = false;
    await withConversationMemoryRun("ws_a", async () => {
      duringRun = isConversationMemoryRunning("ws_a");
      return "done";
    });
    expect(duringRun).toBe(true);
    expect(isConversationMemoryRunning("ws_a")).toBe(false);

    await expect(withConversationMemoryRun("ws_a", async () => {
      throw new Error("generation failed");
    })).rejects.toThrow("generation failed");
    expect(isConversationMemoryRunning("ws_a")).toBe(false);
  });

  test("withConversationMemoryRun：非本工作区不受影响，返回值透传", async () => {
    const value = await withConversationMemoryRun("ws_a", async () => {
      expect(isConversationMemoryRunning("ws_b")).toBe(false);
      return { ok: true };
    });
    expect(value).toEqual({ ok: true });
  });
});
