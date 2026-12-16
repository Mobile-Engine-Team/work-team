import { afterEach, describe, expect, test } from "bun:test";

import {
  isExpectedSyncTransition,
  reportSyncTransition,
  setSyncTransitionLogger,
  SYNC_TRANSITIONS,
  type SyncTransitionDimension,
  type SyncTransitionStateMap,
} from "./sync-transition-table";

const DIMENSIONS: readonly SyncTransitionDimension[] = [
  "connection",
  "retry",
  "desktop-offline",
  "probe",
  "watchdog",
  "stale-settlement",
  "recovering",
  "recovery-phase",
  "trigger",
];

// 每维状态全集——表结构校验的基准（与 sync-transition-table.ts 的类型逐项对应）。
const EXPECTED_STATES: { [D in SyncTransitionDimension]: readonly SyncTransitionStateMap[D][] } = {
  connection: ["disconnected", "connecting", "connected", "draining"],
  retry: ["idle", "scheduled", "firing", "exhausted", "fatal"],
  "desktop-offline": ["unknown", "reachable", "suspect", "confirmed"],
  probe: ["stopped", "running", "in-flight"],
  watchdog: ["healthy", "reconcile", "stalled"],
  "stale-settlement": ["open", "in-flight", "sealed"],
  recovering: ["absent", "present"],
  "recovery-phase": [
    "none",
    "active",
    "waiting",
    "reconnecting",
    "reconnected",
    "paused",
    "exhausted",
    "fatal",
    "stopped",
    "policy-blocked",
  ],
  trigger: ["idle", "foreground", "browser-online", "browser-offline", "probe-tick", "dropped"],
};

const sorted = (values: readonly string[]) => [...values].sort();

describe("登记表结构", () => {
  test("9 个维度齐全，且每维每个状态都在表中有条目", () => {
    expect(sorted(Object.keys(SYNC_TRANSITIONS))).toEqual(sorted(DIMENSIONS));
    for (const dimension of DIMENSIONS) {
      const table: Readonly<Record<string, readonly string[]>> = SYNC_TRANSITIONS[dimension];
      expect(sorted(Object.keys(table))).toEqual(sorted(EXPECTED_STATES[dimension]));
    }
  });

  test("每个 to 都是该维的合法状态（无指向表外的边）", () => {
    for (const dimension of DIMENSIONS) {
      const table: Readonly<Record<string, readonly string[]>> = SYNC_TRANSITIONS[dimension];
      const states: ReadonlySet<string> = new Set<string>(EXPECTED_STATES[dimension]);
      for (const [from, tos] of Object.entries(table)) {
        for (const to of tos) {
          expect(states.has(to), `${dimension}: ${from} -> ${to}`).toBe(true);
        }
      }
    }
  });

  test("缺陷滞留态与「不迁移」分支以显式自环登记", () => {
    // onClose 被取代 / disposed 分支不迁移任何相位（连 offline 标志都不碰）。
    for (const state of EXPECTED_STATES.connection) {
      expect(isExpectedSyncTransition("connection", state, state)).toBe(true);
    }
    // offline 期间 aborted 只清标志的滞留、dispose 幂等、clearOnConnected 无定时器也 bump。
    expect(isExpectedSyncTransition("retry", "idle", "idle")).toBe(true);
    expect(isExpectedSyncTransition("retry", "exhausted", "exhausted")).toBe(true);
    expect(isExpectedSyncTransition("retry", "fatal", "fatal")).toBe(true);
    // 断网确认后 browser-offline/探活失败只刷新倒计时，相位不迁移（刻意）。
    expect(isExpectedSyncTransition("desktop-offline", "confirmed", "confirmed")).toBe(true);
    // 探活空转 / 在途闸丢弃 / 看门狗健康 tick：不迁移。
    expect(isExpectedSyncTransition("probe", "running", "running")).toBe(true);
    expect(isExpectedSyncTransition("probe", "in-flight", "in-flight")).toBe(true);
    expect(isExpectedSyncTransition("watchdog", "healthy", "healthy")).toBe(true);
    // suppressed 墓碑：一切相位写 no-op（P1-1）。
    expect(isExpectedSyncTransition("recovery-phase", "stopped", "stopped")).toBe(true);
    expect(isExpectedSyncTransition("recovery-phase", "policy-blocked", "policy-blocked")).toBe(true);
    expect(isExpectedSyncTransition("recovery-phase", "none", "none")).toBe(true);
  });

  test("刻意非对称语义如实登记", () => {
    // retryNow 对 exhausted/fatal 记录清零后立即重试。
    expect(isExpectedSyncTransition("retry", "exhausted", "firing")).toBe(true);
    expect(isExpectedSyncTransition("retry", "fatal", "firing")).toBe(true);
    // 滞留态（connected=true 但 controller 已死）下 beginRetry 抢跑。
    expect(isExpectedSyncTransition("connection", "connected", "connecting")).toBe(true);
    // browser-offline 直接确认断网，不先经 suspect（Windows 分叉）。
    expect(isExpectedSyncTransition("desktop-offline", "unknown", "confirmed")).toBe(true);
    // 看门狗两级制：30s 只节流（healthy→reconcile），90s 且引擎无应答才 stalled。
    expect(isExpectedSyncTransition("watchdog", "healthy", "reconcile")).toBe(true);
    expect(isExpectedSyncTransition("watchdog", "reconcile", "stalled")).toBe(true);
    expect(isExpectedSyncTransition("watchdog", "healthy", "stalled")).toBe(false);
    // staleSettlement withheld 不封盘回 open，允许再次进入翻案。
    expect(isExpectedSyncTransition("stale-settlement", "in-flight", "open")).toBe(true);
    expect(isExpectedSyncTransition("stale-settlement", "in-flight", "sealed")).toBe(true);
    // 触发维：4 条路由 + 前置闸 dropped，全部从 idle 出发。
    expect(isExpectedSyncTransition("trigger", "idle", "foreground")).toBe(true);
    expect(isExpectedSyncTransition("trigger", "idle", "browser-online")).toBe(true);
    expect(isExpectedSyncTransition("trigger", "idle", "browser-offline")).toBe(true);
    expect(isExpectedSyncTransition("trigger", "idle", "probe-tick")).toBe(true);
    expect(isExpectedSyncTransition("trigger", "idle", "dropped")).toBe(true);
  });
});

