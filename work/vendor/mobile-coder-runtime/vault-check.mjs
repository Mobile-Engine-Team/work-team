import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { _setConfigDir, warmupVaultKey, vaultUnavailableReason, VAULT_MODE, decryptSecret } from "../../apps/desktop/electron/mobilework/secret-vault.mjs";

assert(process.env.MC_VAULT_CHECK_USERDATA);
assert(process.env.MC_VAULT_CHECK_CONFIG);
app.setPath("userData", process.env.MC_VAULT_CHECK_USERDATA);
app.whenReady().then(async () => {
try {
  _setConfigDir(process.env.MC_VAULT_CHECK_CONFIG);
  const mode = await warmupVaultKey({ delaysMs: [], logger: { log() {}, warn() {} } });
  console.log(JSON.stringify({ mode, reason: vaultUnavailableReason() }));
  assert.equal(mode, VAULT_MODE.ENCRYPTED, "登录密钥不可解密，会触发 MW101050044");
  if (process.env.MC_VAULT_CHECK_MODEL_CONFIG) {
    const saved = JSON.parse(await readFile(join(process.env.MC_VAULT_CHECK_CONFIG, "models.json"), "utf8"));
    const model = saved.models.find((entry) => entry.enabled && entry.apiKey);
    assert(model, "No configured custom model");
    const apiKey = decryptSecret(model.apiKey);
    assert(apiKey, "Configured model credential cannot be decrypted");
    await writeFile(process.env.MC_VAULT_CHECK_MODEL_CONFIG, JSON.stringify({
      model: `${model.id}/${model.modelId}`,
      enabled_providers: [model.id],
      provider: { [model.id]: {
        npm: "@ai-sdk/openai-compatible", name: model.name,
        options: { baseURL: model.baseUrl, apiKey },
        models: { [model.modelId]: { name: model.modelId, limit: { context: 200000, output: 512 } } },
      } },
    }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ credentialReady: true, model: `${model.id}/${model.modelId}` }));
  }
  app.exit(0);
} catch (error) {
  console.error(error.message);
  app.exit(1);
}
});
