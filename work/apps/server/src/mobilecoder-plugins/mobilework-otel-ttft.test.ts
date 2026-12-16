import { describe, expect, test } from "bun:test";

// 直接打在被 pnpm patch 过的真实 npm 包上（patches/@devtheops__opencode-plugin-otel@1.5.1.patch，
// patch 给 dist/index.js 增加了 __mwCreateTtftTracker 导出）：这里测的是引擎进程内
// 实际运行的 TTFT 记录逻辑——首个内容 part（text/reasoning）的 time.start 捕获、
// 毫秒差值计算与 fail-open 边界。span 属性（gen_ai.response.time_to_first_chunk）
// 与直方图（gen_ai.client.inference.time_to_first_chunk）在 dist 内共用这里的
// 计算结果，不重复单测。
import { __mwCreateTtftTracker } from "@devtheops/opencode-plugin-otel";

type TrackedPart = Parameters<ReturnType<typeof __mwCreateTtftTracker>["record"]>[0];

function part(overrides: Partial<TrackedPart> & { type: string }): TrackedPart {
  return {
    sessionID: "ses-1",
    messageID: "asst-1",
    time: { start: 1_000 },
    ...overrides,
  };
}

describe("__mwCreateTtftTracker（TTFT 首 token 延迟记录器）", () => {
  test("首个 text part 的 time.start 记录后，后续更晚的 part 不覆盖（取最早）", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "text", time: { start: 1_500 } }));
    tracker.record(part({ type: "text", time: { start: 1_800 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBe(500);
  });

  test("reasoning part 先于 text part 到达时以 reasoning 为准（首个内容 part 口径）", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "reasoning", time: { start: 1_200 } }));
    tracker.record(part({ type: "text", time: { start: 1_900 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBe(200);
  });

  test("非内容 part（step-start / tool）不记录", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "step-start" }));
    tracker.record(part({ type: "tool", time: { start: 1_100 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBeUndefined();
  });

  test("time.start 缺失时回退事件到达时刻（毫秒时间戳近似）", () => {
    const tracker = __mwCreateTtftTracker();
    const createdAt = Date.now() - 10_000;
    const before = Date.now();
    tracker.record(part({ type: "text", time: undefined }));
    const after = Date.now();
    const ttft = tracker.ttftMs("ses-1", "asst-1", createdAt);
    expect(ttft).not.toBeUndefined();
    if (ttft === undefined) return;
    expect(ttft).toBeGreaterThanOrEqual(before - createdAt);
    expect(ttft).toBeLessThanOrEqual(after - createdAt);
  });

  test("无任何内容 part（纯错误/中止）→ undefined，不产出属性", () => {
    const tracker = __mwCreateTtftTracker();
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBeUndefined();
  });

  test("时钟回拨保护：time.start 早于消息创建时刻时不产出负值", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "text", time: { start: 900 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBeUndefined();
  });

  test("完成时只消费一次：重复的完成事件不会重复返回同一 TTFT", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "text", time: { start: 1_500 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBe(500);
    // 计算后即移除缓存，避免 500 上限内无谓常驻；重复完成事件不再重复记直方图。
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBeUndefined();
  });

  test("消息粒度隔离：不同 sessionID/messageID 互不串扰", () => {
    const tracker = __mwCreateTtftTracker();
    tracker.record(part({ type: "text", messageID: "asst-1", time: { start: 1_500 } }));
    tracker.record(part({ type: "text", messageID: "asst-2", time: { start: 1_700 } }));
    tracker.record(part({ type: "text", sessionID: "ses-2", messageID: "asst-9", time: { start: 1_250 } }));
    expect(tracker.ttftMs("ses-1", "asst-1", 1_000)).toBe(500);
    expect(tracker.ttftMs("ses-1", "asst-2", 1_000)).toBe(700);
    expect(tracker.ttftMs("ses-2", "asst-9", 1_000)).toBe(250);
    expect(tracker.ttftMs("ses-2", "asst-1", 1_000)).toBeUndefined();
  });
});
