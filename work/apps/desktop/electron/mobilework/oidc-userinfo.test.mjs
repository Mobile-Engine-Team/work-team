// Unit tests for fetchMwUserInfo + finalizeOidcLogin (merged userinfo flow).
// Mocks globalThis.fetch and a temp config dir.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";

import * as oidc from "./oidc.mjs";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

const TEST_CONFIG = {
  OIDC_BASE_URL: "http://test-idp.example.com/rbacmgr/api",
  OIDC_CLIENT_ID: "test-client-id",
  OIDC_REDIRECT_URI: "http://127.0.0.1:1456/callback",
  OIDC_SCOPE: "openid profile email",
};

const ENCRYPTED_USER = {
  id: 10086,
  realName: "张三",
  orgName: "广州分公司",
  digitalEmployeeDid: "did:example:123",
  phoneNumber: "13800000000",
  email: "zhangsan@example.com",
  roleNames: "mobilework管理员,普通用户",
  oaAccount: "zhangsan.oa",
  staffCode: "S10086",
};

// Simulate the server side of the encrypted user-info exchange: RSA-encrypt a
// fresh AES-256 key with the caller's public key (PKCS#1 v1.5), then AES-GCM
// encrypt the user JSON with a 12-byte IV + appended 16-byte tag.
function buildEncryptedUserPayload(publicKeyB64, user = ENCRYPTED_USER) {
  const aesKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(user), "utf8"), cipher.final()]);
  const data = Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);

  const publicKeyPem = createPublicKey({
    key: Buffer.from(publicKeyB64, "base64"),
    format: "der",
    type: "spki",
  }).export({ type: "spki", format: "pem" });
  const wrappedKey = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_PADDING },
    aesKey,
  );

  return {
    data: data.toString("base64"),
    key: wrappedKey.toString("base64"),
  };
}

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// OTel 激活时 injectTraceContext（traced-fetch.mjs）会把 headers 包成 Headers
// 实例，括号取键会拿到 undefined；断言统一经 Headers 规范化再读，兼容两种表示。
function headerValue(headers, name) {
  return new Headers(headers ?? {}).get(name);
}

let _tempDir = "";
let _savedEnv = {};
let _savedFetch = null;
let _fetchCalls = [];

beforeEach(async () => {
  _tempDir = await mkdtemp(path.join(os.tmpdir(), "mw-oidc-userinfo-test-"));
  store._setConfigDir(_tempDir);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });

  _savedEnv = {};
  for (const [k, v] of Object.entries(TEST_CONFIG)) {
    _savedEnv[k] = process.env[k];
    process.env[k] = v;
  }

  _savedFetch = globalThis.fetch;
  _fetchCalls = [];
});

