import { expect, test } from "bun:test";
import { automationCreateSchema } from "@openwork/types/automation-creation";
import { automationDraftSchedule } from "./automation-draft";
import { parseAutomationReceipt } from "./automation-result";
const requestId = "67da369a-f929-45b1-979b-38339658b836";
const task = { name: "上海天气", prompt: "查询执行日次日上海天气", schedule: { kind: "daily", time: "21:00" } };
test("批量必须至多五条，拆分必须解释，时间不可越界", () => {
    expect(automationCreateSchema.safeParse({ requestId, tasks: [task] }).success).toBe(true);
    expect(automationCreateSchema.safeParse({ requestId, tasks: [task, task] }).success).toBe(false);
    expect(automationCreateSchema.safeParse({ requestId, tasks: Array(6).fill(task), explanation: "不同时间" }).success).toBe(false);
    expect(automationCreateSchema.safeParse({ requestId, tasks: [{ ...task, schedule: { kind: "daily", time: "25:00" } }] }).success).toBe(false);
});
test("每日、每周及每月几号与现有编辑器相容", () => {
    const draft = automationCreateSchema.parse({ requestId, tasks: [task] }).tasks[0];
    expect(automationDraftSchedule(draft, Date.now()).cron).toBe("0 21 * * *");
    expect(automationDraftSchedule({ ...draft, schedule: { kind: "weekly", time: "09:30", weekdays: [5, 1, 1] } }, 0).cron).toBe("30 9 * * 1,5");
    expect(automationDraftSchedule({ ...draft, schedule: { kind: "monthly", time: "09:30", days: [15, 1] } }, 0).cron).toBe("30 9 1,15 * *");
});
test("拒绝不存在日期及过期单次，固定间隔不退化为 cron", () => {
    const draft = automationCreateSchema.parse({ requestId, tasks: [task] }).tasks[0];
    expect(() => automationDraftSchedule({ ...draft, schedule: { kind: "once", date: "2026-02-30", time: "09:00" } }, 0)).toThrow();
    expect(() => automationDraftSchedule({ ...draft, schedule: { kind: "once", date: "2020-01-01", time: "09:00" } }, Date.now())).toThrow();
    expect(automationDraftSchedule({ ...draft, schedule: { kind: "interval", every: 90, unit: "minute" } }, 0)).toEqual({ cron: "", scheduleKind: "interval", intervalMs: 5400000 });
});
test("失败或不完整工具输出不能显示创建成功", () => {
    expect(parseAutomationReceipt('{"ok":false}')).toBeNull();
    expect(parseAutomationReceipt({ ok: true, result: { jobs: [] } })).toBeNull();
    expect(parseAutomationReceipt({ ok: true, result: { jobs: [{ id: "a", name: "天气", prompt: "查询", schedule: "每日21:00", enabled: true }] } })?.jobs[0].id).toBe("a");
});
