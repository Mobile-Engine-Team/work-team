import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  checkSecureStorage, secureStorageStatus, isVaultReady, warmupVaultKey,
  _resetStorageProbeForTests, _setSafeStorageForTests, _resetSafeStorageForTests,
  _setVaultPlatformForTests, _resetVaultPlatformForTests, _setDpapiForTests,
  _resetDpapiForTests, _setUnwrapRetryDelaysForTests,
} from "./secret-vault.mjs";
import { _setConfigDir, _resetConfigDir, currentSession } from "./store.mjs";
import { registerMobileWorkIpc } from "./ipc.mjs";

const testRoot = path.resolve(import.meta.dirname, "../../../../outputs/secure-storage-tests");
let directory;
let available;
let accesses;
let unwrap;

beforeEach(() => {
  mkdirSync(testRoot, { recursive: true });
  directory = mkdtempSync(path.join(testRoot, "case-"));
  _setConfigDir(directory);
  _setDpapiForTests(null);
  _resetStorageProbeForTests();
  available = true;
  accesses = 0;
  unwrap = (value) => Buffer.from(value.slice(4), "base64").toString();
  _setSafeStorageForTests({
    isAvailable: () => { accesses += 1; return available; },
    selectedBackend: () => "gnome_libsecret",
    wrap: (value) => `mw1:${Buffer.from(value).toString("base64")}`,
    unwrap: (value) => unwrap(value),
    unwrapDetailed: (value) => ({ plaintext: unwrap(value), available, backend: "gnome_libsecret", error: null }),
  });
});

afterEach(() => {
  _resetStorageProbeForTests();
  _resetSafeStorageForTests();
  _resetVaultPlatformForTests();
  _resetDpapiForTests();
  _setUnwrapRetryDelaysForTests(undefined);
  _resetConfigDir();
  rmSync(directory, { recursive: true, force: true });
});

for (const platform of ["darwin", "win32", "linux"]) {
  test(`${platform}：拒绝/关闭后返回不可用，查询不再次访问，不生成密钥、不删除会话`, async () => {
    _setVaultPlatformForTests(platform);
    const file = path.join(directory, "session.json");
    const session = JSON.stringify({ account: { id: "existing" }, oidcEncrypted: "mw1:existing" });
    writeFileSync(file, session);
    available = false;
    const status = checkSecureStorage();
    assert.equal(status.state, "unavailable");
    assert.equal(status.recovery, platform === "win32" ? "retry" : "restart");
    const initialAccesses = accesses;
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(secureStorageStatus(), status);
      assert.deepEqual(await currentSession(), { account: null });
      assert.equal(isVaultReady(), false);
      assert.equal(await warmupVaultKey(), "unavailable");
    }
    assert.equal(accesses, initialAccesses);
    assert.equal(readFileSync(file, "utf8"), session);
    assert.equal(existsSync(path.join(directory, "vault-key-sm4")), false);
  });

  test(`${platform}：主动重试成功后恢复安全存储`, () => {
    _setVaultPlatformForTests(platform);
    available = false;
    checkSecureStorage();
    isVaultReady();
    available = true;
    assert.deepEqual(checkSecureStorage({ retry: true }), { state: "ready" });
    assert.equal(isVaultReady(), true);
    assert.match(readFileSync(path.join(directory, "vault-key-sm4"), "utf8"), /^mw1:/);
  });
}

test("加密可用但解密失败，仍视为预热失败；重试失败提供重启出口", () => {
  _setVaultPlatformForTests("win32");
  unwrap = () => null;
  assert.equal(checkSecureStorage().state, "unavailable");
  const retried = checkSecureStorage({ retry: true });
  assert.equal(retried.state, "unavailable");
  assert.equal(retried.recovery, "restart");
  assert.equal(existsSync(path.join(directory, "vault-key-sm4")), false);
});

test("Linux basic_text 不通过检查，不以明文密钥降级", () => {
  _setVaultPlatformForTests("linux");
  _setSafeStorageForTests({ isAvailable: () => true, selectedBackend: () => "basic_text" });
  assert.deepEqual(checkSecureStorage(), { state: "unavailable", reason: "no-keychain", recovery: "restart" });
  assert.equal(isVaultReady(), false);
  assert.equal(existsSync(path.join(directory, "vault-key-sm4")), false);
});

test("系统异常也能呈现不可用，不向渲染层暴露异常原文", () => {
  _setSafeStorageForTests({ isAvailable: () => { throw new Error("private native detail"); } });
  const status = checkSecureStorage();
  assert.equal(status.state, "unavailable");
  assert.doesNotMatch(JSON.stringify(status), /private native detail/);
});

test("旧密钥无法读取时保留原文件和会话，不能用新探针成功冒充恢复", async () => {
  _setUnwrapRetryDelaysForTests([]);
  const keyFile = path.join(directory, "vault-key-sm4");
  const sessionFile = path.join(directory, "session.json");
  writeFileSync(keyFile, "mw1:unreadable");
  const session = JSON.stringify({ account: { id: "existing" }, oidcEncrypted: "mw-sm4:existing" });
  writeFileSync(sessionFile, session);
  assert.deepEqual(checkSecureStorage(), { state: "ready" });
  assert.equal(checkSecureStorage({ retry: true }).state, "unavailable");
  assert.deepEqual(await currentSession(), { account: null });
  assert.equal(readFileSync(keyFile, "utf8"), "mw1:unreadable");
  assert.equal(readFileSync(sessionFile, "utf8"), session);
});

test("auth:current 透传启动失败；auth:storage:retry 真实重检且不下发密钥", async () => {
  const state = {};
  registerMobileWorkIpc({ handle(_channel, handler) { state.invoke = handler; } });
  if (typeof state.invoke !== "function") throw new Error("IPC 未注册");
  const invoke = state.invoke;
  available = false;
  checkSecureStorage();
  const current = await invoke(null, "auth:current");
  assert.equal(current.account, null);
  assert.equal(current.secureStorage.state, "unavailable");
  available = true;
  const retried = await invoke(null, "auth:storage:retry");
  assert.deepEqual(retried, { secureStorage: { state: "ready" } });
});

test("只有需要重启的失败状态才能通过 IPC 请求重启，状态查询不会自动重启", async () => {
  const state = {};
  let restarts = 0;
  registerMobileWorkIpc({ handle(_channel, handler) { state.invoke = handler; } }, {
    restartSecureStorage: () => { restarts += 1; },
  });
  if (typeof state.invoke !== "function") throw new Error("IPC 未注册");
  const invoke = state.invoke;
  checkSecureStorage();
  assert.equal((await invoke(null, "auth:storage:restart")).ok, false);
  assert.equal(restarts, 0);
  _setVaultPlatformForTests("win32");
  available = false;
  checkSecureStorage();
  assert.equal((await invoke(null, "auth:storage:restart")).ok, false);
  checkSecureStorage({ retry: true });
  await invoke(null, "auth:current");
  assert.equal(restarts, 0);
  assert.deepEqual(await invoke(null, "auth:storage:restart"), { ok: true });
  assert.equal(restarts, 1);
});
