import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { RETIRED_MOBILEWORK_SKILL_IDS } from "@openwork/mobilework-paths";
import { removeSkill } from "./engine.mjs";
import { REQUIRED_SYSTEM_SKILL_IDS } from "./system-skill-policy.mjs";
import {
  bootRuntimeWithRequiredSystemSkills,
  ensureBundledSystemSkill,
  ensureRequiredSystemSkills,
  removeRetiredSystemSkills,
} from "./system-skill-startup.mjs";

describe("required system skill startup", () => {
  it("runs skill creator migrations and ensures required system skills", async () => {
    const ids = [];
    const events = [];
    const result = await ensureRequiredSystemSkills({
      requiredSkillIds: [...REQUIRED_SYSTEM_SKILL_IDS],
      migrateMobileWorkSkillCreator: async () => {
        events.push("migrate");
        return { ok: true, state: "legacy-aligned", action: "installed-canonical" };
      },
      migrateMobileWorkSkillCreatorRegistries: async () => {
        events.push("registries");
        return { ok: true, migrated: 2, accounts: ["A", "B"] };
      },
      ensureSkill: async (id) => {
        events.push(`ensure:${id}`);
        ids.push(id);
        return { ok: true, id, action: "installed" };
      },
      ensureMobileWorkExpertManager: async () => {
        events.push("expert-manager");
        return { ok: true, id: "mobilework-expert-manager", action: "unchanged" };
      },
    });

    // 必装清单以 REQUIRED_SYSTEM_SKILL_IDS 为唯一事实源：这里锁的是「迁移先于
    // ensure、且逐个按序 ensure」的行为，不再抄一份会跟着漂移的 id 副本。
    assert.deepEqual(ids, [...REQUIRED_SYSTEM_SKILL_IDS]);
    assert.equal(ids.includes("cmit-browser"), true);
    assert.deepEqual(events, [
      "migrate",
      "registries",
      "expert-manager",
      ...REQUIRED_SYSTEM_SKILL_IDS.map((id) => `ensure:${id}`),
    ]);
    assert.equal(result.ok, true);
    assert.equal(result.mobileWorkSkillCreatorMigration.action, "installed-canonical");
    assert.equal(result.mobileWorkSkillCreatorRegistries.migrated, 2);
    assert.equal(result.mobileWorkExpertManagerEnsure.action, "unchanged");
  });

  it("finishes system skill installation before runtime boot", async () => {
    const events = [];
    const result = await bootRuntimeWithRequiredSystemSkills(
      async () => {
        events.push("runtime");
        return { ok: true, engine: { running: true } };
      },
      {
        ensureRequiredSystemSkills: async () => {
          events.push("ensure");
          return { ok: true, skills: [{ ok: true, id: "mobilework-expert-manager" }] };
        },
      },
    );

    assert.deepEqual(events, ["ensure", "runtime"]);
    assert.equal(result.ok, true);
    assert.equal(result.requiredSystemSkills.ok, true);
  });

  it("does not migrate registries while the canonical package needs repair", async () => {
    let registryCalls = 0;
    const result = await ensureRequiredSystemSkills({
      migrateMobileWorkSkillCreator: async () => ({
        ok: true,
        state: "both",
        action: "needs-canonical-repair",
      }),
      migrateMobileWorkSkillCreatorRegistries: async () => {
        registryCalls += 1;
        return { ok: true, migrated: 1, accounts: ["A"] };
      },
      ensureSkill: async (id) => ({ ok: true, id, action: "unchanged" }),
      ensureMobileWorkExpertManager: async () => ({
        ok: true,
        id: "mobilework-expert-manager",
        action: "unchanged",
      }),
    });

    assert.equal(registryCalls, 0);
    assert.equal(result.mobileWorkSkillCreatorRegistries.skipped, true);
  });

  it("does not block startup when the expert manager ensure fails", async () => {
    const result = await ensureRequiredSystemSkills({
      migrateMobileWorkSkillCreator: async () => ({
        ok: true,
        state: "legacy-aligned",
        action: "unchanged",
      }),
      ensureSkill: async (id) => ({ ok: true, id, action: "unchanged" }),
      ensureMobileWorkExpertManager: async () => ({
        ok: false,
        id: "mobilework-expert-manager",
        errorCode: "preflight-failed",
        error: "preflight failed",
      }),
    });

    // fail-open：expert-manager 兜底失败只记入结果，不拉低整体 ok，
    // 也不阻断后续必装技能与 runtime 启动。
    assert.equal(result.ok, true);
    assert.equal(result.mobileWorkExpertManagerEnsure.ok, false);
    assert.equal(result.mobileWorkExpertManagerEnsure.errorCode, "preflight-failed");
  });

  it("records expert manager ensure exceptions as a failed result", async () => {
    const result = await ensureRequiredSystemSkills({
      migrateMobileWorkSkillCreator: async () => ({
        ok: true,
        state: "legacy-aligned",
        action: "unchanged",
      }),
      ensureSkill: async (id) => ({ ok: true, id, action: "unchanged" }),
      ensureMobileWorkExpertManager: async () => {
        throw new Error("boom");
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.mobileWorkExpertManagerEnsure.ok, false);
    assert.equal(result.mobileWorkExpertManagerEnsure.errorCode, "ensure-failed");
    assert.equal(result.mobileWorkExpertManagerEnsure.error, "boom");
  });

  it("auto-installs bundled required skills into the shared skills root, idempotently", async () => {
    const previousUserSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
    const root = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), ".mobilework-skill-boot-"));
    const skillsDir = path.join(root, "skills");
    process.env.MOBILEWORK_SKILLS_DIR = skillsDir;
    try {
      const installed = await ensureBundledSystemSkill("cmit-browser", os.homedir());
      assert.equal(installed.ok, true);
      assert.equal(installed.id, "cmit-browser");
      assert.equal(installed.action, "installed");
      const installedDir = path.join(skillsDir, "cmit-browser");
      for (const relativePath of [
        "SKILL.md",
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        path.join("LICENSES", "Apache-2.0.txt"),
        path.join("LICENSES", "PLAYWRIGHT_NOTICE.txt"),
        path.join("LICENSES", "browser-use-MIT.txt"),
      ]) {
        assert.equal(existsSync(path.join(installedDir, relativePath)), true, relativePath);
      }

      // 幂等：内容逐字节一致时跳过（不重复拷贝）
      const second = await ensureBundledSystemSkill("cmit-browser", os.homedir());
      assert.equal(second.ok, true);
      assert.equal(second.action, "unchanged");

      // 内容漂移（如应用升级更新了内置包）时以包内容原子刷新
      const driftFile = path.join(installedDir, "SKILL.md");
      await writeFile(driftFile, "stale local copy");
      const buildInputs = ["cmit_browser-0.5.4+mw-py3-none-any.whl", "requirements.lock", "runtime.json"];
      for (const name of buildInputs) await writeFile(path.join(installedDir, name), "stale build input");
      const third = await ensureBundledSystemSkill("cmit-browser", os.homedir());
      assert.equal(third.ok, true);
      assert.equal(third.action, "replaced");
      assert.notEqual(await readFile(driftFile, "utf8"), "stale local copy");
      for (const name of buildInputs) assert.equal(existsSync(path.join(installedDir, name)), false, name);
      assert.equal(existsSync(path.join(installedDir, "LICENSE")), true);
      assert.equal(existsSync(path.join(installedDir, "LICENSES/Apache-2.0.txt")), true);

      // 无内置包的系统技能保持 package-missing，不视为错误
      const missing = await ensureBundledSystemSkill("no-such-system-skill", os.homedir());
      assert.equal(missing.ok, false);
      assert.equal(missing.errorCode, "package-missing");
    } finally {
      if (previousUserSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
      else process.env.MOBILEWORK_SKILLS_DIR = previousUserSkillsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it("deletes retired AI workbench skill copies from the shared skills root", async () => {
    const previousUserSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
    const root = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), ".mobilework-skill-retired-"));
    const skillsDir = path.join(root, "skills");
    process.env.MOBILEWORK_SKILLS_DIR = skillsDir;
    try {
      for (const id of [...RETIRED_MOBILEWORK_SKILL_IDS, "mindmap"]) {
        await mkdir(path.join(skillsDir, id), { recursive: true });
        await writeFile(path.join(skillsDir, id, "SKILL.md"), `# ${id}\n`);
      }

      const removed = await removeRetiredSystemSkills((id) => removeSkill(skillsDir, id));

      assert.equal(removed.ok, true);
      assert.deepEqual(removed.skills.map((result) => result.id), [...RETIRED_MOBILEWORK_SKILL_IDS]);
      for (const id of RETIRED_MOBILEWORK_SKILL_IDS) {
        assert.equal(existsSync(path.join(skillsDir, id)), false, id);
      }
      assert.equal(existsSync(path.join(skillsDir, "mindmap", "SKILL.md")), true);
      assert.equal((await removeRetiredSystemSkills((id) => removeSkill(skillsDir, id))).ok, true);
    } finally {
      if (previousUserSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
      else process.env.MOBILEWORK_SKILLS_DIR = previousUserSkillsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not block runtime boot when installation fails", async () => {
    const result = await bootRuntimeWithRequiredSystemSkills(
      async () => ({ ok: true, engine: { running: true } }),
      {
        ensureRequiredSystemSkills: async () => ({
          ok: false,
          skills: [{
            ok: false,
            id: "mobilework-expert-manager",
            errorCode: "copy-failed",
            error: "copy failed",
          }],
        }),
      },
    );

    assert.equal(result.ok, true);
    assert.equal(result.requiredSystemSkills.ok, false);
    assert.equal(result.requiredSystemSkills.skills[0].errorCode, "copy-failed");
  });
});
