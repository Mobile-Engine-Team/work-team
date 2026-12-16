import { describe, expect, test } from "bun:test";

import {
  decideReloadOutcome,
  shouldAttemptAutoReload,
} from "./system-state";

describe("decideReloadOutcome —— auto/manual 失败分流", () => {
  test("reloaded → completed(两个来源一致)", () => {
    expect(decideReloadOutcome({ reloaded: true, deferred: false, cancelled: false }, "auto")).toBe("completed");
    expect(decideReloadOutcome({ reloaded: true, deferred: false, cancelled: false }, "manual")).toBe("completed");
  });

  test("deferred(busy 排队 / 瞬态失败已入队)→ await-retry(两个来源一致)", () => {
    expect(decideReloadOutcome({ reloaded: false, deferred: true, cancelled: false }, "auto")).toBe("await-retry");
    expect(decideReloadOutcome({ reloaded: false, deferred: true, cancelled: false }, "manual")).toBe("await-retry");
    expect(
      decideReloadOutcome({ reloaded: false, deferred: true, cancelled: false, failure: "timeout" }, "auto"),
    ).toBe("await-retry");
  });

  test("cancelled(用户取消)→ await-retry:不弹错、不排队(两个来源一致)", () => {
    expect(decideReloadOutcome({ reloaded: false, deferred: false, cancelled: true }, "auto")).toBe("await-retry");
    expect(decideReloadOutcome({ reloaded: false, deferred: false, cancelled: true }, "manual")).toBe("await-retry");
  });

  test("auto + 瞬态失败(transport/timeout/unavailable)→ await-retry,不置 reloadError", () => {
    for (const failure of ["transport", "timeout", "unavailable"] as const) {
      expect(decideReloadOutcome({ reloaded: false, deferred: false, cancelled: false, failure }, "auto")).toBe("await-retry");
    }
  });

  test("auto + rejected(服务端确定性拒绝)→ show-error,toast 回退手动提示", () => {
    expect(
      decideReloadOutcome({ reloaded: false, deferred: false, cancelled: false, failure: "rejected", message: "boom" }, "auto"),
    ).toBe("show-error");
  });

  test("manual + 任何失败 → show-error", () => {
    for (const failure of ["transport", "timeout", "unavailable", "rejected"] as const) {
      expect(decideReloadOutcome({ reloaded: false, deferred: false, cancelled: false, failure }, "manual")).toBe("show-error");
    }
  });
});

describe("shouldAttemptAutoReload —— auto 死循环 epoch 守卫", () => {
  test("从未尝试过 → 允许", () => {
    expect(shouldAttemptAutoReload(1_000, null)).toBe(true);
    expect(shouldAttemptAutoReload(null, null)).toBe(true);
  });

  test("同一批事件(触发时间未刷新)→ 拒绝重试", () => {
    expect(shouldAttemptAutoReload(1_000, 1_000)).toBe(false);
    expect(shouldAttemptAutoReload(1_000, 2_000)).toBe(false);
  });

  test("新事件刷新了触发时间 → 允许重试", () => {
    expect(shouldAttemptAutoReload(2_000, 1_000)).toBe(true);
  });
});
