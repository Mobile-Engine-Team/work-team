import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
/**
 * 会话级沙箱「不再询问」授权与并发批次的登记（客户端侧）。
 *
 * 为什么需要这一层：沙箱服务侧的 `trustDir` 只覆盖被点的那一级目录，且强制审批（黑名单
 * 命中）的判定链不查信任表 —— 现场日志实测「点了信任目录仍逐条弹」。产品口径（2026-10-22
 * 定案）是：点一次「信任目录」= 本任务内后续所有审批都不再询问，含工作区之外的路径
 * （引擎把语言服务器、格式化工具装到家目录与应用缓存这类落点同样覆盖）；只有黑名单命中
 * 的受保护路径仍逐条询问。所以这一层只负责「记下用户已授权」，结算交给 `sandbox-auto-settle`
 * 按「允许一次」执行（与完全访问档同一套执行器，黑名单例外也在那里判定）。
 *
 * 两类登记，都只在本会话（含子会话）内有效，新建任务或重启应用即失效：
 * - **会话级不再询问**：点「信任目录」时置位，之后本任务内到达的审批一律结算。
 * - **并发批次**：作出任一「允许类」处置时已在待批的其余审批一并结算：一个批次只点一次，
 *   不再逐条弹（黑名单命中的条目由结算执行器排除）。
 */

type TrustState = {
  /** 会话级不再询问：点过「信任目录」后为真。 */
  sessionWide: boolean;
  /** 并发批次：点击那一刻已在待批的审批键（approvalId:token）。 */
  batch: Set<string>;
};

const states = new Map<string, TrustState>();

function stateKey(workspaceId: string, rootSessionId: string): string {
  return `${workspaceId}:${rootSessionId}`;
}

function approvalKey(approvalId: string, token: string): string {
  return `${approvalId}:${token}`;
}

function stateOf(workspaceId: string, rootSessionId: string): TrustState | undefined {
  return states.get(stateKey(workspaceId, rootSessionId));
}

function ensureState(workspaceId: string, rootSessionId: string): TrustState {
  const key = stateKey(workspaceId, rootSessionId);
  const existing = states.get(key);
  if (existing) return existing;
  const created: TrustState = { sessionWide: false, batch: new Set() };
  states.set(key, created);
  return created;
}

/** 点「信任目录」：登记本任务内不再询问（黑名单例外由结算执行器判定）。 */
export function noteSandboxSessionTrust(input: { workspaceId: string; rootSessionId: string }): void {
  if (!input.workspaceId || !input.rootSessionId) return;
  ensureState(input.workspaceId, input.rootSessionId).sessionWide = true;
  notifyHitlPresentation();
}

/** 该会话是否已登记「不再询问」（供结算、面板谓词与测试断言）。 */
export function isSandboxSessionTrusted(workspaceId: string, rootSessionId: string): boolean {
  return stateOf(workspaceId, rootSessionId)?.sessionWide ?? false;
}

/** 作出任一「允许类」处置：把当时已在待批的其余审批记入并发批次，一并结算。 */
export function noteSandboxTrustBatch(input: {
  workspaceId: string;
  rootSessionId: string;
  approvals: readonly { approvalId: string; token: string }[];
}): void {
  if (!input.workspaceId || !input.rootSessionId || input.approvals.length === 0) return;
  const state = ensureState(input.workspaceId, input.rootSessionId);
  for (const approval of input.approvals) {
    state.batch.add(approvalKey(approval.approvalId, approval.token));
  }
  notifyHitlPresentation();
}

/** 该审批是否属于点击那一刻的并发批次。 */
export function isSandboxApprovalInTrustBatch(
  workspaceId: string,
  rootSessionId: string,
  approvalId: string,
  token: string,
): boolean {
  return stateOf(workspaceId, rootSessionId)?.batch.has(approvalKey(approvalId, token)) ?? false;
}

/** 结算成功（或已失效）后消费批次键：同一个审批不再重复计入。 */
export function forgetSandboxTrustApproval(
  workspaceId: string,
  rootSessionId: string,
  approvalId: string,
  token: string,
): void {
  if (stateOf(workspaceId, rootSessionId)?.batch.delete(approvalKey(approvalId, token))) notifyHitlPresentation();
}

/** 测试专用：清空登记表（模块级状态，测试各自用唯一会话 id 隔离）。 */
export function __clearSandboxTrustForTest(): void {
  states.clear();
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  states.clear();
  notifyHitlPresentation();
});
