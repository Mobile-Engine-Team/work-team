import { describe, expect, test } from "bun:test";

import type { OpenworkWorkspaceInfo } from "@/app/lib/openwork-server";
import {
  buildRouteRefreshSnapshot,
  pruneRouteWorkspaceErrors,
  resolveRouteSelectedWorkspaceId,
  toSessionGroups,
  type RouteWorkspace,
} from "./session-route-workspaces";
import { buildSessionTreeState, flattenSessionRows } from "../domains/session/sidebar/utils";

const WORKSPACES = [{ id: "ws_a" }, { id: "ws_b" }, { id: "ws_c" }];

function serverWorkspace(id: string): OpenworkWorkspaceInfo {
  return { id, name: id, path: `/${id}`, preset: "default", workspaceType: "local" };
}

function desktopWorkspace(id: string): RouteWorkspace {
  return { ...serverWorkspace(id), displayNameResolved: `桌面 ${id}` };
}

function snapshotInput(overrides: Partial<Parameters<typeof buildRouteRefreshSnapshot>[0]>) {
  return {
    serverWorkspaces: [serverWorkspace("ws_a"), serverWorkspace("ws_b")],
    serverActiveId: null,
    desktopWorkspaces: [],
    workspaceOrderIds: [],
    loadedWorkspaceIds: new Set<string>(),
    sessionsByWorkspaceId: {},
    routeWorkspaceId: "",
    storedActiveId: null,
    selectedSessionId: null,
    ...overrides,
  };
}

describe("resolveRouteSelectedWorkspaceId", () => {
  test("URL 选中的工作区优先(需在列表中)", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: "ws_b",
        storedActiveId: "ws_a",
        serverActiveId: "ws_c",
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_b");
  });

  test("URL id 不在列表时回退到 localStorage 最后活跃", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: "ws_gone",
        storedActiveId: "ws_a",
        serverActiveId: "ws_c",
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_a");
  });

  test("URL 与 localStorage 都无效时回退到 server activeId", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: "",
        storedActiveId: "ws_gone",
        serverActiveId: "ws_c",
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_c");
  });

  test("server activeId 不做成员校验(保持原语义)", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: null,
        storedActiveId: null,
        serverActiveId: "ws_elsewhere",
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_elsewhere");
  });

  test("server activeId 为空时回退到列表首项", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: undefined,
        storedActiveId: "",
        serverActiveId: null,
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_a");
  });

  test("全部缺失时返回空串", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: "",
        storedActiveId: null,
        serverActiveId: "",
        workspaces: [],
      }),
    ).toBe("");
  });

  test("server activeId 带空白时先 trim", () => {
    expect(
      resolveRouteSelectedWorkspaceId({
        routeWorkspaceId: "",
        storedActiveId: "",
        serverActiveId: "  ws_b  ",
        workspaces: WORKSPACES,
      }),
    ).toBe("ws_b");
  });
});


