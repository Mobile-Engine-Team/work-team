import { describe, expect, test } from "bun:test";

import type { AutomationJob } from "../auth/mobilework-client";
import { automationJobExpired, onceJobRunTs } from "./automation-expiry";

const NOW = new Date(2026, 9, 28, 10, 30).getTime(); // 2026-10-28 10:30 本地

function makeJob(overrides: Partial<AutomationJob>): AutomationJob {
  return {
    id: "job",
    name: "job",
    prompt: "p",
    cron: "0 10 * * *",
    enabled: true,
    ...overrides,
  };
}

describe("automationJobExpired：列表/开关用的过期口径", () => {
  test("有效期已过的周期任务算过期（沿用 isJobExpired）", () => {
    const job = makeJob({
      scheduleKind: "cycle",
      cron: "0 9 * * *",
      startDate: NOW - 3 * 86_400_000,
      endDate: NOW - 86_400_000,
    });
    expect(automationJobExpired(job, NOW)).toBe(true);
  });

  test("有效期未过的周期任务不算过期", () => {
    const job = makeJob({
      scheduleKind: "cycle",
      cron: "0 9 * * *",
      startDate: NOW - 3 * 86_400_000,
      endDate: NOW + 86_400_000,
    });
    expect(automationJobExpired(job, NOW)).toBe(false);
  });

  test("单次任务：计划时刻还没到 → 不算过期", () => {
    const job = makeJob({
      scheduleKind: "once",
      runOnce: true,
      cron: "30 11 * * *",
      startDate: new Date(2026, 9, 28).getTime(),
      endDate: new Date(2026, 9, 28, 23, 59, 59, 999).getTime(),
    });
    expect(automationJobExpired(job, NOW)).toBe(false);
  });

  test("单次任务：计划时刻刚过（宽限期内）→ 不算过期，别把正要跑的那次判死", () => {
    const job = makeJob({
      scheduleKind: "once",
      runOnce: true,
      cron: "30 10 * * *",
      startDate: new Date(2026, 9, 28).getTime(),
      endDate: new Date(2026, 9, 28, 23, 59, 59, 999).getTime(),
    });
    expect(automationJobExpired(job, NOW + 60_000)).toBe(false);
  });

  test("单次任务：执行完（过了计划时刻+宽限）→ 算过期，即使 endDate 是当天 23:59", () => {
    const job = makeJob({
      scheduleKind: "once",
      runOnce: true,
      cron: "30 10 * * *",
      startDate: new Date(2026, 9, 28).getTime(),
      endDate: new Date(2026, 9, 28, 23, 59, 59, 999).getTime(),
    });
    expect(automationJobExpired(job, NOW + 5 * 60_000)).toBe(true);
  });

  test("间隔任务不受单次口径影响", () => {
    const job = makeJob({
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      cron: "0 9 * * *",
      startDate: NOW - 86_400_000,
    });
    expect(onceJobRunTs(job)).toBeUndefined();
    expect(automationJobExpired(job, NOW)).toBe(false);
  });
});
