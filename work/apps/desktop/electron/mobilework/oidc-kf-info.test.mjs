// Unit tests for fetchKfInfoToken (`GET /gm/user/kf/info`).
// Mocks globalThis.fetch; OIDC_BASE_URL is pinned so we never hit a real env file.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import * as oidc from "./oidc.mjs";

const TEST_CONFIG = {
  OIDC_BASE_URL: "http://test-idp.example.com/rbacmgr/api",
  OIDC_CLIENT_ID: "test-client-id",
};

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

let savedEnv = {};
let savedFetch = null;
let fetchCalls = [];

beforeEach(() => {
  savedEnv = {};
  for (const [key, value] of Object.entries(TEST_CONFIG)) {
    savedEnv[key] = process.env[key];
    process.env[key] = value;
  }
  savedFetch = globalThis.fetch;
  fetchCalls = [];
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function mockFetch(handler) {
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return handler(url, init);
  };
}

describe("fetchKfInfoToken", () => {
  it("returns the encrypted data token when code === 200", async () => {
    mockFetch(() =>
      makeJsonResponse({
        code: 200,
        message: "操作成功",
        data: "kf-encrypted-token",
      }),
    );

    const result = await oidc.fetchKfInfoToken("at-123");

    assert.equal(result, "kf-encrypted-token");
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /\/gm\/user\/kf\/info$/);
    assert.equal(headerValue(fetchCalls[0].init.headers, "Authorization"), "Bearer at-123");
  });

  it("accepts numeric-looking string code 200", async () => {
    mockFetch(() => makeJsonResponse({ code: "200", message: "操作成功", data: "kf-string-code" }));
    assert.equal(await oidc.fetchKfInfoToken("at-123"), "kf-string-code");
  });

  it("returns null when code !== 200", async () => {
    mockFetch(() => makeJsonResponse({ code: 401, message: "token expired", data: null }));
    assert.equal(await oidc.fetchKfInfoToken("at-123"), null);
  });

  it("returns null when data is not a non-empty string", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, data: { token: "nope" } }));
    assert.equal(await oidc.fetchKfInfoToken("at-123"), null);
  });

  it("returns null on HTTP non-2xx", async () => {
    mockFetch(() => makeJsonResponse({ error: "unauthorized" }, 401));
    assert.equal(await oidc.fetchKfInfoToken("at-123"), null);
  });

  it("returns null on network error", async () => {
    mockFetch(() => Promise.reject(new Error("ETIMEDOUT")));
    assert.equal(await oidc.fetchKfInfoToken("at-123"), null);
  });

  it("returns null when the access token is empty", async () => {
    mockFetch(() => makeJsonResponse({ code: 200, data: "should-not-fetch" }));
    assert.equal(await oidc.fetchKfInfoToken(""), null);
    assert.equal(fetchCalls.length, 0);
  });
});
