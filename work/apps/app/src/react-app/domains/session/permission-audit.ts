/**
 * 权限审计的中继（渲染层 → 主进程）。
 *
 * SRS v1.1 4.1.5：L0/L1 要写会话记录与审计日志；4.1.6 要求规则变更（切档、授权）
 * 可追溯。渲染层不直接写文件，统一经 `permission:audit:append` 交给主进程落盘。
 *
 * 失败不打扰用户：审计是旁路，写不进去也不能阻塞权限应答。真失败由主进程日志留下
 * 痕迹（`[permission:audit:append]`）。
 */
import type { PermissionDecisionRecord } from "./permission-decision-log";

type PermissionAuditBridge = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
};

function bridge(): PermissionAuditBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { __MOBILEWORK__?: PermissionAuditBridge }).__MOBILEWORK__;
  return candidate && typeof candidate.invoke === "function" ? candidate : null;
}

/** 送出一条决策记录（异步、失败静默）。 */
export function sendPermissionAudit(record: PermissionDecisionRecord): void {
  const target = bridge();
  if (!target) return;
  void target.invoke("permission:audit:append", record).catch(() => {});
}

/**
 * 规则变更留痕（档位切换、会话级授权）。
 *
 * 与决策记录共用同一个落盘通道，用 `permission: "policy"` 与 `reason` 区分，避免把
 * 「切档」当成一次操作决策。
 */
export function sendPermissionPolicyAudit(input: {
  workspaceId: string;
  sessionId: string;
  kind: "mode_change" | "session_grant";
  mode: "default" | "full";
  detail?: string;
}): void {
  const target = bridge();
  if (!target) return;
  void target
    .invoke("permission:audit:append", {
      ts: Date.now(),
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      permission: "policy",
      level: "L0",
      reason: input.kind,
      categoryKey: input.kind,
      impactKind: "none",
      impactText: "",
      targetPaths: [],
      disposition: "auto",
      mode: input.mode,
      detail: input.detail,
    })
    .catch(() => {});
}
