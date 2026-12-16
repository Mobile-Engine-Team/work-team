// 桌面离线呈现的两条纯判定（2026-09-15 重连误报修复）：
// 1) 离线确认只允许刷新「已在真实重试中」的记录（waiting/reconnecting）；
// 2) 离线呈现只在「引擎连接也断了」时才拥有对账/结算裁决权——SSE 指向本机，
//    公网探活误报（内网环境 msftconnecttest 不可达但任务经内网网关正常）不得压住对账。

import { describe, expect, test } from "bun:test";

import {
  isSessionRetryExhausted,
  shouldOfflinePresentationOwnRecovery,
  shouldRefreshOfflineRecoveryCountdown,
} from "./retry-policy";

describe("shouldRefreshOfflineRecoveryCountdown", () => {
  test("waiting / reconnecting 允许刷新（真实重试中的倒计时）", () => {
    expect(shouldRefreshOfflineRecoveryCountdown("waiting")).toBe(true);
    expect(shouldRefreshOfflineRecoveryCountdown("reconnecting")).toBe(true);
  });

  test("健康运行（active）不得被离线呈现翻转成等待重试", () => {
    expect(shouldRefreshOfflineRecoveryCountdown("active")).toBe(false);
  });

  test("已重连 / 已耗尽 / 致命 / 暂停 / 终止 / 策略拦截不得被复活", () => {
    expect(shouldRefreshOfflineRecoveryCountdown("reconnected")).toBe(false);
    expect(shouldRefreshOfflineRecoveryCountdown("exhausted")).toBe(false);
    expect(shouldRefreshOfflineRecoveryCountdown("fatal")).toBe(false);
    expect(shouldRefreshOfflineRecoveryCountdown("paused")).toBe(false);
    expect(shouldRefreshOfflineRecoveryCountdown("stopped")).toBe(false);
    expect(shouldRefreshOfflineRecoveryCountdown("policy-blocked")).toBe(false);
  });

  test("无记录（undefined）不产生任何离线等待记录", () => {
    expect(shouldRefreshOfflineRecoveryCountdown(undefined)).toBe(false);
  });
});

describe("shouldOfflinePresentationOwnRecovery", () => {
  test("离线确认且引擎连接已断 → 离线呈现拥有裁决权", () => {
    expect(shouldOfflinePresentationOwnRecovery({ offlineConfirmed: true, hasActiveConnection: false })).toBe(true);
  });

  test("连接健康（controller 未 abort）时公网误报不得压住对账", () => {
    expect(shouldOfflinePresentationOwnRecovery({ offlineConfirmed: true, hasActiveConnection: true })).toBe(false);
  });

  test("未确认断网时一律不拥有裁决权", () => {
    expect(shouldOfflinePresentationOwnRecovery({ offlineConfirmed: false, hasActiveConnection: false })).toBe(false);
    expect(shouldOfflinePresentationOwnRecovery({ offlineConfirmed: false, hasActiveConnection: true })).toBe(false);
  });
});


describe("普通对话与后台任务共用重试上限", () => {
  test("只在实际重试状态且计数达到五次时耗尽（SRS 4.2 BR-09）", () => {
    expect(isSessionRetryExhausted(undefined)).toBe(false);
    expect(isSessionRetryExhausted({ type: "retry" })).toBe(false);
    expect(isSessionRetryExhausted({ type: "busy", attempt: 5 })).toBe(false);
    expect(isSessionRetryExhausted({ type: "retry", attempt: 4 })).toBe(false);
    expect(isSessionRetryExhausted({ type: "retry", attempt: 5 })).toBe(true);
    expect(isSessionRetryExhausted({ type: "retry", attempt: 6 })).toBe(true);
  });
});
