import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkillSnapshot, listPendingSkillIds, mobileworkSkillPolicyPath, readSkillPolicy, writeSkillPolicy } from "./skill-policy.mjs";
import { prepareMobileworkEnabledSkillsDiscovery } from "./index.mjs";

const overlayState = ids => ({ present: ids, ready: ids });

test("listPendingSkillIds 只报出与引擎可见覆盖层不一致的技能", () => {
  const desired = createSkillSnapshot({ alpha: true, beta: false, gamma: true });
  // 覆盖层为空：desired 里启用的都算未生效，禁用的（beta）不算。
  assert.deepEqual(listPendingSkillIds(desired, overlayState([])), ["alpha", "gamma"]);
  // 覆盖层与 desired 一致：没有未生效。
  assert.deepEqual(listPendingSkillIds(desired, overlayState(["alpha", "gamma"])), []);
  // gamma 已在覆盖层、alpha 还没有：只报 alpha。
  assert.deepEqual(listPendingSkillIds(desired, overlayState(["gamma"])), ["alpha"]);
  // 禁用尚未落地（覆盖层里还留着）也要报出来。
  assert.deepEqual(
    listPendingSkillIds(createSkillSnapshot({ alpha: false }), overlayState(["alpha"])),
    ["alpha"],
  );
  assert.deepEqual(listPendingSkillIds(null, overlayState(["alpha"])), []);
});

test("skill policy has stable revisions, atomic persistence and rejects corruption", async () => {
  const root = await mkdtemp(join(tmpdir(), "mw-policy-"));
  const file = join(root, "skill-policy.json");
  try {
    assert.equal(await readSkillPolicy(file), null);
    const desired = createSkillSnapshot({ beta: false, alpha: true });
    assert.deepEqual(desired, createSkillSnapshot({ alpha: true, beta: false }));
    await writeSkillPolicy({ version: 1, desired, published: null }, file);
    assert.deepEqual((await readSkillPolicy(file)).desired, desired);
    assert.deepEqual(await readdir(root), ["skill-policy.json"]);
    const invalid = JSON.parse(await readFile(file, "utf8"));
    invalid.desired.enabled.alpha = false;
    await writeFile(file, JSON.stringify(invalid));
    await assert.rejects(readSkillPolicy(file), /revision mismatch/);
    await writeFile(file, "{broken");
    await assert.rejects(readSkillPolicy(file));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a published empty overlay stays empty on the next engine boot", async () => {
  const root = await mkdtemp(join(tmpdir(), "mw-policy-boot-"));
  const pool = join(root, "pool");
  const overlay = join(root, "enabled");
  const env = { MOBILEWORK_SKILLS_DIR: pool, MOBILEWORK_SKILLS_ENABLED_DIR: overlay, MOBILE_CODER_CONFIG_DIR: join(root, "config") };
  try {
    await mkdir(join(pool, "demo"), { recursive: true });
    await writeFile(join(pool, "demo", "SKILL.md"), "---\nname: demo\ndescription: Fixture\n---\n");
    const published = createSkillSnapshot({ demo: false });
    await writeSkillPolicy({ version: 1, desired: createSkillSnapshot({ demo: true }), published }, mobileworkSkillPolicyPath(env));
    assert.equal((await prepareMobileworkEnabledSkillsDiscovery({ env })).ok, true);
    assert.deepEqual(await readdir(overlay), []);
    assert.equal((await readSkillPolicy(mobileworkSkillPolicyPath(env))).desired.enabled.demo, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
