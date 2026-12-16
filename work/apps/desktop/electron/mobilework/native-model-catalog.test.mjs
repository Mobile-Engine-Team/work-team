import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDesktopPathContext } from "../desktop-path-context.mjs";
import { readNativeModelCatalog } from "./native-model-catalog.mjs";

const oauth = { type: "oauth", refresh: "fixture-refresh-secret", access: "fixture-access-secret", expires: 0 };
const provider = { models: {
  "gpt-6-sol": { name: "GPT-6 Sol" },
  "gpt-6-sol-fast": { id: "gpt-6-sol", name: "GPT-6 Sol Fast", options: { apiKey: "fixture-model-secret", serviceTier: "priority" } },
} };

async function fixture(t) {
  const fixtureParent = fileURLToPath(new URL("../../../../.codex-artifacts/", import.meta.url));
  await mkdir(fixtureParent, { recursive: true });
  const root = await mkdtemp(path.join(fixtureParent, "mw-native-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = { opencodeConfigDir: path.join(root, "config"), xdgDataHome: path.join(root, "data") };
  await mkdir(runtime.opencodeConfigDir, { recursive: true });
  await mkdir(path.join(runtime.xdgDataHome, "mobile-coder"), { recursive: true });
  const configFile = path.join(runtime.opencodeConfigDir, "opencode.jsonc");
  const authFile = path.join(runtime.xdgDataHome, "mobile-coder", "auth.json");
  await writeFile(configFile, JSON.stringify({ provider: { openai: provider } }));
  await writeFile(authFile, JSON.stringify({ openai: oauth }));
  return { runtime, configFile, authFile };
}

test("原生 OAuth 目录保留 fast 别名，只返回安全展示字段，不写配置", async (t) => {
  const f = await fixture(t);
  const before = await Promise.all([readFile(f.configFile), readFile(f.authFile)]);
  const result = await readNativeModelCatalog(f.runtime);
  assert.deepEqual(result, [
    { providerID: "openai", modelID: "gpt-6-sol", title: "GPT-6 Sol", providerName: "OpenAI" },
    { providerID: "openai", modelID: "gpt-6-sol-fast", title: "GPT-6 Sol Fast", providerName: "OpenAI" },
  ]);
  assert.ok(!JSON.stringify(result).includes("secret"));
  assert.deepEqual(await Promise.all([readFile(f.configFile), readFile(f.authFile)]), before);
});

test("旧引擎凭据不再回读，切换账号时只读取指定账号的数据根", async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  await mkdir(path.join(b.runtime.xdgDataHome, "opencode"));
  await writeFile(path.join(b.runtime.xdgDataHome, "opencode/auth.json"), JSON.stringify({ openai: oauth }));
  await rm(b.authFile);
  assert.equal((await readNativeModelCatalog(a.runtime)).length, 2);
  assert.deepEqual(await readNativeModelCatalog(b.runtime), []);
  await writeFile(b.authFile, JSON.stringify({ openai: oauth }));
  assert.equal((await readNativeModelCatalog(b.runtime)).length, 2);
});

test("配置按引擎顺序合并，保留模型名称与不同配置文件中的模型", async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.runtime.opencodeConfigDir, "config.json"), JSON.stringify({
    provider: { openai: { name: "Old", models: { inherited: { name: "Inherited" } } } },
  }));
  await writeFile(path.join(f.runtime.opencodeConfigDir, "opencode.json"), JSON.stringify({
    provider: { openai: { name: "OpenAI OAuth", models: { inherited: { options: {} } } } },
  }));
  const result = await readNativeModelCatalog(f.runtime);
  assert.equal(result.length, 3);
  assert.equal(result[0].title, "Inherited");
  assert.ok(result.every((option) => option.providerName === "OpenAI OAuth"));
});

test("按配置键应用供应商启停与模型白黑名单", async (t) => {
  const f = await fixture(t);
  for (const config of [
    { disabled_providers: ["openai"], provider: { openai: provider } },
    { enabled_providers: [], provider: { openai: provider } },
    { enabled_providers: ["anthropic"], provider: { openai: provider } },
    { provider: { openai: { ...provider, npm: "@ai-sdk/openai-compatible" } } },
  ]) {
    await writeFile(f.configFile, JSON.stringify(config));
    assert.deepEqual(await readNativeModelCatalog(f.runtime), []);
  }
  await writeFile(f.configFile, JSON.stringify({ enabled_providers: ["openai"], provider: { openai: {
    ...provider, whitelist: ["gpt-6-sol-fast"], blacklist: ["gpt-6-sol"],
  } } }));
  assert.deepEqual((await readNativeModelCatalog(f.runtime)).map((option) => option.modelID), ["gpt-6-sol-fast"]);
});

