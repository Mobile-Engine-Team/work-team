import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { _clearAssetResponseMemoryCache, proxyAssetsFetch } from "./assets-proxy.mjs";
import * as store from "./store.mjs";
import * as oidc from "./oidc.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

async function mockAssetsFetch(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-assets-fetch-test-"));
  const previousFetch = globalThis.fetch;
  const previousToken = process.env.MOBILEWORK_ASSETS_API_TOKEN;
  process.env.MOBILEWORK_ASSETS_API_TOKEN = "test-token";
  store._setConfigDir(path.join(root, "store"));
  t.after(async () => {
    globalThis.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.MOBILEWORK_ASSETS_API_TOKEN;
    else process.env.MOBILEWORK_ASSETS_API_TOKEN = previousToken;
    store._resetConfigDir();
    _clearAssetResponseMemoryCache();
    await rm(root, { recursive: true, force: true });
  });
}

test("assets fetch cache serves repeat install-package downloads from memory and disk", async (t) => {
  await mockAssetsFetch(t);
  const zip = Buffer.from("PK\x03\x04install-package-fixture");
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(zip, { status: 200, headers: { "content-type": "application/zip" } });
  };
  const payload = {
    path: "/assets/skill-demo/install-package?version=1.0.0",
    cache: { scope: "install-packages", key: "skill-demo", version: "1.0.0" },
  };

  const first = await proxyAssetsFetch(payload);
  assert.equal(first.status, 200);
  assert.equal(fetchCount, 1);

  // 第二次下载：内存缓存命中，不再请求网络。
  const second = await proxyAssetsFetch(payload);
  assert.equal(fetchCount, 1);
  assert.deepEqual(Buffer.from(second.bodyBase64, "base64"), zip);

  // 清空内存缓存（模拟重启）：磁盘缓存命中，仍不下载。
  _clearAssetResponseMemoryCache();
  const third = await proxyAssetsFetch(payload);
  assert.equal(fetchCount, 1);
  assert.deepEqual(Buffer.from(third.bodyBase64, "base64"), zip);

  // 版本变化：缓存失效，重新下载。
  _clearAssetResponseMemoryCache();
  await proxyAssetsFetch({ ...payload, cache: { ...payload.cache, version: "1.0.1" } });
  assert.equal(fetchCount, 2);

  // 无 cache hint：不缓存，每次直连网络。
  await proxyAssetsFetch({ path: payload.path });
  await proxyAssetsFetch({ path: payload.path });
  assert.equal(fetchCount, 4);
});

test("asset image responses (icons/covers) are cached versionless in memory and disk", async (t) => {
  await mockAssetsFetch(t);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
  };
  const payload = {
    path: "/assets/skill-demo/icon",
    cache: { scope: "asset-images", key: "/assets/skill-demo/icon" },
  };

  const first = await proxyAssetsFetch(payload);
  assert.equal(first.status, 200);
  assert.equal(fetchCount, 1);

  // 第二次加载：内存缓存命中，不再回源。
  const second = await proxyAssetsFetch(payload);
  assert.equal(fetchCount, 1);
  assert.deepEqual(Buffer.from(second.bodyBase64, "base64"), png);

  // 清空内存缓存（模拟重启）：磁盘缓存命中（无版本号按默认 TTL 有效），仍不回源。
  _clearAssetResponseMemoryCache();
  const third = await proxyAssetsFetch(payload);
  assert.equal(fetchCount, 1);
  assert.deepEqual(Buffer.from(third.bodyBase64, "base64"), png);

  // 非 2xx 响应不缓存，下次仍回源。
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response("not found", { status: 404 });
  };
  const missing = {
    path: "/assets/missing/icon",
    cache: { scope: "asset-images", key: "/assets/missing/icon" },
  };
  await proxyAssetsFetch(missing);
  _clearAssetResponseMemoryCache();
  await proxyAssetsFetch(missing);
  assert.equal(fetchCount, 3);
});

