import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
} from "./mobilework-skill-creator-policy.mjs";

const defaultFileOps = {
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
};

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function canonicalCustom(custom) {
  if (!isRecord(custom)) return custom;
  return {
    ...custom,
    id: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
    ...(LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.includes(custom.name)
      ? { name: MOBILEWORK_SKILL_CREATOR_SKILL_ID }
      : {}),
  };
}

export function migrateMobileWorkSkillCreatorRegistryValue(registry) {
  if (!isRecord(registry)) {
    return { changed: false, value: registry };
  }
  const next = { ...registry };
  const canonical = next[MOBILEWORK_SKILL_CREATOR_SKILL_ID];
  const legacyId = LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.find((id) => (
    isRecord(registry[id])
  ));
  const legacy = legacyId ? registry[legacyId] : undefined;
  for (const id of LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS) {
    const legacy = next[id];
    if (isRecord(legacy)) next[id] = { ...legacy, enabled: false };
  }
  if (isRecord(legacy) && !isRecord(canonical)) {
    next[MOBILEWORK_SKILL_CREATOR_SKILL_ID] = {
      ...legacy,
      ...(legacy.custom !== undefined
        ? { custom: canonicalCustom(legacy.custom) }
        : {}),
    };
  }
  return {
    changed: JSON.stringify(next) !== JSON.stringify(registry),
    value: next,
  };
}

export async function migrateMobileWorkSkillCreatorRegistries(configRoot, options = {}) {
  const operations = { ...defaultFileOps, ...options.fileOps };
  const dataRoot = path.join(configRoot, "data");
  if (!existsSync(dataRoot)) return { ok: true, migrated: 0, accounts: [] };

  let accountEntries;
  try {
    accountEntries = await operations.readdir(dataRoot, { withFileTypes: true });
  } catch (error) {
    return {
      ok: false,
      migrated: 0,
      accounts: [],
      error: error instanceof Error ? error.message : "账号技能 registry 扫描失败。",
    };
  }

  const changes = [];
  try {
    for (const entry of accountEntries.sort((left, right) => (
      left.name.localeCompare(right.name)
    ))) {
      if (!entry.isDirectory()) continue;
      const file = path.join(dataRoot, entry.name, "skills", "registry.json");
      if (!existsSync(file)) continue;
      const raw = await operations.readFile(file, "utf8");
      const parsed = JSON.parse(raw);
      const migration = migrateMobileWorkSkillCreatorRegistryValue(parsed);
      if (!migration.changed) continue;
      changes.push({
        accountId: entry.name,
        file,
        content: `${JSON.stringify(migration.value, null, 2)}\n`,
      });
    }
  } catch (error) {
    return {
      ok: false,
      migrated: 0,
      accounts: [],
      error: error instanceof Error ? error.message : "账号技能 registry 解析失败。",
    };
  }

  const staged = [];
  const activated = [];
  try {
    for (const change of changes) {
      const staging = await operations.mkdtemp(
        path.join(path.dirname(change.file), ".mobilework-skill-creator-registry-"),
      );
      const incoming = path.join(staging, "incoming.json");
      const backup = path.join(staging, "backup.json");
      await operations.writeFile(incoming, change.content, "utf8");
      staged.push({ ...change, staging, incoming, backup });
    }

    for (const change of staged) {
      let originalMoved = false;
      try {
        await operations.rename(change.file, change.backup);
        originalMoved = true;
        await operations.rename(change.incoming, change.file);
        activated.push(change);
      } catch (error) {
        if (originalMoved) {
          await operations.rename(change.backup, change.file);
        }
        throw error;
      }
    }
  } catch (error) {
    for (const change of [...activated].reverse()) {
      await operations.rm(change.file, { force: true }).catch(() => undefined);
      await operations.rename(change.backup, change.file).catch(() => undefined);
    }
    for (const change of staged) {
      await operations.rm(change.staging, { recursive: true, force: true }).catch(() => undefined);
    }
    return {
      ok: false,
      migrated: 0,
      accounts: [],
      error: error instanceof Error ? error.message : "账号技能 registry 迁移失败。",
    };
  }

  for (const change of staged) {
    await operations.rm(change.staging, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    ok: true,
    migrated: changes.length,
    accounts: changes.map((change) => change.accountId),
  };
}
