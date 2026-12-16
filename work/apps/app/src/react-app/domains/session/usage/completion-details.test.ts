import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { formatCompletionTime, readCompletionDetails } from "./completion-details";

const stamp = (year: number, month: number, day: number, hour = 10, minute = 10) => new Date(year, month - 1, day, hour, minute).getTime();
const now = stamp(2026, 10, 16, 12);
test("4.1.2 四档日期与四位年份", () => {
  expect(formatCompletionTime(stamp(2026, 10, 16), now)).toBe("10:10");
  expect(formatCompletionTime(stamp(2026, 10, 15), now)).toBe("昨天 10:10");
  expect(formatCompletionTime(stamp(2026, 8, 9), now)).toBe("08月09日 10:10");
  expect(formatCompletionTime(stamp(2025, 8, 9), now)).toBe("2025年08月09日 10:10");
});
test("昨天优先于跨年，跨日刷新采用新日期", () => {
  expect(formatCompletionTime(stamp(2025, 12, 31), stamp(2026, 1, 1))).toBe("昨天 10:10");
  expect(formatCompletionTime(stamp(2026, 10, 16), stamp(2026, 10, 17))).toBe("昨天 10:10");
});
test("无效时间与缺失时间显示占位", () => {
  for (const value of [null, 0, -1, NaN, Infinity, 9e20]) expect(formatCompletionTime(value, now)).toBe("--");
});
function message(id: string, facts: Record<string, unknown>): UIMessage {
  return { id, role: "assistant", parts: [], metadata: { opencode: facts } };
}
test("自动模式使用响应模型，不把自动入口当真实模型", () => {
  const facts = { providerID: "mw-auto", modelID: "auto", responseModel: "deepseek-v4-flash", created: 100, completed: 200 };
  expect(readCompletionDetails([message("a", facts)])).toEqual({ completed: 200, model: "自动（deepseek-v4-flash）" });
  expect(readCompletionDetails([message("a", { ...facts, responseModel: undefined })]).model).toBe("自动（--）");
});
test("多步取末次调用和最晚完成时间，排除压缩内部消息", () => {
  const messages = [message("a", { providerID: "p", modelID: "manual", completed: 200 }), message("b", { providerID: "p", modelID: "manual", responseModel: "Real-model", completed: 300 }), message("summary", { summary: true, providerID: "p", modelID: "summary-model", completed: 400 })];
  expect(readCompletionDetails(messages)).toEqual({ completed: 300, model: "Real-model" });
});
test("历史缺失完成时间时不以开始时间代替，切换消息组不残留", () => {
  expect(readCompletionDetails([message("old", { created: 100 })])).toEqual({ completed: null, model: "--" });
  expect(readCompletionDetails([])).toEqual({ completed: null, model: "--" });
});
