import test from "node:test";
import assert from "node:assert/strict";
import { encrypted } from "./test-support/cloud-config-response.mjs";
import { SEARCH_API_KEY_ENV } from "@openwork/types/search-contract";
import { createSearchCredentials } from "./search-credentials.mjs";


function fixture(overrides = {}) {
  const env = { [SEARCH_API_KEY_ENV]: "old-static-secret" }, requests = [], warnings = [];
  let generation = 1;
  const manager = createSearchCredentials({
    env, getGeneration: () => generation, tokenResolver: async () => `token-${generation}`,
    resolveUrl: () => "https://gateway.test/resolve", warn: message => warnings.push(message),
    // 测试不等真实退避、不让墙钟耗尽重试预算。
    retryDelaysMs: [0, 0, 0, 0, 0], now: () => 0,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init.body));
      requests.push({ url, body, init });
      return Response.json({ code: 200, data: encrypted(body.token, body.requestId, { MOBILEWORK_SEARCH: `key-${body.token}` }) });
    },
    ...overrides,
  });
  return { manager, env, requests, warnings, changeIdentity() { generation++; manager.clear(); } };
}

test("login prefetch decrypts the requested key; tasks read current env without further cloud calls", async () => {
  const f = fixture();
  assert.equal(f.env[SEARCH_API_KEY_ENV], undefined);
  assert.deepEqual(await Promise.all([f.manager.prefetch(), f.manager.prefetch()]), [true, true]);
  const { body, init } = f.requests[0];
  assert.deepEqual(body, { token: "token-1", requestId: body.requestId, configType: "skill", moduleName: "mobile_search", configKey: ["MOBILEWORK_SEARCH"] });
  assert.match(body.requestId, /^[a-f0-9-]{36}$/);
  assert.equal(init.redirect, "error"); assert.equal(init.cache, "no-store");
  assert.equal(await f.manager.resolveApiKey(), "key-token-1");
  f.env[SEARCH_API_KEY_ENV] = "rotated-key";
  assert.equal(await f.manager.resolveApiKey(), "rotated-key");
  assert.equal(f.requests.length, 1);
  f.changeIdentity();
  assert.equal(f.env[SEARCH_API_KEY_ENV], undefined);
  assert.equal(await f.manager.resolveApiKey(), "key-token-2");
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.warnings, []);
});

test("retryable failure silently retries within the same pull and succeeds", async () => {
  let attempts = 0;
  const f = fixture({ fetchImpl: async (_url, init) => {
    if (++attempts === 1) throw new Error("transient");
    const { token, requestId } = JSON.parse(init.body);
    return Response.json({ code: 200, data: encrypted(token, requestId, { MOBILEWORK_SEARCH: "recovered-key" }) });
  } });
  assert.equal(await f.manager.prefetch(), true);
  assert.equal(attempts, 2);
  assert.equal(await f.manager.resolveApiKey(), "recovered-key");
  assert.equal(f.warnings.length, 0);
});

test("no login sends no request; first try + 5 retries all fail before giving up, a later search recovers", async () => {
  const anonymous = fixture({ tokenResolver: async () => "" });
  assert.equal(await anonymous.manager.resolveApiKey(), undefined);
  assert.equal(anonymous.requests.length, 0);
  let attempts = 0;
  const f = fixture({ fetchImpl: async (_url, init) => {
    if (++attempts <= 6) throw new Error("do-not-log-token-or-key");
    const { token, requestId } = JSON.parse(init.body);
    return Response.json({ code: 200, data: encrypted(token, requestId, { MOBILEWORK_SEARCH: "recovered-key" }) });
  } });
  assert.equal(await f.manager.prefetch(), false);
  assert.equal(f.env[SEARCH_API_KEY_ENV], undefined);
  assert.equal(attempts, 6);
  assert.equal(await f.manager.resolveApiKey(), "recovered-key");
  assert.equal(attempts, 7);
  assert.equal(f.warnings.length, 1);
  assert.doesNotMatch(f.warnings.join(), /do-not-log|recovered-key/);
});

