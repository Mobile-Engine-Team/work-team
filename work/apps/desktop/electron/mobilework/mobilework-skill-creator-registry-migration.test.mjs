import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  migrateMobileWorkSkillCreatorRegistries,
  migrateMobileWorkSkillCreatorRegistryValue,
} from "./mobilework-skill-creator-registry-migration.mjs";

async function writeRegistry(root, accountId, registry) {
  const file = path.join(root, "data", accountId, "skills", "registry.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  return file;
}

describe("MobileWork skill creator registry migration", () => {
  it("prefers skill-manager state, preserves legacy fields, and lets canonical state win", () => {
    assert.deepEqual(migrateMobileWorkSkillCreatorRegistryValue({
      "skill-manager": {
        installed: true,
        enabled: true,
        installFailed: true,
        custom: { id: "skill-manager", name: "skill-manager", source: "local" },
      },
      "skill-creator": {
        installed: true,
        enabled: true,
        custom: { id: "skill-creator", name: "skill-creator", source: "local" },
      },
    }), {
      changed: true,
      value: {
        "skill-manager": {
          installed: true,
          enabled: false,
          installFailed: true,
          custom: { id: "skill-manager", name: "skill-manager", source: "local" },
        },
        "skill-creator": {
          installed: true,
          enabled: false,
          custom: { id: "skill-creator", name: "skill-creator", source: "local" },
        },
        "mobilework-skill-creator": {
          installed: true,
          enabled: true,
          installFailed: true,
          custom: { id: "mobilework-skill-creator", name: "mobilework-skill-creator", source: "local" },
        },
      },
    });

    assert.deepEqual(migrateMobileWorkSkillCreatorRegistryValue({
      "skill-manager": { installed: true, enabled: true },
      "skill-creator": { installed: true, enabled: false },
      "mobilework-skill-creator": { installed: true, enabled: true },
    }), {
      changed: true,
      value: {
        "skill-manager": { installed: true, enabled: false },
        "skill-creator": { installed: true, enabled: false },
        "mobilework-skill-creator": { installed: true, enabled: true },
      },
    });

    assert.deepEqual(migrateMobileWorkSkillCreatorRegistryValue({
      "mobilework-expert-manager": { installed: true, enabled: true },
    }), {
      changed: false,
      value: {
        "mobilework-expert-manager": { installed: true, enabled: true },
      },
    });
  });

  it("migrates every account registry in one activation", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-creator-registries-"));
    try {
      const accountA = await writeRegistry(root, "A", {
        "skill-manager": {
          installed: true,
          enabled: false,
          custom: { id: "skill-manager", name: "skill-manager" },
        },
      });
      const accountB = await writeRegistry(root, "B", {
        "skill-creator": { installed: true, enabled: false },
        "mobilework-skill-creator": { installed: true, enabled: true },
      });

      assert.deepEqual(await migrateMobileWorkSkillCreatorRegistries(root), {
        ok: true,
        migrated: 1,
        accounts: ["A"],
      });
      assert.deepEqual(JSON.parse(await readFile(accountA, "utf8")), {
        "skill-manager": {
          installed: true,
          enabled: false,
          custom: { id: "skill-manager", name: "skill-manager" },
        },
        "mobilework-skill-creator": {
          installed: true,
          enabled: false,
          custom: { id: "mobilework-skill-creator", name: "mobilework-skill-creator" },
        },
      });
      assert.deepEqual(JSON.parse(await readFile(accountB, "utf8")), {
        "skill-creator": { installed: true, enabled: false },
        "mobilework-skill-creator": { installed: true, enabled: true },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back every account when activation fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-creator-registries-"));
    try {
      const accountA = await writeRegistry(root, "A", {
        "skill-manager": { installed: true, enabled: false },
      });
      const accountB = await writeRegistry(root, "B", {
        "skill-creator": { installed: true, enabled: true },
      });
      const originals = await Promise.all([
        readFile(accountA, "utf8"),
        readFile(accountB, "utf8"),
      ]);
      let incomingMoves = 0;

      const result = await migrateMobileWorkSkillCreatorRegistries(root, {
        fileOps: {
          async rename(from, to) {
            if (path.basename(from) === "incoming.json") {
              incomingMoves += 1;
              if (incomingMoves === 2) throw new Error("simulated activation failure");
            }
            await rename(from, to);
          },
        },
      });

      assert.equal(result.ok, false);
      assert.match(result.error, /simulated activation failure/);
      assert.equal(await readFile(accountA, "utf8"), originals[0]);
      assert.equal(await readFile(accountB, "utf8"), originals[1]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
