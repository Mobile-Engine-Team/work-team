// 消息组执行耗时口径回归：完成后用引擎 time.completed 作终点（单条轮次不再差值为 0），
// completed 缺失（出错中断）退回 createdAt，running 用 now 实时计。

import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { computeRunDurationMs } from "./message-list";
import type { UIMessageWithIndex } from "./utils";

function item(metadata: Record<string, unknown>, index = 0): UIMessageWithIndex {
  return {
    index,
    message: { id: `m${index}`, role: "assistant", parts: [], metadata } as unknown as UIMessage,
  }
}

describe("computeRunDurationMs 完成口径", () => {
  test("单条消息轮次：用 time.completed − createdAt，不再为 0", () => {
    const items = [item({ opencode: { created: 10_000, completed: 25_000 } })]
    expect(computeRunDurationMs(items, true, 0)).toBe(15_000)
  })

  test("多 step 组：末条 completed − 首条 createdAt", () => {
    const items = [
      item({ opencode: { created: 10_000 } }, 0),
      item({ opencode: { created: 12_000 } }, 1),
      item({ opencode: { created: 14_000, completed: 30_000 } }, 2),
    ]
    expect(computeRunDurationMs(items, true, 0)).toBe(20_000)
  })

  test("completed 缺失（出错中断）：退回 createdAt 口径", () => {
    const single = [item({ opencode: { created: 10_000 } })]
    expect(computeRunDurationMs(single, true, 0)).toBe(0)
    const multi = [
      item({ opencode: { created: 10_000 } }, 0),
      item({ opencode: { created: 14_000 } }, 1),
    ]
    expect(computeRunDurationMs(multi, true, 0)).toBe(4_000)
  })

  test("running：now − 首条 createdAt，与 completed 无关", () => {
    const items = [item({ opencode: { created: 10_000, completed: 99_999 } })]
    expect(computeRunDurationMs(items, false, 12_500)).toBe(2_500)
  })

  test("时间戳全缺失：返回 null，状态行不显示耗时", () => {
    expect(computeRunDurationMs([item({})], true, 0)).toBeNull()
    expect(computeRunDurationMs([], true, 0)).toBeNull()
  })
})
