import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { createSkillCases } from "./skill-cases.mjs";

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

function dependencies(overrides = {}) {
  return {
    validateSkillName: (value) => String(value),
    ensureProjectSkillRoot: async () => "unused",
    findSkillFile: async () => null,
    execResult: (ok, stdout = "", stderr = "") => ({ ok, stdout, stderr }),
    /** @returns {Promise<{ ok: true, id: string, action: string }>} */
    installSkillZip: async () => ({ ok: true, id: "external-skill", action: "installed" }),
    ...overrides,
  };
}

async function zipFixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-ipc-"));
  temporaryDirectories.push(directory);
  const filePath = path.join(directory, "external-skill.zip");
  await writeFile(filePath, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  return filePath;
}

async function folderFixture(name = "external-folder-skill") {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-folder-ipc-"));
  temporaryDirectories.push(directory);
  const source = path.join(directory, name);
  const destinationRoot = path.join(directory, "installed");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "SKILL.md"), `---
name: ${name}
description: External folder Skill IPC fixture
---
body
`, "utf8");
  return { source, destinationRoot };
}

describe("Skill installation without credential registration", () => {
  it("installs a folder without a running catalog service and preserves its contents", async () => {
    const fixture = await folderFixture();
    const handle = createSkillCases(dependencies({
      ensureProjectSkillRoot: async () => fixture.destinationRoot,
    }));
    assert.deepEqual(await handle(null, "importSkill", ["C:/workspace", fixture.source, {}]), {
      ok: true, id: "external-folder-skill", action: "installed",
    });
    const source = await readFile(path.join(fixture.source, "SKILL.md"));
    const installed = await readFile(path.join(fixture.destinationRoot, "external-folder-skill", "SKILL.md"));
    assert.deepEqual(installed, source);
  });

  it("still reports a conflicting folder installation", async () => {
    const fixture = await folderFixture();
    const installed = path.join(fixture.destinationRoot, "external-folder-skill");
    await mkdir(installed, { recursive: true });
    await writeFile(path.join(installed, "SKILL.md"), "different content");
    const handle = createSkillCases(dependencies({ ensureProjectSkillRoot: async () => fixture.destinationRoot }));
    const result = await handle(null, "importSkill", ["C:/workspace", fixture.source, {}]);
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "skill_already_exists");
  });

  for (const action of ["installed", "unchanged"]) {
    it("reports ZIP " + action + " without credential registration", async () => {
      const handle = createSkillCases(dependencies({
        installSkillZip: async () => ({ ok: true, id: "external-skill", action }),
      }));
      assert.deepEqual(await handle(null, "importSkillZip", ["C:/workspace", await zipFixture(), {}]), {
        ok: true, id: "external-skill", action,
      });
    });
  }

  it("preserves a ZIP installer failure", async () => {
    const handle = createSkillCases(dependencies({
      installSkillZip: async () => ({ ok: false, errorCode: "invalid_skill", error: "invalid package" }),
    }));
    const result = await handle(null, "importSkillZip", ["C:/workspace", await zipFixture(), {}]);
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "invalid_skill");
  });
});

describe("Skill folder open", () => {
  it("opens the installed skill directory resolved by findSkillFile", async () => {
    const opened = [];
    const handle = createSkillCases(dependencies({
      findSkillFile: async (_projectDir, name) => `/skills/${name}/SKILL.md`,
      openPath: async (target) => {
        opened.push(target);
        return "";
      },
    }));
    assert.deepEqual(await handle(null, "openSkillFolder", ["demo-skill"]), {
      ok: true, id: "demo-skill", path: "/skills/demo-skill",
    });
    assert.deepEqual(opened, ["/skills/demo-skill"]);
  });

  it("reports a missing skill folder instead of opening a stale path", async () => {
    const handle = createSkillCases(dependencies({ findSkillFile: async () => null }));
    const result = await handle(null, "openSkillFolder", ["demo-skill"]);
    assert.equal(result.ok, false);
    assert.equal(result.error, "未找到该技能的本地文件夹");
  });

  it("surfaces the shell open error", async () => {
    const handle = createSkillCases(dependencies({
      findSkillFile: async () => "/skills/demo-skill/SKILL.md",
      openPath: async () => "Failed to open path",
    }));
    const result = await handle(null, "openSkillFolder", ["demo-skill"]);
    assert.equal(result.ok, false);
    assert.equal(result.error, "Failed to open path");
  });
});
