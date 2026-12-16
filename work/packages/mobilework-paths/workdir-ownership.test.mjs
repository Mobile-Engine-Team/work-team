import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  appendWorkdirOwnershipEntries,
  findOwnershipConflict,
  findWorkspacePathConflict,
  normalizeOwnedPath,
  readWorkdirOwnershipEntries,
} from "./workdir-ownership.mjs";

const ACCOUNT_A = "aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbbbbbb";
const sep = path.sep;
const root = ["", "data", "work", "a"].join(sep);

describe("共享父目录准入", () => {
  const storage = path.resolve("outputs", "workspace-storage");
  it("即使账本为空也拒绝共享父目录及其祖先，允许自己的子目录", () => {
    for (const candidate of [storage, path.dirname(storage), storage + sep]) {
      assert.equal(findWorkspacePathConflict(candidate, [], ACCOUNT_A, storage)?.rule, "shared_parent");
    }
    assert.equal(findWorkspacePathConflict(path.join(storage, "user-a"), [], ACCOUNT_A, storage), null);
    assert.equal(findWorkspacePathConflict(storage + "-other", [], ACCOUNT_A, storage), null);
  });
  it("忽略误领父目录的历史条目，但仍拦截真实的跨账号目录交集", () => {
    const owned = path.join(storage, "user-a");
    const entries = [storage, owned].map((p) => ({ path: normalizeOwnedPath(p), ownerAccountId: ACCOUNT_A, claimedAt: 1 }));
    assert.equal(findWorkspacePathConflict(path.join(storage, "user-b"), entries, ACCOUNT_B, storage), null);
    assert.equal(findWorkspacePathConflict(owned, entries, ACCOUNT_B, storage)?.rule, "occupied");
    assert.equal(findWorkspacePathConflict(path.join(owned, "nested"), entries, ACCOUNT_B, storage)?.rule, "inside_other");
  });
});

async function withLedger(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mw-wo-"));
  const env = { MOBILEWORK_WORKDIR_OWNERSHIP_PATH: path.join(dir, "workdir-ownership.json") };
  try {
    return await fn(env);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function entry(p, ownerAccountId) {
  return { path: normalizeOwnedPath(p), ownerAccountId, claimedAt: 1 };
}

describe("normalizeOwnedPath / findOwnershipConflict（包内规则）", () => {
  it("resolve 折叠 `..` 与尾分隔符", () => {
    const messy = ["x", "y", "..", "z", ""].join(sep);
    assert.equal(normalizeOwnedPath(messy), normalizeOwnedPath(path.join("x", "z")));
  });

  it("三规则 + 同账号嵌套合法 + 不相交不冲突", () => {
    const aRoot = root;
    assert.equal(findOwnershipConflict(aRoot, [entry(aRoot, ACCOUNT_A)], ACCOUNT_B)?.rule, "occupied");
    assert.equal(
      findOwnershipConflict(path.join(root, "sub"), [entry(aRoot, ACCOUNT_A)], ACCOUNT_B)?.rule,
      "inside_other",
    );
    assert.equal(
      findOwnershipConflict(["", "data", "work"].join(sep), [entry(aRoot, ACCOUNT_A)], ACCOUNT_B)?.rule,
      "covers_other",
    );
    assert.equal(findOwnershipConflict(aRoot, [entry(aRoot, ACCOUNT_A)], ACCOUNT_A), null);
    assert.equal(
      findOwnershipConflict(["", "data", "other"].join(sep), [entry(aRoot, ACCOUNT_A)], ACCOUNT_B),
      null,
    );
  });
});

describe("appendWorkdirOwnershipEntries（账本追加/合并）", () => {
  it("同账号同路径更新、不同账号条目不覆盖、损坏文件按空账本重建", async () => {
    await withLedger(async (env) => {
      await appendWorkdirOwnershipEntries([entry(root, ACCOUNT_A)], env);
      // 结构修正：origin 字段
      await appendWorkdirOwnershipEntries([
        { ...entry(root, ACCOUNT_A), workspaceId: "ws_1", origin: "local" },
      ], env);
      let entries = await readWorkdirOwnershipEntries(env);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].origin, "local");

      // B 尝试追加同路径（他人条目不覆盖）。
      await appendWorkdirOwnershipEntries([entry(root, ACCOUNT_B)], env);
      entries = await readWorkdirOwnershipEntries(env);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].ownerAccountId, ACCOUNT_A);

      // 追加新路径正常合并。
      await appendWorkdirOwnershipEntries([entry(["", "data", "work", "b"].join(sep), ACCOUNT_B)], env);
      entries = await readWorkdirOwnershipEntries(env);
      assert.equal(entries.length, 2);

      const raw = JSON.parse(await readFile(env.MOBILEWORK_WORKDIR_OWNERSHIP_PATH, "utf8"));
      assert.equal(raw.version, 1);
    });
  });

  it("缺文件读作空数组", async () => {
    await withLedger(async (env) => {
      assert.deepEqual(await readWorkdirOwnershipEntries(env), []);
    });
  });
});