test("retry budget exhausted stops scheduling new attempts (gateway blackhole)", async () => {
  let calls = 0;
  const f = fixture({ retryBudgetMs: 0, fetchImpl: async () => { calls++; throw new Error("hang"); } });
  assert.equal(await f.manager.prefetch(), false);
  assert.equal(calls, 1);
});

test("logout cancels old fetching; late old-account response cannot overwrite the new key", async () => {
  /** @type {() => void} */
  let finishOld = () => { throw new Error("old request not started"); };
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  /** @type {{ signal?: AbortSignal }} */
  const oldRequest = {};
  const f = fixture({ fetchImpl: async (_url, init) => {
    const { token, requestId } = JSON.parse(init.body);
    if (token === "token-1") {
      oldRequest.signal = init.signal; notifyStarted();
      // 模拟忽略 AbortSignal 的迟到响应。
      return new Promise(resolve => { finishOld = () => resolve(Response.json({ code: 200, data: encrypted(token, requestId, { MOBILEWORK_SEARCH: "old-key" }) })); });
    }
    return Response.json({ code: 200, data: encrypted(token, requestId, { MOBILEWORK_SEARCH: "new-key" }) });
  } });
  const old = f.manager.resolveApiKey(); await started;
  f.changeIdentity(); assert.ok(oldRequest.signal); assert.equal(oldRequest.signal.aborted, true);
  assert.equal(await f.manager.resolveApiKey(), "new-key");
  finishOld(); assert.equal(await old, undefined);
  assert.equal(f.env[SEARCH_API_KEY_ENV], "new-key");
});

test("identity change during token resolution prevents the old cloud request", async () => {
  /** @type {(token: string) => void} */
  let deliverToken = () => { throw new Error("token resolution not started"); };
  const f = fixture({ tokenResolver: () => new Promise(resolve => { deliverToken = resolve; }) });
  const old = f.manager.prefetch(); f.changeIdentity(); deliverToken("old-token");
  assert.equal(await old, false); assert.equal(f.requests.length, 0);
  assert.equal(f.env[SEARCH_API_KEY_ENV], undefined);
});

test("deterministic failures pull only once: 4xx, oversize and invalid key values fail closed without spinning retries", async () => {
  const responses = [
    () => new Response("secret", { status: 401 }),
    () => Response.json({ code: 403, message: "secret" }),
    () => new Response("", { headers: { "content-length": String(1024 * 1024) } }),
    (token, requestId) => Response.json({ code: 200, data: encrypted(token, requestId, { MOBILEWORK_SEARCH: "bad\nheader" }) }),
  ];
  for (const response of responses) {
    let calls = 0;
    const f = fixture({ fetchImpl: async (_url, init) => { calls++; const { token, requestId } = JSON.parse(init.body); return response(token, requestId); } });
    assert.equal(await f.manager.prefetch(), false);
    assert.equal(f.env[SEARCH_API_KEY_ENV], undefined); assert.equal(calls, 1);
    assert.doesNotMatch(f.warnings.join(), /secret/);
  }
});

test("retryable failures exhaust first try + 5 retries before failing closed", async () => {
  const responses = [
    () => new Response("secret", { status: 500 }),
    () => Response.json({ code: 200, data: { MOBILEWORK_SEARCH: "plaintext-secret" } }),
    () => new Response("bad-json"),
    ...[{}, { MOBILEWORK_SEARCH: "ok", EXTRA: "secret" }, { MOBILEWORK_SEARCH: "" }, { MOBILEWORK_SEARCH: " padded " }, { MOBILEWORK_SEARCH: "bad\0value" }]
      .map(config => (token, requestId) => Response.json({ code: 200, data: encrypted(token, requestId, config) })),
    (token, requestId) => Response.json({ code: 200, data: encrypted(token, `${requestId}-wrong`, { MOBILEWORK_SEARCH: "secret" }) }),
  ];
  for (const response of responses) {
    let calls = 0;
    const f = fixture({ fetchImpl: async (_url, init) => { calls++; const { token, requestId } = JSON.parse(init.body); return response(token, requestId); } });
    assert.equal(await f.manager.prefetch(), false);
    assert.equal(f.env[SEARCH_API_KEY_ENV], undefined); assert.equal(calls, 6);
    assert.doesNotMatch(f.warnings.join(), /secret|bad-json/);
  }
});
