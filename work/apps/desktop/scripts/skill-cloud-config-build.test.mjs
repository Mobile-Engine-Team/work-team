import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { sanitizePackagedRuntimeEnv } from "./skill-config-packaging.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const stamp = path.join(root, "scripts/release/build-stamp.mjs");

test("实际 stamp 不再写入云端开关，旧环境变量取值不影响构建", () => {
  for (const environment of ["uat", "prod"]) {
    for (const input of ["0", "1", "invalid"]) {
      const result = spawnSync(process.execPath, [stamp, "--dry-run", "--no-tag", "--version-mode=keep"], {
        cwd: root,
        env: { ...process.env, MOBILEWORK_ENV: environment, MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED: input },
        encoding: "utf8", timeout: 30_000, windowsHide: true,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /skillCloudConfigEnabled/);
      assert.match(result.stdout, /DRY RUN/);
    }
  }
});

test("发布入口不再暴露云端开关，仓库两环境不含本地 Skill 配置或 PID 密钥", () => {
  const release = parse(readFileSync(path.join(root, ".github/workflows/build-desktop-release.yml"), "utf8"));
  assert.equal(release.on.workflow_dispatch.inputs.enable_skill_cloud_config, undefined);
  for (const workflow of [release, parse(readFileSync(path.join(root, ".github/workflows/ci-tests.yml"), "utf8"))]) {
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    for (const step of steps) assert.equal(step.env?.MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED, undefined);
  }
  const config = parse(readFileSync(path.join(root, "apps/desktop/electron-builder.yml"), "utf8"));
  assert.equal(config.extraResources.some((entry) => /skill-config|skill-packaged-defaults/.test(entry.from)), false);
  for (const environment of ["uat", "prod"]) {
    const raw = readFileSync(path.join(root, `apps/desktop/.env.${environment}`), "utf8");
    assert.equal(sanitizePackagedRuntimeEnv(raw) === raw, true, `${environment} env contains retired Skill configuration`);
    assert.equal(existsSync(path.join(root, `apps/desktop/resources/skill-packaged-defaults/skill-packaged-defaults.${environment}.bin`)), false);
  }
});