describe("warn-and-proceed 告警通道", () => {
  const warns: string[] = [];

  afterEach(() => {
    warns.length = 0;
    // 通道只有 setter（与 boot-state-model 同范式）：测试间用 no-op 复位，避免串扰。
    setSyncTransitionLogger(() => {});
  });

  test("已登记迁移不 warn", () => {
    setSyncTransitionLogger((message) => {
      warns.push(message);
    });
    reportSyncTransition("connection", "disconnected", "connecting");
    reportSyncTransition("retry", "scheduled", "firing");
    reportSyncTransition("desktop-offline", "suspect", "confirmed");
    expect(warns).toEqual([]);
  });

  test("未登记迁移 warn 且不抛错（warn 后按原逻辑迁移、不拦截）", () => {
    setSyncTransitionLogger((message) => {
      warns.push(message);
    });
    // report 的契约是「纯观测」：永远返回 void、绝不抛错——调用方的迁移语句在
    // report 之后照常执行（编排层埋点均为附加语句，不在任何判定条件里）。
    expect(() => {
      reportSyncTransition("connection", "disconnected", "connected");
    }).not.toThrow();
    expect(warns).toEqual([
      "[session-sync] unregistered connection transition: disconnected -> connected",
    ]);
  });

  test("isExpectedSyncTransition 与表一致", () => {
    expect(isExpectedSyncTransition("probe", "stopped", "running")).toBe(true);
    expect(isExpectedSyncTransition("probe", "stopped", "in-flight")).toBe(false);
    expect(isExpectedSyncTransition("recovering", "absent", "present")).toBe(true);
    expect(isExpectedSyncTransition("recovering", "present", "present")).toBe(true);
    expect(isExpectedSyncTransition("recovery-phase", "none", "active")).toBe(true);
    expect(isExpectedSyncTransition("recovery-phase", "none", "fatal")).toBe(false);
  });
});
