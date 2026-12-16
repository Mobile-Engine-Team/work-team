import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { contextUsageDisplay, contextUsageRefreshKey, contextUsageTone, formatContextTokens, shouldReadContextUsage } from "./context-usage-view";
import type { ContextUsage } from "../../auth/mobilework-client";
import { opencodeMessageMetadata } from "../sync/opencode-message-metadata";

function usageFixture(used: number, chars: number[]): ContextUsage {
  const sources: ContextUsage["breakdown"][number]["source"][] = ["system", "tools", "messages", "mcp", "skills"];
  return { used, capacity: 300000, source: "usage", messageId: "msg", breakdown: chars.map((value, index) => ({ source: sources[index], chars: value, percent: 0 })) };
}

test("需规分类合计为总窗口的 82.6%，兼容原有字符统计且不修改持久化数据", () => {
  const usage = usageFixture(247700, [48, 165, 594, 2, 17]);
  const before = structuredClone(usage);
  const display = contextUsageDisplay(usage);
  expect(display.percent).toBe(82.6);
  expect(display.breakdown.map((item) => item.percent)).toEqual([4.8, 16.5, 59.4, 0.2, 1.7]);
  expect(display.breakdown.reduce((sum, item) => sum + Math.round(item.percent * 10), 0)).toBe(826);
  expect(display.breakdown.reduce((sum, item) => sum + item.width, 0)).toBeCloseTo(82.6);
  expect(usage).toEqual(before);
});

test("11.5% 用量按总窗口展示，余数分配后不多出或少掉 0.1%", () => {
  const display = contextUsageDisplay(usageFixture(34500, [25, 73, 8, 0, 9]));
  expect(display.breakdown.map((item) => item.percent)).toEqual([2.5, 7.3, 0.8, 0, 0.9]);
  const thirds = contextUsageDisplay(usageFixture(34500, [1, 1, 1]));
  expect(thirds.breakdown.map((item) => item.percent)).toEqual([3.9, 3.8, 3.8]);
});

test("零用量、缺分类和超窗口的分类显示有明确边界", () => {
  expect(contextUsageDisplay(usageFixture(0, [1, 1])).breakdown.map((item) => item.percent)).toEqual([0, 0]);
  expect(contextUsageDisplay(usageFixture(100, [])).breakdown).toEqual([]);
  const overflow = contextUsageDisplay(usageFixture(360000, [1, 1]));
  expect(overflow.breakdown.map((item) => item.percent)).toEqual([60, 60]);
  expect(overflow.breakdown.map((item) => item.width)).toEqual([50, 50]);
});

describe("上下文显示刷新", () => {
  test("60% 与 80% 边界不重叠，显示容量按 1024 换算", () => {
    expect(contextUsageTone(60)).toBe("normal");
    expect(contextUsageTone(60.01)).toBe("warning");
    expect(contextUsageTone(79.99)).toBe("warning");
    expect(contextUsageTone(80)).toBe("danger");
    expect(contextUsageTone(120)).toBe("danger");
    expect(formatContextTokens(204800)).toBe("200.0K");
    expect(formatContextTokens(262144)).toBe("256.0K");
  });
  test("摘要完成即刷新，不等待下一次模型调用；空壳和失败不触发", () => {
    const message = (id: string, completed?: number, error?: object): UIMessage => ({
      id, role: "assistant", parts: [{ type: "text", text: "摘要" }],
      metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 1, completed }, finish: completed ? "stop" : undefined, error }),
    });
    expect(contextUsageRefreshKey([])).toBeNull();
    expect(contextUsageRefreshKey([message("summary")])).toBeNull();
    expect(contextUsageRefreshKey([message("summary", 2)])).toBe("summary:2");
    expect(contextUsageRefreshKey([message("summary", 2, { name: "failure" })])).toBeNull();
  });
});

test("摘要开始和失败刷新，正文增量不刷新", () => {
  const previous: UIMessage = { id: "a", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", time: { created: 1, completed: 2 }, tokens: { input: 100 } }) };
  const summary: UIMessage = { id: "s", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 11 } }) };
  const started = contextUsageRefreshKey([previous, summary]);
  expect(started).not.toBe(contextUsageRefreshKey([previous]));
  expect(contextUsageRefreshKey([previous, { ...summary, parts: [{ type: "text", text: "增量" }] }])).toBe(started);
  const failed: UIMessage = { ...summary, metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 11, completed: 12 }, error: { name: "failed" } }) };
  expect(contextUsageRefreshKey([previous, failed])).not.toBe(contextUsageRefreshKey([previous]));
});

test.each(["manual", "auto"] as const)("%s 压缩进行中冻结读取，成功完成才读新值", (reason) => {
  const compaction = { reason, startedAt: 10 };
  const summary = (completed: number, error?: object): UIMessage => ({ id: "s", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 1, completed }, finish: "stop", error }) });
  expect(shouldReadContextUsage([], compaction)).toBe(false);
  expect(shouldReadContextUsage([summary(2)], compaction)).toBe(false);
  expect(shouldReadContextUsage([summary(12, { name: "failed" })], compaction)).toBe(false);
  expect(shouldReadContextUsage([summary(12)], compaction)).toBe(true);
  expect(shouldReadContextUsage([], null)).toBe(true);
});

test("仅由摘要事实识别的进行态也冻结读取，状态结束后允许恢复", () => {
  expect(shouldReadContextUsage([], null, true)).toBe(false);
  expect(shouldReadContextUsage([], null, false)).toBe(true);
});
