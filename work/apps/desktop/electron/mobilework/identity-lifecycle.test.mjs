import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

function gate() {
  /** @type {((value?: unknown) => void) | undefined} */
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return {
    promise,
    /** 释放闸门（Promise 构造器里赋值，调用方一定在 then 之后才用）。 */
    release: () => { if (release) release(); },
  };
}
const account = (name) => ({ id: store.accountId(name), username: name, authType: "oidc" });
const session = (name) => ({ accessToken: `token-${name}`, accessTokenExpiresAt: Date.now() + 60_000,
  claims: { sub: name }, reportIdentity: { userId: name } });
let root;
beforeEach(async () => {
  const outputs = path.resolve("outputs");
  await mkdir(outputs, { recursive: true });
  root = await mkdtemp(path.join(outputs, "identity-lifecycle-"));
  store.configureMobileworkStore(root);
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
});
afterEach(async () => {
  store.setBeforeIdentityChange(null);
  store._resetConfigDir();
  _resetVaultKeyAdapter();
  await rm(root, { recursive: true, force: true });
});

describe("本版本身份提交与撤销", () => {
  it("登录准备未完成时后发登出胜出，旧登录不得重新提交", async () => {
    await store.saveOidcSession(account("a"), session("a"));
    const login = store.saveOidcSession(account("b"), session("b"));
    const logout = store.logout();
    const [loginResult, logoutResult] = await Promise.allSettled([login, logout]);
    assert.equal(logoutResult.status, "fulfilled", "后发登出必须完成");
    assert.equal(loginResult.status, "rejected", "准备中的旧登录必须被后发登出作废");
    assert.equal(store.identitySnapshot().identity, null);
    assert.equal((await store.currentSession()).account, null);
  });

  it("文件组结束后的脱离回调不能继续借用旧账号写入资格", async () => {
    await store.saveOidcSession(account("a"), session("a"));
    const old = store.captureExecutionIdentity();
    const delayed = gate();
    let detached;
    await store.withIdentityFileGroup(old, async () => {
      detached = delayed.promise.then(() => store.writeJson(path.join(root, "late.json"), { owner: old.accountId }));
    });
    await store.saveOidcSession(account("b"), session("b"));
    const rejected = assert.rejects(detached, /登录状态已变化/);
    delayed.release();
    await rejected;
    await assert.rejects(readFile(path.join(root, "late.json")), { code: "ENOENT" });
    assert.equal(store.captureExecutionIdentity().accountId, account("b").id);
  });

  it("关闭先失败也等待旧文件组，重试不恢复旧身份", async () => {
    await store.saveOidcSession(account("a"), session("a"));
    const old = store.captureExecutionIdentity();
    const writing = gate();
    const file = path.join(root, "old-account-file.json");
    const oldWrite = store.withIdentityFileGroup(old, async () => {
      await writing.promise;
      await store.writeJson(file, { owner: old.accountId });
    });
    let closeAttempts = 0;
    store.setBeforeIdentityChange(() => {
      if (++closeAttempts === 1) throw new Error("关闭失败");
    });
    let settled = false;
    const login = store.saveSession({ id: "b", username: "b" }, true);
    const failed = assert.rejects(login, /关闭失败/).then(() => { settled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(store.identitySnapshot().phase, "cleaning");
    assert.equal(store.identitySnapshot().identity, null);
    assert.throws(() => store.withIdentityFileGroup(old, async () => {}), /登录状态已变化/);
    writing.release();
    await Promise.all([oldWrite, failed]);
    assert.equal(store.identitySnapshot().phase, "failed");
    const operationId = store.identitySnapshot().operationId;
    await Promise.all([store.retryIdentityChange(operationId), store.retryIdentityChange(operationId)]);
    assert.equal(closeAttempts, 2);
    assert.equal(store.captureExecutionIdentity().accountId, "b");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { owner: old.accountId });
  });

  it("本版本 OIDC 完整写入后冷启动恢复同一登录会话", async () => {
    await store.saveOidcSession(account("a"), session("a"));
    const expected = store.captureExecutionIdentity();
    store.configureMobileworkStore(root);
    assert.equal((await store.currentSession()).account.id, expected.accountId);
    assert.deepEqual(store.captureExecutionIdentity(), expected);
  });

  for (const field of ["subject", "accessTokenExpiresAt", "authSessionId", "token"]) {
    it(`本版本报告文件的 ${field} 不一致时不恢复账号`, async () => {
      await store.saveOidcSession(account("a"), session("a"));
      const file = path.join(root, "report-token.json");
      const report = JSON.parse(await readFile(file, "utf8"));
      report[field] = field === "accessTokenExpiresAt" ? report[field] + 1 : "damaged";
      await writeFile(file, JSON.stringify(report));
      store.configureMobileworkStore(root);
      assert.equal((await store.currentSession()).account, null);
      assert.equal(store.identitySnapshot().identity, null);
      assert.deepEqual(JSON.parse(await readFile(path.join(root, "current-account.json"), "utf8")), {});
    });
  }

  it("本版本记住密码登录恢复完整执行身份", async () => {
    const value = { id: "local-user", username: "local-user" };
    await store.saveSession(value, true);
    const expected = store.captureExecutionIdentity();
    store.configureMobileworkStore(root);
    assert.deepEqual((await store.currentSession()).account, value);
    assert.deepEqual(store.captureExecutionIdentity(), expected);
  });

  it("新账号部分写入失败后清空已写元数据，并可继续同操作", async () => {
    await store.saveOidcSession(account("a"), session("a"));
    const reportFile = path.join(root, "report-token.json.tmp");
    // 清理后再注入报告落盘故障，前两个身份文件已允许提交。
    store.setBeforeIdentityChange(async () => {
      await rm(reportFile, { force: true });
      await mkdir(reportFile);
    });
    await assert.rejects(store.saveOidcSession(account("b"), session("b")));
    assert.equal(store.identitySnapshot().phase, "failed");
    assert.equal(store.identitySnapshot().identity, null);
    assert.deepEqual(JSON.parse(await readFile(path.join(root, "session.json"), "utf8")), {});
    assert.deepEqual(JSON.parse(await readFile(path.join(root, "current-account.json"), "utf8")), {});
    await rm(reportFile, { recursive: true, force: true });
    store.setBeforeIdentityChange(null);
    await store.retryIdentityChange(store.identitySnapshot().operationId);
    assert.equal(store.captureExecutionIdentity().accountId, account("b").id);
  });
});