test("缺失认证或非 OAuth 认证不进入原生目录，过期 access 有 refresh 仍可展示", async (t) => {
  const f = await fixture(t);
  for (const auth of [{}, { openai: { type: "api", key: "fixture-key" } }, { openai: { ...oauth, refresh: "" } }]) {
    await writeFile(f.authFile, JSON.stringify(auth));
    assert.deepEqual(await readNativeModelCatalog(f.runtime), []);
  }
  await rm(f.authFile);
  assert.deepEqual(await readNativeModelCatalog(f.runtime), []);
  await writeFile(f.authFile, JSON.stringify({ openai: oauth }));
  assert.equal((await readNativeModelCatalog(f.runtime)).length, 2);
});

test("智谱 Coding Plan 使用独立 API 认证，四个模型不携带密钥", async (t) => {
  const f = await fixture(t);
  const models = Object.fromEntries(["glm-5.3-flash", "glm-5.3-highspeed", "glm-5.3", "glm-4.6v"].map((id) => [id, { name: id }]));
  await writeFile(f.configFile, JSON.stringify({ provider: {
    openai: provider,
    "zhipuai-coding-plan": { npm: "@ai-sdk/openai-compatible", models },
  } }));
  await writeFile(f.authFile, JSON.stringify({ openai: oauth, "zhipuai-coding-plan": { type: "api", key: "fixture-zhipu-secret" } }));
  const result = await readNativeModelCatalog(f.runtime);
  assert.equal(result.length, 6);
  assert.deepEqual(result.filter((option) => option.providerID === "zhipuai-coding-plan").map((option) => option.modelID), Object.keys(models));
  assert.ok(!JSON.stringify(result).includes("secret"));
  await writeFile(f.authFile, JSON.stringify({ openai: oauth, "zhipuai-coding-plan": { type: "api", key: "" } }));
  assert.equal((await readNativeModelCatalog(f.runtime)).length, 2);
});

test("缺失配置可空答，损坏文件与不可读路径报错且不泄露原文", async (t) => {
  const f = await fixture(t);
  await rm(f.configFile);
  assert.deepEqual(await readNativeModelCatalog(f.runtime), []);
  await writeFile(f.configFile, '{"secret":"fixture-secret",');
  await assert.rejects(readNativeModelCatalog(f.runtime), { message: "Native model catalog file is invalid" });
  await rm(f.configFile);
  await mkdir(f.configFile);
  await assert.rejects(readNativeModelCatalog(f.runtime), { message: "Native model catalog file could not be read" });
});

test("使用注入的 Dev/UAT/Prod runtime 路径，模型与凭据不跨环境", async (t) => {
  const f = await fixture(t);
  const root = path.dirname(f.runtime.opencodeConfigDir);
  const profiles = [
    createDesktopPathContext({ systemHomeDir: root, userDataDir: path.join(root, "electron-dev"), dev: true }),
    createDesktopPathContext({ systemHomeDir: root, userDataDir: path.join(root, "electron-uat"), dataDirName: ".mobilework-uat" }),
    createDesktopPathContext({ systemHomeDir: root, userDataDir: path.join(root, "electron-prod"), dataDirName: ".mobilework" }),
  ];
  for (let index = 0; index < profiles.length; index += 1) {
    const { runtime } = profiles[index];
    await mkdir(runtime.opencodeConfigDir, { recursive: true });
    await mkdir(path.join(runtime.xdgDataHome, "mobile-coder"), { recursive: true });
    await writeFile(path.join(runtime.opencodeConfigDir, "opencode.jsonc"), JSON.stringify({ provider: { openai: { models: { [`model-${index}`]: {} } } } }));
    await writeFile(path.join(runtime.xdgDataHome, "mobile-coder", "auth.json"), JSON.stringify({ openai: oauth }));
    assert.deepEqual((await readNativeModelCatalog(runtime)).map((option) => option.modelID), [`model-${index}`]);
  }
});
