import { describe, expect, test } from "bun:test";

import { loadFeedbackTasks, type FeedbackTaskListClient } from "./feedback-report-tasks";

type Call = { workspaceId: string; options?: { roots?: boolean; limit?: number } };

function fakeClient(
  workspaces: Array<{
    id: string;
    displayName?: string | null;
    name?: string | null;
    isDefault?: boolean;
    workspaceType?: string;
  }>,
  sessionsByWorkspace: Record<string, Array<{
    id: string;
    title?: string | null;
    parentID?: string | null;
    time?: { updated?: number; created?: number };
  }>>,
  calls: Call[] = [],
): FeedbackTaskListClient {
  return {
    listWorkspaces: async () => ({ items: workspaces }),
    listSessions: async (workspaceId, options) => {
      calls.push({ workspaceId, options });
      return { items: sessionsByWorkspace[workspaceId] ?? [] };
    },
  };
}

describe("一键上报历史任务列表", () => {
  test("按根会话请求（roots: true），子会话不进列表，按最近更新倒序", async () => {
    const calls: Call[] = [];
    const tasks = await loadFeedbackTasks(
      fakeClient(
        [
          { id: "ws-default", isDefault: true, workspaceType: "local" },
          { id: "ws-2", name: "项目空间", workspaceType: "local" },
        ],
        {
          "ws-default": [
            { id: "ses_root", title: "向 test5 写入文件", time: { updated: 200 } },
            // 引擎会话笔记子会话：带 parentID，不是用户任务。
            { id: "ses_memory", title: "session memory", parentID: "ses_root", time: { updated: 300 } },
          ],
          "ws-2": [
            { id: "ses_other", title: "另一个任务", time: { created: 100 } },
            { id: "ses_subagent", title: "memory extraction", parentID: "ses_other", time: { updated: 400 } },
          ],
        },
        calls,
      ),
      { defaultWorkspaceName: "默认工作空间" },
    );

    expect(tasks.map((task) => task.sessionId)).toEqual(["ses_root", "ses_other"]);
    expect(tasks.map((task) => task.workspaceName)).toEqual(["默认工作空间", "项目空间"]);
    // 两个工作区都显式要根会话：默认工作区不带 limit，其余仍按 200 截断。
    expect(calls).toEqual([
      { workspaceId: "ws-default", options: { roots: true } },
      { workspaceId: "ws-2", options: { roots: true, limit: 200 } },
    ]);
  });

  test("引擎忽略 roots 时按 parentID 兜底过滤子会话", async () => {
    const tasks = await loadFeedbackTasks(
      fakeClient(
        [{ id: "ws", isDefault: true, workspaceType: "local" }],
        {
          ws: [
            { id: "ses_root", title: "真实任务" },
            { id: "ses_child", title: "session memory", parentID: "  " },
            { id: "ses_child2", title: "session memory", parentID: "ses_root" },
          ],
        },
      ),
      { defaultWorkspaceName: "默认工作空间" },
    );

    // 只有空白 parentID 的会话算根会话；带 parentID 的即使引擎返回也不进列表。
    expect(tasks.map((task) => task.sessionId)).toEqual(["ses_root", "ses_child"]);
  });
});
