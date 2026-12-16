import { describe, expect, test } from "bun:test";

import type { OpenworkEngineRuntimeStatus } from "@/app/lib/openwork-server";
import { classifyEngineRuntimeNotice } from "./engine-runtime-watcher";

function status(
  overrides: Partial<OpenworkEngineRuntimeStatus> = {},
): OpenworkEngineRuntimeStatus {
  return {
    managed: true,
    state: "ready",
    attempts: { used: 0, max: 5 },
    lastError: null,
    ...overrides,
  };
}

describe("engine runtime notice classification", () => {
  test("stays silent while managed and ready", () => {
    expect(
      classifyEngineRuntimeNotice({
        status: status(),
        unhealthySince: null,
        now: 1_000,
      }),
    ).toEqual({ kind: "none" });
  });

  test("does not flash a notice for a fast self-heal", () => {
    // 崩溃后 1.4s 就恢复的常见情形：从未越过提示阈值。
    expect(
      classifyEngineRuntimeNotice({
        status: status({ state: "restarting", attempts: { used: 1, max: 5 } }),
        unhealthySince: 0,
        now: 1_400,
        restartingNoticeAfterMs: 5_000,
      }),
    ).toEqual({ kind: "none" });
  });

  test("reports restarting progress once the window persists", () => {
    const restarting = status({ state: "restarting", attempts: { used: 2, max: 5 } });
    const notice = classifyEngineRuntimeNotice({
      status: restarting,
      unhealthySince: 0,
      now: 5_000,
      restartingNoticeAfterMs: 5_000,
    });

    expect(notice).toEqual({ kind: "restarting", status: restarting });
  });

  test("always reports the give-up state so the manual action is reachable", () => {
    const down = status({
      state: "down",
      attempts: { used: 5, max: 5 },
      lastError: "engine failed to boot",
    });

    // down 不看 unhealthySince 阈值：重试预算已用尽，必须立刻可操作。
    expect(
      classifyEngineRuntimeNotice({ status: down, unhealthySince: 0, now: 1 }),
    ).toEqual({ kind: "down", status: down });
  });

  test("stays silent for unmanaged engines (external base URL)", () => {
    expect(
      classifyEngineRuntimeNotice({
        status: status({ managed: false, state: "restarting" }),
        unhealthySince: 0,
        now: 60_000,
      }),
    ).toEqual({ kind: "none" });
  });
});
