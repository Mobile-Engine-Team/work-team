import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { prepareSkillConfigResources, sanitizePackagedRuntimeEnv } from "./skill-config-packaging.mjs";

const require = createRequire(import.meta.url);
const beforePack = require("./electron-before-pack.cjs");
const {
  assertBuildSelectorMatches,
  assertPackagingIdentity,
  assertLinuxHooksMatchIdentity,
  assertVenusguardBundleReady,
  assertSkillConfigReady,
} = beforePack;
const { PROD_IDENTITY, UAT_IDENTITY, electronBuilderIdentityOverrides } = require("../electron/app-identity.cjs");

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(SCRIPT_DIR, "..");

test("打包配置缺少或偏离身份字段时拒绝打包", () => {
  const config = () => structuredClone(electronBuilderIdentityOverrides(PROD_IDENTITY, "MW-V1.0.1"));
  assertPackagingIdentity(config(), PROD_IDENTITY);
  const mutations = [
    (c) => { c.linux.executableName = "other"; },
    (c) => { c.deb.packageName = "other"; },
    (c) => { c.rpm.packageName = "other"; },
    (c) => { c.extraMetadata.desktopName = "other.desktop"; },
    (c) => { c.extraMetadata.mobileworkLinux.installDir = "other"; },
    (c) => { c.extraMetadata.mobileworkLinux.commandName = "other"; },
    (c) => { delete c.extraMetadata.mobileworkLinux; },
  ];
  for (const mutate of mutations) {
    const changed = config();
    mutate(changed);
    assert.throws(() => assertPackagingIdentity(changed, PROD_IDENTITY), /身份不一致/);
  }
});

test("生成的 Linux 钩子必须存在且指向当前身份的安装目录", async () => {
  const parent = path.resolve(SCRIPT_DIR, "../../../.tmp");
  await mkdir(parent, { recursive: true });
  const desktopRoot = await mkdtemp(path.join(parent, "before-pack-hooks-"));
  try {
    await mkdir(path.join(desktopRoot, "build"));
    await assert.rejects(async () => assertLinuxHooksMatchIdentity({ desktopRoot, identity: PROD_IDENTITY }), /安装钩子/);
    const write = (dir) => Promise.all([
      writeFile(path.join(desktopRoot, "build/linux-preinstall.sh"), `MW_INSTALL_DIR="${dir}"\n`),
      writeFile(path.join(desktopRoot, "build/linux-before-remove.sh"), `mw_install_dir='${dir}'\n`),
    ]);
    await write("/opt/CMCC/MobileWork");
    assertLinuxHooksMatchIdentity({ desktopRoot, identity: PROD_IDENTITY });
    assert.throws(() => assertLinuxHooksMatchIdentity({ desktopRoot, identity: UAT_IDENTITY }), /安装钩子/);
  } finally {
    await rm(desktopRoot, { recursive: true, force: true });
  }
});

test("beforePack 在两环境无本地配置时可发布，旧开关不能绕过密钥检查", async () => {
  const parent = path.resolve(SCRIPT_DIR, "../../../.tmp");
  await mkdir(parent, { recursive: true });
  const desktopRoot = await mkdtemp(path.join(parent, "before-pack-config-"));
  try {
    await mkdir(path.join(desktopRoot, "resources"));
    for (const environment of ["uat", "prod"]) {
      await writeFile(path.join(desktopRoot, "resources", "build-info.json"), JSON.stringify({ buildEnv: environment, skillCloudConfigEnabled: false }));
      const raw = "MOBILEWORK_ENV_NAME=" + environment + "\nMOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX=fixture\n";
      const envPath = path.join(desktopRoot, "resources", ".env.demo.local");
      await writeFile(envPath, sanitizePackagedRuntimeEnv(raw));
      await prepareSkillConfigResources({ desktopRoot });
      const env = { MOBILEWORK_ENV: environment, MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: "false" };
      assert.deepEqual(await assertSkillConfigReady({ desktopRoot, env }), { environment });
      await writeFile(envPath, raw);
      await assert.rejects(assertSkillConfigReady({ desktopRoot, env }), /unexpected Skill inputs/);
    }
  } finally {
    await rm(desktopRoot, { recursive: true, force: true });
  }
});

async function fixtureDesktopRoot(root, buildInfo) {
  const desktopRoot = path.join(root, "desktop");
  await mkdir(path.join(desktopRoot, "resources"), { recursive: true });
  if (buildInfo !== undefined) {
    await writeFile(
      path.join(desktopRoot, "resources", "build-info.json"),
      typeof buildInfo === "string" ? buildInfo : JSON.stringify(buildInfo),
    );
  }
  return desktopRoot;
}

test("every workflow that calls electron-builder directly pins a release environment", async () => {
  const workflowsDir = path.resolve(DESKTOP_ROOT, "../..", ".github", "workflows");
  const workflowNames = (await readdir(workflowsDir))
    .filter((name) => /\.ya?ml$/i.test(name));
  let directBuilderSteps = 0;

  for (const workflowName of workflowNames) {
    const workflow = YAML.parse(await readFile(path.join(workflowsDir, workflowName), "utf8"));
    for (const job of Object.values(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (typeof step.run !== "string" || !step.run.includes("exec electron-builder")) continue;
        directBuilderSteps += 1;
        assert.match(
          String(step.env?.MOBILEWORK_ENV ?? ""),
          /^(uat|prod)$/,
          `${workflowName}: direct electron-builder step must pin MOBILEWORK_ENV`,
        );
      }
    }
  }

  assert.ok(directBuilderSteps > 0, "expected at least one direct electron-builder workflow step");
});

test("assertBuildSelectorMatches keeps electron-builder selection aligned with build metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "electron-before-pack-"));
  try {
    const desktopRoot = await fixtureDesktopRoot(root, { buildEnv: "prod" });
    assert.equal(
      assertBuildSelectorMatches({ desktopRoot, selector: " PROD " }),
      "prod",
    );
    assert.throws(
      () => assertBuildSelectorMatches({ desktopRoot, selector: "uat" }),
      /MOBILEWORK_ENV=uat does not match packaged buildEnv=prod/,
    );
    assert.throws(
      () => assertBuildSelectorMatches({ desktopRoot, selector: undefined }),
      /MOBILEWORK_ENV must be explicitly set/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assertVenusguardBundleReady verifies the committed archive against its manifest", async () => {
  const result = await assertVenusguardBundleReady({ desktopRoot: DESKTOP_ROOT });
  assert.equal(result.manifest.pluginId, "venusguard");
  assert.equal(result.manifest.version, "1.0.3-Mo-20260909-001");
  assert.equal(
    result.manifest.sha256,
    "1c3e5905f47805b47fd8f5c166f68f58c54a099fc481cb37622a123224f462b7",
  );
});

test("assertSkillConfigReady rejects missing, invalid, or unsupported build metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "electron-before-pack-"));
  try {
    const missing = await fixtureDesktopRoot(root, undefined);
    await assert.rejects(
      assertSkillConfigReady({ desktopRoot: missing }),
      /Missing or invalid packaged build metadata/,
    );

    const invalidJson = await fixtureDesktopRoot(root, "{not json");
    await assert.rejects(
      assertSkillConfigReady({ desktopRoot: invalidJson }),
      /Missing or invalid packaged build metadata/,
    );

    const unsupported = await fixtureDesktopRoot(root, { buildEnv: "staging" });
    await assert.rejects(
      assertSkillConfigReady({ desktopRoot: unsupported }),
      /Packaged build metadata must contain buildEnv=uat\|prod/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
