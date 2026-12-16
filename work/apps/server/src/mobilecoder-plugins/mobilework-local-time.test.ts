import { describe, expect, test } from "bun:test";

import OpenWorkLocalTime from "./mobilework-local-time.js";
import {
  formatLocalDateTime,
  formatUtcOffset,
  localTimeSnapshot,
} from "./local-time-core.js";

describe("formatLocalDateTime", () => {
  test("renders local YYYY-MM-DD HH:mm:ss with zero padding", () => {
    // 本地时间构造，不依赖机器时区，任何环境下都确定。
    expect(formatLocalDateTime(new Date(2026, 7, 10, 9, 5, 3))).toBe("2026-08-10 09:05:03");
    expect(formatLocalDateTime(new Date(2026, 0, 1, 0, 0, 0))).toBe("2026-01-01 00:00:00");
  });
});

describe("formatUtcOffset", () => {
  test("renders ±HH:mm for east-positive minute offsets", () => {
    expect(formatUtcOffset(480)).toBe("+08:00");
    expect(formatUtcOffset(-300)).toBe("-05:00");
    expect(formatUtcOffset(0)).toBe("+00:00");
    expect(formatUtcOffset(345)).toBe("+05:45");
  });
});

describe("localTimeSnapshot", () => {
  test("collects local/iso/unix fields from the same instant", () => {
    const now = new Date(2026, 7, 10, 15, 30, 45, 123);
    const snapshot = localTimeSnapshot(now);
    expect(snapshot.local).toBe("2026-08-10 15:30:45");
    expect(snapshot.weekday).toBe(`星期${["日", "一", "二", "三", "四", "五", "六"][now.getDay()]}`);
    expect(snapshot.iso).toBe(now.toISOString());
    expect(snapshot.unixMs).toBe(now.getTime());
    expect(snapshot.unix).toBe(Math.floor(now.getTime() / 1000));
    expect(snapshot.utcOffset).toBe(formatUtcOffset(-now.getTimezoneOffset()));
    expect(snapshot.timezone.length).toBeGreaterThan(0);
  });
});

describe("OpenWorkLocalTime plugin", () => {
  test("exposes a zero-arg local_time tool returning snapshot JSON", async () => {
    const hooks = await OpenWorkLocalTime();
    const tool = hooks.tool.local_time;
    expect(Object.keys(tool.args)).toHaveLength(0);

    const output = await tool.execute();
    const parsed = JSON.parse(output) as Record<string, unknown>;
    for (const key of ["local", "weekday", "timezone", "utcOffset", "iso", "unix", "unixMs"]) {
      expect(parsed[key]).toBeDefined();
    }
    // 实时调用：返回值必须与当前时钟一致（秒级容差）。
    const driftMs = Math.abs(Date.now() - (parsed.unixMs as number));
    expect(driftMs).toBeLessThan(5_000);
  });
});
