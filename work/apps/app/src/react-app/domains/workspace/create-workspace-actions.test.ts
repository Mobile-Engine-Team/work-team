import { describe, expect, test } from "bun:test";

import type { WorkspaceInfo, WorkspaceList } from "@/app/lib/desktop";
import { OpenworkServerError } from "@/app/lib/openwork-server";

import {
  createWorkspaceByLocalFolder,
  createWorkspaceInDefaultStorage,
  type CreateWorkspaceDeps,
} from "./create-workspace-actions";

function workspaceInfo(id: string): WorkspaceInfo {
  return {
    id,
    name: `ws ${id}`,
    path: `C:\\mw\\${id}`,
    preset: "default",
    workspaceType: "local",
  };
}

test("两个创建入口都将共享父目录拒绝呈现为专用提示", async () => {
  const createLocalWorkspace = async (): Promise<WorkspaceList> => {
    throw new OpenworkServerError(409, "workspace_shared_parent", "reserved storage root");
  };
  expect(await createWorkspaceByLocalFolder({ createLocalWorkspace, pickDirectory: async () => "C:\\MobileWork" }))
    .toEqual({ ok: false, reason: "shared_parent" });
  expect(await createWorkspaceInDefaultStorage({ createLocalWorkspace, resolveDefaultStorageDir: async () => "C:\\" }, { name: "MobileWork" }))
    .toEqual({ ok: false, reason: "shared_parent" });
});

function makeList(
  workspaces: WorkspaceInfo[],
  extra: { selectedId?: string; activeId?: string } = {},
): WorkspaceList {
  return { workspaces, ...extra };
}

const LIST = makeList([workspaceInfo("ws_old"), workspaceInfo("ws_new")], { selectedId: "ws_new" });

function baseDeps(overrides: Partial<CreateWorkspaceDeps> = {}): CreateWorkspaceDeps {
  return {
    createLocalWorkspace: async () => LIST,
    pickDirectory: async () => null,
    resolveDefaultStorageDir: async () => null,
    ...overrides,
  };
}

describe("createWorkspaceByLocalFolder", () => {
  test("未注入 pickDirectory 时静默取消", async () => {
    const result = await createWorkspaceByLocalFolder(baseDeps({ pickDirectory: undefined }));
    expect(result).toEqual({ ok: false, reason: "cancelled" });
  });

  test.each([null, "", "   "])("选择器返回 %j 视为用户取消", async (picked) => {
    const result = await createWorkspaceByLocalFolder(
      baseDeps({ pickDirectory: async () => picked }),
    );
    expect(result).toEqual({ ok: false, reason: "cancelled" });
  });

  test("默认使用 starter 预设，名称取自文件夹末段，结果带选中工作空间 id", async () => {
    const calls: Array<{ folderPath: string; name: string; preset: string }> = [];
    const result = await createWorkspaceByLocalFolder({
      createLocalWorkspace: async (payload) => {
        calls.push(payload);
        return LIST;
      },
      pickDirectory: async () => "D:\\projects\\MyWs",
    });
    expect(calls).toEqual([{ folderPath: "D:\\projects\\MyWs", name: "MyWs", preset: "starter" }]);
    expect(result).toEqual({
      ok: true,
      workspaceId: "ws_new",
      name: "MyWs",
      folderPath: "D:\\projects\\MyWs",
      list: LIST,
    });
  });

  test("options.preset 覆盖默认预设", async () => {
    let receivedPreset = "";
    await createWorkspaceByLocalFolder(
      {
        createLocalWorkspace: async (payload) => {
          receivedPreset = payload.preset;
          return LIST;
        },
        pickDirectory: async () => "D:\\projects\\MyWs",
      },
      { preset: "custom-preset" },
    );
    expect(receivedPreset).toBe("custom-preset");
  });

  test("列表无 selectedId/activeId 时回退到末位工作空间 id", async () => {
    const fallbackList = makeList([workspaceInfo("ws_first"), workspaceInfo("ws_last")]);
    const result = await createWorkspaceByLocalFolder({
      createLocalWorkspace: async () => fallbackList,
      pickDirectory: async () => "D:\\projects\\MyWs",
    });
    if (!result.ok) throw new Error(`expected success, got ${result.reason}`);
    expect(result.workspaceId).toBe("ws_last");
  });

  test("创建失败返回 create_failed 且携带 Error.message", async () => {
    const result = await createWorkspaceByLocalFolder({
      createLocalWorkspace: async () => {
        throw new Error("server down");
      },
      pickDirectory: async () => "D:\\projects\\MyWs",
    });
    expect(result).toEqual({ ok: false, reason: "create_failed", error: "server down" });
  });

  test("非 Error 抛出值序列化为字符串错误信息", async () => {
    const result = await createWorkspaceByLocalFolder({
      createLocalWorkspace: async () => {
        throw "ipc timeout";
      },
      pickDirectory: async () => "D:\\projects\\MyWs",
    });
    expect(result).toEqual({ ok: false, reason: "create_failed", error: "ipc timeout" });
  });
});

