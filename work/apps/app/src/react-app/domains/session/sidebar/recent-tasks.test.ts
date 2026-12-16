import { describe, expect, test } from "bun:test";

import type { WorkspaceInfo } from "../../../../app/lib/desktop";
import type { WorkspaceSessionGroup } from "../../../../app/types";
import { selectRecentTasks } from "./recent-tasks";
import type { SessionListItem } from "./session-list";

const workspace: WorkspaceInfo = {
  id: "ws-local",
  name: "本地工作区",
  path: "/tmp/ws-local",
  preset: "default",
  workspaceType: "local",
  isDefault: true,
};

const makeSession = (id: string, updated: number): SessionListItem => ({
  id,
  title: `任务 ${id}`,
  time: { created: updated, updated },
});

const makeGroup = (sessions: SessionListItem[]): WorkspaceSessionGroup => ({
  workspace,
  sessions,
  status: "ready",
});

const idsOf = (tasks: ReturnType<typeof selectRecentTasks>) =>
  tasks.map((task) => task.session.id);

describe("selectRecentTasks —— 有更新的会话排序", () => {
  test("不传 updatedSessionIds 时退化为置顶 + recency 排序", () => {
    const group = makeGroup([makeSession("old", 100), makeSession("new", 200)]);
    expect(idsOf(selectRecentTasks(group, new Set()))).toEqual(["new", "old"]);
  });

  test("有更新的会话浮到未更新之前（updated 在右侧）", () => {
    const group = makeGroup([makeSession("fresh", 300), makeSession("stale", 100)]);
    const tasks = selectRecentTasks(group, new Set(), new Set(["stale"]));
    expect(idsOf(tasks)).toEqual(["stale", "fresh"]);
  });

  test("有更新的会话浮到未更新之前（updated 在左侧）", () => {
    const group = makeGroup([makeSession("stale", 100), makeSession("fresh", 300)]);
    const tasks = selectRecentTasks(group, new Set(), new Set(["stale"]));
    expect(idsOf(tasks)).toEqual(["stale", "fresh"]);
  });

  test("多个有更新的会话之间按 updatedTime 倒序", () => {
    const group = makeGroup([
      makeSession("u-old", 100),
      makeSession("plain", 500),
      makeSession("u-new", 300),
    ]);
    const tasks = selectRecentTasks(group, new Set(), new Set(["u-old", "u-new"]));
    expect(idsOf(tasks)).toEqual(["u-new", "u-old", "plain"]);
  });

  test("有更新且 updatedTime 相同时落到通用 tiebreak（id 字典序）", () => {
    const group = makeGroup([makeSession("b", 100), makeSession("a", 100)]);
    const tasks = selectRecentTasks(group, new Set(), new Set(["a", "b"]));
    expect(idsOf(tasks)).toEqual(["a", "b"]);
  });

  test("置顶优先于有更新", () => {
    const group = makeGroup([makeSession("pinned-old", 100), makeSession("updated-new", 300)]);
    const tasks = selectRecentTasks(
      group,
      new Set(["pinned-old"]),
      new Set(["updated-new"]),
    );
    expect(idsOf(tasks)).toEqual(["pinned-old", "updated-new"]);
  });

  test("每个任务携带 group 的 workspaceId", () => {
    const group = makeGroup([makeSession("a", 100)]);
    const tasks = selectRecentTasks(group, new Set(), new Set(["a"]));
    expect(tasks[0]?.workspaceId).toBe("ws-local");
  });
});
