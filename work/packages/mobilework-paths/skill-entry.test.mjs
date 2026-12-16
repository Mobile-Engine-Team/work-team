import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillEntryName, normalizeSkillEntry } from "./skill-entry.mjs";
import { inspectMobileworkEnabledSkillsOverlay, listSkillPackages, syncMobileworkEnabledSkillsOverlay } from "./index.mjs";
import { createSkillSnapshot, listPendingSkillIds } from "./skill-policy.mjs";

test("大小写判断来自真实目录项，与宿主文件系统规则无关", () => {
  for (const name of ["SKILL.md", "skill.md", "Skill.MD"]) assert.equal(skillEntryName(["README.md", name]), name);
  assert.equal(skillEntryName(["README.md"]), null);
  assert.throws(() => skillEntryName(["SKILL.md", "skill.md"]), /多个/);
});

test("存量嵌套小写入口在发布时归一化，正文不改写且重复发布幂等", async () => {
  const root = await mkdtemp(join(tmpdir(), "mobilework-entry-"));
  try {
    const pool = join(root, "pool"), overlay = join(root, "overlay"), directory = join(pool, "category/demo");
    await mkdir(directory, { recursive: true });
    const body = "---\nname: demo\ndescription: Test\n---\n正文\n";
    await writeFile(join(directory, "skill.md"), body);
    assert.deepEqual((await listSkillPackages(pool)).map(item => item.id), ["demo"]);
    const first = await syncMobileworkEnabledSkillsOverlay({ skillsDir: pool, overlayDir: overlay, enabledIds: ["demo"] });
    assert.equal(first.ok, true);
    assert.deepEqual(await readdir(directory), ["SKILL.md"]);
    assert.equal(await readFile(join(overlay, "demo/SKILL.md"), "utf8"), body);
    const second = await syncMobileworkEnabledSkillsOverlay({ skillsDir: pool, overlayDir: overlay, enabledIds: ["demo"] });
    assert.deepEqual(second.added, []);
    assert.equal(await normalizeSkillEntry(directory), join(directory, "SKILL.md"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("缺少入口时规范化明确失败，不伪造空技能", async () => {
  const root = await mkdtemp(join(tmpdir(), "mobilework-entry-"));
  try {
    await assert.rejects(normalizeSkillEntry(root), /缺少/);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("覆盖层可用事实区分断链、错误目标、大小写入口与真实目录占用", async () => {
  const root = await mkdtemp(join(import.meta.dirname, "../../outputs/skill-overlay-"));
  const pool = join(root, "pool"), overlay = join(root, "overlay"), options = { skillsDir: pool, overlayDir: overlay };
  const source = join(pool, "demo"), link = join(overlay, "demo");
  const desired = createSkillSnapshot({ demo: true });
  try {
    await mkdir(source, { recursive: true });
    await writeFile(join(source, "skill.md"), "正文");
    await syncMobileworkEnabledSkillsOverlay({ ...options, enabledIds: ["demo"] });
    assert.deepEqual(listPendingSkillIds(desired, await inspectMobileworkEnabledSkillsOverlay(options)), []);
    await rename(source, join(root, "previous"));
    assert.deepEqual(listPendingSkillIds(desired, await inspectMobileworkEnabledSkillsOverlay(options)), ["demo"]);
    await mkdir(source);
    await writeFile(join(source, "skill.md"), "新版正文");
    assert.deepEqual(listPendingSkillIds(desired, await inspectMobileworkEnabledSkillsOverlay(options)), ["demo"]);
    await syncMobileworkEnabledSkillsOverlay({ ...options, enabledIds: ["demo"] });
    await rm(link);
    await symlink(join(root, "previous"), link, process.platform === "win32" ? "junction" : "dir");
    assert.deepEqual(listPendingSkillIds(desired, await inspectMobileworkEnabledSkillsOverlay(options)), ["demo"]);
    await rm(link);
    await mkdir(link);
    await writeFile(join(link, "SKILL.md"), "错误占用");
    const occupied = await inspectMobileworkEnabledSkillsOverlay(options);
    assert.deepEqual(listPendingSkillIds(desired, occupied), ["demo"]);
    assert.deepEqual(listPendingSkillIds(createSkillSnapshot({ demo: false }), occupied), ["demo"]);
    await syncMobileworkEnabledSkillsOverlay({ ...options, enabledIds: ["demo"] });
    assert.deepEqual(listPendingSkillIds(desired, await inspectMobileworkEnabledSkillsOverlay(options)), []);
    assert.equal(await readFile(join(link, "SKILL.md"), "utf8"), "新版正文");
  } finally { await rm(root, { recursive: true, force: true }); }
});
