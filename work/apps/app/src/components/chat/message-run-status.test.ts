// 本轮终态里 stop / timeout 的分界回归：唯一判据是「会话有没有用户停止的中止标记」，
// 由调用方（status/abort-mark-store 的读数）传入。锁住两件事：
//   1. 有标记 → stop、无标记 → timeout（跟上报插件同一判据，别再改成按 generation 归属）；
//   2. 标记只作用于被中止的轮——正常收尾的轮不受影响。

import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { resolveGroupRunStatus, type UIMessageWithIndex } from "./utils";
import { createSessionErrorUIMessage } from "@/react-app/domains/session/sync/usechat-adapter";

function item(facts: Record<string, unknown>, index = 0): UIMessageWithIndex {
  return {
    index,
    message: {
      id: `m${index}`,
      role: "assistant",
      parts: [],
      metadata: { opencode: facts },
    } as unknown as UIMessage,
  }
}

const ABORTED = { created: 1_000, completed: 4_000, errorName: "MessageAbortedError" };
const SUCCEEDED = {
  created: 1_000,
  completed: 4_000,
  finish: "stop",
  tokens: { input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
};

describe("resolveGroupRunStatus 的 stop / timeout 分档", () => {
  test("工具步骤已有消耗但本轮附加终态错误时，不展示执行成功", () => {
    const error = { index: 1, message: createSessionErrorUIMessage("failed-turn", "已中止") };
    expect(resolveGroupRunStatus([item(SUCCEEDED), error], true)).toBe("fail");
    expect(resolveGroupRunStatus([error], false)).toBe("fail");
  });

  test("空正文中止只留下错误气泡时，刷新后仍按停止标记分类", () => {
    const error = { index: 1, message: createSessionErrorUIMessage("aborted-turn", "已中止", { created: 4_000, aborted: true }) };
    expect(resolveGroupRunStatus([item(SUCCEEDED), error], true)).toBe("stop");
    expect(resolveGroupRunStatus([error], false)).toBe("timeout");
  });
  test("有中止标记 → 执行停止", () => {
    expect(resolveGroupRunStatus([item(ABORTED)], true)).toBe("stop");
  });

  test("无中止标记 → 执行超时（引擎内部中止，缺省档）", () => {
    expect(resolveGroupRunStatus([item(ABORTED)], false)).toBe("timeout");
  });

  test("标记不作用于正常收尾的轮：有标记也仍是执行成功", () => {
    expect(resolveGroupRunStatus([item(SUCCEEDED)], true)).toBe("success");
  });

  test("没有任何引擎事实（无 metadata）→ null（不渲染状态项）", () => {
    const bare = {
      index: 0,
      message: { id: "m_bare", role: "assistant", parts: [] } as unknown as UIMessage,
    } satisfies UIMessageWithIndex;
    expect(resolveGroupRunStatus([bare], true)).toBeNull();
  });

  test("有事实但无 finish 无 token（静默失败形态）→ timeout，不冒充成功", () => {
    expect(resolveGroupRunStatus([item({ created: 1_000 })], true)).toBe("timeout");
  });
});
