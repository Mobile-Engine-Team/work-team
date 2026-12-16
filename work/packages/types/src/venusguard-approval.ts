/** 厂商宿主审批接口的渲染层契约；HTTP 仅确认收到决定，SSE 才表示实际终态。 */
export type ApprovalDecision = "allow" | "deny" | "timeout" | "cancelled" | "unavailable";
export type ApprovalRule = {
  ruleId: string;
  nameZh: string;
  categoryZh: string;
  severity: "critical" | "high" | "medium" | "low";
};
export type GuardApproval = {
  approvalId: string;
  sessionId: string;
  callId: string;
  tool: string;
  operation: "execute" | "read" | "write" | "visit";
  preview: string;
  expiresAt: number;
  /** 第一条是主规则；严重度降序，同级按规则编号升序。 */
  rules: ApprovalRule[];
};
export type GuardApprovalResolution = { approvalId: string; sessionId: string; decision: ApprovalDecision };
export type GuardApprovalEvent =
  | { type: "approval.requested"; data: GuardApproval }
  | { type: "approval.snapshot"; data: GuardApproval[] }
  | { type: "approval.resolved"; data: GuardApprovalResolution };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function rule(value: unknown): value is ApprovalRule {
  return object(value) && typeof value.ruleId === "string" && typeof value.nameZh === "string"
    && typeof value.categoryZh === "string"
    && ["critical", "high", "medium", "low"].some(level => level === value.severity);
}
export function isGuardApproval(value: unknown): value is GuardApproval {
  return object(value) && ["approvalId", "sessionId", "callId", "tool", "preview"].every(key => typeof value[key] === "string")
    && ["execute", "read", "write", "visit"].some(operation => operation === value.operation)
    && typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt)
    && Array.isArray(value.rules) && value.rules.length > 0 && value.rules.every(rule);
}
export function isGuardApprovalResolution(value: unknown): value is GuardApprovalResolution {
  return object(value) && typeof value.approvalId === "string" && typeof value.sessionId === "string"
    && ["allow", "deny", "timeout", "cancelled", "unavailable"].some(decision => decision === value.decision);
}
export type GuardApprovalReply = { ok: true; data: { approvalId: string; decision: "allow" | "deny" } };
export function isGuardApprovalReply(value: unknown): value is GuardApprovalReply {
  return object(value) && value.ok === true && object(value.data) && typeof value.data.approvalId === "string"
    && (value.data.decision === "allow" || value.data.decision === "deny");
}
export function isGuardApprovalEvent(value: unknown): value is GuardApprovalEvent {
  if (!object(value)) return false;
  if (value.type === "approval.requested") return isGuardApproval(value.data);
  if (value.type === "approval.snapshot") return Array.isArray(value.data) && value.data.every(isGuardApproval);
  return value.type === "approval.resolved" && isGuardApprovalResolution(value.data);
}
