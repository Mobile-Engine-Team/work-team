import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import * as store from "./store.mjs";
import * as vault from "./secret-vault.mjs";
import { registerMobileWorkIpc } from "./ipc.mjs";

test("密钥启动不可用保留本版本三份身份文件，主动重试恢复同一 authSessionId", async t => {
  const outputs = path.resolve("outputs");
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(path.join(outputs, "rebase-storage-identity-"));
  let available = true;
  store.configureMobileworkStore(root);
  vault._setVaultPlatformForTests("win32");
  vault._setDpapiForTests(null);
  vault._resetStorageProbeForTests();
  const unwrap = value => Buffer.from(value.slice(4), "base64").toString();
  vault._setSafeStorageForTests({
    isAvailable: () => available, selectedBackend: () => "gnome_libsecret",
    wrap: value => `mw1:${Buffer.from(value).toString("base64")}`,
    unwrap, unwrapDetailed: value => ({ plaintext: unwrap(value), available, backend: "gnome_libsecret", error: null }),
  });
  t.after(async () => {
    store._resetConfigDir();
    vault._resetStorageProbeForTests(); vault._resetSafeStorageForTests();
    vault._resetVaultPlatformForTests(); vault._resetDpapiForTests();
    await rm(root, { recursive: true, force: true });
  });
  assert.deepEqual(vault.checkSecureStorage(), { state: "ready" });
  const account = { id: store.accountId("restored-a"), username: "restored-a", authType: "oidc" };
  const oidc = { accessToken: "restored-token-a", accessTokenExpiresAt: Date.now() + 60_000, claims: { sub: "restored-a" } };
  await store.saveOidcSession(account, oidc);
  const original = store.captureExecutionIdentity();
  const files = ["session.json", "current-account.json", "report-token.json"];
  const saved = await Promise.all(files.map(file => readFile(path.join(root, file), "utf8")));
  store.configureMobileworkStore(root);
  available = false;
  assert.equal(vault.checkSecureStorage().state, "unavailable");
  /**
   * 动态注册出来的 IPC 处理函数：通道不同、返回结构不同，测试里按需断言。
   * @type {((event: unknown, channel: string) => Promise<any>) | undefined}
   */
  let invoke;
  registerMobileWorkIpc({ handle(_channel, handler) { invoke = handler; } });
  if (!invoke) throw new Error("auth IPC 没有注册");
  const lockedIdentity = await invoke(null, "auth:identity");
  assert.equal(lockedIdentity.identity, null);
  const lockedCurrent = await invoke(null, "auth:current");
  assert.equal(lockedCurrent.account, null);
  assert.equal(lockedCurrent.secureStorage.state, "unavailable");
  assert.deepEqual(await Promise.all(files.map(file => readFile(path.join(root, file), "utf8"))), saved);
  available = true;
  assert.deepEqual(await invoke(null, "auth:storage:retry"), { secureStorage: { state: "ready" } });
  const restored = await invoke(null, "auth:identity");
  assert.deepEqual(restored.identity, original);
  assert.equal((await store.currentSession()).oidc.accessToken, oidc.accessToken);
  assert.deepEqual(await Promise.all(files.map(file => readFile(path.join(root, file), "utf8"))), saved);
});
