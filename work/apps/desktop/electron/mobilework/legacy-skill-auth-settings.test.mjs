import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createLegacySkillAuthSettingsMigration } from "./legacy-skill-auth-settings.mjs";

let root;
let registryPath;
const accountId = "0123456789ab";
const writeJson = (file, value) => writeFile(file, JSON.stringify(value));
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "legacy-skill-settings-"));
  registryPath = path.join(root, "skills", "registry.json");
  await mkdir(path.dirname(registryPath));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test("migrates only missing disabled choices, preserves current settings, and retains a backup", async () => {
  const legacyPath = path.join(root, "skills", "auth-catalog.json");
  const legacy = { schemaVersion: 1, accountId, skills: {
    "old-disabled": { enabled: false }, "current-enabled": { enabled: false },
    "current-disabled": { enabled: true }, "unknown": { enabled: true },
  } };
  await writeJson(legacyPath, legacy);
  await writeJson(registryPath, { "current-enabled": { enabled: true, custom: { name: "Kept" } }, "current-disabled": { enabled: false } });
  let writes = 0;
  const migrate = createLegacySkillAuthSettingsMigration(async (file, value) => { writes++; await writeJson(file, value); });
  await Promise.all([migrate(accountId, registryPath), migrate(accountId, registryPath)]);
  assert.equal(writes, 1);
  const settings = JSON.parse(await readFile(registryPath, "utf8"));
  assert.deepEqual(settings, { "old-disabled": { enabled: false }, "current-enabled": { enabled: true, custom: { name: "Kept" } }, "current-disabled": { enabled: false } });
  const backup = (await readdir(path.dirname(registryPath))).find(name => name.startsWith("auth-catalog.retired-"));
  assert.ok(backup);
  assert.deepEqual(JSON.parse(await readFile(path.join(path.dirname(registryPath), backup), "utf8")), legacy);
  settings["old-disabled"].enabled = true;
  await writeJson(registryPath, settings);
  await createLegacySkillAuthSettingsMigration(writeJson)(accountId, registryPath);
  assert.equal(JSON.parse(await readFile(registryPath, "utf8"))["old-disabled"].enabled, true);
});

test("missing, damaged, or cross-account legacy catalogs cannot block settings or create defaults", async () => {
  const legacyPath = path.join(root, "skills", "auth-catalog.json");
  for (const content of [null, "{broken", JSON.stringify({ schemaVersion: 1, accountId: "other", skills: { demo: { enabled: false } } })]) {
    if (content !== null) await writeFile(legacyPath, content);
    await createLegacySkillAuthSettingsMigration(writeJson)(accountId, registryPath);
    await assert.rejects(readFile(registryPath), { code: "ENOENT" });
  }
});

test("a failed canonical write retains the old file and can be attempted on the next settings read", async () => {
  const legacyPath = path.join(root, "skills", "auth-catalog.json");
  await writeJson(legacyPath, { schemaVersion: 1, accountId, skills: { demo: { enabled: false } } });
  let fail = true;
  const migrate = createLegacySkillAuthSettingsMigration(async (file, value) => {
    if (fail) throw new Error("write failed");
    await writeJson(file, value);
  });
  await assert.rejects(migrate(accountId, registryPath), /write failed/);
  assert.ok(await readFile(legacyPath));
  fail = false;
  await migrate(accountId, registryPath);
  assert.equal(JSON.parse(await readFile(registryPath, "utf8"))["demo"].enabled, false);
});
