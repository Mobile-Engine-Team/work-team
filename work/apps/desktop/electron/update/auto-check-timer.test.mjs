// auto-check-timer.mjs：周期自动检查（登录后每 4 小时）的测试（无 electron / 无网络）。
//
// 覆盖：间隔解析的四类回落（缺省/空串/非数字/低于下限）与合法覆盖；跳过规则（三类
// 在途状态与已落包跳过、idle 与 failed 放行、视图缺失跳过）；定时器确实上弦且幂等、
// tick 按跳过规则分流、单次 tick 抛错不影响后续、restart 重新起算、disarm 释放且
// 重复调用无副作用。

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_CHECK_INTERVAL_ENV,
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  MIN_AUTO_UPDATE_CHECK_INTERVAL_MS,
  createUpdateAutoCheckTimer,
  resolveAutoCheckIntervalMs,
  shouldRunPeriodicAutoCheck,
} from "./auto-check-timer.mjs";

/** 受控调度：记录每次上弦的 tick 与间隔，返回可断言的取消函数。 */
function createFakeScheduler() {
  const scheduled = [];
  return {
    scheduled,
    scheduleRepeat(tick, ms) {
      const entry = { tick, ms, cancelled: false };
      entry.cancel = () => {
        entry.cancelled = true;
      };
      scheduled.push(entry);
      return entry.cancel;
    },
  };
}

/** 触发一次 tick 并等异步部分跑完（handleTick 不 await，靠一轮宏任务边界收敛）。 */
async function fireTick(entry) {
  entry.tick();
  await new Promise((resolve) => setImmediate(resolve));
}

describe("resolveAutoCheckIntervalMs", () => {
  it("缺省与非法取值一律回落 4 小时", () => {
    assert.equal(resolveAutoCheckIntervalMs({}), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "" }), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "  " }), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "abc" }), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "0" }), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "-5000" }), AUTO_UPDATE_CHECK_INTERVAL_MS);
    assert.equal(
      resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: String(MIN_AUTO_UPDATE_CHECK_INTERVAL_MS - 1) }),
      AUTO_UPDATE_CHECK_INTERVAL_MS,
    );
  });

  it("合法覆盖（含下限边界）按配置生效", () => {
    assert.equal(resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: "9000" }), 9000);
    assert.equal(
      resolveAutoCheckIntervalMs({ [AUTO_CHECK_INTERVAL_ENV]: String(MIN_AUTO_UPDATE_CHECK_INTERVAL_MS) }),
      MIN_AUTO_UPDATE_CHECK_INTERVAL_MS,
    );
  });
});

describe("shouldRunPeriodicAutoCheck", () => {
  it("在途状态与已落包跳过", () => {
    for (const state of ["checking", "downloading", "verifying", "downloaded"]) {
      assert.equal(shouldRunPeriodicAutoCheck({ state }), false, `${state} 应跳过`);
    }
  });

  it("idle 与 failed 放行（两类未装成的终态要能自愈）", () => {
    assert.equal(shouldRunPeriodicAutoCheck({ state: "idle" }), true);
    assert.equal(shouldRunPeriodicAutoCheck({ state: "failed" }), true);
  });

  it("视图缺失或状态为空时跳过", () => {
    assert.equal(shouldRunPeriodicAutoCheck(null), false);
    assert.equal(shouldRunPeriodicAutoCheck(undefined), false);
    assert.equal(shouldRunPeriodicAutoCheck({}), false);
    assert.equal(shouldRunPeriodicAutoCheck({ state: "" }), false);
  });
});

describe("createUpdateAutoCheckTimer", () => {
  it("缺 getView / onTick 直接拒绝构造", () => {
    // @ts-expect-error 故意省略 getView，验证构造期守卫。
    assert.throws(() => createUpdateAutoCheckTimer({ onTick: () => {} }), /getView and onTick are required/);
    // @ts-expect-error 故意省略 onTick，验证构造期守卫。
    assert.throws(() => createUpdateAutoCheckTimer({ getView: () => null }), /getView and onTick are required/);
  });

  it("ensure 上弦一次并带上间隔，重复调用幂等", () => {
    const scheduler = createFakeScheduler();
    const timer = createUpdateAutoCheckTimer({
      intervalMs: 42,
      getView: () => ({ state: "idle" }),
      onTick: () => {},
      scheduleRepeat: scheduler.scheduleRepeat,
    });

    timer.ensure();
    timer.ensure();

    assert.equal(scheduler.scheduled.length, 1);
    assert.equal(scheduler.scheduled[0].ms, 42);
    assert.equal(timer.isArmed(), true);
  });

  it("tick 在放行状态调用 onTick，在跳过状态不调用", async () => {
    const scheduler = createFakeScheduler();
    const logs = [];
    let state = "failed";
    let ticks = 0;
    const timer = createUpdateAutoCheckTimer({
      getView: () => ({ state }),
      onTick: () => {
        ticks += 1;
      },
      log: (message) => logs.push(message),
      scheduleRepeat: scheduler.scheduleRepeat,
    });

    timer.ensure();
    const entry = scheduler.scheduled[0];

    await fireTick(entry);
    assert.equal(ticks, 1);

    state = "downloaded";
    await fireTick(entry);
    assert.equal(ticks, 1, "已落包未安装时不得再发起检查");
    assert.ok(logs.some((line) => line.includes("skipped (state=downloaded)")));
  });

  it("单次 tick 抛错只落日志，定时器继续走", async () => {
    const scheduler = createFakeScheduler();
    const logs = [];
    let attempts = 0;
    const timer = createUpdateAutoCheckTimer({
      getView: () => ({ state: "idle" }),
      onTick: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
      },
      log: (message) => logs.push(message),
      scheduleRepeat: scheduler.scheduleRepeat,
    });

    timer.ensure();
    const entry = scheduler.scheduled[0];

    await fireTick(entry);
    await fireTick(entry);

    assert.equal(attempts, 2);
    assert.ok(logs.some((line) => line.includes("tick failed (boom)")));
    assert.equal(timer.isArmed(), true);
  });

  it("restart 取消旧表并按新相位重新上弦", () => {
    const scheduler = createFakeScheduler();
    const timer = createUpdateAutoCheckTimer({
      getView: () => ({ state: "idle" }),
      onTick: () => {},
      scheduleRepeat: scheduler.scheduleRepeat,
    });

    timer.ensure();
    const first = scheduler.scheduled[0];
    timer.restart();

    assert.equal(first.cancelled, true);
    assert.equal(scheduler.scheduled.length, 2);
    assert.equal(timer.isArmed(), true);
  });

  it("disarm 取消句柄，重复调用不再取消", () => {
    const scheduler = createFakeScheduler();
    const timer = createUpdateAutoCheckTimer({
      getView: () => ({ state: "idle" }),
      onTick: () => {},
      scheduleRepeat: scheduler.scheduleRepeat,
    });

    timer.ensure();
    const first = scheduler.scheduled[0];
    timer.disarm();
    timer.disarm();

    assert.equal(first.cancelled, true);
    assert.equal(timer.isArmed(), false);

    // 停表后再 ensure 能重新上弦（退出链之外的重启路径）。
    timer.ensure();
    assert.equal(scheduler.scheduled.length, 2);
  });
});
