import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  discoverInstalledSkillPackageRoots,
  inspectInstalledSkillAuthPackage,
  SkillAuthPackageError,
} from "./skill-auth-package.js";

async function writeSkill(root: string, id: string, body = "body\n"): Promise<string> {
  const packageRoot = join(root, id);
  await mkdir(join(packageRoot, "scripts"), { recursive: true });
  await writeFile(join(packageRoot, "SKILL.md"), `---
name: ${id}
description: External test skill
metadata:
  version: 1.2.0
  mobilework:
    authContractVersion: 1
    authSkillId: ${id}
    requires:
      tools: [mobilework_auth_request]
      env:
        requiredAll: [JWT]
        requiredAny: []
        optional: [CMCC_API_URL]
        purposes:
          JWT: Read the current user orders
          CMCC_API_URL: Reach the order gateway
---
${body}`, "utf8");
  await writeFile(join(packageRoot, "scripts", "run.js"), "console.log('ok');\n", "utf8");
  return packageRoot;
}

describe("installed Skill auth package inspection", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-skill-auth-package-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("creates stable portable content and declaration digests", async () => {
    const packageRoot = await writeSkill(root, "partner-order-query");
    const first = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });
    const second = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });
    assert.equal(first.skillId, "partner-order-query");
    assert.equal(first.relativeRoot, "partner-order-query");
    assert.equal(first.version, "1.2.0");
    assert.equal(first.declarationSource, "mobilework");
    assert.equal(first.usedLegacyIdFallback, false);
    assert.equal(first.fileCount, 2);
    assert.match(first.contentDigest, /^sha256:[a-f0-9]{64}$/);
    assert.match(first.declarationDigest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(second.contentDigest, first.contentDigest);
    assert.equal(second.declarationDigest, first.declarationDigest);

    await writeFile(join(packageRoot, "scripts", "run.js"), "console.log('changed');\n", "utf8");
    const changed = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });
    assert.notEqual(changed.contentDigest, first.contentDigest);
    assert.equal(changed.declarationDigest, first.declarationDigest);
  });

  test("frames file paths and contents so splitting one file changes the digest", async () => {
    const packageRoot = await writeSkill(root, "framed-digest");
    const skillPath = join(packageRoot, "SKILL.md");
    const scriptPath = join(packageRoot, "scripts", "run.js");
    const skillContent = await readFile(skillPath, "utf8");
    const scriptContent = await readFile(scriptPath, "utf8");

    await writeFile(skillPath, `${skillContent}scripts/run.js\0${scriptContent}`, "utf8");
    await rm(scriptPath);
    const combined = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });

    await writeFile(skillPath, skillContent, "utf8");
    await writeFile(scriptPath, scriptContent, "utf8");
    const split = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });

    assert.notEqual(split.contentDigest, combined.contentDigest);
    assert.equal(split.declarationDigest, combined.declarationDigest);
  });

  test("keeps skills without an auth declaration installable", async () => {
    const packageRoot = join(root, "plain-skill");
    await mkdir(packageRoot);
    await writeFile(join(packageRoot, "SKILL.md"), "---\nname: plain-skill\ndescription: Plain\n---\n", "utf8");
    const inspected = await inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot });
    assert.equal(inspected.skillId, "plain-skill");
    assert.equal(inspected.contract, null);
  });

  test("rejects an external declaration whose directory and ID differ", async () => {
    const packageRoot = await writeSkill(root, "package-name");
    const skillPath = join(packageRoot, "SKILL.md");
    const content = (await readFile(skillPath, "utf8")).replaceAll("package-name", "different-name");
    await writeFile(skillPath, content, "utf8");
    await assert.rejects(
      inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot }),
      (error: unknown) => error instanceof SkillAuthPackageError
        && error.code === "SKILL_AUTH_DECLARATION_INVALID"
        && error.violations.some((violation) => violation.code === "AUTH_SKILL_ID_MISMATCH"),
    );
  });

  test("rejects links anywhere in an authenticated package", async () => {
    const packageRoot = await writeSkill(root, "linked-skill");
    const outside = join(root, "outside.txt");
    await writeFile(outside, "secret", "utf8");
    try {
      await symlink(outside, join(packageRoot, "scripts", "linked.txt"));
    } catch (error) {
      if ((error as { code?: string }).code === "EPERM") return;
      throw error;
    }
    await assert.rejects(
      inspectInstalledSkillAuthPackage({ skillsRoot: root, packageRoot }),
      SkillAuthPackageError,
    );
  });

  test("discovers direct and one-domain-deep packages only", async () => {
    const direct = await writeSkill(root, "direct-skill");
    const domain = join(root, "domain");
    await mkdir(domain);
    const nested = await writeSkill(domain, "nested-skill");
    await mkdir(join(root, ".hidden", "ignored"), { recursive: true });
    assert.deepEqual(await discoverInstalledSkillPackageRoots(root), [direct, nested]);
  });
});
