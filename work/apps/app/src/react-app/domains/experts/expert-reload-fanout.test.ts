import { describe, expect, test } from "bun:test";

import { deferReloadAllWorkspaces } from "./expert-reload-fanout";

function makeDeps(ids: string[]) {
  const reloaded: string[] = [];
  return {
    deps: {
      listWorkspaces: () => ids.map((id) => ({ id })),
      reloadDeferred: (workspaceId: string) => {
        reloaded.push(workspaceId);
      },
    },
    reloaded,
  };
}

describe("deferReloadAllWorkspaces", () => {
  test("对全部工作区 defer reload（卸载口径：无排除）", () => {
    const { deps, reloaded } = makeDeps(["ws-a", "ws-b", "ws-c"]);
    const triggered = deferReloadAllWorkspaces(deps);
    expect(triggered).toEqual(["ws-a", "ws-b", "ws-c"]);
    expect(reloaded).toEqual(["ws-a", "ws-b", "ws-c"]);
  });

  test("exceptWorkspaceId 跳过发起工作区（召唤/sync 口径）", () => {
    const { deps, reloaded } = makeDeps(["ws-a", "ws-b", "ws-c"]);
    const triggered = deferReloadAllWorkspaces(deps, "ws-b");
    expect(triggered).toEqual(["ws-a", "ws-c"]);
    expect(reloaded).toEqual(["ws-a", "ws-c"]);
  });

  test("排除项带空白或不在清单中也能正常工作", () => {
    const { deps, reloaded } = makeDeps(["ws-a"]);
    expect(deferReloadAllWorkspaces(deps, " ws-a ")).toEqual([]);
    expect(reloaded).toEqual([]);
    expect(deferReloadAllWorkspaces(deps, "ws-gone")).toEqual(["ws-a"]);
  });

  test("空 id 工作区不触发 reload", () => {
    const { deps, reloaded } = makeDeps(["ws-a", "  "]);
    expect(deferReloadAllWorkspaces(deps)).toEqual(["ws-a"]);
    expect(reloaded).toEqual(["ws-a"]);
  });
});