test("assets fetch cache skips JSON by default and honors versionless TTL", async (t) => {
  await mockAssetsFetch(t);
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ code: 0, data: { fetchCount } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const readBody = (result) => JSON.parse(Buffer.from(result.bodyBase64, "base64").toString("utf8"));

  // 默认不缓存 JSON（避免把业务错误体当 zip 缓存），即使清内存也重新下载。
  const zipStyle = {
    path: "/assets/x/install-package",
    cache: { scope: "install-packages", key: "x", version: "1" },
  };
  await proxyAssetsFetch(zipStyle);
  _clearAssetResponseMemoryCache();
  await proxyAssetsFetch(zipStyle);
  assert.equal(fetchCount, 2);

  // json: true 的详情请求正常走内存/磁盘缓存。
  const detail = {
    path: "/platform/assets/x/detail",
    cache: { scope: "asset-details", key: "x", version: "1", json: true },
  };
  const first = await proxyAssetsFetch(detail);
  _clearAssetResponseMemoryCache();
  const second = await proxyAssetsFetch(detail);
  assert.equal(fetchCount, 3);
  assert.deepEqual(readBody(second), readBody(first));

  // 无版本号：按 ttlMs 过期后重新下载。
  const shortTtl = {
    path: "/platform/assets/x-ttl/detail",
    cache: { scope: "asset-details", key: "x-ttl", json: true, ttlMs: 30 },
  };
  await proxyAssetsFetch(shortTtl);
  assert.equal(fetchCount, 4);
  _clearAssetResponseMemoryCache();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await proxyAssetsFetch(shortTtl);
  assert.equal(fetchCount, 5);
});

// ---------------------------------------------------------------------------
// Code 2 (token expired) handling: force logout + prompt, no refresh/retry
// ---------------------------------------------------------------------------

const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
const MOCK_ACCOUNT = {
  id: "473f1f63aba3",
  username: "testuser",
  displayName: "Test User",
  role: "user",
  authType: "oidc",
};
const OIDC_TEST_ENV = {
  OIDC_BASE_URL: "http://test-idp.example.com",
  OIDC_CLIENT_ID: "test-client-id",
  CMCC_BASE: "http://test-gateway.example.com",
};

