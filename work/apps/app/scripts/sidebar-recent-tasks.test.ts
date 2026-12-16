import { describe, expect, test } from "bun:test";

import type { SidebarSessionItem, WorkspaceSessionGroup } from "../src/app/types";
import { findDefaultWorkspaceGroup, selectRecentTasks } from "../src/react-app/domains/session/sidebar/recent-tasks";

function group(input: {
  id: string;
  isDefault?: boolean;
  workspaceType?: "local" | "remote";
  sessions?: SidebarSessionItem[];
}): WorkspaceSessionGroup {
  return {
    workspace: {
      id: input.id,
      name: input.id,
      path: `D:/${input.id}`,
      preset: "",
      isDefault: input.isDefault,
      workspaceType: input.workspaceType ?? "local",
    },
    sessions: input.sessions ?? [],
    status: "ready",
  };
}

describe("recent tasks", () => {
  test("finds the flagged local default workspace instead of using array order", () => {
    const expected = group({ id: "default", isDefault: true });
    expect(findDefaultWorkspaceGroup([
      group({ id: "first" }),
      group({ id: "remote", isDefault: true, workspaceType: "remote" }),
      expected,
    ])).toBe(expected);
  });

  test("deduplicates IDs and excludes archived and every non-root task", () => {
    const selected = selectRecentTasks(group({
      id: "default",
      isDefault: true,
      sessions: [
        { id: "root", title: "root", time: { updated: 10 } },
        { id: "root", title: "duplicate", time: { updated: 20 } },
        { id: "archived", title: "archived", time: { updated: 30, archived: 31 } },
        { id: "child", title: "child", parentID: "root", time: { updated: 40 } },
        { id: "orphan", title: "orphan", parentID: "missing", time: { updated: 50 } },
      ],
    }), new Set());

    expect(selected.map((item) => item.session.id)).toEqual(["root"]);
    expect(selected[0]?.session.title).toBe("duplicate");
  });

  test("applies pin-first ordering to the full eligible set before callers take five", () => {
    const sessions = Array.from({ length: 8 }, (_, index): SidebarSessionItem => ({
      id: `task-${index}`,
      title: `task-${index}`,
      time: { updated: 100 - index },
    }));
    const selected = selectRecentTasks(
      group({ id: "default", isDefault: true, sessions }),
      new Set(["task-7"]),
    );

    expect(selected.slice(0, 5).map((item) => item.session.id)).toEqual([
      "task-7",
      "task-0",
      "task-1",
      "task-2",
      "task-3",
    ]);
  });
});
