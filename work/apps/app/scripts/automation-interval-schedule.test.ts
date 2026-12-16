import { describe, expect, test } from "bun:test";

import {
  intervalAnchorTs,
  intervalExecutionsFitRange,
  nextIntervalRunTs,
} from "../src/react-app/domains/automation/interval-schedule";

describe("fixed interval automation schedule", () => {
  test("anchors a newly created task at its creation time instead of date-only midnight", () => {
    const midnight = new Date(2026, 7, 6, 0, 0).getTime();
    const createdAt = new Date(2026, 7, 6, 9, 21).getTime();

    expect(
      nextIntervalRunTs(
        { createdAt, startDate: midnight, intervalMs: 30 * 60_000 },
        createdAt,
      ),
    ).toBe(new Date(2026, 7, 6, 9, 51).getTime());
  });

  test("uses the persisted last run as the next cadence anchor", () => {
    const lastRunAt = new Date(2026, 7, 6, 10, 4).getTime();
    expect(
      nextIntervalRunTs(
        {
          createdAt: new Date(2026, 7, 6, 9, 21).getTime(),
          startDate: new Date(2026, 7, 6, 0, 0).getTime(),
          lastRunAt,
          intervalMs: 30 * 60_000,
        },
        lastRunAt,
      ),
    ).toBe(new Date(2026, 7, 6, 10, 34).getTime());
  });

  test("delays a task until a future effective start date", () => {
    const createdAt = new Date(2026, 7, 6, 9, 21).getTime();
    const futureStart = new Date(2026, 7, 7, 0, 0).getTime();
    expect(intervalAnchorTs({ createdAt, startDate: futureStart }, createdAt)).toBe(futureStart);
  });

  test("restarts every day inside the start and end minutes", () => {
    const createdAt = new Date(2026, 7, 6, 8, 0).getTime();
    const job = {
      createdAt,
      startDate: new Date(2026, 7, 6, 0, 0).getTime(),
      endDate: new Date(2026, 7, 7, 23, 59).getTime(),
      intervalMs: 2 * 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 17 * 60,
    };
    // 09/11/13/15/17；下一日再从 09:00 起。
    expect(nextIntervalRunTs(job, createdAt)).toBe(new Date(2026, 7, 6, 9, 0).getTime());
    expect(nextIntervalRunTs({ ...job, lastRunAt: new Date(2026, 7, 6, 15, 0).getTime() }, createdAt))
      .toBe(new Date(2026, 7, 6, 17, 0).getTime());
    expect(nextIntervalRunTs({ ...job, lastRunAt: new Date(2026, 7, 6, 17, 0).getTime() }, createdAt))
      .toBe(new Date(2026, 7, 7, 9, 0).getTime());
  });

  test("fires every interval while the slot is still on or before the deadline", () => {
    const createdAt = new Date(2026, 7, 6, 13, 0).getTime();
    const job = {
      createdAt,
      intervalMs: 2 * 3_600_000,
      intervalStartMinute: 14 * 60,
      intervalEndMinute: 17 * 60,
    };
    // 14:00、16:00；18:00 已过 17:00 截止不排。
    expect(nextIntervalRunTs(job, createdAt)).toBe(new Date(2026, 7, 6, 14, 0).getTime());
    expect(nextIntervalRunTs({ ...job, lastRunAt: new Date(2026, 7, 6, 14, 0).getTime() }, createdAt))
      .toBe(new Date(2026, 7, 6, 16, 0).getTime());
    expect(nextIntervalRunTs({ ...job, lastRunAt: new Date(2026, 7, 6, 16, 0).getTime() }, createdAt))
      .toBe(new Date(2026, 7, 7, 14, 0).getTime());
  });

  test("treats 24:00 as the end of the day and does not fire it", () => {
    const createdAt = new Date(2026, 7, 6, 23, 30).getTime();
    expect(nextIntervalRunTs({
      createdAt,
      intervalMs: 3_600_000,
      intervalStartMinute: 0,
      intervalEndMinute: 1440,
    }, createdAt)).toBe(new Date(2026, 7, 7, 0, 0).getTime());
  });

  test("rejects when interval is longer than the daily start–end window", () => {
    const now = new Date(2026, 7, 6, 8, 0).getTime();
    // 09:00–11:00（2 小时）却每 3 小时 → 拦截。
    expect(intervalExecutionsFitRange({
      intervalMs: 3 * 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 11 * 60,
    }, now)).toBe(false);
    // 窗口恰好等于间隔 → 通过。
    expect(intervalExecutionsFitRange({
      intervalMs: 2 * 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 11 * 60,
    }, now)).toBe(true);
    // 09:00–17:00 / 每 2 小时 → 通过。
    expect(intervalExecutionsFitRange({
      intervalMs: 2 * 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 17 * 60,
    }, now)).toBe(true);
    // 无每日窗口的旧任务 → 不拦。
    expect(intervalExecutionsFitRange({
      intervalMs: 3_600_000,
    }, now)).toBe(true);
    // 00:00–24:00 / 每小时 → 通过。
    expect(intervalExecutionsFitRange({
      intervalMs: 3_600_000,
      intervalStartMinute: 0,
      intervalEndMinute: 1440,
    }, now)).toBe(true);
  });

  test("rejects an interval whose effective dates are already over", () => {
    const now = new Date(2026, 9, 21, 15, 40).getTime();
    expect(intervalExecutionsFitRange({
      intervalMs: 3_600_000,
      intervalStartMinute: 0,
      intervalEndMinute: 1440,
      startDate: new Date(2026, 9, 14, 0, 0).getTime(),
      endDate: new Date(2026, 9, 15, 23, 59).getTime(),
      createdAt: new Date(2026, 9, 14, 9, 0).getTime(),
      lastRunAt: new Date(2026, 9, 14, 10, 0).getTime(),
    }, now)).toBe(false);
  });

  test("rejects when the last effective day has no remaining slot", () => {
    const now = new Date(2026, 9, 21, 15, 40).getTime();
    expect(intervalExecutionsFitRange({
      intervalMs: 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 11 * 60,
      startDate: new Date(2026, 9, 14, 0, 0).getTime(),
      endDate: new Date(2026, 9, 21, 23, 59).getTime(),
    }, now)).toBe(false);
  });

  test("accepts an interval that still has a slot before the effective end", () => {
    const now = new Date(2026, 9, 21, 15, 40).getTime();
    expect(intervalExecutionsFitRange({
      intervalMs: 3_600_000,
      intervalStartMinute: 0,
      intervalEndMinute: 1440,
      startDate: new Date(2026, 9, 14, 0, 0).getTime(),
      endDate: new Date(2026, 9, 21, 23, 59).getTime(),
    }, now)).toBe(true);
  });
});
