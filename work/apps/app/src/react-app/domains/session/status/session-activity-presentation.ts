import { useMemo } from "react";
import type { PendingPermission } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { useHitlPresentationVersion } from "../hitl-presentation";
import { autoResolveFailedPermissions, isAutoAllowedPermission } from "../permission-auto-resolver";
import { getCachedSessionRuleset } from "../permission-session-rules";
import { isSandboxApprovalAutoSettled } from "../sandbox-auto-settle";
import { sandboxPendingKey, type SandboxPending } from "../sandbox-state";
import { permissionKey } from "../sync/sync-types";
import { useSessionActivityStore, type SessionActivityStatus } from "./session-activity-store";

/** 仅派生展示：引擎仍在等待自动应答时，保留原始 pending 与忙碌门禁。 */
export function presentSessionActivity(workspaceId: string, sessionId: string, status: SessionActivityStatus): SessionActivityStatus {
  if (status !== "waiting") return status;
  const record = useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId];
  if (!record || record.waitingQuestionIds.length || !record.waitingPermissionIds.length) return status;
  const cache = getReactQueryClient();
  const permissions = cache.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? [];
  const sandbox = cache.getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, sessionId)) ?? [];
  const needsUser = record.waitingPermissionIds.some(id => {
    const pending = permissions.find(item => item.id === id);
    if (pending) return !isAutoAllowedPermission({
      permission: pending, workspaceId, sessionId,
      ruleset: getCachedSessionRuleset(workspaceId, sessionId),
      autoResolveFailedIds: autoResolveFailedPermissions(),
    });
    const approval = sandbox.find(item => `sandbox:${item.approvalId}` === id);
    if (approval) return !isSandboxApprovalAutoSettled(workspaceId, sessionId, approval);
    // 只有轮询等待标记或请求详情尚未到达时，不猜测它可以自动放行。
    return true;
  });
  if (needsUser) return "waiting";
  return record.run.phase === "responding" || record.run.phase === "finalizing" || record.run.phase === "stopping"
    ? "responding" : "thinking";
}

export function useSessionActivityPresentation() {
  const records = useSessionActivityStore(state => state.recordsByWorkspaceId);
  const statuses = useSessionActivityStore(state => state.statusesByWorkspaceId);
  const version = useHitlPresentationVersion();
  return useMemo(() => Object.fromEntries(Object.entries(statuses).map(([workspaceId, sessions]) => [
    workspaceId, Object.fromEntries(Object.entries(sessions).map(([sessionId, status]) => [
      sessionId, presentSessionActivity(workspaceId, sessionId, status),
    ])),
  ])), [records, statuses, version]);
}

export function usePresentedSessionActivity(workspaceId: string, sessionId: string, status: SessionActivityStatus) {
  useSessionActivityStore(state => state.recordsByWorkspaceId[workspaceId]?.[sessionId]);
  useHitlPresentationVersion();
  return presentSessionActivity(workspaceId, sessionId, status);
}
