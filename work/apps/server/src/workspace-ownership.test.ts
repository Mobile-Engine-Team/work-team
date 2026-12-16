import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { isOrphanedSubworkspaceSession, resolveOwningWorkspace } from "./workspace-ownership.js";
import { MOBILEWORK_WORKSPACE_MARKER_FILE, mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";

const SEP = "/";

describe("resolveOwningWorkspace", () => {
  const registry = [
    { id: "ws_parent", path: "/home/user/MobileWork" },
    { id: "ws_child", path: "/home/user/MobileWork/mw-1" },
    { id: "ws_sibling", path: "/home/user/mw-other" },
    { id: "ws_remote", path: "" },
  ];

  test("根目录归根工作区", () => {
    expect(resolveOwningWorkspace("/home/user/MobileWork", registry, SEP)).toBe("ws_parent");
  });

  test("普通子目录归父工作区", () => {
    expect(resolveOwningWorkspace("/home/user/MobileWork/2026-09-04-10-17-18", registry, SEP)).toBe("ws_parent");
  });

  test("嵌套子工作区根及其子树归子工作区（最长前缀）", () => {
    expect(resolveOwningWorkspace("/home/user/MobileWork/mw-1", registry, SEP)).toBe("ws_child");
    expect(resolveOwningWorkspace("/home/user/MobileWork/mw-1/2026-09-04-10-17-18", registry, SEP)).toBe("ws_child");
  });

  test("共享字符串前缀的兄弟目录不归属（sep 防误配）", () => {
    expect(resolveOwningWorkspace("/home/user/MobileWork-other/x", registry, SEP)).toBeNull();
    expect(resolveOwningWorkspace("/home/user/mw-other", registry, SEP)).toBe("ws_sibling");
  });

  test("空 path 的工作区不参与归属", () => {
    expect(resolveOwningWorkspace("/anything", [{ id: "ws_remote", path: "" }], SEP)).toBeNull();
  });

  test("空目录输入返回 null", () => {
    expect(resolveOwningWorkspace("", registry, SEP)).toBeNull();
    expect(resolveOwningWorkspace(null, registry, SEP)).toBeNull();
    expect(resolveOwningWorkspace(undefined, registry, SEP)).toBeNull();
  });

  test("父根带多余尾分隔符时仍不得赢过嵌套子工作区（比长度也要过目录身份归一）", () => {
    // 回归：比包含时归一了、比长度时用裸 realpath，父根就能凭多余的尾分隔符拿更长长度。
    const weird = [
      { id: "ws_parent", path: "/home/user/MobileWork////" },
      { id: "ws_child", path: "/home/user/MobileWork/mw-1" },
    ];
    expect(resolveOwningWorkspace("/home/user/MobileWork/mw-1/x", weird, SEP)).toBe("ws_child");
    expect(resolveOwningWorkspace("/home/user/MobileWork/x", weird, SEP)).toBe("ws_parent");
  });

  test("大小写不敏感口径下大小写变体同归属", () => {
    expect(
      resolveOwningWorkspace("/HOME/USER/MOBILEWORK/mw-1/x", registry, SEP, { caseSensitive: false }),
    ).toBe("ws_child");
  });

  test("大小写敏感口径下大小写变体不归属", () => {
    expect(
      resolveOwningWorkspace("/HOME/USER/MobileWork/x", registry, SEP, { caseSensitive: true }),
    ).toBeNull();
  });

  test("realpath 归一后按解析结果归属（符号链接两侧）", () => {
    const realpath = (p: string) => (p.startsWith("/var/") ? `/private${p}` : p);
    const macRegistry = [
      { id: "ws_parent", path: "/var/folders/ws" },
      { id: "ws_child", path: "/var/folders/ws/nested" },
    ];
    expect(
      resolveOwningWorkspace("/private/var/folders/ws/nested/ses-dir", macRegistry, SEP, { realpath }),
    ).toBe("ws_child");
  });

  test("多级嵌套取最具体者", () => {
    const deep = [
      { id: "ws_a", path: "/r" },
      { id: "ws_b", path: "/r/b" },
      { id: "ws_c", path: "/r/b/c" },
    ];
    expect(resolveOwningWorkspace("/r/b/c/x", deep, SEP)).toBe("ws_c");
    expect(resolveOwningWorkspace("/r/b/other", deep, SEP)).toBe("ws_b");
  });
});

describe("isOrphanedSubworkspaceSession", () => {
  const REGISTRY = [
    { id: "ws_parent", path: "/home/user/MobileWork" },
    { id: "ws_child", path: "/home/user/MobileWork/6666" },
  ];

  test("第一级子目录有工作区标记文件且不在注册表 → 孤儿（automation-* 删除场景）", () => {
    const probes: string[] = [];
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork/automation-2026-09-20-16-45-31/2026-09-20-17-00-00",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: (dir) => {
          probes.push(dir);
          return true;
        },
      }),
    ).toBe(true);
    // 探测路径由 mobileworkWorkspaceMarkerPath 构造（绝对路径解析，供真实 existsSync 使用）。
    expect(probes).toEqual([
      mobileworkWorkspaceMarkerPath(join("/home/user/MobileWork", "automation-2026-09-20-16-45-31")),
    ]);
  });

  test("第一级子目录仍是注册根 → 非孤儿（兜底：正常前缀归属已挡）", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork/6666/run",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: () => true,
      }),
    ).toBe(false);
  });

  test("无标记的普通会话时间目录 → 非孤儿", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork/2026-09-20-16-34-59",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: () => false,
      }),
    ).toBe(false);
  });

  test("专家工作流在会话时间目录写的裸 .opencode 不构成工作区标记 → 非孤儿（2026-09-22 会话消失回归）", () => {
    // deeptrading/deepinspect 专家团会在会话产物目录写 .opencode/scripts/*.mjs；
    // 只有 .mobilework-workspace 标记文件才算工作区根。探测的必须是标记文件路径，
    // 而不是 .opencode 目录。
    const probes: string[] = [];
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork/2026-09-22-15-08-55",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: (markerPath) => {
          probes.push(markerPath);
          return false;
        },
      }),
    ).toBe(false);
    expect(probes).toEqual([
      mobileworkWorkspaceMarkerPath(join("/home/user/MobileWork", "2026-09-22-15-08-55")),
    ]);
    expect(probes[0].endsWith(MOBILEWORK_WORKSPACE_MARKER_FILE)).toBe(true);
    expect(probes[0].includes(".opencode")).toBe(false);
  });

  test("会话目录恰为归属根本身（无第一级子目录）→ 非孤儿", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: () => true,
      }),
    ).toBe(false);
  });

  test("共享字符串前缀的兄弟目录不误判（sep 防误配同口径）", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/home/user/MobileWork-other/x",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: () => true,
      }),
    ).toBe(false);
  });

  test("大小写不敏感口径下大小写变体同样命中子目录身份（子目录名折叠后构造探测路径）", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/HOME/USER/MobileWork/AUTOMATION-X/run",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        options: { caseSensitive: false },
        markerExists: (dir) => dir === mobileworkWorkspaceMarkerPath(join("/home/user/MobileWork", "automation-x")),
      }),
    ).toBe(true);
  });

  test("realpath 归一后按解析结果判定（符号链接两侧）", () => {
    const realpath = (p: string) => (p.startsWith("/var/") ? `/private${p}` : p);
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/private/var/folders/ws/automation-x/run",
        ownerRoot: "/var/folders/ws",
        workspaces: [{ id: "ws_parent", path: "/var/folders/ws" }],
        options: { realpath },
        markerExists: (dir) => dir === mobileworkWorkspaceMarkerPath(join("/var/folders/ws", "automation-x")),
      }),
    ).toBe(true);
  });

  test("空 ownerRoot / 空目录 → false", () => {
    expect(
      isOrphanedSubworkspaceSession({
        directory: "/x",
        ownerRoot: "",
        workspaces: REGISTRY,
        markerExists: () => true,
      }),
    ).toBe(false);
    expect(
      isOrphanedSubworkspaceSession({
        directory: "",
        ownerRoot: "/home/user/MobileWork",
        workspaces: REGISTRY,
        markerExists: () => true,
      }),
    ).toBe(false);
  });
});
