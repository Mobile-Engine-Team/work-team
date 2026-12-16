import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { BUILTIN_AUTH_VARIABLES } from "@openwork/types/skill-auth-env";

import { SkillAuthCatalogError } from "./skill-auth-catalog.js";
import {
  buildEffectiveSkillAuthRegistry,
  createSkillAuthRuntime,
  resolveSkillAuthCatalogContext,
} from "./skill-auth-runtime.js";

const roots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mobilework-skill-auth-runtime-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (roots.length > 0) {
    await rm(roots.pop()!, { recursive: true, force: true });
  }
});


async function writeExternalSkill(
  skillsRoot: string,
  skillId: string,
  requiredAll: readonly string[] = ["JWT"],
): Promise<string> {
  const packageRoot = join(skillsRoot, skillId);
  const purposes = requiredAll
    .map((name) => `          ${name}: Read records for the current user`)
    .join("\n");
  await mkdir(join(packageRoot, "scripts"), { recursive: true });
  await writeFile(join(packageRoot, "SKILL.md"), `---
name: ${skillId}
description: Arbitrary external catalog integration fixture
metadata:
  version: 1.0.0
  mobilework:
    authContractVersion: 1
    authSkillId: ${skillId}
    requires:
      tools: [mobilework_auth_request]
      env:
        requiredAll: [${requiredAll.join(", ")}]
        requiredAny: []
        optional: []
        purposes:
${purposes}
---
fixture
`, "utf8");
  await writeFile(join(packageRoot, "scripts", "run.js"), "console.log('v1');\n", "utf8");
  return packageRoot;
}

