import { expect, test, describe } from "bun:test";
import { lastAssistantErrored, summarizeResultFileParts } from "./deliverables-summary.js";

const resultFilePart = (end: number) => ({
  type: "tool",
  tool: "result_file",
  state: { status: "completed", time: { start: end - 10, end } },
});

describe("summarizeResultFileParts", () => {
  test("无 result_file part → count 0 / lastAt 0 / 未报错", () => {
    const summary = summarizeResultFileParts([
      { parts: [{ type: "text", text: "hi" }, { type: "tool", tool: "read" }] },
    ]);
    expect(summary).toEqual({ count: 0, lastAt: 0, errored: false });
  });

  test("统计跨消息的多个 result_file part,lastAt 取最大 end", () => {
    const summary = summarizeResultFileParts([
      { parts: [resultFilePart(5_000)] },
      { parts: [{ type: "text", text: "x" }, resultFilePart(9_000)] },
    ]);
    expect(summary.count).toBe(2);
    expect(summary.lastAt).toBe(9_000);
  });

  test("end 缺失时回退 start", () => {
    const summary = summarizeResultFileParts([
      { parts: [{ type: "tool", tool: "result_file", state: { time: { start: 7_000 } } }] },
    ]);
    expect(summary.count).toBe(1);
    expect(summary.lastAt).toBe(7_000);
  });

  test("非 result_file 的 tool part 不计入", () => {
    const summary = summarizeResultFileParts([
      { parts: [{ type: "tool", tool: "write" }, { type: "tool", tool: "bash" }] },
    ]);
    expect(summary.count).toBe(0);
  });

  test("parts 缺失/非数组时不抛错", () => {
    const summary = summarizeResultFileParts([
      { parts: undefined as unknown as unknown[] },
      { parts: [resultFilePart(3_000)] },
    ]);
    expect(summary.count).toBe(1);
    expect(summary.lastAt).toBe(3_000);
  });
});

describe("lastAssistantErrored", () => {
  const assistant = (error?: unknown) => ({ info: { role: "assistant", error }, parts: [] });
  const user = () => ({ info: { role: "user" }, parts: [] });

  test("最后一条 assistant 带 error → true", () => {
    expect(lastAssistantErrored([user(), assistant({ name: "UnknownError" })])).toBe(true);
  });

  test("MessageAbortedError(用户中断)→ false", () => {
    expect(lastAssistantErrored([assistant({ name: "MessageAbortedError" })])).toBe(false);
  });

  test("最后一条 assistant 无 error → false(即便更早的 assistant 报过错)", () => {
    expect(lastAssistantErrored([assistant({ name: "ApiError" }), user(), assistant()])).toBe(false);
  });

  test("无 assistant 消息 → false", () => {
    expect(lastAssistantErrored([user()])).toBe(false);
  });

  test("summarizeResultFileParts 汇总里带上 errored", () => {
    const summary = summarizeResultFileParts([assistant({ name: "ApiError" })]);
    expect(summary.errored).toBe(true);
  });
});
