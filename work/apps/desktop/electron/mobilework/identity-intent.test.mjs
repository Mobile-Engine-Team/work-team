import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

const account = name => ({ id: store.accountId(name), username: name, authType: "oidc" });
const session = name => ({ accessToken: `token-${name}`, accessTokenExpiresAt: Date.now() + 60_000,
  claims: { sub: name }, reportIdentity: { userId: name } });
let root;
beforeEach(async () => {
  const outputs = path.resolve("outputs");
  await mkdir(outputs, { recursive: true });
  root = await mkdtemp(path.join(outputs, "identity-intent-r2-"));
  store.configureMobileworkStore(root);
  setVaultKeyAdapter({ getDek: () => Buffer.from("0123456789abcdef0123456789abcdef", "hex") });
});
afterEach(async () => {
  store.setBeforeIdentityChange(null);
  store._resetConfigDir();
  _resetVaultKeyAdapter();
  await rm(root, { recursive: true, force: true });
});

test("旧账号自动失效不能淘汰已经开始准备的新登录", async () => {
  await store.saveOidcSession(account("a"), session("a"));
  const oldGeneration = store.currentIdentityGeneration();
  const login = store.saveOidcSession(account("b"), session("b"));
  const autoLogout = store.logoutIfIdentityGeneration(oldGeneration);
  const [loginResult, logoutResult] = await Promise.allSettled([login, autoLogout]);
  assert.equal(logoutResult.status, "fulfilled");
  assert.equal(logoutResult.value, false, "旧自动失效应被新登录意图拦截");
  assert.equal(loginResult.status, "fulfilled");
  assert.equal(store.captureExecutionIdentity().accountId, account("b").id);
});

test("并发不同 OIDC 准备以后发的登录意图为准", async () => {
  await store.saveOidcSession(account("a"), session("a"));
  const earlier = store.saveOidcSession(account("b"), session("b"));
  const later = store.saveOidcSession(account("c"), session("c"));
  const [earlierResult, laterResult] = await Promise.allSettled([earlier, later]);
  assert.equal(earlierResult.status, "rejected");
  assert.equal(laterResult.status, "fulfilled");
  assert.equal(store.captureExecutionIdentity().accountId, account("c").id);
});

test("准备阶段失败保持现身份且不阻止后续合法自动失效", async () => {
  await store.saveOidcSession(account("a"), session("a"));
  const current = store.captureExecutionIdentity();
  await assert.rejects(store.saveOidcSession(account("b"), { ...session("b"), accessTokenExpiresAt: 0 }));
  assert.deepEqual(store.captureExecutionIdentity(), current);
  assert.equal(await store.logoutIfIdentityGeneration(current.identityGeneration), true);
  assert.equal(store.identitySnapshot().identity, null);
});
