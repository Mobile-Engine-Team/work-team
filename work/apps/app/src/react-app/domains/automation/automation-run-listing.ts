import type { AutomationRun } from "../auth/mobilework-client";

/** 「运行记录」初始显示条数，滚近底部时按同样数量追加。
 *  runs 落盘无清理、只增不减,全量渲染有性能风险,显示窗口必须限量。 */
export const RUN_LIST_PAGE_SIZE = 20;

/** 距列表底部不足这一距离时再追加一页。 */
const RUN_LIST_SCROLL_SLACK = 80;

/** 列表接近底部才追加。容器高度为 0（页签隐藏）时不追加，避免在看不见时把记录一次展完。 */
export function shouldAppendRunPage(box: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}): boolean {
  if (box.clientHeight <= 0) return false;
  return box.scrollHeight - box.scrollTop - box.clientHeight <= RUN_LIST_SCROLL_SLACK;
}

/** 任务筛选下拉未搜索时展示的最近创建条数。 */
export const RECENT_TASK_FILTER_LIMIT = 10;

export type AutomationRunStatusFilter = "all" | "running" | "completed" | "failed";

/** 在已按时间倒序的记录上筛选。不改顺序、不改传入数组。 */
export function filterAutomationRuns(
  runs: readonly AutomationRun[],
  filter: { status: AutomationRunStatusFilter; jobId?: string },
): AutomationRun[] {
  return runs.filter((run) => {
    if (filter.status !== "all" && run.status !== filter.status) return false;
    if (filter.jobId && run.jobId !== filter.jobId) return false;
    return true;
  });
}

/** 任务筛选：未搜索时取最近创建的 limit 条；有搜索词时在全部任务标题里包含匹配，仍最多返回 limit 条。 */
export function recentJobsForRunFilter<T extends { id: string; name: string; createdAt?: number }>(
  jobs: readonly T[],
  query: string,
  limit = RECENT_TASK_FILTER_LIMIT,
): T[] {
  const ordered = [...jobs].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.id.localeCompare(b.id));
  const keyword = query.trim().toLowerCase();
  const pool = keyword ? ordered.filter((job) => job.name.toLowerCase().includes(keyword)) : ordered;
  return pool.slice(0, limit);
}

/** 执行历史按时间倒序(最新在前)。返回新数组,不改传入引用。 */
export function sortRunsByTsDesc(runs: readonly AutomationRun[]): AutomationRun[] {
  return [...runs].sort((a, b) => b.ts - a.ts);
}

/** 每个任务最近一次带会话的运行 —— 供「已安排」区整条点击跳转会话。
 *  必须喂全量 runs:按显示窗口截断的数据会把低频任务挤出前 20,
 *  「已安排」区丢失该任务的最近会话跳转(与「已完成」区的显示限量解耦)。 */
export function latestRunWithSessionByJob(runs: readonly AutomationRun[]): Map<string, AutomationRun> {
  const map = new Map<string, AutomationRun>();
  for (const run of runs) {
    if (!run.sessionId) continue;
    const prev = map.get(run.jobId);
    if (!prev || run.ts > prev.ts) map.set(run.jobId, run);
  }
  return map;
}

/** 运行记录的稳定键：同一任务的同一条记录由 jobId + ts 唯一确定，用作批量勾选的 key。 */
export function automationRunKey(run: AutomationRun): string {
  return `${run.jobId}:${run.ts}`;
}

/** 单条删除与批量删除都只对已结束的记录开放：运行中、排队中的记录不出删除入口，
 *  批量态下勾选框置灰、全选也跳过它们。 */
export function isAutomationRunDeletable(run: AutomationRun): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "missed" ||
    run.status === "skipped"
  );
}

/** 空间删除时要一起清掉的运行记录：记录保存在运行所在空间下，空间没了就是孤儿。
 *  按 run.workspaceId 精确匹配，不按任务归属推。 */
export function automationRunsInWorkspace(
  runs: readonly AutomationRun[],
  workspaceId: string,
): AutomationRun[] {
  if (!workspaceId) return [];
  return runs.filter((run) => run.workspaceId === workspaceId);
}

/** 侧栏删除一条对话时要一起清掉的运行记录。只认这条对话，不按任务把其它次执行也清掉。 */
export function automationRunsForSession(
  runs: readonly AutomationRun[],
  sessionId: string,
): AutomationRun[] {
  if (!sessionId) return [];
  return runs.filter((run) => run.sessionId === sessionId);
}