async function withRealDirectory(fn) {
  const output = path.resolve("outputs");
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(path.join(output, "workdir-realpath-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("真实路径归属与历史账本", () => {
  it("符号链接、链接祖先下的新目录和文件系统根使用同一真实路径口径", async () => {
    await withRealDirectory(async (dir) => {
      const target = path.join(dir, "账号 A 目录");
      const alias = path.join(dir, "alias-a");
      await mkdir(target, { recursive: true });
      await symlink(target, alias, process.platform === "win32" ? "junction" : "dir");

      assert.equal(normalizeOwnedPath(alias), normalizeOwnedPath(target));
      assert.equal(findOwnershipConflict(alias, [entry(target, ACCOUNT_A)], ACCOUNT_B)?.rule, "occupied");
      assert.equal(
        findOwnershipConflict(path.join(alias, "尚未创建", "child"), [entry(target, ACCOUNT_A)], ACCOUNT_B)?.rule,
        "inside_other",
      );
      assert.equal(
        findOwnershipConflict(path.parse(dir).root, [entry(target, ACCOUNT_A)], ACCOUNT_B)?.rule,
        "covers_other",
      );
      assert.equal(findOwnershipConflict(path.join(alias, "own-child"), [entry(target, ACCOUNT_A)], ACCOUNT_A), null);
    });
  });

  it("Linux 大小写不同的两个真实目录保持独立", async () => {
    if (process.platform === "win32" || process.platform === "darwin") return;
    await withRealDirectory(async (dir) => {
      const upper = path.join(dir, "CaseDir");
      const lower = path.join(dir, "casedir");
      await mkdir(upper);
      await mkdir(lower);
      assert.notEqual(normalizeOwnedPath(upper), normalizeOwnedPath(lower));
      assert.equal(findOwnershipConflict(lower, [entry(upper, ACCOUNT_A)], ACCOUNT_B), null);
    });
  });

  it("悬空链接和权限错误不当成可授权的新目录", async () => {
    await withRealDirectory(async (dir) => {
      const dangling = path.join(dir, "dangling");
      await symlink(path.join(dir, "missing-target"), dangling, "dir");
      assert.throws(() => normalizeOwnedPath(dangling), (error) => error?.code === "ENOENT");

      if (process.platform === "win32" || process.geteuid?.() === 0) return;
      const blocked = path.join(dir, "blocked");
      const child = path.join(blocked, "child");
      await mkdir(child, { recursive: true });
      await chmod(blocked, 0);
      try {
        assert.throws(() => normalizeOwnedPath(child), (error) => error?.code === "EACCES");
      } finally {
        await chmod(blocked, 0o700);
      }
    });
  });

  it("历史别名造成跨账号冲突时拒绝继续写账本并保留原文件", async () => {
    await withRealDirectory(async (dir) => {
      const target = path.join(dir, "owned-a");
      const alias = path.join(dir, "alias-a");
      const unrelated = path.join(dir, "new-c");
      const ledgerPath = path.join(dir, "ownership.json");
      const env = { MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledgerPath };
      await mkdir(target);
      await symlink(target, alias, process.platform === "win32" ? "junction" : "dir");
      const original = {
        version: 1,
        entries: [entry(target, ACCOUNT_A), entry(alias, ACCOUNT_B)],
      };
      await writeFile(ledgerPath, JSON.stringify(original), "utf8");

      await assert.rejects(
        appendWorkdirOwnershipEntries([entry(unrelated, "cccccccccccc")], env),
        /history conflict/,
      );
      const persisted = JSON.parse(await readFile(ledgerPath, "utf8"));
      assert.deepEqual(persisted.entries, original.entries);
    });
  });
});
