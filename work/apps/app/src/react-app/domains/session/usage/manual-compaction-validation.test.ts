import { expect, test } from "bun:test";
import { assertManualCompactionAllowed, CompactionValidationError, type CompactionValidationReason } from "./manual-compaction-validation";

const valid = { available: true, hasContext: true, busy: false, arguments: "", attachmentCount: 0 };
test("有效手动压缩通过；空白参数允许", () => {
  expect(() => assertManualCompactionAllowed(valid)).not.toThrow();
  expect(() => assertManualCompactionAllowed({ ...valid, arguments: "  " })).not.toThrow();
});
test("回放、子任务、忙碌、空会话和无效参数返回操作校验原因", () => {
  const cases: Array<{ input: Parameters<typeof assertManualCompactionAllowed>[0]; reason: CompactionValidationReason }> = [
    { input: { ...valid, available: false }, reason: "unavailable" },
    { input: { ...valid, hasContext: false }, reason: "empty" },
    { input: { ...valid, busy: true }, reason: "busy" },
    { input: { ...valid, arguments: "额外文字" }, reason: "invalid" },
    { input: { ...valid, attachmentCount: 1 }, reason: "invalid" },
  ];
  for (const { input, reason } of cases) {
    let caught: unknown;
    try { assertManualCompactionAllowed(input); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(CompactionValidationError);
    if (!(caught instanceof CompactionValidationError)) throw new Error("缺少操作校验错误");
    expect(caught.reason).toBe(reason);
  }
});