afterEach(async () => {
  globalThis.fetch = _savedFetch;
  for (const [k, v] of Object.entries(_savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  store._resetConfigDir();
  _resetVaultKeyAdapter();
  if (_tempDir) await rm(_tempDir, { recursive: true, force: true });
});

function mockFetch(handler) {
  globalThis.fetch = async (url, init) => {
    _fetchCalls.push({ url: String(url), init });
    return handler(url, init);
  };
}

// ---------------------------------------------------------------------------
// fetchMwUserInfo — merged OIDC userinfo + CMCC reportIdentity
// ---------------------------------------------------------------------------

describe("fetchMwUserInfo", () => {
  it("extracts userinfo + reportIdentity when code === 200", async () => {
    mockFetch(() =>
      makeJsonResponse({
        code: 200,
        message: "操作成功",
        data: {
          id: 10086,
          realName: "张三",
          phoneNumber: "13800001234",
          orgName: "广州分公司",
          digitalEmployeeDid: "did:example:123",
        },
      }),
    );

    const result = await oidc.fetchMwUserInfo("at-123");
    // assert 不会收窄联合类型，先显式守一次，顺带给失败加可读原因。
    if (!result.ok) throw new Error(`fetchMwUserInfo 失败：${result.error ?? "<no error>"}`);

    assert.deepEqual(result.reportIdentity, {
      userId: "10086",
      username: "张三",
      phone: "13800001234",
    });
    assert.equal(result.userinfo.id, 10086);
    assert.equal(result.userinfo.realName, "张三");
    assert.equal(_fetchCalls.length, 1);
    assert.match(_fetchCalls[0].url, /\/gm\/user\/mw\/info$/);
    assert.equal(headerValue(_fetchCalls[0].init.headers, "Authorization"), "Bearer at-123");
  });

  it("phoneNumber 缺失时 reportIdentity.phone 为空串（接口侧非必填）", async () => {
    mockFetch(() =>
      makeJsonResponse({
        code: 200,
        message: "操作成功",
        data: { id: 10086, realName: "张三" },
      }),
    );

    const result = await oidc.fetchMwUserInfo("at-123");
    // assert 不会收窄联合类型，先显式守一次，顺带给失败加可读原因。
    if (!result.ok) throw new Error(`fetchMwUserInfo 失败：${result.error ?? "<no error>"}`);

    assert.deepEqual(result.reportIdentity, { userId: "10086", username: "张三", phone: "" });
  });

  it("业务失败（code !== 200）透传服务端 message 原文", async () => {
    mockFetch(() => makeJsonResponse({ code: 401, message: "  暂未登录或token已经过期  ", data: null }));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, "暂未登录或token已经过期");
  });

  it("code 200 但缺 data 不透传 message（契约异常不回显「处理成功」）", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, message: "处理成功" }));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, undefined);
  });

  it("returns failure without error when data.id is missing", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, data: { realName: "张三" } }));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, undefined);
  });

  it("HTTP 非 2xx 透传服务端 message 原文", async () => {
    mockFetch(() => makeJsonResponse({ code: 503, message: "VIP 查询服务不可用" }, 503));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, "VIP 查询服务不可用");
  });

  it("HTTP 非 2xx 且无 message 时不带 error", async () => {
    mockFetch(() => makeJsonResponse({ error: "unauthorized" }, 401));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, undefined);
  });

  it("returns failure without error on network error", async () => {
    mockFetch(() => Promise.reject(new Error("ETIMEDOUT")));
    const result = await oidc.fetchMwUserInfo("at-123");
    assert.equal(result.ok, false);
    assert.equal(result.error, undefined);
  });
});

// ---------------------------------------------------------------------------
// finalizeOidcLogin — merged token exchange + userinfo flow
// ---------------------------------------------------------------------------

