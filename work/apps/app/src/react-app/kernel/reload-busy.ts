/**
 * 判断「此刻 reload 引擎是否会打断真实运行中的任务」。
 *
 * 引擎(opencode)是唯一真相源:reload 会 dispose 掉该工作区目录的内存实例,
 * 打断其中**任一**在跑 / 等待处理的会话。因此:
 * - 能读到引擎实时忙碌集合(非 null)时,**只看它**:非空即会被打断 → 应拒绝。
 *   绝不与本地 store 求交集 —— 否则「本地只有陈旧忙碌 S1、引擎里真实在跑的是
 *   不在本地 store 的 S2(App 重启后 store 为空 / 另一客户端 / 远程 / 自动化)」这类
 *   不相交场景会漏判,把 S2 的真实任务 reload 掉。
 * - 读不到引擎实时状态(null,端点异常等)时,退回本地 store 兜底:本地标忙则拒绝
 *   (宁可误拦也不打断真实任务)。
 */
import {
  isBusySessionActivityStatus,
  type SessionActivityStatus,
} from "../domains/session/status/session-activity-store";

export function reloadWouldInterruptRun(input: {
  engineBusySessionIds: ReadonlySet<string> | null;
  localStoreBusy: boolean;
}): boolean {
  if (input.engineBusySessionIds === null) return input.localStoreBusy;
  return input.engineBusySessionIds.size > 0;
}

/**
 * 本地 store 的 busy 判定（作为 `reloadWouldInterruptRun` 的 localStoreBusy 兜底输入，
 * 与 isBusySessionActivityStatus 同口径）。`excludeSessionId`：当前会话自己的 run
 * 不拦自己的 reload（专家发送/预装链路在自身会话存活期内发起）。
 */
export function localStoreBusyForReload(
  statusesByWorkspaceId: Record<string, Record<string, SessionActivityStatus>>,
  workspaceId: string,
  excludeSessionId?: string,
): boolean {
  const statuses = statusesByWorkspaceId[workspaceId] ?? {};
  return Object.entries(statuses).some(([sessionId, status]) => (
    sessionId !== excludeSessionId && isBusySessionActivityStatus(status)
  ));
}
