// P2 integration tests: SM4-at-rest wiring in store.mjs (models.json + gitlab.json)
// and mcp-proxy.mjs (registry). Verifies round-trips, on-disk secrecy (no
// plaintext secret bytes reach the file), and lazy migration of legacy plaintext.
//
// safeStorage is unavailable under node:test, so store._setConfigDir(tempDir)
// makes secret-vault generate a 0600 plaintext DEK inside tempDir — fully
// hermetic. Run: `node --test secret-encryption-integration.test.mjs`.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as store from "./store.mjs";
import { _mapEntrySecrets } from "./mcp-proxy.mjs";
import { encryptSecret, decryptSecret, setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

let tempDir = "";

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mw-p2-test-"));
  store._setConfigDir(tempDir); // also redirects secret-vault's config dir
});

afterEach(async () => {
  store._resetConfigDir();
  if (tempDir && existsSync(tempDir)) await rm(tempDir, { recursive: true, force: true });
});

const modelsFile = () => path.join(tempDir, "models.json");

describe("P2: models.json encryption", () => {
  const MODELS = [
    { id: "b1", name: "Bearer", baseUrl: "https://x/v1", apiKey: "sk-secret-bearer", modelId: "m", enabled: true, auth: { type: "bearer" } },
    { id: "j1", name: "Juzhi", baseUrl: "http://x/openai", apiKey: "", modelId: "m", enabled: true, auth: { type: "juzhi", apiKey: "juzhi-KEY-9", apiSecret: "juzhi-SECRET-9", modelId: "m", modelSource: "private" } },
    { id: "p1", name: "Panzhi", baseUrl: "http://x/v1/chat", apiKey: "", modelId: "m", enabled: true, auth: { type: "panzhi", appId: "app-123", appKey: "panzhi-APPKEY-9" } },
  ];

  it("round-trips secret fields through save/list", async () => {
    await store.saveModels(MODELS);
    const got = await store.listModels();
    const byId = Object.fromEntries(got.map((m) => [m.id, m]));
    assert.equal(byId.b1.apiKey, "sk-secret-bearer");
    assert.equal(byId.j1.auth.apiKey, "juzhi-KEY-9");
    assert.equal(byId.j1.auth.apiSecret, "juzhi-SECRET-9");
    assert.equal(byId.p1.auth.appKey, "panzhi-APPKEY-9");
    // Non-secret identifiers stay intact.
    assert.equal(byId.p1.auth.appId, "app-123");
  });

  it("writes no plaintext secret to disk (only mw-sm4: ciphertext)", async () => {
    await store.saveModels(MODELS);
    const raw = readFileSync(modelsFile(), "utf8");
    for (const needle of ["sk-secret-bearer", "juzhi-KEY-9", "juzhi-SECRET-9", "panzhi-APPKEY-9"]) {
      assert.ok(!raw.includes(needle), `plaintext ${needle} must not be on disk`);
    }
    assert.ok(raw.includes("mw-sm4:"), "secrets are stored as SM4 ciphertext");
    assert.ok(raw.includes("app-123"), "non-secret appId stays inspectable");
  });

  it("lazily migrates a legacy plaintext models.json", async () => {
    // Seed a current-schema file (schema 3) carrying a plaintext key: reading is
    // a passthrough (no migration rewrite), and only a save upgrades it to
    // ciphertext. "old" is a user-added model, so it survives the split intact.
    const legacy = { _schema: 3, models: [{ id: "old", name: "Old", baseUrl: "https://x/v1", apiKey: "legacy-plaintext-key", modelId: "m", enabled: true, auth: { type: "bearer" } }] };
    writeFileSync(modelsFile(), JSON.stringify(legacy, null, 2));

    // Reads fine (passthrough).
    const before = await store.listModels();
    assert.equal(before.find((m) => m.id === "old").apiKey, "legacy-plaintext-key");
    assert.ok(readFileSync(modelsFile(), "utf8").includes("legacy-plaintext-key"), "still plaintext before save");

    // Any save upgrades it to ciphertext.
    await store.saveModels(before);
    const raw = readFileSync(modelsFile(), "utf8");
    assert.ok(!raw.includes("legacy-plaintext-key"), "plaintext gone after save");
    assert.ok(raw.includes("mw-sm4:"), "now encrypted");
    // And still round-trips.
    assert.equal((await store.listModels()).find((m) => m.id === "old").apiKey, "legacy-plaintext-key");
  });

  it("encrypts secrets during the schema<3 migration write (no plaintext rewrite)", async () => {
    // Legacy file with no _schema → triggers the one-time migration write.
    const legacy = { models: [{ id: "old-custom", name: "Old", baseUrl: "https://x/v1", apiKey: "premigration-plaintext", modelId: "m", enabled: true, auth: { type: "bearer" } }] };
    writeFileSync(modelsFile(), JSON.stringify(legacy, null, 2));

    const got = await store.listModels(); // performs the migration write
    assert.equal(got.find((m) => m.id === "old-custom").apiKey, "premigration-plaintext");
    const raw = readFileSync(modelsFile(), "utf8");
    assert.ok(!raw.includes("premigration-plaintext"), "migration must not rewrite plaintext");
    assert.ok(raw.includes("mw-sm4:"), "migration write is encrypted");
  });

  it("does not encrypt empty keys", async () => {
    await store.saveModels([{ id: "e", name: "Empty", baseUrl: "https://x/v1", apiKey: "", modelId: "m", enabled: false, auth: { type: "bearer" } }]);
    const raw = JSON.parse(readFileSync(modelsFile(), "utf8"));
    assert.equal(raw.models[0].apiKey, "");
  });
});

describe("P2: mcp-proxy registry entry encryption", () => {
  beforeEach(() => setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") }));
  afterEach(() => _resetVaultKeyAdapter());

  it("encrypts appKey, passes appId through, round-trips", () => {
    const entry = { port: 1, upstreamUrl: "http://up", protocol: "juzhi", config: { appId: "id-1", appKey: "APPKEY-SECRET", capabilityName: "cap" } };
    const enc = _mapEntrySecrets(entry, encryptSecret);
    assert.ok(enc.config.appKey.startsWith("mw-sm4:"), "appKey encrypted");
    assert.equal(enc.config.appId, "id-1", "appId untouched");
    assert.equal(enc.config.capabilityName, "cap", "capabilityName untouched");
    assert.equal(enc.upstreamUrl, "http://up", "entry shape preserved");
    const dec = _mapEntrySecrets(enc, decryptSecret);
    assert.equal(dec.config.appKey, "APPKEY-SECRET");
  });

  it("is a no-op on entries without a config", () => {
    const entry = { port: 2, upstreamUrl: "http://up", protocol: "juzhi" };
    assert.equal(_mapEntrySecrets(entry, encryptSecret), entry);
  });
});
