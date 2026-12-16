import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import {
  createWorkdirOwnershipStore,
  findOwnershipConflict,
  normalizeOwnedPath,
  type WorkdirOwnershipEntry,
} from "./workdir-ownership.js";

const ACCOUNT_A = "aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbbbbbb";

async function withLedger(fn: (ledgerPath: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "mw-ownership-"));
  try {
    await fn(join(dir, "workdir-ownership.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function storeFor(ledgerPath: string, accountId: string) {
  return createWorkdirOwnershipStore({
    env: {
      MOBILEWORK_ACCOUNT_ID: accountId,
      MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledgerPath,
    },
  });
}

function entry(path: string, ownerAccountId: string): WorkdirOwnershipEntry {
  return { path: normalizeOwnedPath(path), ownerAccountId, claimedAt: 1 };
}

describe("normalizeOwnedPath", () => {
  it("resolve 折叠分隔符、`..` 与尾分隔符", () => {
    const messy = ["x", "y", "..", "z", ""].join(sep);
    expect(normalizeOwnedPath(messy)).toBe(normalizeOwnedPath(join("x", "z")));
  });
});

describe("findOwnershipConflict（互斥三规则）", () => {
  const aRoot = ["", "data", "work", "a"].join(sep);

  it("R1:他人占用同路径", () => {
    const conflict = findOwnershipConflict(aRoot, [entry(aRoot, ACCOUNT_A)], ACCOUNT_B);
    expect(conflict?.rule).toBe("occupied");
  });

  it("R2:候选落在他人的树内部", () => {
    const conflict = findOwnershipConflict(
      join(aRoot, "sub"),
      [entry(aRoot, ACCOUNT_A)],
      ACCOUNT_B,
    );
    expect(conflict?.rule).toBe("inside_other");
  });

  it("R3:候选罩住他人目录（含公共父目录）", () => {
    const conflict = findOwnershipConflict(
      ["", "data", "work"].join(sep),
      [entry(aRoot, ACCOUNT_A), entry(["", "data", "work", "b"].join(sep), ACCOUNT_B)],
      ACCOUNT_A,
    );
    expect(conflict?.rule).toBe("covers_other");
  });

  it("同账号嵌套与同路径重领不冲突", () => {
    expect(findOwnershipConflict(aRoot, [entry(aRoot, ACCOUNT_A)], ACCOUNT_A)).toBeNull();
    expect(
      findOwnershipConflict(join(aRoot, "sub"), [entry(aRoot, ACCOUNT_A)], ACCOUNT_A),
    ).toBeNull();
  });

  it("不相交路径不冲突", () => {
    expect(
      findOwnershipConflict(["", "data", "other"].join(sep), [entry(aRoot, ACCOUNT_A)], ACCOUNT_B),
    ).toBeNull();
  });
});

describe("workdirOwnershipStore（账本 IO）", () => {
  it("空账本也拒绝共享父目录；旧的父目录条目不阻止账号独立创建", async () => {
    await withLedger(async (ledgerPath) => {
      const storage = resolve(ledgerPath, "..", "MobileWork");
      const a = storeFor(ledgerPath, ACCOUNT_A);
      await a.claim(storage, { origin: "default" });
      const b = createWorkdirOwnershipStore({ env: {
        MOBILEWORK_ACCOUNT_ID: ACCOUNT_B,
        MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledgerPath,
        MOBILEWORK_WORKSPACE_STORAGE_ROOT: storage,
      } });
      await expect(b.assertClaimable(storage)).rejects.toMatchObject({ status: 409, code: "workspace_shared_parent" });
      await expect(b.claim(storage, {})).rejects.toMatchObject({ code: "workspace_shared_parent" });
      const own = join(storage, "user-b");
      await b.claim(own, { origin: "default" });
      await expect(b.transfer(own, storage, {})).rejects.toMatchObject({ code: "workspace_shared_parent" });
      await b.assertClaimable(own);
    });
  });
  it("claim 写入；他人 claim 同路径/子路径/父路径均 409；同账号重领幂等", async () => {
    await withLedger(async (ledgerPath) => {
      const a = storeFor(ledgerPath, ACCOUNT_A);
      const b = storeFor(ledgerPath, ACCOUNT_B);
      const dir = resolve(ledgerPath, "..", "ws-a");

      await a.claim(dir, { workspaceId: "ws_1", origin: "local" });
      await expect(b.claim(dir, { origin: "local" })).rejects.toMatchObject({
        status: 409,
        code: "workspace_owned_by_other_account",
      });
      await expect(b.claim(join(dir, "sub"), {})).rejects.toMatchObject({ status: 409 });
      await expect(b.claim(resolve(dir, ".."), {})).rejects.toMatchObject({ status: 409 });
      // 同账号重领（幂等更新 meta）不抛。
      await a.claim(dir, { workspaceId: "ws_1", origin: "default" });

      const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0].ownerAccountId).toBe(ACCOUNT_A);
      expect(ledger.entries[0].origin).toBe("default");
    });
  });

  it("release 归还路径；他人随后可授权", async () => {
    await withLedger(async (ledgerPath) => {
      const a = storeFor(ledgerPath, ACCOUNT_A);
      const b = storeFor(ledgerPath, ACCOUNT_B);
      const dir = resolve(ledgerPath, "..", "ws-a");

      await a.claim(dir, {});
      await a.release(dir);
      await b.claim(dir, {});
      const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
      expect(ledger.entries[0].ownerAccountId).toBe(ACCOUNT_B);
    });
  });

  it("transfer 迁移属主；他人对旧/新路径的互斥随迁", async () => {
    await withLedger(async (ledgerPath) => {
      const a = storeFor(ledgerPath, ACCOUNT_A);
      const b = storeFor(ledgerPath, ACCOUNT_B);
      const from = resolve(ledgerPath, "..", "from");
      const to = resolve(ledgerPath, "..", "to");

      await a.claim(from, { workspaceId: "ws_1" });
      await a.transfer(from, to, { workspaceId: "ws_1" });
      // 旧路径已释放，他人可授权。
      await b.claim(from, {});
      // 新路径仍归原账号，他人不可占用。
      await expect(b.claim(to, {})).rejects.toMatchObject({ status: 409 });
    });
  });

  it("未注入账号 id（standalone server）时全部 no-op，不落盘", async () => {
    await withLedger(async (ledgerPath) => {
      const store = createWorkdirOwnershipStore({
        env: { MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledgerPath },
      });
      await store.claim("/any/path", {});
      await store.assertClaimable("/any/path");
      await store.release("/any/path");
      await store.transfer("/a", "/b", {});
      expect(store.accountId()).toBe("");
      let exists = true;
      try {
        await readFile(ledgerPath, "utf8");
      } catch {
        exists = false;
      }
      expect(exists).toBe(false);
    });
  });

  it("链接别名与真实目录互斥，释放后其他账号可领取同一真实目录", async () => {
    await withLedger(async (ledgerPath) => {
      const target = resolve(ledgerPath, "..", "账号 A 目录");
      const alias = resolve(ledgerPath, "..", "alias-a");
      await mkdir(target, { recursive: true });
      await symlink(target, alias, process.platform === "win32" ? "junction" : "dir");
      const a = storeFor(ledgerPath, ACCOUNT_A);
      const b = storeFor(ledgerPath, ACCOUNT_B);

      await a.claim(target, {});
      await expect(b.claim(alias, {})).rejects.toMatchObject({ status: 409 });
      await expect(b.claim(join(alias, "new-child"), {})).rejects.toMatchObject({ status: 409 });
      await a.release(alias);
      await b.claim(alias, {});
      const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0].path).toBe(normalizeOwnedPath(target));
      expect(ledger.entries[0].ownerAccountId).toBe(ACCOUNT_B);
    });
  });

  it("历史别名跨账号冲突时，无关的新授权也拒绝继续", async () => {
    await withLedger(async (ledgerPath) => {
      const target = resolve(ledgerPath, "..", "owned-a");
      const alias = resolve(ledgerPath, "..", "alias-a");
      const unrelated = resolve(ledgerPath, "..", "new-c");
      await mkdir(target, { recursive: true });
      await symlink(target, alias, process.platform === "win32" ? "junction" : "dir");
      await writeFile(ledgerPath, JSON.stringify({
        version: 1,
        entries: [
          { path: target, ownerAccountId: ACCOUNT_A, claimedAt: 1 },
          { path: alias, ownerAccountId: ACCOUNT_B, claimedAt: 2 },
        ],
      }));
      const c = storeFor(ledgerPath, "cccccccccccc");

      await expect(c.assertClaimable(unrelated)).rejects.toMatchObject({
        status: 409,
        code: "workspace_owned_by_other_account",
      });
      const persisted = JSON.parse(await readFile(ledgerPath, "utf8"));
      expect(persisted.entries).toHaveLength(2);
    });
  });
});
