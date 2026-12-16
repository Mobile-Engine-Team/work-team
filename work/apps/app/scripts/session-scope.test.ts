import { describe, expect, it } from "bun:test";

import {
  findBestOwningWorkspaceRoot,
  sessionBelongsToWorkspace,
  sessionBelongsToWorkspaceStrict,
} from "../src/app/lib/session-scope";
import { normalizeDirectoryPath } from "../src/app/utils";

describe("sessionBelongsToWorkspace", () => {
  const root = "/home/user/mobilework";

  it("keeps a session whose directory equals the workspace root", () => {
    expect(sessionBelongsToWorkspace({ sessionDirectory: root, workspaceRoot: root })).toBe(true);
  });

  it("keeps a subdir session for the DEFAULT workspace", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: `${root}/dir_abc`,
        workspaceRoot: root,
        isDefaultWorkspace: true,
      }),
    ).toBe(true);
  });

  // 原断言是「非默认空间拒收子目录会话」。该门控只是「当时只有默认空间会用子目录布局」
  // 的顺带条件,并非为了防某个具体误收(见 5b51ca0ef);而它在「更改默认工作空间」后
  // 会把原默认空间的历史任务全部隐藏 —— 那些会话是它当默认时建的,磁盘布局不会因降级
  // 而改变。故子目录归属改为不依赖 isDefault。
  it("keeps a subdir session even when the workspace is no longer the default", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: `${root}/dir_abc`,
        workspaceRoot: root,
        isDefaultWorkspace: false,
      }),
    ).toBe(true);
  });

  // 回归锁:降级后的原默认空间必须仍认领自己根目录下的 per-session 子目录会话。
  it("keeps a demoted default workspace's per-session subdir sessions", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: "C:/Users/luyic/MobileWork/98ecg8dc",
        workspaceRoot: "C:/Users/luyic/MobileWork",
        isDefaultWorkspace: false,
      }),
    ).toBe(true);
  });

  // 前缀匹配不得误收「同前缀但不同目录」的兄弟工作区(MobileWork vs MobileWork2)。
  it("rejects a sibling workspace that merely shares a path prefix", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: `${root}2/dir_abc`,
        workspaceRoot: root,
        isDefaultWorkspace: false,
      }),
    ).toBe(false);
  });

  it("rejects an unrelated directory", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: "/other/place",
        workspaceRoot: root,
        isDefaultWorkspace: true,
      }),
    ).toBe(false);
  });

  it("does not treat a sibling prefix as a subdir (no separator)", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: `${root}-sibling/dir_abc`,
        workspaceRoot: root,
        isDefaultWorkspace: true,
      }),
    ).toBe(false);
  });

  it("tolerates a trailing slash on the root", () => {
    expect(
      sessionBelongsToWorkspace({
        sessionDirectory: `${root}/dir_abc`,
        workspaceRoot: `${root}/`,
        isDefaultWorkspace: true,
      }),
    ).toBe(true);
  });

  it("keeps everything when no workspace root is provided (no scoping)", () => {
    expect(sessionBelongsToWorkspace({ sessionDirectory: "/anything", workspaceRoot: "" })).toBe(true);
  });

  it("rejects a session with no directory when a root is set", () => {
    expect(sessionBelongsToWorkspace({ sessionDirectory: "", workspaceRoot: root })).toBe(false);
  });
});

