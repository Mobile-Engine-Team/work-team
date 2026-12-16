import type { AutomationJob } from "../auth/mobilework-client";

/**
 * 定时任务的「执行方式」：
 * - isolated：每次执行新建独立会话，各次执行互不影响（默认，历史任务行为）。
 * - reuse：同一任务的所有执行共用最近一次会话，AI 能看到之前的执行记录。
 *
 * 复用不绑定固定会话 id，而是每次运行时取该任务在当前工作区下**最近一次**执行
 * 的会话；会话被删或工作区变更时自动新建。这样任务在隔离模式下跑过多次后切到
 * 复用，会接着最近那次继续，而不是随手挑一个历史会话。
 */
export type AutomationSessionMode = "isolated" | "reuse";

export function automationSessionMode(
  job: Pick<AutomationJob, "sessionMode">,
): AutomationSessionMode {
  return job.sessionMode === "reuse" ? "reuse" : "isolated";
}

/** 该任务在当前工作区下最近一次执行用的会话（从后往前找，跳过其它工作区的映射）。 */
export function latestAutomationSessionId(
  job: Pick<AutomationJob, "sessionIds">,
  workspaceId: string | undefined,
): string | undefined {
  const links = job.sessionIds ?? [];
  for (let i = links.length - 1; i >= 0; i -= 1) {
    const link = links[i];
    if (!link?.sessionId) continue;
    if (workspaceId && link.workspaceId !== workspaceId) continue;
    return link.sessionId;
  }
  return undefined;
}
