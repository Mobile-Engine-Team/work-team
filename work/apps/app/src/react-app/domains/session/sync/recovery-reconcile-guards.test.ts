import { describe, expect, it } from "bun:test";

import type { SessionRecoveryPhase } from "../status/session-recovery-store";
import {
  shouldSealStaleSettlement,
  shouldSkipRecoveryReconcile,
} from "./recovery-reconcile-guards";

/**
 * P1-1 回归封口：用户停止 / 策略终止（suppressed 墓碑相位）的 recovery 不参与对账
 * （不裁决、不 retry-now、不封盘、不清除）；settleStaleRun 只在拿到终局裁决时封盘。
 * 判定从 startSync 闭包抽出为本纯模块，相位组合矩阵在此锁定。
 */

const ALL_PHASES: SessionRecoveryPhase[] = [
  "active",
  "waiting",
  "reconnecting",
  "reconnected",
  "policy-blocked",
  "paused",
  "exhausted",
  "fatal",
  "stopped",
];

describe("shouldSkipRecoveryReconcile", () => {
  it("stopped / policy-blocked 墓碑相位且 messageId 匹配 → 跳过对账", () => {
    for (const phase of ["stopped", "policy-blocked"] as const) {
      expect(shouldSkipRecoveryReconcile({ phase, messageId: "msg_1" }, "msg_1")).toBe(true);
    }
  });

  it("其余全部相位不跳过（逐相位锁定）", () => {
    const nonSuppressed = ALL_PHASES.filter((p) => p !== "stopped" && p !== "policy-blocked");
    for (const phase of nonSuppressed) {
      expect(shouldSkipRecoveryReconcile({ phase, messageId: "msg_1" }, "msg_1")).toBe(false);
    }
  });

  it("messageId 不匹配（记录已换代）不适用墓碑守卫，由对账代际检查处理", () => {
    expect(shouldSkipRecoveryReconcile({ phase: "stopped", messageId: "msg_old" }, "msg_new")).toBe(false);
    expect(shouldSkipRecoveryReconcile({ phase: "policy-blocked", messageId: "msg_old" }, "msg_new")).toBe(false);
  });

  it("无记录（null/undefined）不跳过", () => {
    expect(shouldSkipRecoveryReconcile(null, "msg_1")).toBe(false);
    expect(shouldSkipRecoveryReconcile(undefined, "msg_1")).toBe(false);
  });
});

describe("shouldSealStaleSettlement", () => {
  it("只在终局裁决（terminal）封盘；continuing / withheld 不封盘", () => {
    expect(shouldSealStaleSettlement("terminal")).toBe(true);
    expect(shouldSealStaleSettlement("continuing")).toBe(false);
    expect(shouldSealStaleSettlement("withheld")).toBe(false);
  });
});
