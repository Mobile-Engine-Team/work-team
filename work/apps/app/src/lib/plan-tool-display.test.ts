import { describe, expect, test } from "bun:test";
import {
  PLAN_TOOL_DISPLAY_LABELS,
  isPlanToolName,
  planToolDisplayLabel,
} from "./plan-tool-display";

describe("plan 切换工具展示名", () => {
  test("plan_exit / plan_enter 显示为产品模式名，不暴露内部工具名", () => {
    expect(PLAN_TOOL_DISPLAY_LABELS.plan_exit).toBe("切换到执行模式");
    expect(PLAN_TOOL_DISPLAY_LABELS.plan_enter).toBe("进入计划模式");
    expect(planToolDisplayLabel("plan_exit")).toBe("切换到执行模式");
    expect(planToolDisplayLabel("plan_enter")).toBe("进入计划模式");
  });

  test("其它工具名不命中，保持通用动态工具兜底", () => {
    expect(isPlanToolName("plan_exit")).toBe(true);
    expect(isPlanToolName("plan_enter")).toBe(true);
    expect(isPlanToolName("plan")).toBe(false);
    expect(isPlanToolName("question")).toBe(false);
    expect(planToolDisplayLabel("plan")).toBeUndefined();
    expect(planToolDisplayLabel("")).toBeUndefined();
  });
});