// ── 嵌套工作区的归属:findBestOwningWorkspaceRoot + sessionBelongsToWorkspaceStrict ─
describe("findBestOwningWorkspaceRoot (longest-prefix unique ownership)", () => {
  const ROOT_X = "/home/user/MobileWork";        // 默认空间
  const ROOT_A = "/home/user/MobileWork/space-a"; // 空间 A:A3 默认存储下创建
  const ROOT_B = "/home/user/MobileWork/space-b"; // 空间 B
  const ROOT_OTHER = "/home/user/projects";       // 另一个独立工作区

  // 返回值经 normalizeDirectoryPath（目录**身份键**）：分隔符统一为正斜杠，并在
  // 大小写不敏感平台（darwin / win32）折叠大小写。断言一律与归一形比较，既可移植，
  // 又仍然钉住「选中了哪个根」这一唯一在意的语义。
  it("returns the child root when a session lives inside the nested workspace", () => {
    const sessionDir = `${ROOT_A}/98ecg8dc`;
    const best = findBestOwningWorkspaceRoot(sessionDir, [ROOT_X, ROOT_A, ROOT_B, ROOT_OTHER]);
    expect(best).toBe(normalizeDirectoryPath(ROOT_A));
  });

  it("returns the exact root when session directory equals the workspace root", () => {
    expect(findBestOwningWorkspaceRoot(ROOT_A, [ROOT_X, ROOT_A])).toBe(normalizeDirectoryPath(ROOT_A));
    expect(findBestOwningWorkspaceRoot(ROOT_X, [ROOT_X, ROOT_A])).toBe(normalizeDirectoryPath(ROOT_X));
  });

  it("returns the parent root for sessions created directly in the default workspace (not nested)", () => {
    const sessionDir = `${ROOT_X}/abcd1234`;
    const best = findBestOwningWorkspaceRoot(sessionDir, [ROOT_X, ROOT_A, ROOT_B]);
    expect(best).toBe(normalizeDirectoryPath(ROOT_X));
  });

  it("picks the deepest root when three+ layers nest", () => {
    const deep = "/x/y/z";
    const sessionDir = `${deep}/deep-session`;
    const best = findBestOwningWorkspaceRoot(sessionDir, ["/x", "/x/y", "/x/y/z", "/a/b"]);
    expect(best).toBe(deep);
  });

  it("matches Windows backslash/forward-slash paths uniformly", () => {
    const sessionDir = "C:\\Users\\luyic\\MobileWork\\space-a\\98ecg8dc";
    const best = findBestOwningWorkspaceRoot(sessionDir, [
      "C:/Users/luyic/MobileWork",
      "C:/Users/luyic/MobileWork/space-a",
    ]);
    // normalizeDirectoryPath 会把反斜杠统一为正斜杠；大小写不敏感平台（darwin/win32）
    // 再折叠大小写，因此这里按归一形断言，而不是候选的原始拼写。
    expect(best).toBe(normalizeDirectoryPath("C:/Users/luyic/MobileWork/space-a"));
  });

  it("ignores empty / null / undefined candidates", () => {
    const best = findBestOwningWorkspaceRoot(`${ROOT_A}/s`, [null, "", undefined, ROOT_X, ROOT_A]);
    expect(best).toBe(normalizeDirectoryPath(ROOT_A));
  });

  it("returns null when no candidate contains the session directory", () => {
    expect(findBestOwningWorkspaceRoot("/totally/elsewhere", [ROOT_X, ROOT_A])).toBeNull();
    expect(findBestOwningWorkspaceRoot("", [ROOT_X])).toBeNull();
    expect(findBestOwningWorkspaceRoot(ROOT_X, [])).toBeNull();
  });
});

describe("sessionBelongsToWorkspaceStrict (唯一归属:修复默认空间与子空间共享会话)", () => {
  const ROOT_X = "/home/user/MobileWork";
  const ROOT_A = "/home/user/MobileWork/space-a";
  const candidates = [ROOT_X, ROOT_A, "/home/user/projects"];

  it("child workspace claims its sub-session", () => {
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: `${ROOT_A}/98ecg8dc`,
        workspaceRoot: ROOT_A,
        candidateWorkspaceRoots: candidates,
      }),
    ).toBe(true);
  });

  // ★ 本次 bug 的核心回归:父目录不再被子目录工作区的会话误归属到自己。
  it("parent workspace does NOT own sessions of a nested child workspace", () => {
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: `${ROOT_A}/98ecg8dc`,
        workspaceRoot: ROOT_X,
        candidateWorkspaceRoots: candidates,
      }),
    ).toBe(false);
  });

  it("parent still owns sessions created directly under its own per-session dirs", () => {
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: `${ROOT_X}/abcd1234`,
        workspaceRoot: ROOT_X,
        candidateWorkspaceRoots: candidates,
      }),
    ).toBe(true);
    // 同一会话不能同时归属到 A。
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: `${ROOT_X}/abcd1234`,
        workspaceRoot: ROOT_A,
        candidateWorkspaceRoots: candidates,
      }),
    ).toBe(false);
  });

  it("degrades to legacy prefix match when candidate list is empty (remote or no roots)", () => {
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: `${ROOT_X}/abcd`,
        workspaceRoot: ROOT_X,
        candidateWorkspaceRoots: [],
      }),
    ).toBe(true);
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: "/unrelated",
        workspaceRoot: ROOT_X,
        candidateWorkspaceRoots: [],
      }),
    ).toBe(false);
  });

  it("rejects session with null/empty dir when a root is set", () => {
    expect(
      sessionBelongsToWorkspaceStrict({
        sessionDirectory: "",
        workspaceRoot: ROOT_X,
        candidateWorkspaceRoots: candidates,
      }),
    ).toBe(false);
  });
});