describe("finalizeOidcLogin", () => {
  // 本组测试只关心 userinfo 与会话装配；安装包校验的 fail-closed 结论矩阵见
  // package-legitimacy.test.mjs。校验开关已改为模块内常量（不可运行时关闭），
  // 因此夹具按内测用户（beta=true）构造，按 oidc.mjs 的既有规则跳过该校验。

  function stubAll({ tokenOk = true, mwUserInfoOk = true, encryptedUserInfoOk = true } = {}) {
    mockFetch((url, init) => {
      const u = String(url);
      const method = String(init?.method || "GET").toUpperCase();
      if (u.endsWith("/mw/auth/oauth2/token")) {
        return tokenOk
          ? makeJsonResponse({
              code: 200,
              message: "操作成功",
              data: { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, token_type: "Bearer" },
            })
          : makeJsonResponse({ code: 400, message: "invalid_grant" }, 400);
      }
      if (u.endsWith("/gm/user/mw/info")) {
        if (method === "POST") {
          if (!encryptedUserInfoOk) {
            return makeJsonResponse({ code: 500, message: "加密用户信息失败", data: null }, 500);
          }
          const body = JSON.parse(String(init.body || "{}"));
          const payload = buildEncryptedUserPayload(body.publicKey);
          return makeJsonResponse({
            code: 200,
            message: "处理成功",
            data: payload,
          });
        }
        return mwUserInfoOk
          ? makeJsonResponse({
              code: 200,
              message: "操作成功",
              data: { id: 10086, realName: "张三", orgName: "广州分公司", beta: true },
            })
          : makeJsonResponse({ code: 401, message: "token expired", data: null });
      }
      return makeJsonResponse({}, 404);
    });
  }

  it("attaches reportIdentity to the session on full success", async () => {
    stubAll({});

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(result.session.reportIdentity.userId, "10086");
    assert.equal(result.session.reportIdentity.username, "张三");
    assert.equal(result.session.accessToken, "at-1");
    assert.equal(result.session.claims.sub, "10086");
    assert.equal(result.session.claims.username, "张三");
    assert.equal(result.session.claims.displayName, "张三");
  });

  it("blocks login when /gm/user/mw/info fails (code !== 200) and surfaces the server message", async () => {
    stubAll({ mwUserInfoOk: false });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.session, undefined);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.userInfo);
    assert.equal(result.error, "token expired");
  });

  it("falls back to the generic message when code 200 response lacks data", async () => {
    mockFetch((url, init) => {
      const u = String(url);
      const method = String(init?.method || "GET").toUpperCase();
      if (u.endsWith("/mw/auth/oauth2/token")) {
        return makeJsonResponse({
          code: 200,
          message: "操作成功",
          data: { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, token_type: "Bearer" },
        });
      }
      if (u.endsWith("/gm/user/mw/info")) {
        if (method === "POST") {
          const body = JSON.parse(String(init.body || "{}"));
          return makeJsonResponse({ code: 200, message: "处理成功", data: buildEncryptedUserPayload(body.publicKey) });
        }
        return makeJsonResponse({ code: 200, message: "处理成功" });
      }
      return makeJsonResponse({}, 404);
    });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.userInfo);
    assert.match(result.error, /获取用户信息失败/);
  });

  it("blocks login when /gm/user/mw/info fetch throws (network error)", async () => {
    mockFetch((url) => {
      const u = String(url);
      if (u.endsWith("/mw/auth/oauth2/token")) {
        return makeJsonResponse({
          code: 200,
          message: "操作成功",
          data: { access_token: "at-1", expires_in: 3600 },
        });
      }
      return Promise.reject(new Error("ETIMEDOUT"));
    });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.userInfo);
    assert.match(result.error, /获取用户信息失败/);
  });

  it("blocks login when token exchange fails (before userInfo is reached)", async () => {
    stubAll({ tokenOk: false });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.tokenExchange);
    assert.equal(_fetchCalls.length, 1);
  });

  it("handles token response with missing data field", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, message: "ok" }));
    // missing `.data` → no access_token

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorId, oidc.OIDC_ERROR_ID.accessTokenMissing);
  });

  it("decrypts the encrypted user info and attaches it to the session", async () => {
    stubAll({});

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.session.userInfo, ENCRYPTED_USER);

    const postCall = _fetchCalls.find(
      (call) => String(call.url).endsWith("/gm/user/mw/info") && (call.init?.method || "GET").toUpperCase() === "POST",
    );
    assert.ok(postCall, "expected a POST to the encrypted user-info endpoint");
    assert.equal(headerValue(postCall.init.headers, "Authorization"), "Bearer at-1");
    assert.match(headerValue(postCall.init.headers, "Content-Type"), /application\/json/);
    const body = JSON.parse(postCall.init.body);
    assert.equal(body.algorithm, "EC");
    assert.match(body.publicKey, /^[A-Za-z0-9+/=]+$/);
  });

  it("does NOT block login when the encrypted user-info call fails (fail-open)", async () => {
    stubAll({ encryptedUserInfoOk: false });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(result.session.userInfo, undefined);
    assert.equal(result.session.accessToken, "at-1");
  });

  it("does NOT block login when the encrypted user-info call throws (network error)", async () => {
    mockFetch((url, init) => {
      const u = String(url);
      if (u.endsWith("/mw/auth/oauth2/token")) {
        return makeJsonResponse({
          code: 200,
          message: "操作成功",
          data: { access_token: "at-1", expires_in: 3600 },
        });
      }
      if (u.endsWith("/gm/user/mw/info") && String(init?.method || "GET").toUpperCase() === "POST") {
        return Promise.reject(new Error("ETIMEDOUT"));
      }
      return makeJsonResponse({
        code: 200,
        message: "操作成功",
        data: { id: 10086, realName: "张三", orgName: "广州分公司", beta: true },
      });
    });

    const result = await oidc.finalizeOidcLogin({
      code: "auth-code",
      codeVerifier: "verifier-xyz",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    assert.equal(result.session.userInfo, undefined);
  });
});
