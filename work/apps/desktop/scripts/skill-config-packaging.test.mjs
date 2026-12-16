import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { prepareSkillConfigResources, assertSkillConfigResources, sanitizePackagedRuntimeEnv, verifyPackagedSkillConfig } from "./skill-config-packaging.mjs";

test("构建无需本地配置，清除两个环境旧暂存文件并拒绝其他残留", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../.tmp");
  await mkdir(parent, { recursive: true });
  const desktopRoot = await mkdtemp(path.join(parent, "skill-config-"));
  try {
    await prepareSkillConfigResources({ desktopRoot });
    const output = path.join(desktopRoot, "resources", "skill-config");
    await mkdir(output, { recursive: true });
    for (const environment of ["uat", "prod"]) {
      await writeFile(path.join(output, `skill-packaged-defaults.${environment}.bin`), "retired-secret");
    }
    await assert.rejects(assertSkillConfigResources({ desktopRoot }), /must not contain local/);
    await prepareSkillConfigResources({ desktopRoot });
    assert.deepEqual(await readdir(output), []);
    await writeFile(path.join(output, "unexpected.bin"), "retired-secret");
    await assert.rejects(prepareSkillConfigResources({ desktopRoot }), /must not contain local/);
  } finally {
    await rm(desktopRoot, { recursive: true, force: true });
  }
});

test("始终剔除业务值、PID 内部密钥与旧开关，保留非 Skill 运行配置", () => {
  const common = "CMCC_BASE=https://gateway.example.test\r\nMOBILEWORK_ENV_NAME=uat\r\nMAF_TIMEOUT_MS=10000\r\n";
  const raw = common + "MAF_ENABLED=1\r\nMAF_INPUT_ENABLED=0\r\nMAF_STREAM_OUTPUT_ENABLED=false\r\nMAF_TOOL_ENABLED=0\r\nMAF_FINAL_OUTPUT_ENABLED=0\r\nMAF_URL=http://fixture.test\r\nexport maf_api_key=fixture\r\nMAF_APP_ID=fixture\r\nMOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX=fixture\r\nexport call_assistant_aes_key='fixture'\r\nJWT=fixture\r\nMOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED=0\r\n";
  assert.equal(sanitizePackagedRuntimeEnv(raw), common);
  assert.equal(sanitizePackagedRuntimeEnv(sanitizePackagedRuntimeEnv(raw)), common);
});

test("打包环境保留自定义模型入口的显式配置，未配置时不注入关闭值", () => {
  for (const environment of ["uat", "prod"]) {
    const base = `MOBILEWORK_ENV_NAME=${environment}\n`;
    assert.equal(sanitizePackagedRuntimeEnv(base), base);
    for (const value of ["0", "1"]) {
      const configured = `${base}MOBILEWORK_ENABLE_CUSTOM_MODELS=${value}\n`;
      assert.equal(sanitizePackagedRuntimeEnv(configured), configured);
    }
  }
});

test("最终产物在两环境都拒绝本地密钥或默认值，即使旧 stamp 声称关闭云端", async () => {
  const parent = path.resolve(import.meta.dirname, "../../../.tmp");
  await mkdir(parent, { recursive: true });
  const resourcesDir = await mkdtemp(path.join(parent, "skill-package-final-"));
  try {
    const envPath = path.join(resourcesDir, ".env.demo.local");
    for (const buildEnv of ["uat", "prod"]) {
      await writeFile(path.join(resourcesDir, "build-info.json"), JSON.stringify({ buildEnv, skillCloudConfigEnabled: false }));
      await writeFile(envPath, `MOBILEWORK_ENV_NAME=${buildEnv}\n`);
      await verifyPackagedSkillConfig(resourcesDir);
      await writeFile(envPath, "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX=fixture\n");
      await assert.rejects(verifyPackagedSkillConfig(resourcesDir), /Skill env/);
      await writeFile(envPath, `MOBILEWORK_ENV_NAME=${buildEnv}\n`);
      for (const directory of ["skill-packaged-defaults", "skill-config"]) {
        const configDir = path.join(resourcesDir, directory);
        await mkdir(configDir, { recursive: true });
        const payloadPath = path.join(configDir, `skill-packaged-defaults.${buildEnv}.bin`);
        await writeFile(payloadPath, "retired-secret");
        await assert.rejects(verifyPackagedSkillConfig(resourcesDir), /must not contain local/);
        await rm(payloadPath);
      }
    }
  } finally {
    await rm(resourcesDir, { recursive: true, force: true });
  }
});