async function setupOidcSession(t, sessionOverrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mobilework-code2-test-"));
  const savedEnv = {};
  const savedFetch = globalThis.fetch;
  store._setConfigDir(path.join(root, "store"));
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
  for (const [k, v] of Object.entries(OIDC_TEST_ENV)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  await store.saveOidcSession(MOCK_ACCOUNT, {
    type: "oidc",
    accessToken: "old-at",
    refreshToken: "old-rt",
    idToken: "old-id",
    accessTokenExpiresAt: Date.now() + 3_600_000,
    claims: { sub: "sub-1", username: "testuser", displayName: "Test User" },
    updatedAt: Date.now(),
    ...sessionOverrides,
  });
  t.after(async () => {
    globalThis.fetch = savedFetch;
    oidc.stopTokenValidationTimer();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    _resetVaultKeyAdapter();
    store._resetConfigDir();
    _clearAssetResponseMemoryCache();
    await rm(root, { recursive: true, force: true });
  });
}

function makeTokenExpiredResponse(overrides = {}) {
  return new Response(
    JSON.stringify({
      code: overrides.code ?? 2,
      message: overrides.message ?? "未登录或token已过期",
      data: null,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 探活（/gm/client/ping）的明确 valid 结论：resolveAssetsAccessToken 先经此放行。 */
function makeJsonProbeResponse() {
  return new Response(JSON.stringify({ code: 200 }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const AUTO_LOGOUT_REASON = "登录凭证已过期，请重新登录";

/** 捕获 autoLogoutCallback 广播的结构化事件 {reason, errorId}（登录页据此展示提示）。 */
function captureAutoLogoutEvent() {
  let captured = null;
  oidc.setAutoLogoutCallback((event) => {
    captured = event;
  });
  return {
    get reason() { return captured?.reason ?? null; },
    get errorId() { return captured?.errorId ?? null; },
    reset() { captured = null; oidc.setAutoLogoutCallback(null); },
  };
}

test("proxyAssetsFetch: code 2 forces logout without refresh and rethrows the prompt", async (t) => {
  await setupOidcSession(t);
  const autoLogout = captureAutoLogoutEvent();
  let assetCallCount = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/api/v1/admin/")) {
      assetCallCount += 1;
      return makeTokenExpiredResponse();
    }
    if (s.endsWith("/mw/auth/oauth2/token")) {
      throw new Error(`token endpoint should not be called: ${s}`);
    }
    if (s.endsWith("/gm/client/ping")) {
      // 探活一律先行（不再有 unknown 放行）：先给出明确 valid 结论，
      // 让用例聚焦资产网关失效信封的强制登出路径。
      return makeJsonProbeResponse();
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  await assert.rejects(proxyAssetsFetch({ path: "/test" }), /登录凭证已过期，请重新登录/);
  assert.equal(assetCallCount, 1, "asset API must be called exactly once (no retry)");
  assert.equal(
    (await store.currentSession()).account,
    null,
    "session should be cleared after force logout",
  );
  assert.equal(autoLogout.reason, AUTO_LOGOUT_REASON, "autoLogoutCallback must carry the prompt");
  assert.equal(autoLogout.errorId, null, "expired envelope keeps the generic login-error fallback");
  oidc.setAutoLogoutCallback(null);
});

test("proxyAssetsFetch: cloud code 401 (云溪) forces logout without refresh", async (t) => {
  await setupOidcSession(t);
  const autoLogout = captureAutoLogoutEvent();
  let assetCallCount = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/api/v1/admin/")) {
      assetCallCount += 1;
      return makeTokenExpiredResponse({ code: 401, message: "暂未登录或token已经过期" });
    }
    if (s.endsWith("/mw/auth/oauth2/token")) {
      throw new Error(`token endpoint should not be called: ${s}`);
    }
    if (s.endsWith("/gm/client/ping")) {
      // 探活先行：给明确 valid 结论，聚焦云溪 code:401 信封路径。
      return makeJsonProbeResponse();
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  await assert.rejects(proxyAssetsFetch({ path: "/test" }), /登录凭证已过期，请重新登录/);
  assert.equal(assetCallCount, 1, "asset API must be called exactly once (no retry)");
  assert.equal(
    (await store.currentSession()).account,
    null,
    "session should be cleared after force logout",
  );
  assert.equal(autoLogout.reason, AUTO_LOGOUT_REASON, "autoLogoutCallback must carry the prompt");
  oidc.setAutoLogoutCallback(null);
});

test("proxyAssetsFetch tolerates a probe network failure without logging out", async (t) => {
  await setupOidcSession(t);
  const autoLogout = captureAutoLogoutEvent();
  let assetCallCount = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/api/v1/admin/")) {
      assetCallCount += 1;
      return new Response(JSON.stringify({ code: 200, data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (s.endsWith("/gm/client/ping")) throw new Error("ETIMEDOUT");
    if (s.endsWith("/mw/auth/oauth2/token")) {
      throw new Error(`token endpoint should not be called: ${s}`);
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  await proxyAssetsFetch({ path: "/test" });

  assert.equal(assetCallCount, 1, "asset request must proceed past the failed probe");
  assert.equal(
    (await store.currentSession()).account?.id,
    MOCK_ACCOUNT.id,
    "runtime network blip must not clear the session",
  );
  assert.equal(autoLogout.reason, null, "no auto-logout broadcast for runtime unknown");
});

test("proxyAssetsFetch: a stale-identity 401 landing after a new login neither logs out nor broadcasts", async (t) => {
  await setupOidcSession(t);
  const autoLogout = captureAutoLogoutEvent();
  let resolveEntered;
  /** @type {(value?: unknown) => void} */
  let releaseAssetFetch = () => {};
  const enteredAssetFetch = new Promise((resolve) => { resolveEntered = resolve; });
  const assetFetchGate = new Promise((resolve) => { releaseAssetFetch = resolve; });
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/api/v1/admin/")) {
      // 挂起：让世代与 token 完成捕获、请求在飞，期间落库一个新登录。
      resolveEntered();
      await assetFetchGate;
      return makeTokenExpiredResponse();
    }
    if (s.endsWith("/gm/client/ping")) return makeJsonProbeResponse();
    if (s.endsWith("/mw/auth/oauth2/token")) {
      throw new Error(`token endpoint should not be called: ${s}`);
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  const pending = proxyAssetsFetch({ path: "/test" });
  await enteredAssetFetch;
  // 新登录落库（世代前进）：旧 token 的 401 随后迟到。account id 必须与
  // claims.sub 派生一致（oidcReportTokenMetadata 校验），故沿用同账号换新 token。
  await store.saveOidcSession(
    { ...MOCK_ACCOUNT },
    {
      type: "oidc",
      accessToken: "fresh-at",
      refreshToken: "fresh-rt",
      idToken: "fresh-id",
      accessTokenExpiresAt: Date.now() + 3_600_000,
      claims: { sub: "sub-1", username: "testuser", displayName: "Test User" },
      updatedAt: Date.now(),
    },
  );
  releaseAssetFetch();

  await assert.rejects(pending, /登录凭证已过期，请重新登录/);
  const session = await store.currentSession();
  assert.equal(
    session.oidc?.accessToken,
    "fresh-at",
    "the 401 belongs to the stale identity: the fresh session must survive",
  );
  assert.equal(autoLogout.reason, null, "stale 401 must not broadcast auto-logout");
});

test("proxyAssetsFetch: 401 during an in-flight login clears the stale session without broadcasting", async (t) => {
  await setupOidcSession(t);
  const autoLogout = captureAutoLogoutEvent();
  let resolveEntered;
  /** @type {(value?: unknown) => void} */
  let releaseAssetFetch = () => {};
  const enteredAssetFetch = new Promise((resolve) => { resolveEntered = resolve; });
  const assetFetchGate = new Promise((resolve) => { releaseAssetFetch = resolve; });
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/api/v1/admin/")) {
      resolveEntered();
      await assetFetchGate;
      return makeTokenExpiredResponse();
    }
    if (s.endsWith("/gm/client/ping")) return makeJsonProbeResponse();
    throw new Error(`Unexpected fetch: ${s}`);
  };

  const pending = proxyAssetsFetch({ path: "/test" });
  await enteredAssetFetch;
  // 登录进行中（如网页 SSO ticket 兑换）：withLoginInProgress 同步置位。
  /** @type {(value?: unknown) => void} */
  let releaseLogin = () => {};
  const loginGate = new Promise((resolve) => { releaseLogin = resolve; });
  const loginSpan = oidc.withLoginInProgress(() => loginGate);
  releaseAssetFetch();

  await assert.rejects(pending, /登录凭证已过期，请重新登录/);
  // 旧会话被 CAS 清理，但登录进行中不广播——渲染层不被拽离登录流程。
  assert.equal((await store.currentSession()).account, null, "stale session is still cleared");
  assert.equal(autoLogout.reason, null, "no auto-logout broadcast while a login is in progress");
  releaseLogin();
  await loginSpan;
});

test("resolveRequestUrl normalizes the /mw2yunxi prefix exactly once per path shape", async (t) => {
  await setupOidcSession(t);
  const seen = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    // 只记录资产请求，忽略 ensureValidOidcSession 触发的 userinfo/token 探测。
    if (/\/mw2yunxi\/|\/asset\/|\/assets\//.test(s)) seen.push(s);
    return new Response(JSON.stringify({ code: 200, data: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  // 网关绝对路径 /asset/api/v1/... → 前缀补在 /asset 前。
  await proxyAssetsFetch({ path: "/asset/api/v1/platform/assets?pageNo=1" });
  // 已带前缀的云溪完整路径 → 不再重复加。
  await proxyAssetsFetch({ path: "/mw2yunxi/asset/api/v1/admin/assets/x/icon" });
  // admin 相对路径（带前导斜杠）→ 挂已含前缀的 adminBase。
  await proxyAssetsFetch({ path: "/assets/skill-x/icon" });
  // admin 相对路径（无前导斜杠）→ 同上。
  await proxyAssetsFetch({ path: "assets/install-x/install-package" });

  assert.equal(seen[0], "http://test-gateway.example.com/mw2yunxi/asset/api/v1/platform/assets?pageNo=1");
  assert.equal(seen[1], "http://test-gateway.example.com/mw2yunxi/asset/api/v1/admin/assets/x/icon");
  assert.equal(seen[2], "http://test-gateway.example.com/mw2yunxi/asset/api/v1/admin/assets/skill-x/icon");
  assert.equal(seen[3], "http://test-gateway.example.com/mw2yunxi/asset/api/v1/admin/assets/install-x/install-package");
});

test("resolveRequestUrl uses MW_GATEWAY_PATH_PREFIX for the PROD gateway", async (t) => {
  const previousPrefix = process.env.MW_GATEWAY_PATH_PREFIX;
  process.env.MW_GATEWAY_PATH_PREFIX = "/mw2yunxi/api";
  t.after(() => {
    if (previousPrefix === undefined) delete process.env.MW_GATEWAY_PATH_PREFIX;
    else process.env.MW_GATEWAY_PATH_PREFIX = previousPrefix;
  });
  await setupOidcSession(t);
  const seen = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("/asset/")) seen.push(s);
    return new Response(JSON.stringify({ code: 200, data: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  await proxyAssetsFetch({ path: "/mw2yunxi/asset/api/v1/admin/assets/x/icon" });
  await proxyAssetsFetch({ path: "/asset/api/v1/platform/assets?pageNo=1" });
  await proxyAssetsFetch({ path: "http://test-gateway.example.com/mw2yunxi/asset/api/v1/admin/assets/y/icon" });

  assert.equal(seen[0], "http://test-gateway.example.com/mw2yunxi/api/asset/api/v1/admin/assets/x/icon");
  assert.equal(seen[1], "http://test-gateway.example.com/mw2yunxi/api/asset/api/v1/platform/assets?pageNo=1");
  assert.equal(seen[2], "http://test-gateway.example.com/mw2yunxi/api/asset/api/v1/admin/assets/y/icon");
});
