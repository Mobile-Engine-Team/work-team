import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { ACCOUNT_SCOPED_ENV_KEYS } from "@openwork/mobilework-paths";

import {
  activeAccountId,
  activeAccountWorkspaceDir,
  applyAccountScopedEnv,
  bindAccountScopedPaths,
  readActiveAccountId,
  setCommittedAccountReader,
} from "./account-scoped-env.mjs";
import { createDesktopPathContext } from "./desktop-path-context.mjs";

async function withTempHome(fn) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-account-env-"));
  setCommittedAccountReader(null);
  try {
    return await fn(home, path.join(home, "dev-electron"));
  } finally {
    setCommittedAccountReader(null);
    bindAccountScopedPaths(null);
    await rm(home, { recursive: true, force: true });
  }
}

async function writeSnapshot(home, accountId) {
  const snapshotPath = path.join(home, ".mobilework", "current-account.json");
  await mkdir(path.dirname(snapshotPath), { recursive: true });
  await writeFile(
    snapshotPath,
    accountId
      ? JSON.stringify({ account: { id: accountId }, savedAt: 1 })
      : "{}",
    "utf8",
  );
  return snapshotPath;
}

async function commitAccount(home, accountId) {
  await writeSnapshot(home, accountId);
  setCommittedAccountReader(() => accountId);
}

describe("账号路径资格", () => {
  it("仅有派生账号快照不恢复账号能力", async () => {
    await withTempHome(async (home, userDataDir) => {
      bindAccountScopedPaths(createDesktopPathContext({ systemHomeDir: home, userDataDir }));
      await writeSnapshot(home, "uncommitted");
      assert.equal(activeAccountId(), null);
      assert.equal(activeAccountWorkspaceDir(), null);
    });
  });
  it("默认工作区随账号切换，登出不暴露共享父目录；使用完整账号 id", async () => {
    await withTempHome(async (home, userDataDir) => {
      const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName: ".mobilework", defaultWorkspaceName: "MobileWork" });
      bindAccountScopedPaths(paths);
      try {
        assert.equal(activeAccountWorkspaceDir(), null);
        for (const id of ["aaaaaa111111", "aaaaaa222222"]) {
          await commitAccount(home, id);
          assert.equal(activeAccountWorkspaceDir(), path.join(home, "MobileWork", `user-${id}`));
        }
        await commitAccount(home, null);
        assert.equal(activeAccountWorkspaceDir(), null);
      } finally {
        bindAccountScopedPaths(null);
      }
    });
  });
  it("读出 account.id；空快照 / 缺文件 / 损坏 / 空白 id 一律按登出处理", async () => {
    await withTempHome(async (home) => {
      const snapshotPath = await writeSnapshot(home, "aabbccddeeff");
      assert.equal(readActiveAccountId(snapshotPath), "aabbccddeeff");

      await writeFile(snapshotPath, "{}", "utf8");
      assert.equal(readActiveAccountId(snapshotPath), null);

      assert.equal(readActiveAccountId(path.join(home, "missing.json")), null);

      await writeFile(snapshotPath, "{corrupt", "utf8");
      assert.equal(readActiveAccountId(snapshotPath), null);

      await writeFile(snapshotPath, JSON.stringify({ account: { id: "  " } }), "utf8");
      assert.equal(readActiveAccountId(snapshotPath), null);
    });
  });
});

