import { describe, expect, it } from "bun:test";
import {
  classifyRunWatchdog,
  RUN_WATCHDOG_RECONCILE_AFTER_MS,
  RUN_WATCHDOG_STALLED_AFTER_MS,
} from "../src/react-app/domains/session/sync/run-watchdog";

describe("classifyRunWatchdog", () => {
  const now = 1_000_000;

  it("生命迹象新鲜：healthy", () => {
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now - 5_000, now }).kind).toBe("healthy");
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now, now }).kind).toBe("healthy");
  });

  it("30s 无生命迹象：reconcile（主动对账）", () => {
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now - RUN_WATCHDOG_RECONCILE_AFTER_MS, now }).kind).toBe("reconcile");
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now - 59_999, now }).kind).toBe("reconcile");
  });

  it("90s 无生命迹象：stalled（待对账确认后标记）", () => {
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now - RUN_WATCHDOG_STALLED_AFTER_MS, now }).kind).toBe("stalled");
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now - 10 * 60_000, now }).kind).toBe("stalled");
  });

  it("阈值可注入（测试/未来调预算时不改判定逻辑）", () => {
    expect(
      classifyRunWatchdog({ lastSignOfLifeAt: now - 1_000, now, reconcileAfterMs: 500, stalledAfterMs: 800 }).kind,
    ).toBe("stalled");
    expect(
      classifyRunWatchdog({ lastSignOfLifeAt: now - 600, now, reconcileAfterMs: 500, stalledAfterMs: 800 }).kind,
    ).toBe("reconcile");
  });

  it("生命迹象在未来（时钟回拨/事件乱序）按 healthy 处理", () => {
    expect(classifyRunWatchdog({ lastSignOfLifeAt: now + 5_000, now }).kind).toBe("healthy");
  });
});
