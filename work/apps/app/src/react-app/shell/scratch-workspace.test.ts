import { expect, test, describe } from "bun:test";
import type { DesktopPathRoots } from "@/app/lib/desktop";
import {
  ensureScratchWorkspace,
  resolveScratchFolderPath,
  type ScratchFolderPathDeps,
} from "./scratch-workspace";

const CANON = "/home/user/MobileWork";
const SCRATCH = "/home/user/.mobilework/scratch";

const ws = (id: string, path: string, isDefault: boolean) => ({
  id,
  path,
  isDefault,
  workspaceType: "local" as const,
});

describe("scratch convergence — single default", () => {
  test("ensureScratchWorkspace: 唯一默认 → 直接复用", async () => {
    const res = await ensureScratchWorkspace({
      client: null,
      workspaces: [ws("w_mobile", CANON, true)],
      scratchPref: null,
    });
    expect(res).toEqual({ workspaceId: "w_mobile", path: CANON });
  });

  test("ensureScratchWorkspace: 历史双默认 → 优先收敛落点(override 命中)", async () => {
    const res = await ensureScratchWorkspace({
      client: null,
      workspaces: [ws("w_scratch", SCRATCH, true), ws("w_mobile", CANON, true)],
      scratchPref: CANON, // override → resolveScratchFolderPath 直接返回,无需桌面桥
    });
    expect(res?.workspaceId).toBe("w_mobile");
  });

});

// 首启 auto-create(session-route)与兜底创建(ensureScratchWorkspace)共用的路径判定契约。
// 回归锚点:session-route 曾自行拼 `${home}/MobileWork`,绕过 override 与 UAT 身份
// (UAT 包首启会把默认工作区建到 ~/MobileWork 而非 ~/MobileWork-UAT,与坍缩/兜底认定的
// 路径分裂)。修复后所有调用方必须走 resolveScratchFolderPath。
const desktopDeps = (roots: Partial<DesktopPathRoots>): ScratchFolderPathDeps => ({
  isDesktop: () => true,
  getRoots: async () => roots as DesktopPathRoots,
});

describe("resolveScratchFolderPath — 默认工作区路径唯一判定入口", () => {
  test("设置覆盖优先,不触桌面桥", async () => {
    let bridgeCalled = false;
    const path = await resolveScratchFolderPath(" /data/custom ", {
      isDesktop: () => {
        bridgeCalled = true;
        return true;
      },
    });
    expect(path).toBe("/data/custom");
    expect(bridgeCalled).toBe(false); // override 短路在平台判定之前
  });

  test("UAT 身份:主进程下发账号目录即原样采用", async () => {
    const path = await resolveScratchFolderPath(
      null,
      desktopDeps({ defaultWorkspaceDir: "/home/user/MobileWork-UAT/user-aaaaaaaaaaaa" }),
    );
    expect(path).toBe("/home/user/MobileWork-UAT/user-aaaaaaaaaaaa");
  });

  test("prod 身份:默认工作区也是账号子目录", async () => {
    const path = await resolveScratchFolderPath(
      null,
      desktopDeps({ defaultWorkspaceDir: "/home/user/MobileWork/user-aaaaaaaaaaaa" }),
    );
    expect(path).toBe("/home/user/MobileWork/user-aaaaaaaaaaaa");
  });

  test("roots 缺账号目录:不回落共享父目录", async () => {
    const path = await resolveScratchFolderPath(
      null,
      desktopDeps({ defaultWorkspaceDir: "", homeDir: "/home/user", defaultWorkspaceName: "MobileWork-UAT" }),
    );
    expect(path).toBeNull();
  });

  test("非桌面运行时 → null", async () => {
    const path = await resolveScratchFolderPath(null, { isDesktop: () => false });
    expect(path).toBeNull();
  });

  test("桌面桥异常 → null(不抛)", async () => {
    const path = await resolveScratchFolderPath(null, {
      isDesktop: () => true,
      getRoots: async () => {
        throw new Error("bridge down");
      },
    });
    expect(path).toBeNull();
  });
});
