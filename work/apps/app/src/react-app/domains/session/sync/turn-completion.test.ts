// 渲染层专属的回合判定派生：压缩 summary 完成判据与陈旧 run 裁决表。
// 公共公式（isCompletedAssistantMessage / selectLastAssistantForRun /
// classifyRunOutcomeFromTranscript）的测试随实现一起下沉到
// packages/types/src/turn-completion.test.mjs——那边是公式 SSOT 的测试入口，
// 本文件不重复铺开。

import { describe, expect, test } from "bun:test";

import {
  adjudicateStaleRunOutcome,
  isCompletedCompactionSummary,
  type CompactionSummaryInfo,
} from "./turn-completion";

describe("isCompletedCompactionSummary —— 「这次压缩完成了」的唯一判据", () => {
  const asSummary = (info: Record<string, unknown>) => info as unknown as CompactionSummaryInfo;

  test("summary 正常收尾（completed + finish=stop、无 error）→ 压缩完成", () => {
    expect(isCompletedCompactionSummary(asSummary({
      role: "assistant",
      summary: true,
      time: { created: 100, completed: 200 },
      finish: "stop",
    }))).toBe(true);
  });

  test("summary 壳（压缩开始即发布，无 completed / finish）→ 压缩未完成", () => {
    // 引擎在压缩**开始时**就创建并发布 summary 消息壳，「存在」不等于「完成」——
    // 这是「上下文已整理」与「正在整理上下文」同屏事故的根因判据。
    expect(isCompletedCompactionSummary(asSummary({
      role: "assistant",
      summary: true,
      time: { created: 100 },
    }))).toBe(false);
  });

  test("压缩失败的 summary 帧（带 error + finish=error）→ 不算完成，不误亮已整理", () => {
    expect(isCompletedCompactionSummary(asSummary({
      role: "assistant",
      summary: true,
      time: { created: 100, completed: 200 },
      finish: "error",
      error: { name: "ContextOverflowError", data: { message: "Session too large to compact" } },
    }))).toBe(false);
  });

  test("非 summary 的普通 assistant 完成帧 → 不是压缩完成", () => {
    expect(isCompletedCompactionSummary(asSummary({
      role: "assistant",
      time: { created: 100, completed: 200 },
      finish: "stop",
    }))).toBe(false);
  });
});

describe("adjudicateStaleRunOutcome —— 无 recovery 记录时陈旧 run 的裁决表", () => {
  test("completed → 回灌终局（可封盘）", () => {
    expect(adjudicateStaleRunOutcome("completed", false)).toBe("completed");
    // HITL 等待中也可能同时拿到完成帧（先完成后提问的时序），完成优先。
    expect(adjudicateStaleRunOutcome("completed", true)).toBe("completed");
  });

  test("HITL 等待期的 unfinished/no-output → 合法暂停，不裁决不封盘", () => {
    expect(adjudicateStaleRunOutcome("unfinished", true)).toBe("withhold");
    expect(adjudicateStaleRunOutcome("no-output", true)).toBe("withhold");
  });

  test("无完成帧、无 HITL、无记录 → 僵尸 turn 判 interrupted（可封盘）", () => {
    expect(adjudicateStaleRunOutcome("unfinished", false)).toBe("interrupted");
    expect(adjudicateStaleRunOutcome("no-output", false)).toBe("interrupted");
  });
});
