import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/**
 * 权限决策记录（会话流提示条与本地审计的共同数据源）。
 *
 * 一决策一条记录：L0/L1 用来在会话流里给出「自动放行 / 已执行」留痕，L2/L3 用来
 * 审计与一键上报片段。记录只活在内存（按会话环形缓冲），落盘由主进程的
 * `permission:audit:append` 负责 —— 渲染层不直接写文件。
 */
import type { PermissionLevel } from "@openwork/types/permission-levels";
import type { PermissionDecision } from "./permission-decision";
import type { PermissionMode } from "./permission-policy";
import { sendPermissionAudit } from "./permission-audit";

export type PermissionDecisionDisposition = "auto" | "allow_once" | "reject";

export type PermissionAutoReason = "level" | "grant" | "full_mode";

export type PermissionDecisionRecord = {
  ts: number;
  workspaceId: string;
  sessionId: string;
  /** 请求实际所属会话（子智能体的请求上浮到根会话缓存时与 sessionId 不同）。 */
  originSessionId?: string;
  requestId?: string;
  callId?: string;
  permission: string;
  level: PermissionLevel;
  reason: string;
  categoryKey: string;
  impactKind: string;
  impactText: string;
  command?: string;
  targetPaths: string[];
  /** 工具执行结果（SRS 4.1.5：L0/L1 留痕要能看到结果）；未知时不写。 */
  outcome?: "ok" | "error";
  diffFiles?: number;
  diffAdditions?: number;
  diffDeletions?: number;
  diffSnippet?: string;
  disposition: PermissionDecisionDisposition;
  autoReason?: PermissionAutoReason;
  mode: PermissionMode;
  /** 只写审计、不在会话流再叠一条提示（同会话的外读第二次起、重复使用技能等）。 */
  noticeSuppressed?: boolean;
};

/** 每个会话保留的决策条数（只用于 UI 留痕，审计以主进程落盘为准）。 */
const HISTORY_LIMIT = 200;
/** 上报片段单独保底：L0/L1（尤其大量读取）不能把 L2/L3 挤出内存。 */
const REPORTABLE_LIMIT = 500;
/** callID 索引上限（只用于关联工具留痕，按插入顺序淘汰）。 */
const CALL_INDEX_LIMIT = 2_000;

const bySession = new Map<string, PermissionDecisionRecord[]>();
const reportableBySession = new Map<string, PermissionDecisionRecord[]>();
/** 工具调用 → 记录：键用工作区 + callID（callID 跨会话唯一，子会话与根会话共用）。 */
const byCallId = new Map<string, PermissionDecisionRecord>();
const listeners = new Set<() => void>();
let version = 0;

/** 版本号：会话流提示条用 useSyncExternalStore 订阅。 */
export function getPermissionDecisionVersion(): number {
  return version;
}

function callKey(workspaceId: string, callId: string): string {
  return `${workspaceId}::${callId}`;
}

function diffFieldsOf(decision: PermissionDecision): Pick<
  PermissionDecisionRecord,
  "diffFiles" | "diffAdditions" | "diffDeletions" | "diffSnippet"
