import { describe, expect, test } from "bun:test";

import type { SandboxAuditRecord } from "@/app/lib/engine-sandbox";
import {
  DEFAULT_SANDBOX_AUDIT_FILTER,
  SANDBOX_AUDIT_OUTCOME_DOT_CLASS,
  SANDBOX_AUDIT_PAGE_SIZE,
  formatSandboxAuditTime,
  sandboxAuditChoiceKey,
  sandboxAuditDecisionSourceKey,
  sandboxAuditHitTypeKey,
  sandboxAuditKindKey,
  sandboxAuditOperationLabelKey,
  sandboxAuditOutcome,
  sandboxAuditOutcomeKey,
  sandboxAuditTimestamp,
  toSandboxAuditResult,
} from "./audit-log";

function record(patch: Partial<SandboxAuditRecord>): SandboxAuditRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111", revision: 1, capability: "file", kind: "approval",
    instanceId: "instance-1", epoch: 1, taskId: "task-1", processId: 12, path: "/workspace/private/.env",
    operation: "write", controlMode: "ENFORCE", modeSource: "sandbox", actor: "sandbox",
    state: "resolved", result: "allow", occurredAt: 1791900000000, receivedAt: 1791900000100, updatedAt: 1791900000100,
    ...patch,
  };
}

describe("沙箱审计历史展示口径（高保 359:16881，SDK 0.1.2 数据源）", () => {
  test("时间按 YYYY-MM-DD HH:mm:ss 展示，非法或缺失值回落到占位符", () => {
    expect(formatSandboxAuditTime(Number.NaN)).toBe("-");
    expect(formatSandboxAuditTime(null)).toBe("-");
    const milliseconds = 1791900000_000;
    const time = new Date(milliseconds);
    const pad = (value: number) => String(value).padStart(2, "0");
    expect(formatSandboxAuditTime(milliseconds)).toBe(
      `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`,
    );
  });

  test("时间取沙箱判定时间，缺失时用 SDK 接收时间", () => {
    expect(sandboxAuditTimestamp(record({ occurredAt: 1791900000000, receivedAt: 1791900000200 }))).toBe(1791900000000);
    expect(sandboxAuditTimestamp(record({ occurredAt: null, receivedAt: 1791900000200 }))).toBe(1791900000200);
  });

  test("结果维度只认沙箱最终处置，其余按状态区分待处理与未确认", () => {
    expect(sandboxAuditOutcome(record({ result: "allow", state: "resolved" }))).toBe("allow");
    expect(sandboxAuditOutcome(record({ result: "block", state: "resolved" }))).toBe("block");
    expect(sandboxAuditOutcome(record({ result: null, state: "pending" }))).toBe("pending");
    expect(sandboxAuditOutcome(record({ result: null, state: "awaitingResult" }))).toBe("pending");
    expect(sandboxAuditOutcome(record({ result: null, state: "unconfirmed" }))).toBe("unconfirmed");
    // 提交获确认（outcome=accepted）不算放行：result 仍为 null 时按待处理展示。
    expect(sandboxAuditOutcome(record({ result: null, state: "pending", outcome: "accepted" }))).toBe("pending");
  });

  test("结果、命中来源与处理来源有独立文案键，未知来源不猜", () => {
    expect(sandboxAuditHitTypeKey("whitelist")).toBe("mw_settings.security.sandbox.audit.hit.whitelist");
    expect(sandboxAuditHitTypeKey("blacklist")).toBe("mw_settings.security.sandbox.audit.hit.blacklist");
    expect(sandboxAuditHitTypeKey("outOfWorkDirs")).toBe("mw_settings.security.sandbox.audit.hit.out_of_work_dirs");
    expect(sandboxAuditHitTypeKey("futureValue")).toBeNull();
    expect(sandboxAuditHitTypeKey(undefined)).toBeNull();
    expect(sandboxAuditDecisionSourceKey({ actor: "user" })).toBe("mw_settings.security.sandbox.audit.source.user");
    expect(sandboxAuditDecisionSourceKey({ actor: "host", reason: "full_access" })).toBe("mw_settings.security.sandbox.audit.source.host");
    expect(sandboxAuditOutcomeKey("allow")).toBe("mw_settings.security.sandbox.audit.result.allow");
    expect(sandboxAuditOutcomeKey("block")).toBe("mw_settings.security.sandbox.audit.result.block");
    expect(sandboxAuditOutcomeKey("pending")).toBe("mw_settings.security.sandbox.audit.result.pending");
    expect(sandboxAuditOutcomeKey("unconfirmed")).toBe("mw_settings.security.sandbox.audit.result.unconfirmed");
    expect(SANDBOX_AUDIT_OUTCOME_DOT_CLASS.allow).toBe("bg-[var(--mw-audit-action-allowed)]");
    expect(SANDBOX_AUDIT_OUTCOME_DOT_CLASS.block).toBe("bg-[var(--mw-audit-action-blocked)]");
    expect(SANDBOX_AUDIT_OUTCOME_DOT_CLASS.pending).toBe("bg-[var(--mw-brand)]");
    expect(SANDBOX_AUDIT_OUTCOME_DOT_CLASS.unconfirmed).toBe("bg-[var(--mw-gray-4)]");
  });

  test("记录类型与审批选择有独立文案键", () => {
    expect(sandboxAuditKindKey("approval")).toBe("mw_settings.security.sandbox.audit.kind.approval");
    expect(sandboxAuditKindKey("audit")).toBe("mw_settings.security.sandbox.audit.kind.audit");
    expect(sandboxAuditChoiceKey("trustOnce")).toBe("mw_settings.security.sandbox.audit.choice.trustOnce");
    expect(sandboxAuditChoiceKey("deny")).toBe("mw_settings.security.sandbox.audit.choice.deny");
  });

  test("操作类型只按沙箱 operation 映射，未取得或未知取值交调用方处理", () => {
    expect(sandboxAuditOperationLabelKey(record({ operation: "create" }))).toBe("mw_settings.security.sandbox.audit.op.create");
    expect(sandboxAuditOperationLabelKey(record({ operation: " DELETE " }))).toBe("mw_settings.security.sandbox.audit.op.delete");
    expect(sandboxAuditOperationLabelKey(record({ operation: "remove" }))).toBe("mw_settings.security.sandbox.audit.op.delete");
    expect(sandboxAuditOperationLabelKey(record({ operation: "rename" }))).toBe("mw_settings.security.sandbox.audit.op.rename");
    expect(sandboxAuditOperationLabelKey(record({ operation: "move" }))).toBe("mw_settings.security.sandbox.audit.op.move");
    expect(sandboxAuditOperationLabelKey(record({ operation: "fsync" }))).toBeNull();
    expect(sandboxAuditOperationLabelKey(record({ operation: null }))).toBeNull();
  });

  test("筛选取值收窄只接受已知枚举，未知取值交由调用方忽略", () => {
    expect(toSandboxAuditResult("pending")).toBe("pending");
    expect(toSandboxAuditResult("unconfirmed")).toBe("unconfirmed");
    expect(toSandboxAuditResult("granted")).toBeNull();
  });

  test("默认筛选与每页条数符合 PRD", () => {
    expect(DEFAULT_SANDBOX_AUDIT_FILTER).toEqual({ result: "all" });
    expect(SANDBOX_AUDIT_PAGE_SIZE).toBe(20);
  });
});
