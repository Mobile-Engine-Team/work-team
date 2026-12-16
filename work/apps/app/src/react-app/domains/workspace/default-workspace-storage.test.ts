import { describe, expect, test } from "bun:test";

import {
  defaultWorkspaceDirFromList,
  joinDefaultStoragePath,
  resolveDefaultStorageDir,
  type DefaultWorkspaceLike,
} from "./default-workspace-storage";

function workspace(overrides: Partial<DefaultWorkspaceLike>): DefaultWorkspaceLike {
  return { id: "ws_1", ...overrides };
}

describe("joinDefaultStoragePath", () => {
  test("Windows 反斜杠目录沿用 \\ 分隔符", () => {
    expect(joinDefaultStoragePath("C:\\mw\\workspaces", "demo")).toBe("C:\\mw\\workspaces\\demo");
  });

  test("POSIX 目录使用 / 分隔符", () => {
    expect(joinDefaultStoragePath("/home/u/workspaces", "demo")).toBe("/home/u/workspaces/demo");
  });

  test("去除目录尾部分隔符后再拼接", () => {
    expect(joinDefaultStoragePath("C:\\mw\\workspaces\\", "demo")).toBe("C:\\mw\\workspaces\\demo");
    expect(joinDefaultStoragePath("/home/u/workspaces///", "demo")).toBe("/home/u/workspaces/demo");
  });

  test("名称两侧空白被裁剪", () => {
    expect(joinDefaultStoragePath("C:\\mw", "  demo  ")).toBe("C:\\mw\\demo");
  });

  test("空目录或空名返回空串", () => {
    expect(joinDefaultStoragePath("", "demo")).toBe("");
    expect(joinDefaultStoragePath("   ", "demo")).toBe("");
    expect(joinDefaultStoragePath("C:\\mw", "")).toBe("");
    expect(joinDefaultStoragePath("C:\\mw", "   ")).toBe("");
  });
});

describe("defaultWorkspaceDirFromList", () => {
  test("取第一个 isDefault 本地工作空间的 path", () => {
    const list: DefaultWorkspaceLike[] = [
      workspace({ id: "ws_a", path: "C:\\ws\\a" }),
      workspace({ id: "ws_b", isDefault: true, path: "C:\\ws\\b" }),
      workspace({ id: "ws_c", isDefault: true, path: "C:\\ws\\c" }),
    ];
    expect(defaultWorkspaceDirFromList(list)).toBe("C:\\ws\\b");
  });

  test("workspaceType 未标注时视为 local", () => {
    expect(
      defaultWorkspaceDirFromList([workspace({ id: "ws_a", isDefault: true, path: "/ws/a" })]),
    ).toBe("/ws/a");
  });

  test("跳过 remote 的默认工作空间与空 path 的默认项", () => {
    const list: DefaultWorkspaceLike[] = [
      workspace({
        id: "ws_remote",
        isDefault: true,
        workspaceType: "remote",
        path: "https://example.com/ws/remote",
      }),
      workspace({ id: "ws_empty", isDefault: true, path: "  " }),
    ];
    expect(defaultWorkspaceDirFromList(list)).toBeNull();
  });

  test("无默认项返回 null", () => {
    expect(defaultWorkspaceDirFromList([])).toBeNull();
    expect(defaultWorkspaceDirFromList([workspace({ id: "ws_a", path: "C:\\ws\\a" })])).toBeNull();
  });
});

describe("resolveDefaultStorageDir", () => {
  test("列表命中默认工作空间时优先，不调用 fallback", async () => {
    let fallbackCalled = false;
    const dir = await resolveDefaultStorageDir({
      workspaces: [workspace({ id: "ws_b", isDefault: true, path: "C:\\ws\\b" })],
      resolveScratchFolderPathFallback: async () => {
        fallbackCalled = true;
        return "C:\\scratch";
      },
    });
    expect(dir).toBe("C:\\ws\\b");
    expect(fallbackCalled).toBe(false);
  });

  test("列表无默认项时回落到 fallback", async () => {
    const dir = await resolveDefaultStorageDir({
      workspaces: [],
      resolveScratchFolderPathFallback: async () => "/scratch",
    });
    expect(dir).toBe("/scratch");
  });

  test("无 fallback 且列表无默认项时返回 null", async () => {
    const dir = await resolveDefaultStorageDir({ workspaces: [] });
    expect(dir).toBeNull();
  });

  test("fallback 返回空串视为不可得", async () => {
    const dir = await resolveDefaultStorageDir({
      workspaces: [],
      resolveScratchFolderPathFallback: async () => "",
    });
    expect(dir).toBeNull();
  });

  test("fallback 抛错时返回 null 而不向外传播", async () => {
    const dir = await resolveDefaultStorageDir({
      workspaces: [],
      resolveScratchFolderPathFallback: async () => {
        throw new Error("boom");
      },
    });
    expect(dir).toBeNull();
  });
});
