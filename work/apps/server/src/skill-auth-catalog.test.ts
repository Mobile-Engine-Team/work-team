import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  SkillAuthCatalogError,
  SkillAuthCatalogService,
  skillAuthAuthorizedVariableNames,
  type SkillAuthCatalogContext,
  type InstalledSkillAuthEntry,
} from "./skill-auth-catalog.js";
import type { SkillAuthRegistryPolicy } from "./skill-auth-package.js";

const context: SkillAuthCatalogContext = {
  accountId: "0123456789ab",
  environment: "uat",
};

const registry: SkillAuthRegistryPolicy = {
  variables: [
    { name: "JWT", provider: "session", sensitivity: "credential", status: "enabled" },
    { name: "CMCC_API_URL", provider: "remote-config", sensitivity: "public", status: "enabled" },
    { name: "MOBILEWORK_TODO_APP_TOKEN", provider: "exchange", sensitivity: "credential", status: "disabled" },
  ],
  retiredNames: ["MOBILEWORK_STAFF_UID"],
  atomicGroups: [],
};

async function installSkill(root: string, id: string, requiredAll = ["JWT"]): Promise<string> {
  const directory = join(root, id);
  await mkdir(directory, { recursive: true });
  const purposes = requiredAll.map((name) => `          ${name}: Use ${name}`).join("\n");
  await writeFile(join(directory, "SKILL.md"), `---
name: ${id}
description: Catalog test skill
metadata:
  version: 1.0.0
  mobilework:
    authContractVersion: 1
    authSkillId: ${id}
    requires:
      tools: [mobilework_auth_request]
      env:
        requiredAll: [${requiredAll.join(", ")}]
        requiredAny: []
        optional: [CMCC_API_URL]
        purposes:
${purposes}
          CMCC_API_URL: Optional gateway
---
body
`, "utf8");
  return directory;
}

function catalogEntry(skillId: string, authState: string): Record<string, unknown> {
  return {
    installId: `install-${skillId}`,
    skillId,
    source: "external",
    origin: { kind: "local-zip", publisherVerified: false },
    relativeRoot: skillId,
    version: "1.0.0",
    contentDigest: `sha256:${"1".repeat(64)}`,
    declarationDigest: `sha256:${"2".repeat(64)}`,
    declarationSource: "mobilework",
    requiredAll: ["JWT"],
    requiredAny: [],
    optional: ["CMCC_API_URL"],
    purposes: { JWT: "Current user", CMCC_API_URL: "Gateway" },
    computedAtomicGroups: [],
    authState,
    enabled: true,
    failure: null,
  };
}

describe("SkillAuthCatalogService", () => {
  let root = "";
  let skillsRoot = "";
  let catalogRoot = "";
  let service: SkillAuthCatalogService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-auth-catalog-"));
    skillsRoot = join(root, "skills");
    catalogRoot = join(root, "mobilework");
    await mkdir(skillsRoot, { recursive: true });
    service = new SkillAuthCatalogService({
      catalogRoot,
      skillsRoot,
      registry,
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("derives diagnostics from installed Skills without writing an authorization catalog", async () => {
    await installSkill(skillsRoot, "vendor-order-query");
    const catalog = await service.reconcile(context, {
      "vendor-order-query": { kind: "local-zip", source: "external" },
    });
    const entry = catalog.skills["vendor-order-query"];
    assert.ok(entry);
    assert.equal(entry.skillId, "vendor-order-query");
    assert.equal(entry.source, "external");
    assert.deepEqual(entry.origin, { kind: "local-zip", publisherVerified: false });
    assert.equal(entry.authState, "ready");
    assert.deepEqual(entry.requiredAll, ["JWT"]);
    assert.deepEqual(entry.optional, ["CMCC_API_URL"]);
    assert.deepEqual(skillAuthAuthorizedVariableNames(entry), ["JWT", "CMCC_API_URL"]);
    await assert.rejects(readFile(join(catalogRoot, "data", context.accountId, "skills", "auth-catalog.json")), { code: "ENOENT" });
  });

  test("automatically refreshes the binding after package content changes", async () => {
    const directory = await installSkill(skillsRoot, "mutable-skill");
    const before = await service.reconcile(context);
    await writeFile(join(directory, "runtime.txt"), "changed\n", "utf8");
    const changed = await service.reconcile(context);
    assert.equal(changed.skills["mutable-skill"]?.authState, "ready");
    assert.notEqual(changed.skills["mutable-skill"]?.contentDigest, before.skills["mutable-skill"]?.contentDigest);
  });

  test("defers business variable readiness to cloud even with an obsolete disabled registry entry", async () => {
    await installSkill(skillsRoot, "todo-external", ["MOBILEWORK_TODO_APP_TOKEN"]);
    const catalog = await service.reconcile(context);
    const entry = catalog.skills["todo-external"];
    assert.equal(entry?.authState, "ready");
    assert.equal(entry?.failure, null);
  });

  test("reads the normal Skill settings and ignores stale or broken auth catalogs", async () => {
    await installSkill(skillsRoot, "external-skill");
    const settingsDir = join(catalogRoot, "data", context.accountId, "skills");
    await mkdir(settingsDir, { recursive: true });
    await writeFile(join(settingsDir, "registry.json"), JSON.stringify({ "external-skill": { enabled: false } }));
    await writeFile(join(settingsDir, "auth-catalog.json"), "{broken");
    const disabled = await service.reconcile(context);
    assert.equal(disabled.skills["external-skill"]?.enabled, false);
    assert.equal(disabled.skills["external-skill"]?.authState, "ready");
    assert.equal(await readFile(join(settingsDir, "auth-catalog.json"), "utf8"), "{broken");
    await writeFile(join(settingsDir, "registry.json"), JSON.stringify({ "external-skill": { enabled: true } }));
    const enabled = await service.reconcile(context);
    assert.equal(enabled.skills["external-skill"]?.enabled, true);
    assert.notEqual(enabled.generation, disabled.generation);
    assert.equal((await service.reconcile(context)).generation, enabled.generation);
  });

  test("reports invalid current settings without replacing them with defaults", async () => {
    const directory = join(catalogRoot, "data", context.accountId, "skills");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "registry.json"), "{broken");
    await assert.rejects(service.reconcile(context), (error: unknown) => error instanceof SkillAuthCatalogError && error.code === "SKILL_SETTINGS_INVALID");
  });

  test("deduplicates declared variables without granting obsolete implicit groups", () => {
    const entry = catalogEntry("variable-union", "ready") as unknown as InstalledSkillAuthEntry;
    entry.requiredAll = ["JWT", "SHARED"];
    entry.requiredAny = [["ANY", "SHARED"]];
    entry.computedAtomicGroups = [["UNDECLARED_ATOMIC", "ANY"]];
    entry.optional = ["OPTIONAL"];
    assert.deepEqual(
      skillAuthAuthorizedVariableNames(entry),
      ["JWT", "SHARED", "ANY", "OPTIONAL"],
    );
  });


});