> {
  if (!decision.diff) return {};
  return {
    diffFiles: decision.diff.files,
    diffAdditions: decision.diff.additions,
    diffDeletions: decision.diff.deletions,
    diffSnippet: decision.diff.snippet,
  };
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function recordPermissionDecision(input: {
  workspaceId: string;
  sessionId: string;
  originSessionId?: string;
  requestId?: string;
  callId?: string;
  permission: string;
  decision: PermissionDecision;
  disposition: PermissionDecisionDisposition;
  autoReason?: PermissionAutoReason;
  mode: PermissionMode;
  noticeSuppressed?: boolean;
}): PermissionDecisionRecord {
  const record: PermissionDecisionRecord = {
    ts: Date.now(),
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    originSessionId:
      input.originSessionId && input.originSessionId !== input.sessionId
        ? input.originSessionId
        : undefined,
    requestId: input.requestId,
    callId: input.callId,
    permission: input.permission,
    level: input.decision.level,
    reason: input.decision.reason,
    categoryKey: input.decision.categoryKey,
    impactKind: input.decision.impactKind,
    impactText: input.decision.impactText,
    command: input.decision.command,
    targetPaths: [...input.decision.targetPaths],
    ...diffFieldsOf(input.decision),
    disposition: input.disposition,
    autoReason: input.autoReason,
    mode: input.mode,
    noticeSuppressed: input.noticeSuppressed || undefined,
  };
  const history = bySession.get(input.sessionId) ?? [];
  history.push(record);
  if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT);
  bySession.set(input.sessionId, history);
  if (record.level === "L2" || record.level === "L3") {
    const reportable = reportableBySession.get(input.sessionId) ?? [];
    reportable.push(record);
    if (reportable.length > REPORTABLE_LIMIT) {
      reportable.splice(0, reportable.length - REPORTABLE_LIMIT);
    }
    reportableBySession.set(input.sessionId, reportable);
  }
  if (input.callId) {
    const key = callKey(input.workspaceId, input.callId);
    byCallId.delete(key);
    byCallId.set(key, record);
    if (byCallId.size > CALL_INDEX_LIMIT) {
      const oldest = byCallId.keys().next().value;
      if (typeof oldest === "string") byCallId.delete(oldest);
    }
  }
  sendPermissionAudit(record);
  notify();
  return record;
}

export function listPermissionDecisions(sessionId: string): readonly PermissionDecisionRecord[] {
  return bySession.get(sessionId) ?? [];
}

/**
 * 上报包只收 L2/L3（SRS v1.1 4.1.5：L0/L1 不进上报包）。
 * 返回的是纯数据，主进程会再按等级兜一层，双保险。
 */
export function collectReportablePermissionDecisions(sessionId: string): PermissionDecisionRecord[] {
  return [...(reportableBySession.get(sessionId) ?? [])];
}

/**
 * 有 L2/L3 记录的会话（工作区 + 会话）。
 *
 * 一键上报不再要求先勾选「包含对话日志」：没选会话时用它兜底，保证权限片段仍能进包。
 */
export function listReportablePermissionSessions(): Array<{
  workspaceId: string;
  sessionId: string;
}> {
  const sessions = new Map<string, { workspaceId: string; sessionId: string }>();
  for (const [sessionId, records] of reportableBySession) {
    const first = records[0];
    if (!first) continue;
    const key = `${first.workspaceId}::${sessionId}`;
    if (!sessions.has(key)) {
      sessions.set(key, { workspaceId: first.workspaceId, sessionId });
    }
  }
  return [...sessions.values()];
}

export function findPermissionDecisionByCall(
  workspaceId: string,
  callId: string | undefined,
): PermissionDecisionRecord | undefined {
  if (!workspaceId || !callId) return undefined;
  return byCallId.get(callKey(workspaceId, callId));
}

/**
 * 工具执行结束后补记结果（SRS 4.1.5：L0/L1 留痕要包含结果）。
 *
 * 权限决策是在放行那一刻记的，此时还不知道命令是否执行成功；这里只更新内存记录并追加
 * 一条 `tool_outcome` 审计行（审计是 append-only，不回头改历史行）。
 */
export function notePermissionDecisionOutcome(
  workspaceId: string,
  callId: string | undefined,
  outcome: "ok" | "error",
): void {
  if (!workspaceId || !callId) return;
  const record = byCallId.get(callKey(workspaceId, callId));
  if (!record || record.outcome) return;
  record.outcome = outcome;
  sendPermissionAudit({ ...record, reason: "tool_outcome", outcome });
  notify();
}

/** 会话删除时清掉该会话的决策记录（byCallId 一并失效）。 */
export function clearPermissionDecisionsForSession(sessionId: string): void {
  if (!sessionId) return;
  bySession.delete(sessionId);
  reportableBySession.delete(sessionId);
  for (const [key, record] of byCallId) {
    if (record.sessionId === sessionId || record.originSessionId === sessionId) {
      byCallId.delete(key);
    }
  }
  notify();
}

export function subscribePermissionDecisions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 测试专用：清空全部记录。 */
export function __resetPermissionDecisionLogForTest(): void {
  bySession.clear();
  reportableBySession.clear();
  byCallId.clear();
  listeners.clear();
  version = 0;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  bySession.clear();
  reportableBySession.clear();
  byCallId.clear();
  notify();
});