describe("applyAccountScopedEnv（桌面换根契约）", () => {
  it("登录态：全部作用域键指向 users/<id>，目录被建出；未绑定 paths 时为 no-op", async () => {
    await withTempHome(async (home, userDataDir) => {
      const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName: ".mobilework", defaultWorkspaceName: "MobileWork" });
      await commitAccount(home, "aabbccddeeff");
      bindAccountScopedPaths(paths);
      assert.equal(activeAccountId(), "aabbccddeeff");

      /** @type {NodeJS.ProcessEnv} */
      const target = { UNRELATED_KEY: "keep" };
      const accountRoot = path.join(home, ".mobilework", "users", "aabbccddeeff");
      await mkdir(accountRoot, { recursive: true });
      await chmod(accountRoot, 0o755);
      const applied = applyAccountScopedEnv(target);
      assert.deepEqual(Object.keys(applied).sort(), [...ACCOUNT_SCOPED_ENV_KEYS].sort());
      for (const key of ACCOUNT_SCOPED_ENV_KEYS) {
        assert.ok(target[key].startsWith(accountRoot + path.sep), `${key} 未指向账号根`);
      }
      assert.equal(target.MOBILEWORK_ACCOUNT_ID, "aabbccddeeff");
      assert.equal(target.UNRELATED_KEY, "keep");
      assert.ok(existsSync(path.join(accountRoot, "skills-activated")));
      assert.ok(existsSync(path.join(accountRoot, "skills")));
      assert.ok(existsSync(path.join(accountRoot, "engine-state")));
      if (process.platform !== "win32") {
        for (const directory of [path.dirname(accountRoot), accountRoot, target.XDG_CONFIG_HOME, target.MOBILEWORK_SKILLS_DIR]) {
          assert.equal((await stat(directory)).mode & 0o777, 0o700, `${directory} 应为 0700`);
        }
      }

      bindAccountScopedPaths(null);
      const cleared = applyAccountScopedEnv(target);
      assert.deepEqual(cleared, {});
      for (const key of ACCOUNT_SCOPED_ENV_KEYS) assert.equal(target[key], undefined);
      assert.equal(target.MOBILEWORK_ACCOUNT_ID, undefined);
      assert.equal(target.UNRELATED_KEY, "keep");
    });
  });

  it("换号：先删后设，账号 A 的根不残留到账号 B", async () => {
    await withTempHome(async (home, userDataDir) => {
      const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName: ".mobilework", defaultWorkspaceName: "MobileWork" });
      bindAccountScopedPaths(paths);
      /** @type {NodeJS.ProcessEnv} */
      const target = {};
      await commitAccount(home, "aaaaaaaaaaaa");
      applyAccountScopedEnv(target);
      await commitAccount(home, "bbbbbbbbbbbb");
      applyAccountScopedEnv(target);
      const rootB = path.join(home, ".mobilework", "users", "bbbbbbbbbbbb");
      for (const key of ACCOUNT_SCOPED_ENV_KEYS) {
        assert.ok(!target[key].includes("aaaaaaaaaaaa"), `${key} 残留账号 A 的根`);
        assert.ok(target[key].startsWith(rootB + path.sep));
      }
    });
  });

  it("登出：清空全部作用域键（回落共享根行为由消费者 env 缺省实现）", async () => {
    await withTempHome(async (home, userDataDir) => {
      const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName: ".mobilework", defaultWorkspaceName: "MobileWork" });
      bindAccountScopedPaths(paths);
      /** @type {NodeJS.ProcessEnv} */
      const target = {};
      await commitAccount(home, "aaaaaaaaaaaa");
      applyAccountScopedEnv(target);
      await commitAccount(home, null);
      const applied = applyAccountScopedEnv(target);
      assert.deepEqual(applied, {});
      for (const key of ACCOUNT_SCOPED_ENV_KEYS) assert.equal(target[key], undefined);
    });
  });

  it("dev 模式：账号根落在 dev 虚拟 home 的 .mobilework/users 下（快照仍在持久根，与 store 一致）", async () => {
    await withTempHome(async (home, userDataDir) => {
      const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dev: true, dataDirName: ".mobilework", defaultWorkspaceName: "MobileWork" });
      // current-account.json 由 store 写在持久根（configureMobileworkStore 钉死），
      // dev 虚拟 home 只承接账号数据根。
      await commitAccount(home, "aabbccddeeff");
      bindAccountScopedPaths(paths);
      /** @type {NodeJS.ProcessEnv} */
      const target = {};
      applyAccountScopedEnv(target);
      const devRoot = path.join(userDataDir, "mobilework-dev-data", "home", ".mobilework", "users", "aabbccddeeff");
      assert.ok(target.XDG_DATA_HOME.startsWith(devRoot + path.sep));
      assert.ok(target.MOBILE_CODER_CONFIG_DIR.startsWith(devRoot + path.sep));
    });
  });
});