describe("buildRouteRefreshSnapshot", () => {
  test("合并 server 与 desktop 列表并派生 displayNameResolved,desktop 独有项追加在后", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({ desktopWorkspaces: [desktopWorkspace("ws_a"), desktopWorkspace("ws_desktop_only")] }),
    );

    expect(snapshot.nextWorkspaces.map((workspace) => workspace.id)).toEqual([
      "ws_a",
      "ws_b",
      "ws_desktop_only",
    ]);
    // server 视图优先,desktop 的 displayName 仅在 server 缺失时兜底(见 mergeRouteWorkspaces)。
    expect(snapshot.nextWorkspaces[0]?.displayNameResolved).toBe("ws_a");
    expect(snapshot.nextWorkspaces[2]?.displayNameResolved).toBe("桌面 ws_desktop_only");
  });

  test("按 workspaceOrderIds 排序,未登记的 id 保持相对顺序在后", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({ workspaceOrderIds: ["ws_b"] }),
    );

    expect(snapshot.nextWorkspaces.map((workspace) => workspace.id)).toEqual(["ws_b", "ws_a"]);
  });

  test("保留仍在列表工作区的会话缓存,离开列表的缓存丢弃,新入列表的置空", () => {
    const cachedA = [{ id: "s_a1" }];
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({
        serverWorkspaces: [serverWorkspace("ws_a"), serverWorkspace("ws_new")],
        sessionsByWorkspaceId: { ws_a: cachedA, ws_gone: [{ id: "s_gone" }] },
      }),
    );

    expect(snapshot.nextSessionsByWorkspaceId).toEqual({ ws_a: cachedA, ws_new: [] });
    // 同一数组引用,不是拷贝 —— 侧栏缓存逐字保留。
    expect(snapshot.nextSessionsByWorkspaceId.ws_a).toBe(cachedA);
  });

  test("已加载记账:workspacesToLoad 只含选中与从未加载的工作区", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({
        routeWorkspaceId: "ws_a",
        loadedWorkspaceIds: new Set(["ws_a", "ws_b"]),
      }),
    );

    expect(snapshot.workspacesToLoad.map((workspace) => workspace.id)).toEqual(["ws_a"]);
  });

  test("retrying 记账:会话为空且(选中或从未加载)的工作区", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({
        routeWorkspaceId: "ws_a",
        loadedWorkspaceIds: new Set(["ws_a"]),
        sessionsByWorkspaceId: { ws_b: [{ id: "s_b1" }] },
      }),
    );

    // ws_a:选中但空会话 → 重试中;ws_b:未加载但有缓存会话 → 不在重试列。
    expect(snapshot.retryingWorkspaceIds).toEqual(["ws_a"]);
  });

  test("URL 选中优先于 server activeId 与列表首项", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({ routeWorkspaceId: "ws_b", serverActiveId: "ws_a" }),
    );

    expect(snapshot.nextWorkspaceId).toBe("ws_b");
  });

  test("selectedSessionId 所在工作区覆盖选中回退链", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({
        routeWorkspaceId: "ws_a",
        selectedSessionId: "s_b1",
        sessionsByWorkspaceId: { ws_b: [{ id: "s_b1" }] },
      }),
    );

    expect(snapshot.nextWorkspaceId).toBe("ws_b");
  });

  test("selectedSessionId 不在任何缓存里时不覆盖选中", () => {
    const snapshot = buildRouteRefreshSnapshot(
      snapshotInput({ routeWorkspaceId: "ws_a", selectedSessionId: "s_unknown" }),
    );

    expect(snapshot.nextWorkspaceId).toBe("ws_a");
  });

  // refresh 失败/断连时回退列表来自 workspaceBootstrap（desktop 条目）。isDefault
  // 若丢失，侧栏 findDefaultWorkspaceGroup 识别不到默认空间：「工作任务」归零、
  // 默认空间掉进「空间」树（2026-10 偶现侧栏默认空间错位 bug）。
  // 形态一：server 列表带 flag（SSOT），合并后保留；形态二：server 列表不可用为空、
  // desktop 条目整体成为列表（missingDesktop 追加），flag 同样保留。
  test("isDefault 经 server 合并与 desktop 独有回退两条路径都保留", () => {
    const serverDefault: OpenworkWorkspaceInfo = { ...serverWorkspace("ws_a"), isDefault: true };
    const desktopDefault: RouteWorkspace = {
      ...serverWorkspace("ws_a"),
      displayNameResolved: "桌面 ws_a",
    };
    const merged = buildRouteRefreshSnapshot(
      snapshotInput({ serverWorkspaces: [serverDefault], desktopWorkspaces: [desktopDefault] }),
    );
    expect(merged.nextWorkspaces.find((workspace) => workspace.id === "ws_a")?.isDefault).toBe(true);

    const desktopOnly: RouteWorkspace = {
      ...serverWorkspace("ws_desktop_only"),
      isDefault: true,
      displayNameResolved: "桌面 ws_desktop_only",
    };
    const fallback = buildRouteRefreshSnapshot(
      snapshotInput({ serverWorkspaces: [], desktopWorkspaces: [desktopOnly] }),
    );
    expect(fallback.nextWorkspaces.find((workspace) => workspace.id === "ws_desktop_only")?.isDefault).toBe(true);
  });
});

describe("pruneRouteWorkspaceErrors", () => {
  test("仍在列表的工作区保留旧错误,离开列表的丢弃,新入列表的补 null", () => {
    expect(
      pruneRouteWorkspaceErrors(
        { ws_a: "boom", ws_gone: "stale" },
        [{ id: "ws_a" }, { id: "ws_new" }],
      ),
    ).toEqual({ ws_a: "boom", ws_new: null });
  });
});

describe("toSessionGroups", () => {
  test("剔除引擎自建的记忆子会话,普通子会话保留", () => {
    const groups = toSessionGroups(
      [desktopWorkspace("ws_a")],
      {
        ws_a: [
          { id: "ses_root", title: "每日 AI 新闻推送", time: { updated: 300 } },
          { id: "ses_memory", title: "session memory", parentID: "ses_root", time: { updated: 200 } },
          { id: "ses_extract", title: "memory extraction", parentID: "ses_root", time: { updated: 100 } },
          { id: "ses_subagent", title: "调研子任务", parentID: "ses_root", time: { updated: 50 } },
        ],
      },
      {},
      new Set(),
    );

    expect(groups).toHaveLength(1);
    const sessions = groups[0]?.sessions ?? [];
    expect(sessions.map((session) => session.id)).toEqual(["ses_root", "ses_subagent"]);

    // 用户可见路径：展开主任务后，侧栏行里只剩主任务与普通子智能体子会话，
    // 引擎自建的记忆子会话在进入分组前就没了（截图为缺陷现场）。
    const tree = buildSessionTreeState(sessions);
    const rows = flattenSessionRows(sessions, 6, tree, new Set(["ses_root"]), new Set());
    expect(rows.map((row) => `${row.depth}:${row.session.id}`)).toEqual([
      "0:ses_root",
      "1:ses_subagent",
    ]);
  });
});
