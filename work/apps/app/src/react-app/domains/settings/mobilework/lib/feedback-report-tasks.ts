/**
 * 一键上报「历史任务」列表的装配（纯函数，便于单测）。
 *
 * 只列**根会话**：引擎的会话笔记（`session memory`）、跨会话记忆（`memory extraction`）
 * 与子代理都会在同一工作区里建带 `parentID` 的子会话，它们不是用户任务；勾选后还会把
 * 父会话全文的 fork 副本与记忆代理的内部轮（内部指令、工具调用、记忆文档 patch）塞进
 * 日志包。左侧栏同样按 `parentID` 过滤子会话（domains/session/sidebar/utils.ts），
 * 上报弹窗保持同一口径。
 */

export type FeedbackTask = {
  sessionId: string;
  workspaceId: string;
  title: string;
  workspaceName: string;
  updatedAt: number;
};

/** 任务列表只需要这两类字段；服务端返回的 SessionInfo 结构上兼容。 */
export type FeedbackTaskWorkspace = {
  id: string;
  displayName?: string | null;
  name?: string | null;
  isDefault?: boolean;
  workspaceType?: string;
};

export type FeedbackTaskSession = {
  id: string;
  title?: string | null;
  parentID?: string | null;
  time?: { updated?: number; created?: number };
};

export type FeedbackTaskListClient = {
  listWorkspaces: () => Promise<{ items?: FeedbackTaskWorkspace[] }>;
  listSessions: (
    workspaceId: string,
    options?: { roots?: boolean; limit?: number },
  ) => Promise<{ items?: FeedbackTaskSession[] }>;
};

/** 根会话判定：带 parentID 的是子会话（会话笔记/记忆提取/子代理），不是用户任务。 */
export function isUserTaskSession(session: FeedbackTaskSession): boolean {
  return !String(session.parentID ?? "").trim();
}

/**
 * 拉取可上报的历史任务：按工作区列出会话，只保留根会话，按最近更新倒序。
 *
 * `roots: true` 让服务端/引擎直接只返回根会话（服务端已把该参数透传给引擎；
 * 引擎的会话笔记子会话默认也会出现在列表里）。`isUserTaskSession` 是对忽略该参数
 * 的引擎变体的兜底。
 */
export async function loadFeedbackTasks(
  client: FeedbackTaskListClient,
  labels: { defaultWorkspaceName: string },
): Promise<FeedbackTask[]> {
  const list = await client.listWorkspaces();
  const entries = await Promise.all(
    (list.items ?? []).map(async (workspace) => {
      const isDefault = workspace.isDefault === true && workspace.workspaceType === "local";
      const response = isDefault
        ? await client.listSessions(workspace.id, { roots: true })
        : await client.listSessions(workspace.id, { roots: true, limit: 200 });
      const workspaceName =
        workspace.displayName?.trim()
        || workspace.name?.trim()
        || (isDefault ? labels.defaultWorkspaceName : "");
      return (response.items ?? []).filter(isUserTaskSession).map((session) => ({
        sessionId: session.id,
        workspaceId: workspace.id,
        title: session.title ?? "",
        workspaceName,
        updatedAt: session.time?.updated ?? session.time?.created ?? 0,
      }));
    }),
  );
  return entries.flat().sort((a, b) => b.updatedAt - a.updatedAt);
}
