import { describe, expect, test } from "bun:test";
import { isJobExpired, nextJobRun } from "../src/react-app/domains/automation/job-schedule";

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 7, day, hour, minute).getTime();
const daily = { cron: "40 16 * * *", createdAt: at(14), startDate: at(14), endDate: at(17, 23, 59) };

describe("automation effective window prediction", () => {
  test("future start wins over tomorrow's cron occurrence", () => {
    expect(nextJobRun({ ...daily, startDate: at(21), endDate: at(22, 23, 59) }, at(18, 17)))
      .toBe(at(21, 16, 40));
  });
  test("final day has no future run after its last tick, but is not expired yet", () => {
    expect(nextJobRun(daily, at(17, 17, 58))).toBeUndefined();
    expect(isJobExpired(daily, at(17, 17, 58))).toBe(false);
    expect(isJobExpired(daily, at(18))).toBe(true);
    expect(nextJobRun(daily, at(18))).toBeUndefined();
  });
  test("start and end timestamps are inclusive", () => {
    const job = { ...daily, startDate: at(17, 16, 40), endDate: at(17, 16, 40) };
    expect(nextJobRun(job, at(17))).toBe(job.startDate);
    expect(nextJobRun(job, job.endDate)).toBe(job.endDate);
    expect(isJobExpired(job, job.endDate)).toBe(false);
    expect(isJobExpired(job, job.endDate + 1)).toBe(true);
  });
  test("cron minute rounding cannot return a past or before-start occurrence", () => {
    expect(nextJobRun(daily, at(16, 16, 40) + 1)).toBe(at(17, 16, 40));
    expect(nextJobRun({ ...daily, startDate: at(16, 16, 40) + 1 }, at(15)))
      .toBe(at(17, 16, 40));
  });
  test("unbounded jobs and starts more than 30 days away work", () => {
    const job = { cron: "0 9 * * *", createdAt: at(14) };
    expect(nextJobRun(job, at(18, 10))).toBe(at(19, 9));
    expect(nextJobRun({ ...job, startDate: at(70) }, at(18))).toBe(at(70, 9));
    // isJobExpired 只读 endDate；无 endDate 即无限期任务，永不过期。
    expect(isJobExpired({ ...job, endDate: undefined }, at(70))).toBe(false);
  });
  test("monthly 31st can skip a month without being classified as exhausted", () => {
    const now = new Date(2026, 0, 31, 10).getTime();
    expect(nextJobRun({ cron: "0 9 31 * *", createdAt: now }, now))
      .toBe(new Date(2026, 2, 31, 9).getTime());
  });
  test("single run is pinned to its date and cannot recur tomorrow", () => {
    const job = { ...daily, scheduleKind: "once" as const, startDate: at(17) };
    expect(nextJobRun(job, at(16))).toBe(at(17, 16, 40));
    expect(nextJobRun(job, at(17, 17))).toBeUndefined();
    expect(nextJobRun({ ...job, endDate: at(17, 15) }, at(16))).toBeUndefined();
  });
  test("interval prediction preserves anchor, catch-up, and both window bounds", () => {
    const job = { ...daily, scheduleKind: "interval" as const, intervalMs: 3_600_000 };
    expect(nextJobRun(job, at(13))).toBe(at(14, 1));
    expect(nextJobRun(job, at(16))).toBe(at(16));
    expect(nextJobRun({ ...job, lastRunAt: at(17, 23) }, at(17, 23, 30))).toBeUndefined();
    expect(nextJobRun({ ...job, lastRunAt: at(14), startDate: at(16) }, at(15))).toBe(at(16));
    expect(nextJobRun(job, at(18))).toBeUndefined();
  });
  test("precreation uses the same window and respects its shorter horizon", () => {
    expect(nextJobRun(daily, at(16, 16, 39), at(16, 16, 41))).toBe(at(16, 16, 40));
    expect(nextJobRun(daily, at(16, 15), at(16, 15, 2))).toBeUndefined();
    expect(nextJobRun(daily, at(18, 16, 39), at(18, 16, 41))).toBeUndefined();
  });
});
