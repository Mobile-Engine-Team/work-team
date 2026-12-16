import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { readServerWorkspaceEntries } from "./runtime.mjs";
import { stableWorkspaceId } from "./workspace-registry.mjs";
import { normalizeOwnedPath } from "@openwork/mobilework-paths/workdir-ownership";

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mobilework-server-ws-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeServerJson(dir, payload) {
  const configPath = path.join(dir, "server.json");
  await writeFile(configPath, typeof payload === "string" ? payload : `${JSON.stringify({ defaultWorkspaceBootstrap: { state: "completed" }, ...payload }, null, 2)}\n`, "utf8");
  return configPath;
}

describe("readServerWorkspaceEntries", () => {
  it("换号启动不选择共享父目录或其他账号的工作区，远程目录保持原语义", async () => {
    await withTempDir(async (dir) => {
      const storage = path.join(dir, "MobileWork");
      const other = path.join(storage, "user-a");
      const own = path.join(storage, "user-b");
      const ledger = path.join(dir, "ownership.json");
      await writeFile(ledger, JSON.stringify({ version: 1, entries: [
        { path: normalizeOwnedPath(other), ownerAccountId: "a", claimedAt: 1 },
      ] }));
      const configPath = await writeServerJson(dir, { workspaces: [
        { id: "parent", path: storage }, { id: "other", path: other },
        { id: "wrong-directory", path: own, directory: other },
        { id: "own", path: own }, { id: "remote", path: other, workspaceType: "remote" },
      ] });
      const entries = await readServerWorkspaceEntries({ configPath, env: {
        MOBILEWORK_ACCOUNT_ID: "b", MOBILEWORK_WORKSPACE_STORAGE_ROOT: storage,
        MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledger,
      } });
      assert.deepEqual(entries.map((entry) => entry.id), ["own", "remote"]);
    });
  });
  it("reads workspaces in file order (server active order), first entry first", async () => {
    await withTempDir(async (dir) => {
      const active = path.join(dir, "active");
      const other = path.join(dir, "other");
      const configPath = await writeServerJson(dir, {
        workspaces: [
          { id: "ws_active", path: active, name: "Active", workspaceType: "local" },
          { id: "ws_other", path: other, name: "Other", workspaceType: "local" },
        ],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries.length, 2);
      assert.equal(entries[0].id, "ws_active");
      assert.equal(entries[0].path, active);
      assert.equal(entries[1].id, "ws_other");
    });
  });

  it("resolves relative local paths against the server.json directory", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, {
        workspaces: [{ id: "ws_rel", path: "relative-ws", workspaceType: "local" }],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries[0].path, path.join(dir, "relative-ws"));
    });
  });

  it("keeps remote entries marked remote and does not resolve their path", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, {
        workspaces: [
          {
            id: "ws_remote",
            path: "remote/dir",
            workspaceType: "remote",
            remoteType: "openwork",
            baseUrl: "https://example.test",
          },
        ],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries[0].workspaceType, "remote");
      assert.equal(entries[0].path, "remote/dir");
    });
  });

  it("derives a stable id for legacy entries missing one", async () => {
    await withTempDir(async (dir) => {
      const legacy = path.join(dir, "legacy");
      const configPath = await writeServerJson(dir, {
        workspaces: [{ path: legacy, name: "Legacy", workspaceType: "local" }],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      // localWorkspaceId 已随登记表退役删除;派生式即 stableWorkspaceId(path)。
      assert.equal(entries[0].id, stableWorkspaceId(legacy));
    });
  });

  it("falls back through the name chain like the server does", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, {
        workspaces: [
          { id: "ws_a", path: "/tmp/a", displayName: "展示名", workspaceType: "local" },
          { id: "ws_b", path: "/tmp/b", workspaceType: "local" },
        ],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries[0].name, "展示名");
      assert.equal(entries[0].displayName, "展示名");
      assert.equal(entries[1].name, "b");
      assert.equal(entries[1].displayName, null);
    });
  });

  it("returns null when the file is missing", async () => {
    await withTempDir(async (dir) => {
      const entries = await readServerWorkspaceEntries({ configPath: path.join(dir, "nope.json") });
      assert.equal(entries, null);
    });
  });

  it("登记文件损坏时报错，不当作首次安装", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, "{ not json");
      await assert.rejects(readServerWorkspaceEntries({ configPath }), /登记文件损坏/);
    });
  });

  it("登记结构错误时报错，不当作空工作区", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, { workspaces: "nope" });
      await assert.rejects(readServerWorkspaceEntries({ configPath }), /登记文件结构无效/);
    });
  });

  it("returns an empty list for a first-launch server.json (empty workspaces)", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, { workspaces: [] });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.deepEqual(entries, []);
    });
  });

  it("skips malformed entries but keeps valid ones", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, {
        workspaces: [null, "junk", { id: "ws_ok", path: "/tmp/ok", workspaceType: "local" }],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries.length, 1);
      assert.equal(entries[0].id, "ws_ok");
    });
  });

  // 渲染层 refresh 失败/断连时把本函数输出作为回退工作区列表；isDefault 必须透传，
  // 否则侧栏 findDefaultWorkspaceGroup 识别不到默认空间（「工作任务」归零、默认空间
  // 掉进「空间」树，见 2026-10 偶现侧栏默认空间错位 bug）。
  it("passes through the isDefault flag on local entries", async () => {
    await withTempDir(async (dir) => {
      const configPath = await writeServerJson(dir, {
        workspaces: [
          { id: "ws_default", path: "/tmp/default", name: "默认工作空间", workspaceType: "local", isDefault: true },
          { id: "ws_plain", path: "/tmp/plain", name: "Other", workspaceType: "local" },
        ],
      });
      const entries = await readServerWorkspaceEntries({ configPath });
      assert.equal(entries[0].isDefault, true);
      assert.equal("isDefault" in entries[1], false);
    });
  });

  it("被隔离规则过滤掉的登记经 onSkip 上报，供启动提示说明工作区为何消失", async () => {
    await withTempDir(async (dir) => {
      const storage = path.join(dir, "MobileWork");
      const other = path.join(storage, "user-a");
      const own = path.join(storage, "user-b");
      const ledger = path.join(dir, "ownership.json");
      await writeFile(ledger, JSON.stringify({ version: 1, entries: [
        { path: normalizeOwnedPath(other), ownerAccountId: "a", claimedAt: 1 },
      ] }));
      const configPath = await writeServerJson(dir, { workspaces: [
        { id: "parent", path: storage },
        { id: "other", path: other },
        { id: "own", path: own },
      ] });
      const skipped = [];
      const entries = await readServerWorkspaceEntries({
        configPath,
        env: {
          MOBILEWORK_ACCOUNT_ID: "b", MOBILEWORK_WORKSPACE_STORAGE_ROOT: storage,
          MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledger,
        },
        onSkip: (skip) => skipped.push(skip),
      });
      assert.deepEqual(entries.map((entry) => entry.id), ["own"]);
      assert.deepEqual(skipped.map((skip) => [path.basename(skip.path), skip.reason]), [
        ["MobileWork", "shared_parent"],
        ["user-a", "occupied"],
      ]);
    });
  });

  it("无法解析真实路径的登记只跳过该项，不阻断其他工作区恢复", async () => {
    await withTempDir(async (dir) => {
      const dangling = path.join(dir, "dangling");
      const valid = path.join(dir, "valid");
      await symlink(path.join(dir, "missing"), dangling, "dir");
      const configPath = await writeServerJson(dir, { workspaces: [
        { id: "broken", path: dangling },
        { id: "valid", path: valid },
      ] });
      const entries = await readServerWorkspaceEntries({ configPath, env: {
        MOBILEWORK_ACCOUNT_ID: "a",
        MOBILEWORK_WORKDIR_OWNERSHIP_PATH: path.join(dir, "ownership.json"),
      } });
      assert.deepEqual(entries.map((entry) => entry.id), ["valid"]);
    });
  });
});
