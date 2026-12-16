/**
 * 自动化任务 → 会话页显示状态（渲染进程内共享）。
 *
 * 任务执行时 runner 已经知道本次会话要用的工具；把工具 id 按 **sessionId** 记在这里，
 * 会话页挂载时直接读取点亮「工具」绿点。这样显示既不再依赖「任务↔会话」关联是否已落盘，
 * 也不依赖路由 normalize 后的 workspace id（同一会话在界面上可能挂在不同 workspace 下）。
 */
const taskToolsBySession = new Map<string, string[]>();

/** 记录本次自动化会话使用的工作区工具（runner 在执行开始时调用）。 */
export function rememberAutomationTaskTools(sessionId: string, toolIds: readonly string[]): void {
  const key = sessionId.trim();
  if (!key) return;
  const ids = toolIds.map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) return;
  taskToolsBySession.set(key, ids);
}

/** 读取任务带入会话的工具 id（会话页挂载时用；没有记录返回空数组）。 */
export function automationTaskToolsFor(sessionId: string): string[] {
  return taskToolsBySession.get(sessionId.trim()) ?? [];
}
