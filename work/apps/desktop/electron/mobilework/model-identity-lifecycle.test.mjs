import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import * as store from "./store.mjs";
import { setGlobalProvidersPath } from "../runtime.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";
import { getOfficialModels } from "./official-models.mjs";
import { officialModelsFixture } from "./official-models-fixture.mjs";

let root;
let previousFetch;
beforeEach(async () => {
  await fs.mkdir(path.resolve("outputs"), { recursive: true });
  root = await fs.mkdtemp(path.resolve("outputs/model-identity-"));
  store.configureMobileworkStore(root);
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
  setGlobalProvidersPath(path.join(root, "providers.jsonc"));
  previousFetch = globalThis.fetch;
  await store.saveSession({ id: "model-a", username: "A" }, true);
});
afterEach(async () => {
  globalThis.fetch = previousFetch;
  store.setBeforeIdentityChange(null);
  store.setOfficialModelAuthResolver(null);
  store._resetConfigDir();
  setGlobalProvidersPath(null);
  _resetVaultKeyAdapter();
  await fs.rm(root, { recursive: true, force: true });
});

test("清理旧身份期间拒绝新模型操作，不拿正在提交的账号文件推导路径", async () => {
  const cleanup = Promise.withResolvers();
  const entered = Promise.withResolvers();
  store.setBeforeIdentityChange(async () => { entered.resolve(); await cleanup.promise; });
  const login = store.saveSession({ id: "model-b", username: "B" }, true);
  await entered.promise;
  await assert.rejects(store.listModels(), { causeCode: "execution_identity_stale" });
  cleanup.resolve();
  await login;
  await store.listModels();
  assert.equal(await fs.stat(path.join(root, "users", "model-a", "models.json")).then(() => true, () => false), false);
  assert.equal(await fs.stat(path.join(root, "users", "model-b", "models.json")).then(() => true, () => false), true);
});

test("实际模型原子写已经开始时，换号等待整组源文件和投影收尾", async (t) => {
  await store.listModels();
  const target = path.join(root, "users", "model-a", "models.json");
  const entered = Promise.withResolvers();
  const writing = Promise.withResolvers();
  const original = fs.rename;
  const rename = t.mock.method(fs, "rename", async (from, to) => {
    if (to === target) { entered.resolve(); await writing.promise; }
    return original(from, to);
  });
  syncBuiltinESMExports();
  try {
    const saving = store.saveModels([{ id: "custom-a", name: "A", baseUrl: "https://a.test/v1", apiKey: "A", modelId: "A", enabled: true }]);
    const rejected = assert.rejects(saving, { causeCode: "execution_identity_stale" });
    await entered.promise;
    let committed = false;
    const login = store.saveSession({ id: "model-b", username: "B" }, true).then(() => { committed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(committed, false);
    writing.resolve();
    await Promise.all([login, rejected]);
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).models[0].id, "custom-a");
    assert.equal(await fs.stat(path.join(root, "users", "model-b", "models.json")).then(() => true, () => false), false);
  } finally { writing.resolve(); rename.mock.restore(); syncBuiltinESMExports(); }
});

test("旧官方目录正文晚到不能回填新身份缓存，联网不阻塞换号", async () => {
  const body = Promise.withResolvers();
  const entered = Promise.withResolvers();
  store.setOfficialModelAuthResolver(async () => ({ accessToken: "A", isVip: false, redFlag: false }));
  globalThis.fetch = async () => {
    const response = Response.json({});
    response.json = async () => { entered.resolve(); return body.promise; };
    return response;
  };
  const refreshing = store.refreshOfficialModels();
  const rejected = assert.rejects(refreshing, { causeCode: "execution_identity_stale" });
  await entered.promise;
  await store.saveSession({ id: "model-b", username: "B" }, true);
  body.resolve({ code: 0, data: officialModelsFixture });
  await rejected;
  assert.deepEqual(getOfficialModels(), []);
  globalThis.fetch = async () => { throw new Error("B 目录暂不可用"); };
  const next = await store.refreshOfficialModels();
  assert.equal(next.stale, false);
  assert.equal(next.fallback, true);
  assert.deepEqual(getOfficialModels(), []);
});
