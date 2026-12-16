import { describe, expect, test } from "bun:test";

import {
  POINT_USAGE_TONE_CLASS,
  formatPointBalance,
  pointUsagePercent,
  pointUsageTone,
} from "./usage-points";

describe("formatPointBalance", () => {
  test("千分位 + 固定两位小数（云端返回 4 位，展示取 2 位）", () => {
    expect(formatPointBalance(1246.5)).toBe("1,246.50");
    expect(formatPointBalance(3000)).toBe("3,000.00");
    expect(formatPointBalance(0)).toBe("0.00");
    expect(formatPointBalance(1_234_567.8)).toBe("1,234,567.80");
    // 云端可能返回 4 位小数：按两位四舍五入。
    expect(formatPointBalance(44.1234)).toBe("44.12");
    expect(formatPointBalance(44.1256)).toBe("44.13");
    expect(formatPointBalance(99.999)).toBe("100.00");
  });

  test("未取到（null / 非有限数）返回 null，由调用方显示「—」", () => {
    expect(formatPointBalance(null)).toBeNull();
    expect(formatPointBalance(Number.NaN)).toBeNull();
    expect(formatPointBalance(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("pointUsagePercent", () => {
  test("剩余占周期可用积分，四舍五入取整", () => {
    expect(pointUsagePercent(400, 1000)).toBe(40);
    expect(pointUsagePercent(1246.5, 3000)).toBe(42);
    expect(pointUsagePercent(1000, 1000)).toBe(100);
  });

  test("剩余或总额缺失、非数值、非正数时返回 null（界面显示「—」）", () => {
    expect(pointUsagePercent(null, 3000)).toBeNull();
    expect(pointUsagePercent(Number.NaN, 3000)).toBeNull();
    expect(pointUsagePercent(900, null)).toBeNull();
    expect(pointUsagePercent(900, Number.NaN)).toBeNull();
    expect(pointUsagePercent(900, 0)).toBeNull();
    expect(pointUsagePercent(900, -100)).toBeNull();
  });

  test("负数剩余归零、超过总额按 100 封顶", () => {
    expect(pointUsagePercent(-1, 1000)).toBe(0);
    expect(pointUsagePercent(4500, 3000)).toBe(100);
  });
});

describe("pointUsageTone", () => {
  test("低于 20% 红、20%–39% 黄、40% 及以上绿", () => {
    expect(pointUsageTone(0)).toBe("danger");
    expect(pointUsageTone(19)).toBe("danger");
    expect(pointUsageTone(20)).toBe("warning");
    expect(pointUsageTone(39)).toBe("warning");
    expect(pointUsageTone(40)).toBe("success");
    expect(pointUsageTone(100)).toBe("success");
  });

  test("三档对应语义色 token（黄/绿与高保同值）", () => {
    expect(POINT_USAGE_TONE_CLASS.danger).toBe("bg-[var(--mw-error)]");
    expect(POINT_USAGE_TONE_CLASS.warning).toBe("bg-[var(--mw-notice)]");
    expect(POINT_USAGE_TONE_CLASS.success).toBe("bg-[var(--mw-success-normal)]");
  });
});
