import { describe, expect, it } from "bun:test";

import { describeCron, describeInterval } from "./cron-utils";

/**
 * 覆盖 i18n 化后的 describeInterval / describeCron（t 可选参数分支）。
 * t 桩直接回显 key 与参数，断言「调用了哪个 key、带什么参数」。
 */

type TParams = Record<string, string | number>;

function createEchoT() {
  const calls: Array<{ key: string; params?: TParams }> = [];
  const t = (key: string, params?: TParams): string => {
    calls.push({ key, params });
    return params ? `${key}(${JSON.stringify(params)})` : key;
  };
  return { t, calls };
}

describe("describeInterval（带 t）", () => {
  it("整天间隔走 schedule_interval_days", () => {
    const { t, calls } = createEchoT();
    expect(describeInterval(2 * 86400000, t)).toBe('automation.schedule_interval_days({"n":2})');
    expect(calls).toEqual([{ key: "automation.schedule_interval_days", params: { n: 2 } }]);
  });

  it("整小时间隔走 schedule_interval_hours", () => {
    const { t, calls } = createEchoT();
    expect(describeInterval(3 * 3600000, t)).toBe('automation.schedule_interval_hours({"n":3})');
    expect(calls).toEqual([{ key: "automation.schedule_interval_hours", params: { n: 3 } }]);
  });

  it("分钟间隔走 schedule_interval_minutes（非整分钟四舍五入、下限 1）", () => {
    const { t } = createEchoT();
    expect(describeInterval(5 * 60000, t)).toBe('automation.schedule_interval_minutes({"n":5})');
    expect(describeInterval(90000, t)).toBe('automation.schedule_interval_minutes({"n":2})');
    expect(describeInterval(1000, t)).toBe('automation.schedule_interval_minutes({"n":1})');
  });
});

describe("describeInterval（无 t 回退）", () => {
  it("中文固定文案", () => {
    expect(describeInterval(86400000)).toBe("每 1 天");
    expect(describeInterval(2 * 3600000)).toBe("每 2 小时");
    expect(describeInterval(30 * 60000)).toBe("每 30 分钟");
  });
});

describe("describeCron（带 t）", () => {
  it("每周：dow 经 weekday_* 逐日翻译后走 schedule_weekly", () => {
    const { t, calls } = createEchoT();
    const result = describeCron("30 9 * * 1,3,5", t);
    expect(result).toBe(
      'automation.schedule_weekly({"weekday":"automation.weekday_mon, automation.weekday_wed, automation.weekday_fri","time":"09:30"})',
    );
    // 7 个 weekday key 先全部构建，再加 schedule_weekly。
    expect(calls.map((c) => c.key)).toEqual([
      "automation.weekday_sun",
      "automation.weekday_mon",
      "automation.weekday_tue",
      "automation.weekday_wed",
      "automation.weekday_thu",
      "automation.weekday_fri",
      "automation.weekday_sat",
      "automation.schedule_weekly",
    ]);
  });

  it("每周：dow 越界值回退为原始数字串", () => {
    const { t } = createEchoT();
    expect(describeCron("0 9 * * 7", t)).toBe(
      'automation.schedule_weekly({"weekday":"7","time":"09:00"})',
    );
  });

  it("每月：dom 非 * 走 schedule_monthly", () => {
    const { t } = createEchoT();
    expect(describeCron("0 12 15 * *", t)).toBe(
      'automation.schedule_monthly({"day":"15","time":"12:00"})',
    );
  });

  it("每日：dom/dow 均 * 走 schedule_daily", () => {
    const { t } = createEchoT();
    expect(describeCron("5 8 * * *", t)).toBe('automation.schedule_daily({"time":"08:05"})');
  });
});

describe("describeCron（无 t 回退）", () => {
  it("中文固定文案", () => {
    expect(describeCron("30 9 * * 1,3")).toBe("每周 周一、周三 · 09:30");
    expect(describeCron("0 12 15 * *")).toBe("每月 15 日 · 12:00");
    expect(describeCron("0 8 * * *")).toBe("每日 08:00");
  });

  it("非法字段数原样返回", () => {
    expect(describeCron("not a cron")).toBe("not a cron");
    expect(describeCron("0 8 * * *", undefined)).toBe("每日 08:00");
  });
});


it("月份计划展示所选月份，不误报全年每日", () => { expect(describeCron("0 9 * 1,10 *")).toBe("每年 1,10 月每日 · 09:00"); });
