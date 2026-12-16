import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { migrateNativeModelConfig } from "./native-model-config.mjs";
import { digestValue, modelLedgerPath, writeFileAtomic } from "./model-projection.mjs";

async function fixture(run) {
  const root = await mkdtemp(path.join(import.meta.dirname, ".native-model-test-"));
  const input = { legacyPath: path.join(root, "config/providers.jsonc"), providersPath: path.join(root, "xdg/config/mobile-coder/mobile-coder.jsonc") };
  try { await run(input); } finally { await rm(root, { recursive: true, force: true }); }
}

test("迁移保留原生配置、旧投影优先级和所有权，随后只消费新文件", () => fixture(async input => {
  const provider = { options: { baseURL: "https://model.test/v1" }, models: { a: { name: "a" } } };
  await writeFileAtomic(input.legacyPath, JSON.stringify({ provider: { managed: provider } }));
  await writeFileAtomic(input.providersPath, JSON.stringify({ permission: { bash: "ask" }, provider: { native: { name: "custom" } } }));
  await writeFileAtomic(modelLedgerPath(input.legacyPath), JSON.stringify({ version: 1, revision: "r1", entries: { managed: { digest: digestValue(provider), source: "user" } } }));
  await Promise.all([migrateNativeModelConfig(input), migrateNativeModelConfig(input)]);
  const config = JSON.parse(await readFile(input.providersPath, "utf8"));
  assert.deepEqual(config.permission, { bash: "ask" });
  assert.deepEqual(config.provider.managed, provider);
  assert.equal(config.provider.native.name, "custom");
  assert.equal(JSON.parse(await readFile(modelLedgerPath(input.providersPath), "utf8")).entries.managed.digest, digestValue(provider));
  assert.equal(existsSync(input.legacyPath), false);
  assert.equal(existsSync(`${input.legacyPath}.migrated`), true);
  await writeFileAtomic(input.providersPath, JSON.stringify({ ...config, provider: {} }));
  await migrateNativeModelConfig(input);
  assert.deepEqual(JSON.parse(await readFile(input.providersPath, "utf8")).provider, {});
}));

test("没有旧投影时不覆盖原生配置", () => fixture(async input => {
  await writeFileAtomic(input.providersPath, "{\"permission\":{\"bash\":\"ask\"}}");
  await migrateNativeModelConfig(input);
  assert.deepEqual(JSON.parse(await readFile(input.providersPath, "utf8")), { permission: { bash: "ask" } });
}));

test("同名服务商按原加载顺序合并，原生独有模型和配置不丢失", () => fixture(async input => {
  await writeFileAtomic(input.providersPath, JSON.stringify({ provider: { shared: { options: { baseURL: "old", timeout: 1000 }, models: { native: { name: "native" } } } } }));
  await writeFileAtomic(input.legacyPath, JSON.stringify({ provider: { shared: { options: { baseURL: "new" }, models: { projected: { name: "projected" } } } } }));
  await migrateNativeModelConfig(input);
  const config = JSON.parse(await readFile(input.providersPath, "utf8"));
  assert.deepEqual(config.provider.shared.options, { baseURL: "new", timeout: 1000 });
  assert.deepEqual(Object.keys(config.provider.shared.models), ["native", "projected"]);
}));

test("损坏配置明确报错并保留现场，修复后可重新迁移", () => fixture(async input => {
  await writeFileAtomic(input.legacyPath, '{"provider":{}}');
  await writeFileAtomic(input.providersPath, '{broken');
  await assert.rejects(migrateNativeModelConfig(input), /无法解析/);
  assert.equal(await readFile(input.providersPath, "utf8"), '{broken');
  assert.equal(existsSync(input.legacyPath), true);
  await writeFileAtomic(input.providersPath, '{}');
  await migrateNativeModelConfig(input);
  assert.equal(existsSync(input.legacyPath), false);
}));
