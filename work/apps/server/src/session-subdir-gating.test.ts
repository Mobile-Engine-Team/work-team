import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  resolveSessionInbox,
  resolveSessionSubdirDirectory,
  resolveWorkspaceSessionSubdirectories,
} from "./server.js";
import { SESSION_SUBDIR_MAP_FILE, SessionSubdirStore } from "./session-subdir-map.js";
import type { WorkspaceInfo } from "./types.js";

/**
 * P1-8/F1 回归封口：「子目录归属以映射存在为准」。
 * 曾是默认、后被降级的工作区（isDefault 已变 false），磁盘上仍留有 per-session
 * 子目录会话——读模型/扇出等门控不得以当下 isDefault 判定。同时反向锁定：
 * 从未默认过的普通工作区（用户目录有内容）不得被误当子目录工作区。
 */

const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mw-gating-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function workspace(path: string, opts?: { isDefault?: boolean }): WorkspaceInfo {
  return {
    id: "ws_test",
    name: "test",
    path,
    preset: "local",
    workspaceType: "local",
    ...(opts?.isDefault ? { isDefault: true } : {}),
  };
}

/** 历史会话夹具：随机 dirId 映射只存在于既有映射文件（老版本代码分配），直接写文件模拟。 */
function withSubdirMapping(root: string): { dirId: string } {
  writeFileSync(
    join(root, SESSION_SUBDIR_MAP_FILE),
    JSON.stringify({ version: 1, sessions: { ses_old: "dir_1" }, pending: [] }),
    "utf8",
  );
  mkdirSync(join(root, "dir_1"));
  return { dirId: "dir_1" };
}

describe("resolveSessionSubdirDirectory（映射存在为准）", () => {
  test("降级工作区的老会话仍解析到子目录", () => {
    const root = tempRoot();
    const { dirId } = withSubdirMapping(root);
    expect(resolveSessionSubdirDirectory(workspace(root), "ses_old")).toBe(join(root, dirId));
  });

  test("无映射的会话 → null（回退工作区根）；普通工作区任何会话 → null", () => {
    const root = tempRoot();
    withSubdirMapping(root);
    expect(resolveSessionSubdirDirectory(workspace(root), "ses_unknown")).toBeNull();
    const plain = tempRoot();
    expect(resolveSessionSubdirDirectory(workspace(plain), "ses_old")).toBeNull();
  });
});

describe("resolveSessionInbox（按会话目录形态分流 inbox 落点）", () => {
  test("历史复合映射会话（扁平化前默认空间形态）：inbox 放容器目录下并按 sid 隔离，模型相对前缀带 ../", () => {
    const root = tempRoot();
    const container = "c0";
    const composite = `${container}/2026-08-31-18-05-33`;
    mkdirSync(join(root, composite), { recursive: true });
    writeFileSync(
      join(root, SESSION_SUBDIR_MAP_FILE),
      JSON.stringify({ version: 1, sessions: { ses_composite: composite }, pending: [] }),
      "utf8",
    );
    const workspaceInfo = workspace(root, { isDefault: true });

    const inbox = resolveSessionInbox(workspaceInfo, "ses_composite");

    // 落盘：容器/.mobilework/inbox/<sid>（不在时间目录内）。
    expect(inbox.dir).toBe(join(root, container, ".mobilework", "inbox", "ses_composite"));
    // 模型（CWD = 时间目录）读取前缀：向上到容器再进 inbox。
    expect(inbox.relPrefix).toBe("../.mobilework/inbox/ses_composite");
    // 时间目录内不出现 .mobilework。
    expect(inbox.dir.startsWith(join(root, composite))).toBe(false);
  });

  test("扁平映射会话（新会话）：inbox 放会话目录内并按 sid 隔离，模型相对路径无 ../", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const tsDir = store.allocateTimestampDir(new Date(2026, 8, 15, 10, 0, 0));
    store.bind("ses_flat", tsDir);

    // 形态分类按映射值判定，与工作区是否默认无关——默认空间显式回归一次。
    const inbox = resolveSessionInbox(workspace(root, { isDefault: true }), "ses_flat");

    expect(inbox.dir).toBe(join(root, tsDir, ".mobilework", "inbox", "ses_flat"));
    expect(inbox.relPrefix).toBe(".mobilework/inbox/ses_flat");
    // 不得回到根级 inbox（用户要求：上传目录不放工作区根）。
    expect(inbox.dir.startsWith(join(root, ".mobilework"))).toBe(false);
  });

  test("共享根工作区扁平会话：inbox 同样在会话目录内（按形态分流，不按工作区类型分叉）", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const tsDir = store.allocateTimestampDir();
    store.bind("ses_shared", tsDir);

    const inbox = resolveSessionInbox(workspace(root), "ses_shared");

    expect(inbox.dir).toBe(join(root, tsDir, ".mobilework", "inbox", "ses_shared"));
    expect(inbox.relPrefix).toBe(".mobilework/inbox/ses_shared");
  });

  test("历史会话（随机名目录）与无映射会话：inbox 位置不变（回归）", () => {
    const root = tempRoot();
    const { dirId } = withSubdirMapping(root); // 随机名 dir_1
    expect(resolveSessionInbox(workspace(root), "ses_old")).toEqual({
      dir: join(root, dirId, ".mobilework", "inbox"),
      relPrefix: ".mobilework/inbox",
    });
    // 无映射会话：工作区根 inbox + sid 隔离（既有行为）。
    expect(resolveSessionInbox(workspace(root), "ses_unknown")).toEqual({
      dir: join(root, ".mobilework", "inbox", "ses_unknown"),
      relPrefix: ".mobilework/inbox/ses_unknown",
    });
    // 无 sessionId：工作区根 inbox（既有行为）。
    expect(resolveSessionInbox(workspace(root), null)).toEqual({
      dir: join(root, ".mobilework", "inbox"),
      relPrefix: ".mobilework/inbox",
    });
  });
});

describe("resolveWorkspaceSessionSubdirectories（扇出口径）", () => {
  test("降级工作区只扇出到映射知道的目录（不做磁盘扫描）", () => {
    const root = tempRoot();
    const { dirId } = withSubdirMapping(root);
    // 降级后新增的用户目录不得进入扇出
    mkdirSync(join(root, "user-added-later"));
    const result = resolveWorkspaceSessionSubdirectories(workspace(root));
    expect(result).toEqual([join(root, dirId)]);
  });

  test("当下默认工作区保持 listDirs 全量（含磁盘扫描自愈）", () => {
    const root = tempRoot();
    const { dirId } = withSubdirMapping(root);
    mkdirSync(join(root, "dir_orphan_on_disk"));
    const result = resolveWorkspaceSessionSubdirectories(workspace(root, { isDefault: true }));
    expect(result).toContain(join(root, dirId));
    expect(result).toContain(join(root, "dir_orphan_on_disk"));
  });

  test("普通工作区（无映射，目录有用户内容）→ 空数组", () => {
    const root = tempRoot();
    mkdirSync(join(root, "src"));
    expect(resolveWorkspaceSessionSubdirectories(workspace(root))).toEqual([]);
  });
});
