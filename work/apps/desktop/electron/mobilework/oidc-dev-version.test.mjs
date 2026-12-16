// Unit tests for oidcClientVersion — OIDC 请求携带的客户端版本号。
//
// buildAuthorizeUrl（authorize 的 version 参数）与 exchangeCodeForToken
// （X-MW-Version 头）都必须经这一个函数取值。重点验证 dev-only 门禁：
// MOBILEWORK_DEV_OIDC_VERSION 只在 MOBILEWORK_DEV_MODE=1 时生效，打包态
// （不设 MOBILEWORK_DEV_MODE）即使被注入也一律忽略。

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import * as oidc from "./oidc.mjs";

const OVERRIDDEN_VERSION = "MW-V99.99.99";
const REAL_VERSION = "MW-V1.0.6";

function fakeEnv(overrides = {}) {
  return {
    MOBILEWORK_DEV_MODE: undefined,
    MOBILEWORK_DEV_OIDC_VERSION: undefined,
    MOBILEWORK_PRODUCT_VERSION: REAL_VERSION,
    ...overrides,
  };
}

describe("oidcClientVersion", () => {
  it("returns the real product version outside dev mode", () => {
    assert.equal(oidc.oidcClientVersion(fakeEnv()), REAL_VERSION);
  });

  it("ignores the dev override env outside dev mode (packaged builds unaffected)", () => {
    const env = fakeEnv({ MOBILEWORK_DEV_OIDC_VERSION: OVERRIDDEN_VERSION });
    assert.equal(oidc.oidcClientVersion(env), REAL_VERSION);
  });

  it("ignores MOBILEWORK_DEV_MODE values other than exactly \"1\"", () => {
    const env = fakeEnv({
      MOBILEWORK_DEV_MODE: "true",
      MOBILEWORK_DEV_OIDC_VERSION: OVERRIDDEN_VERSION,
    });
    assert.equal(oidc.oidcClientVersion(env), REAL_VERSION);
  });

  it("honors the dev override in dev mode", () => {
    const env = fakeEnv({
      MOBILEWORK_DEV_MODE: "1",
      MOBILEWORK_DEV_OIDC_VERSION: OVERRIDDEN_VERSION,
    });
    assert.equal(oidc.oidcClientVersion(env), OVERRIDDEN_VERSION);
  });

  it("keeps the real product version in dev mode without an override", () => {
    const env = fakeEnv({ MOBILEWORK_DEV_MODE: "1" });
    assert.equal(oidc.oidcClientVersion(env), REAL_VERSION);
  });

  it("treats an injected \"off\" in dev mode as disabled, not as a version", () => {
    const env = fakeEnv({ MOBILEWORK_DEV_MODE: "1", MOBILEWORK_DEV_OIDC_VERSION: "off" });
    assert.equal(oidc.oidcClientVersion(env), REAL_VERSION);
  });

  it("treats an injected \"OFF\" in dev mode as disabled (case-insensitive)", () => {
    const env = fakeEnv({ MOBILEWORK_DEV_MODE: "1", MOBILEWORK_DEV_OIDC_VERSION: "OFF" });
    assert.equal(oidc.oidcClientVersion(env), REAL_VERSION);
  });

  it("trims the injected override value", () => {
    const env = fakeEnv({
      MOBILEWORK_DEV_MODE: "1",
      MOBILEWORK_DEV_OIDC_VERSION: "  MW-V9.99.99  ",
    });
    assert.equal(oidc.oidcClientVersion(env), "MW-V9.99.99");
  });

  it("falls back to \"unknown\" when nothing is set (plain node tests)", () => {
    assert.equal(oidc.oidcClientVersion({}), "unknown");
  });
});

// ---------------------------------------------------------------------------
// Wire check: the override must reach the token exchange (X-MW-Version header),
// proving exchangeCodeForToken and buildAuthorizeUrl stay on one source.
// ---------------------------------------------------------------------------

// OTel 激活时 injectTraceContext（traced-fetch.mjs）会把 headers 包成 Headers
// 实例，可选链 + 括号取键会拿到 undefined；统一经 Headers 规范化再读。
function headerValue(headers, name) {
  return new Headers(headers ?? {}).get(name);
}

describe("exchangeCodeForToken version header", () => {
  const TEST_CONFIG = {
    OIDC_BASE_URL: "http://test-idp.example.com/rbacmgr/api",
    OIDC_CLIENT_ID: "test-client-id",
  };

  let _savedEnv = {};
  let _savedFetch = null;
  let _fetchCalls = [];

  beforeEach(() => {
    _savedEnv = {};
    for (const [k, v] of Object.entries(TEST_CONFIG)) {
      _savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    for (const k of ["MOBILEWORK_DEV_MODE", "MOBILEWORK_DEV_OIDC_VERSION", "MOBILEWORK_PRODUCT_VERSION"]) {
      _savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    _savedFetch = globalThis.fetch;
    _fetchCalls = [];
  });

  afterEach(() => {
    globalThis.fetch = _savedFetch;
    for (const [k, v] of Object.entries(_savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function mockFetch(handler) {
    globalThis.fetch = async (url, init) => {
      _fetchCalls.push({ url: String(url), init });
      return handler(url, init);
    };
  }

  it("sends the dev override as X-MW-Version in dev mode", async () => {
    process.env.MOBILEWORK_DEV_MODE = "1";
    process.env.MOBILEWORK_DEV_OIDC_VERSION = OVERRIDDEN_VERSION;
    mockFetch(
      () =>
        new Response(JSON.stringify({ code: 200, data: { access_token: "at" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const result = await oidc.exchangeCodeForToken({
      code: "auth-code",
      codeVerifier: "verifier",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    assert.equal(result.ok, true);
    const header = headerValue(_fetchCalls[0]?.init?.headers, "X-MW-Version");
    assert.equal(header, OVERRIDDEN_VERSION);
  });

  it("sends the real product version when the override is injected outside dev mode", async () => {
    process.env.MOBILEWORK_PRODUCT_VERSION = REAL_VERSION;
    process.env.MOBILEWORK_DEV_OIDC_VERSION = OVERRIDDEN_VERSION;
    mockFetch(
      () =>
        new Response(JSON.stringify({ code: 200, data: { access_token: "at" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    await oidc.exchangeCodeForToken({
      code: "auth-code",
      codeVerifier: "verifier",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    const header = headerValue(_fetchCalls[0]?.init?.headers, "X-MW-Version");
    assert.equal(header, REAL_VERSION, "packaged/dev-off runs must keep the real version");
  });

  it("never sends the literal \"off\" as X-MW-Version (shell passthrough regression)", async () => {
    process.env.MOBILEWORK_PRODUCT_VERSION = REAL_VERSION;
    process.env.MOBILEWORK_DEV_OIDC_VERSION = "off";
    mockFetch(
      () =>
        new Response(JSON.stringify({ code: 200, data: { access_token: "at" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    await oidc.exchangeCodeForToken({
      code: "auth-code",
      codeVerifier: "verifier",
      redirectUri: "http://127.0.0.1:1456/callback",
    });

    const header = headerValue(_fetchCalls[0]?.init?.headers, "X-MW-Version");
    assert.equal(header, REAL_VERSION, "off must disable the override, never reach the wire");
  });
});
