import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  claimLegacyDataForAccount,
  legacyClaimMarkerPath,
} from "./legacy-claim.mjs";
import { readWorkdirOwnershipEntries } from "@openwork/mobilework-paths/workdir-ownership";

const ACCOUNT = "a1b2c3d4e5f6";

async function withEnv(fn) {
  const home = await mkdtemp(path.join(os.tmpdir(), "mw-claim-"));
  const persistentRoot = path.join(home, ".mobilework");
  const userDataDir = path.join(home, "electron");
  const accountRoot = path.join(persistentRoot, "users", ACCOUNT);
  const env = {
    MOBILEWORK_WORKDIR_OWNERSHIP_PATH: path.join(persistentRoot, "workdir-ownership.json"),
  };
  try {
    return await fn({ home, persistentRoot, userDataDir, accountRoot, env });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function legacyDataSnapshot(persistentRoot) {
  // 只快照 legacy 共享数据本身；users/（账号根 + 标记）与 workdir-ownership.json
  // 是新版本自建结构，不属于「legacy 冻结」断言范围。
  const trees = ["xdg", "skills-activated", "skills", "skills-enabled", "experts", "config"];
  const snapshot = {};
  for (const name of trees) {
    snapshot[name] = await readdir(path.join(persistentRoot, name), { recursive: true });
  }
  const policyPath = path.join(persistentRoot, "skill-policy.json");
  snapshot["skill-policy.json"] = existsSync(policyPath) ? await readFile(policyPath, "utf8") : null;
  return JSON.stringify(snapshot);
}

async function seedLegacy({ persistentRoot, userDataDir }) {
  // 会话库（含 SQLite wal/shm 静态文件）、技能、专家、策略、登记表、引擎状态。
  await mkdir(path.join(persistentRoot, "xdg", "data", "opencode"), { recursive: true });
  await writeFile(path.join(persistentRoot, "xdg", "data", "opencode", "opencode-local.db"), "db-bytes");
  await writeFile(path.join(persistentRoot, "xdg", "data", "opencode", "opencode-local.db-wal"), "wal-bytes");
  await mkdir(path.join(persistentRoot, "skills-activated", "agents"), { recursive: true });
  await writeFile(path.join(persistentRoot, "skills-activated", "agents", "reviewer.md"), "# persona");
  await mkdir(path.join(persistentRoot, "skills", "my-skill"), { recursive: true });
  await writeFile(path.join(persistentRoot, "skills", "my-skill", "SKILL.md"), "skill");
  await mkdir(path.join(persistentRoot, "skills-enabled"), { recursive: true });
  await mkdir(path.join(persistentRoot, "experts", "personal", "e1"), { recursive: true });
  await writeFile(path.join(persistentRoot, "skill-policy.json"), "{}");
  await mkdir(path.join(persistentRoot, "config"), { recursive: true });
  await writeFile(path.join(persistentRoot, "config", "server.json"), JSON.stringify({
    workspaces: [
      { id: "ws_a", path: path.join(path.dirname(persistentRoot), "MobileWork"), workspaceType: "local" },
      { id: "ws_r", path: "/remote/only", workspaceType: "remote" },
    ],
    authorizedRoots: [],
  }));
  await mkdir(path.join(userDataDir, "mobile-coder-state", "config"), { recursive: true });
  await writeFile(path.join(userDataDir, "mobile-coder-state", "identity.json"), "{}");
}

describe("claimLegacyDataForAccount（首登领取）", () => {
  it("领取契约：整树拷贝、标记写入、legacy 原样未动、账本回填 local 工作区", async () => {
    await withEnv(async ({ persistentRoot, userDataDir, accountRoot, env }) => {
      await seedLegacy({ persistentRoot, userDataDir });
      const legacySnapshot = await legacyDataSnapshot(persistentRoot);

      const result = await claimLegacyDataForAccount({
        accountId: ACCOUNT, accountRoot, persistentRoot, userDataDir, env,
      });
      assert.equal(result.claimed, true);
      assert.ok(result.items.length >= 6, `领取清单: ${result.items.join(",")}`);

      assert.equal(
        await readFile(path.join(accountRoot, "xdg", "data", "opencode", "opencode-local.db"), "utf8"),
        "db-bytes",
      );
      assert.equal(
        await readFile(path.join(accountRoot, "skills-activated", "agents", "reviewer.md"), "utf8"),
        "# persona",
      );
      assert.equal(await readFile(path.join(accountRoot, "skills", "my-skill", "SKILL.md"), "utf8"), "skill");
      assert.equal(existsSync(path.join(accountRoot, "engine-state", "identity.json")), true);

      // legacy 冻结：领取后原数据目录逐项未变。
      assert.equal(await legacyDataSnapshot(persistentRoot), legacySnapshot);
      assert.ok(existsSync(legacyClaimMarkerPath(persistentRoot)));

      // 账本只回填 local 工作区（remote 不进账本）。
      const entries = await readWorkdirOwnershipEntries(env);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].ownerAccountId, ACCOUNT);
      assert.equal(entries[0].origin, "migrate");
    });
  });

  it("幂等契约：标记存在时不再拷贝；第二次登录账号不领取任何共享数据", async () => {
    await withEnv(async ({ persistentRoot, userDataDir, accountRoot, env }) => {
      await seedLegacy({ persistentRoot, userDataDir });
      const first = await claimLegacyDataForAccount({
        accountId: ACCOUNT, accountRoot, persistentRoot, userDataDir, env,
      });
      assert.equal(first.claimed, true);

      const marker = await readFile(legacyClaimMarkerPath(persistentRoot), "utf8");
      const second = await claimLegacyDataForAccount({
        accountId: "bbbbbbbbbbbb",
        accountRoot: path.join(persistentRoot, "users", "bbbbbbbbbbbb"),
        persistentRoot, userDataDir, env,
      });
      assert.deepEqual(second, { claimed: false, items: [], ledgerEntries: [] });
      // 标记未被第二个账号改写。
      assert.equal(await readFile(legacyClaimMarkerPath(persistentRoot), "utf8"), marker);
      assert.equal(existsSync(path.join(persistentRoot, "users", "bbbbbbbbbbbb")), false);
    });
  });
});
