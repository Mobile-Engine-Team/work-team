import { describe, expect, it } from "bun:test";

import type { AutomationJob } from "../auth/mobilework-client";
import { scheduleSummary } from "./automation-format";
import { describeJobSchedule } from "./describe-job-schedule";
import { scheduleOccurrences } from "./cron-utils";
import { nextJobRun } from "./job-schedule";

const at = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

function cycleJob(overrides: Partial<AutomationJob>): AutomationJob {
  return {
    id: "job",
    name: "任务",
    prompt: "p",
    cron: "0 9 * * 1",
    mode: "ask",
    enabled: true,
    scheduleKind: "cycle",
    ...overrides,
  };
}

describe("每双周", () => {
  it("开始日是周日时，下一次是隔周的周一，不是次日", () => {
    const job = cycleJob({
      cron: "0 9 * * 1",
      cycleEvery: "biweekly",
      startDate: at(2026, 11, 8),
      createdAt: at(2026, 11, 1, 15),
    });
    expect(nextJobRun(job, at(2026, 11, 8, 8))).toBe(at(2026, 11, 16, 9));
  });

  it("开始日留空时，用创建时间所在周做基准", () => {
    const job = cycleJob({
      cron: "0 9 * * 1",
      cycleEvery: "biweekly",
      createdAt: at(2026, 11, 8, 15),
    });
    expect(nextJobRun(job, at(2026, 11, 8, 16))).toBe(at(2026, 11, 16, 9));
  });

  it("基准周里早于开始日的星期不执行，周日仍算这一周", () => {
    const job = cycleJob({
      cron: "0 9 * * 0,1",
      cycleEvery: "biweekly",
      startDate: at(2026, 11, 4),
    });
    const hits = scheduleOccurrences(job, at(2026, 11, 1), at(2026, 11, 23, 12), 10);
    expect(hits).toEqual([at(2026, 11, 8, 9), at(2026, 11, 16, 9), at(2026, 11, 22, 9)]);
  });

  it("没有每双周标记的每周任务仍按下一周执行", () => {
    const job = cycleJob({ cron: "0 9 * * 1", startDate: at(2026, 11, 8) });
    expect(nextJobRun(job, at(2026, 11, 8, 8))).toBe(at(2026, 11, 9, 9));
  });

  it("列表和详情按周一到周日、顿号显示", () => {
    const job = cycleJob({ cron: "0 9 * * 0,1,3", cycleEvery: "biweekly" });
    expect(scheduleSummary(job)).toBe("每两周 周一、周三、周日 09:00");
    expect(describeJobSchedule(job)).toBe("每两周 周一、周三、周日 09:00");
    expect(scheduleSummary(cycleJob({ cron: "0 9 * * 1,3", cycleEvery: "biweekly" }))).toBe("每两周 周一、周三 09:00");
    expect(scheduleSummary(cycleJob({ cron: "0 9 * * 1,3" }))).toBe("每周一、三 09:00");
    expect(describeJobSchedule(cycleJob({ cron: "30 9 * * 1,3" }))).toBe("每周 周一, 周三 · 09:30");
  });
});

describe("法定工作日", () => {
  it("补班的周日执行，放假的周六不执行", () => {
    const job = cycleJob({ cron: "0 9 * * *", cycleEvery: "statutory" });
    expect(nextJobRun(job, at(2027, 1, 31, 8))).toBe(at(2027, 1, 31, 9));
    expect(nextJobRun(job, at(2027, 2, 6, 8))).toBe(at(2027, 2, 14, 9));
    expect(nextJobRun(job, at(2027, 5, 8, 8))).toBe(at(2027, 5, 8, 9));
  });

  it("原有工作日预设仍包含放假的周一", () => {
    const preset = cycleJob({ cron: "0 9 * * 1-5" });
    expect(nextJobRun(preset, at(2027, 2, 8, 8))).toBe(at(2027, 2, 8, 9));
    const statutory = cycleJob({ cron: "0 9 * * *", cycleEvery: "statutory" });
    expect(nextJobRun(statutory, at(2027, 2, 8, 8))).toBe(at(2027, 2, 14, 9));
  });

  it("依赖里没有的年份按周一到周五", () => {
    const job = cycleJob({ cron: "0 9 * * *", cycleEvery: "statutory" });
    expect(nextJobRun(job, at(2028, 1, 2, 8))).toBe(at(2028, 1, 3, 9));
  });

  it("列表显示法定工作日和时间", () => {
    const job = cycleJob({ cron: "30 9 * * *", cycleEvery: "statutory" });
    expect(scheduleSummary(job)).toBe("法定工作日 09:30");
    expect(describeJobSchedule(job)).toBe("法定工作日 09:30");
  });
});