describe("createWorkspaceInDefaultStorage", () => {
  const STORAGE_DIR = "C:\\mw\\workspaces";

  test("未注入/解析不到默认存储目录时返回 no_default_storage", async () => {
    expect(
      await createWorkspaceInDefaultStorage(
        baseDeps({ resolveDefaultStorageDir: undefined }),
        { name: "demo" },
      ),
    ).toEqual({ ok: false, reason: "no_default_storage" });
    expect(
      await createWorkspaceInDefaultStorage(baseDeps(), { name: "demo" }),
    ).toEqual({ ok: false, reason: "no_default_storage" });
  });

  test("非法名称返回 invalid_name 且不触发创建", async () => {
    let called = false;
    const result = await createWorkspaceInDefaultStorage({
      createLocalWorkspace: async () => {
        called = true;
        return LIST;
      },
      resolveDefaultStorageDir: async () => STORAGE_DIR,
    }, { name: "a/b" });
    expect(result).toEqual({ ok: false, reason: "invalid_name" });
    expect(called).toBe(false);
  });

  test("默认存储位置下重名返回 invalid_name 且不触发创建", async () => {
    let called = false;
    const result = await createWorkspaceInDefaultStorage(
      {
        createLocalWorkspace: async () => {
          called = true;
          return LIST;
        },
        resolveDefaultStorageDir: async () => STORAGE_DIR,
      },
      { name: "Proj", existingWorkspacePaths: ["C:\\other\\ws", "C:\\mw\\workspaces\\Proj"] },
    );
    expect(result).toEqual({ ok: false, reason: "invalid_name" });
    expect(called).toBe(false);
  });

  test("合法名称按裁剪后的名字在存储目录下创建", async () => {
    const calls: Array<{ folderPath: string; name: string; preset: string }> = [];
    const result = await createWorkspaceInDefaultStorage(
      {
        createLocalWorkspace: async (payload) => {
          calls.push(payload);
          return LIST;
        },
        resolveDefaultStorageDir: async () => STORAGE_DIR,
      },
      { name: "  NewWs  " },
    );
    expect(calls).toEqual([
      { folderPath: "C:\\mw\\workspaces\\NewWs", name: "NewWs", preset: "starter" },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.name).toBe("NewWs");
      expect(result.folderPath).toBe("C:\\mw\\workspaces\\NewWs");
      expect(result.workspaceId).toBe("ws_new");
    }
  });

  test("创建失败返回 create_failed", async () => {
    const result = await createWorkspaceInDefaultStorage({
      createLocalWorkspace: async () => {
        throw new Error("mkdir denied");
      },
      resolveDefaultStorageDir: async () => STORAGE_DIR,
    }, { name: "NewWs" });
    expect(result).toEqual({ ok: false, reason: "create_failed", error: "mkdir denied" });
  });
});
