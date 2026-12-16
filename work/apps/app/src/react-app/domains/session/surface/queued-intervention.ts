import type { MafConnectionPhase } from "@/react-app/domains/session/maf/maf-connection-store";
import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";
import type { SessionRunTerminationResult } from "@/react-app/domains/session/sync/session-run-termination";

export type PendingQueuedIntervention = {
  id: string;
  phase: "stopping" | "await_idle" | "sending";
};

export type SessionStopDecision =
  | { kind: "terminated" }
  | { kind: "await_idle" }
  | { kind: "failed"; showStopFailedError: boolean };

/**
 * 把 terminateWorkspaceSessionRun 的结果映射成 UI / 人工介入控制流。
 *
 * - terminated：同步成功，调用方立刻续发
 * - await_idle：abort 已发出但确认竞态（stale/unconfirmed），有恢复回调时挂起等 idle
 * - failed：无恢复回调时的失败；stale 静默（实时路径可能已结算），其余展示 sessionStopFailed
 */
export function resolveSessionStopDecision(input: {
  result: SessionRunTerminationResult | "unavailable";
  hasIdleResume: boolean;
}): SessionStopDecision {
  if (input.result === "terminated") return { kind: "terminated" };
  if (input.result === "stale" || input.result === "unconfirmed") {
    if (input.hasIdleResume) return { kind: "await_idle" };
    return {
      kind: "failed",
      showStopFailedError: input.result !== "stale",
    };
  }
  return { kind: "failed", showStopFailedError: true };
}

export function shouldBlockQueueDrainForIntervention(
  pending: PendingQueuedIntervention | null,
): boolean {
  return pending !== null;
}

/** 人工介入在 abort 未同步确认时，是否可以安全续发选中项。 */
export function canResumeQueuedIntervention(input: {
  pending: PendingQueuedIntervention | null;
  chatStreaming: boolean;
  liveStatusType: string;
  sessionActivityStatus: SessionActivityStatus;
  mafConnectionPhase: MafConnectionPhase | null;
}): boolean {
  if (!input.pending || input.pending.phase !== "await_idle") return false;
  if (input.chatStreaming) return false;
  if (input.liveStatusType !== "idle") return false;
  // 人工介入由用户主动触发，不套用 FIFO drain 的提交失败 / MAF 门禁。
  // 若发送失败，.catch() 会将草稿恢复到输入框，不会静默吞消息。
  return true;
}