describe("SkillAuthRuntime", () => {
  test("reports only local handlers and defers all business configuration to the cloud", async () => {
    const snapshots = [];
    for (const environment of ["uat", "prod"]) {
      const env = { MOBILEWORK_ENV_NAME: environment, MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test" };
      const result = await buildEffectiveSkillAuthRegistry(env);
      assert.deepEqual(result.remoteConfig, { status: "enabled", code: null, authorization: "not_checked" });
      assert.deepEqual(result.policy.variables.map(({ name }) => name), BUILTIN_AUTH_VARIABLES.map(({ name }) => name));
      assert.equal(result.policy.variables.some(({ provider }) => provider === "remote-config"), false);
      assert.equal(result.policy.variables.some(({ status }) => status === "disabled"), false);
      assert.deepEqual(result.policy.atomicGroups, []);
      assert.deepEqual(result.policy.retiredNames, ["MOBILEWORK_STAFF_UID", "CALL_ASSISTANT_PID"]);
      snapshots.push(result.policy);
      const legacy = await buildEffectiveSkillAuthRegistry({ ...env, MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: "false", MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: "missing" });
      assert.deepEqual(legacy, result);
      const invalid = await buildEffectiveSkillAuthRegistry({ ...env, MOBILEWORK_GATEWAY_BASE: "ftp://gateway.example.test" });
      assert.equal(invalid.remoteConfig.code, "CONFIG_ENDPOINT_INVALID");
    }
    assert.deepEqual(snapshots[0], snapshots[1]);
  });

  test("keeps local Ticket readiness separate from cloud variables", async () => {
    for (const environment of ["uat", "prod", "staging"]) {
      const result = await buildEffectiveSkillAuthRegistry({ MOBILEWORK_ENV_NAME: environment });
      for (const entry of result.policy.variables.filter(({ provider }) => provider === "exchange")) {
        assert.equal(entry.status, environment === "staging" ? "not_configured" : "enabled");
      }
    }
  });

  test("reconciles an OA Ticket Skill as ready in both UAT and PROD", async () => {
    const root = await temporaryRoot();
    const skillsRoot = join(root, "skills");
    await mkdir(skillsRoot, { recursive: true });
    await writeExternalSkill(skillsRoot, "mail-ticket", ["MOBILEWORK_MAIL_TICKET"]);

    const reconcile = async (environment: "uat" | "prod") => {
      const catalogRoot = join(root, environment);
      const accountPath = join(catalogRoot, "current-account.json");
      await mkdir(catalogRoot, { recursive: true });
      await writeFile(accountPath, JSON.stringify({
        account: { id: "0123456789ab", authType: "oidc" },
      }), "utf8");
      const runtime = await createSkillAuthRuntime({
        env: {
          MOBILEWORK_ENV_NAME: environment,
          MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
        },
        catalogRoot,
        skillsRoot,
      });
      return runtime.reconcileActive({
        "mail-ticket": { kind: "local-zip", source: "external" },
      });
    };

    const uat = await reconcile("uat");
    assert.equal(uat.skills["mail-ticket"]?.authState, "ready");
    assert.equal(uat.skills["mail-ticket"]?.failure, null);

    const prod = await reconcile("prod");
    assert.equal(prod.skills["mail-ticket"]?.authState, "ready");
    assert.equal(prod.skills["mail-ticket"]?.failure, null);
  });

  test("accepts a newly configured business variable without a client registration", async () => {
    const root = await temporaryRoot();
    const skillsRoot = join(root, "skills");
    const accountPath = join(root, "current-account.json");
    await mkdir(skillsRoot, { recursive: true });
    await writeFile(accountPath, JSON.stringify({ account: { id: "0123456789ab", authType: "oidc" } }));
    await writeExternalSkill(skillsRoot, "new-business", ["NEW_BIZ_API_KEY", "MOBILEWORK_TODO_APP_TOKEN"]);
    const runtime = await createSkillAuthRuntime({
      env: { MOBILEWORK_ENV_NAME: "uat", MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath },
      catalogRoot: root, skillsRoot,
    });
    const catalog = await runtime.reconcileActive({ "new-business": { kind: "local-zip", source: "external" } });
    assert.equal(catalog.skills["new-business"]?.authState, "ready");
    assert.equal(catalog.skills["new-business"]?.failure, null);
    assert.deepEqual(catalog.skills["new-business"]?.computedAtomicGroups, []);
  });

  test("requires a strict current OIDC account and trusted environment", async () => {
    const root = await temporaryRoot();
    const accountPath = join(root, "current-account.json");
    await writeFile(accountPath, JSON.stringify({
      account: { id: "0123456789ab", authType: "oidc" },
    }), "utf8");
    await assert.doesNotReject(resolveSkillAuthCatalogContext({
      MOBILEWORK_ENV_NAME: "prod",
      MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
    }));
    await assert.rejects(
      resolveSkillAuthCatalogContext({
        MOBILEWORK_ENV_NAME: "staging",
        MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
      }),
      (error: unknown) => error instanceof SkillAuthCatalogError && error.code === "ENV_UNRESOLVED",
    );
    await writeFile(accountPath, "{ malformed", "utf8");
    await assert.rejects(
      resolveSkillAuthCatalogContext({
        MOBILEWORK_ENV_NAME: "uat",
        MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
      }),
      (error: unknown) => error instanceof SkillAuthCatalogError && error.code === "NOT_LOGGED_IN",
    );
  });

  test("handles an arbitrary external 31st Skill through automatic authorization, mutation, and removal", async () => {
    const root = await temporaryRoot();
    const catalogRoot = join(root, "mobilework");
    const skillsRoot = join(root, "skills");
    const accountPath = join(catalogRoot, "current-account.json");
    await mkdir(skillsRoot, { recursive: true });
    await mkdir(catalogRoot, { recursive: true });
    await writeFile(accountPath, JSON.stringify({
      account: { id: "0123456789ab", authType: "oidc" },
    }), "utf8");
    const packageRoot = await writeExternalSkill(skillsRoot, "external-skill-31");
    const runtime = await createSkillAuthRuntime({
      env: {
        MOBILEWORK_ENV_NAME: "uat",
        MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
      },
      catalogRoot,
      skillsRoot,
    });

    const ready = await runtime.reconcileActive({
      "external-skill-31": { kind: "local-zip", source: "external" },
    });
    assert.equal(ready.skills["external-skill-31"]?.authState, "ready");

    await writeFile(join(packageRoot, "scripts", "run.js"), "console.log('v2');\n", "utf8");
    const refreshed = await runtime.reconcileActive();
    assert.equal(refreshed.skills["external-skill-31"]?.authState, "ready");

    await rm(packageRoot, { recursive: true, force: true });
    const removed = await runtime.reconcileActive();
    assert.equal(removed.skills["external-skill-31"], undefined);
  });
});
