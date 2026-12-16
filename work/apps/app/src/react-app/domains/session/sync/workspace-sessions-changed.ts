/**
 * 定向刷新某个工作空间会话列表的事件。
 *
 * 背景:session-route 的 refreshRouteState 出于性能考虑只重新拉取「当前选中」或「从未
 * 加载过」的工作空间(见其 workspacesToLoad 过滤)——否则每次刷新都要为所有空间拉一遍
 * 任务列表,曾导致 UI 卡死。代价是:后台代码(如自动化运行器)在某个**非选中且已加载过**
 * 的空间里新建/更新会话时,泛化的 `openwork-server-settings-changed` 无法让它出现在左侧
 * 列表 —— 该空间会被过滤掉。
 *
 * 因此约定这个带 workspaceId 的事件:派发方指明是哪个空间变了,session-route 只重载它。
 */
export const WORKSPACE_SESSIONS_CHANGED_EVENT = "mobilework:workspace-sessions-changed";

export type WorkspaceSessionsChangedDetail = {
  workspaceId?: string;
  /**
   * 备选定位方式：工作空间目录。对话记忆等后台流程只持有 directory（且其 workspaceId
   * 是服务端 id，与路由 workspace.id 在远程空间下不同名），按规范化路径匹配更稳。
   */
  directory?: string;
};

/** 从事件里安全取出 workspaceId；非法/缺失返回 null。 */
export function readWorkspaceSessionsChangedDetail(event: Event): string | null {
  const detail = (event as CustomEvent<WorkspaceSessionsChangedDetail>).detail;
  const workspaceId = detail?.workspaceId;
  return typeof workspaceId === "string" && workspaceId.trim() ? workspaceId : null;
}

/** 从事件里安全取出 directory；非法/缺失返回 null。 */
export function readWorkspaceSessionsChangedDirectory(event: Event): string | null {
  const detail = (event as CustomEvent<WorkspaceSessionsChangedDetail>).detail;
  const directory = detail?.directory;
  return typeof directory === "string" && directory.trim() ? directory : null;
}
