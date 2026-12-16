import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as oidc from "./oidc.mjs";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";
const catalog = await import("./official-models.mjs");

const secret = "diagnostic-token-must-not-appear";
const model = { modelName: "moma/diagnostic", authType: "BEARER_TOKEN", status: 1, supportImageInput: false };
const settings = {
  OIDC_BASE_URL: "http://identity.test/api",
  MOBILEWORK_OFFICIAL_MODELS_URL: "http://catalog.test/models",
};
let tempDir;
let savedEnv;
let savedFetch;
let logs;
beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mw-catalog-diagnostics-"));
  store._setConfigDir(tempDir);
  setVaultKeyAdapter({ getDek: () => Buffer.alloc(16, 1) });
  savedEnv = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  savedFetch = globalThis.fetch;
  logs = [];
  mock.method(console, "info", (...args) => logs.push(args));
  mock.method(console, "warn", (...args) => logs.push(args));
  oidc.resetOidcProbeCacheForTest();
  catalog.clearOfficialModelsForTest();
  await store.saveOidcSession({ id: store.accountId("diagnostic-user") }, {
    accessToken: secret, claims: { sub: "diagnostic-user" }, accessTokenExpiresAt: Date.now() + 60_000,
  });
});
afterEach(async () => {
  oidc.stopTokenValidationTimer();
  oidc.resetOidcProbeCacheForTest();
  catalog.clearOfficialModelsForTest();
  globalThis.fetch = savedFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  store._resetConfigDir();
  _resetVaultKeyAdapter();
  await rm(tempDir, { recursive: true, force: true });
  mock.restoreAll();
});
function details(tag) {
  const record = logs.find(([name]) => name === tag);
  assert.ok(record, `缺少诊断事件：${tag}`);
  return record[1];
}
function assertPrivate() {
  const text = JSON.stringify(logs);
  for (const value of [secret, "private-name", "private-phone", "private-response-message"]) {
    assert.equal(text.includes(value), false, `日志不应包含 ${value}`);
  }
}

/** @type {Array<[string, () => Response, Record<string, string | number>]>} */
const failures = [
  ["HTTP 失败", () => new Response(secret, { status: 503 }), { stage: "request", reason: "http-status", httpStatus: 503 }],
  ["业务失败", () => Response.json({ code: 401, message: "用户信息服务不可用", data: { message: "private-response-message" } }), { stage: "response-data", reason: "invalid-response", businessCode: 401, serverMessage: "用户信息服务不可用" }],
  ["HTTP 失败的服务端说明", () => Response.json({ code: 503, message: "VIP 查询服务不可用" }, { status: 503 }), { stage: "request", httpStatus: 503, serverMessage: "VIP 查询服务不可用" }],
  ["JSON 失败", () => new Response(secret), { stage: "response-json", errorType: "SyntaxError" }],
  ["缺少用户标识", () => Response.json({ code: 200, data: { realName: "private-name" } }), { stage: "response-data", reason: "missing-user-id" }],
  ["请求超时", () => { throw new DOMException(secret, "TimeoutError"); }, { stage: "request", errorType: "TimeoutError" }],
  ["网络失败", () => { throw new TypeError(secret, { cause: { code: "ECONNREFUSED" } }); }, { stage: "request", errorType: "TypeError", errorCode: "ECONNREFUSED" }],
  ["Chromium 网络失败", () => { throw new Error(`net::ERR_CONNECTION_RESET ${secret}`); }, { stage: "request", errorType: "Error", errorCode: "ERR_CONNECTION_RESET" }],
];
for (const [label, respond, expected] of failures) {
  test(`用户信息${label}留下阶段及安全诊断，仍返回失败结果`, async () => {
    globalThis.fetch = async () => respond();
    assert.equal((await oidc.fetchMwUserInfo(secret, { requestId: "userinfo-test" })).ok, false);
    const event = details("[oidc] userinfo failed");
    assert.equal(event.requestId, "userinfo-test");
    for (const [key, value] of Object.entries(expected)) assert.equal(event[key], value);
    assert.ok(event.durationMs >= 0);
    assert.ok(event.errorMessage);
    assertPrivate();
  });
}

test("四种 VIP 与红名单组合使用同一编号串联身份和目录请求，凭据及个人信息不进日志", async () => {
  for (const isVip of [false, true]) for (const redFlag of [false, true]) {
    logs = [];
    let modelCalls = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/gm/client/ping")) return Response.json({ code: 200 });
      if (String(url).endsWith("/gm/user/mw/info")) return Response.json({
        code: 200, data: { id: "diagnostic-user", realName: "private-name", phoneNumber: "private-phone", isVip, redFlag },
      });
      modelCalls++;
      assert.equal(init.headers.Authorization, `Bearer ${secret}`);
      // public 线目录服务仍从请求体读取身份（develop 线已改为空体），两侧契约各自成立。
      assert.deepEqual(JSON.parse(init.body), { isVip, redFlag });
      return Response.json({ code: 0, data: [model] });
    };
    catalog.setOfficialModelsAuthResolver(oidc.resolveOfficialModelsAuth);
    const result = await catalog.refreshOfficialModels();
    assert.equal(result.ok, true);
    assert.equal(modelCalls, 1);
    for (const tag of ["[oidc] userinfo received", "[models] catalog identity resolved", "[models] catalog request", "[models] catalog received"]) {
      assert.equal(details(tag).requestId, result.requestId);
    }
    assert.equal(details("[models] catalog request").isVip, isVip);
    assert.equal(details("[models] catalog request").redFlag, redFlag);
    assert.equal(details("[models] catalog identity resolved").vipDefaulted, false);
    assert.equal(details("[models] catalog received").count, 1);
    assertPrivate();
  }
});

for (const field of ["isVip", "redFlag"]) {
  test(`${field} 类型异常明确记录字段，不打印异常值或请求目录`, async () => {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/gm/client/ping")) return Response.json({ code: 200 });
      assert.ok(String(url).endsWith("/gm/user/mw/info"));
      return Response.json({ code: 200, data: { id: "diagnostic-user", isVip: false, redFlag: false, [field]: secret } });
    };
    catalog.setOfficialModelsAuthResolver(oidc.resolveOfficialModelsAuth);
    assert.equal((await catalog.refreshOfficialModels()).ok, false);
    assert.equal(details("[models] catalog identity invalid").field, field);
    assert.equal(details("[models] catalog failed").stage, "identity");
    assert.equal(logs.some(([tag]) => tag === "[models] catalog request"), false);
    assertPrivate();
  });
}

test("旧用户信息缺少标记时日志明确默认值，原有兼容行为保留", async () => {
  globalThis.fetch = async (url) => Response.json(String(url).endsWith("/gm/client/ping")
    ? { code: 200 } : { code: 200, data: { id: "diagnostic-user" } });
  const result = await oidc.resolveOfficialModelsAuth({ requestId: "defaults" });
  assert.equal(result.isVip, false);
  assert.equal(result.redFlag, false);
  assert.deepEqual(details("[models] catalog identity resolved"), {
    requestId: "defaults", isVip: false, redFlag: false, vipDefaulted: true, redFlagDefaulted: true,
  });
});

test("身份获取失败明确区分未确认身份，并保留上次成功的目录", async () => {
  catalog.setOfficialModelsAuthResolver(async () => ({ accessToken: secret, isVip: true, redFlag: true }));
  globalThis.fetch = async () => Response.json({ code: 0, data: [model] });
  await catalog.refreshOfficialModels();
  const previous = catalog.getOfficialModels();
  logs = [];
  catalog.setOfficialModelsAuthResolver(oidc.resolveOfficialModelsAuth);
  globalThis.fetch = async (url) => Response.json({ code: 200 }, { status: String(url).endsWith("/gm/client/ping") ? 200 : 503 });
  const result = await catalog.refreshOfficialModels();
  assert.equal(result.ok, false);
  assert.deepEqual(catalog.getOfficialModels(), previous);
  assert.equal(details("[models] catalog failed").requestId, details("[oidc] userinfo failed").requestId);
  assert.equal(details("[models] catalog failed").retainedCount, 1);
  assert.equal(details("[models] catalog failed").requestSent, false);
  assert.equal(logs.some(([tag]) => tag === "[models] catalog identity resolved" || tag === "[models] catalog request"), false);
  assertPrivate();
});

/** @type {Array<[string, () => Response, Record<string, string | number>]>} */
const catalogFailures = [
  ["HTTP 失败", () => new Response(secret, { status: 503 }), { stage: "request", httpStatus: 503 }],
  ["JSON 失败", () => new Response(secret), { stage: "response-json", httpStatus: 200 }],
  ["业务失败", () => Response.json({ code: 500, message: secret }), { stage: "response-data", businessCode: 500 }],
  ["HTTP 失败的服务端说明", () => Response.json({ code: 503, message: "模型目录服务暂不可用" }, { status: 503 }), { stage: "request", httpStatus: 503, serverMessage: "模型目录服务暂不可用" }],
];
for (const [label, respond, expected] of catalogFailures) {
  test(`目录${label}记录实际阶段及编号，保留缓存且不输出响应正文`, async () => {
    catalog.setOfficialModelsAuthResolver(async () => ({ accessToken: secret, isVip: true, redFlag: false }));
    globalThis.fetch = async () => Response.json({ code: 0, data: [model] });
    await catalog.refreshOfficialModels();
    const previous = catalog.getOfficialModels();
    logs = [];
    globalThis.fetch = async () => respond();
    const result = await catalog.refreshOfficialModels();
    assert.equal(result.ok, false);
    assert.deepEqual(catalog.getOfficialModels(), previous);
    const event = details("[models] catalog failed");
    assert.equal(event.requestId, details("[models] catalog request").requestId);
    assert.equal(event.retainedCount, 1);
    assert.equal(event.requestSent, true);
    assert.ok(event.errorMessage);
    for (const [key, value] of Object.entries(expected)) assert.equal(event[key], value);
    assertPrivate();
  });
}

test("保留服务端具体报错，脱敏凭据与联系方式，不输出 data 中的用户资料", async () => {
  globalThis.fetch = async () => Response.json({ code: 500,
    message: `VIP 查询上游拒绝请求：Bearer ${secret}; user@example.test 13812345678`,
    data: { realName: "private-name", phoneNumber: "private-phone", message: "private-response-message" },
  });
  const failure = await oidc.fetchMwUserInfo(secret, { requestId: "server-error" });
  assert.equal(failure.ok, false);
  assert.match(failure.error, /VIP 查询上游拒绝请求/);
  const event = details("[oidc] userinfo failed");
  assert.match(event.serverMessage, /VIP 查询上游拒绝请求/);
  assert.doesNotMatch(event.serverMessage, /user@example\.test|13812345678/);
  assertPrivate();
});

test("网络错误保留脱敏后的底层 cause 原因，而非只显示 fetch failed", async () => {
  globalThis.fetch = async () => { throw new TypeError("fetch failed", {
    cause: Object.assign(new Error(`getaddrinfo ENOTFOUND identity.test token=${secret}`), { code: "ENOTFOUND" }),
  }); };
  assert.equal((await oidc.fetchMwUserInfo(secret, { requestId: "network-error" })).ok, false);
  const event = details("[oidc] userinfo failed");
  assert.match(event.errorMessage, /fetch failed.*getaddrinfo ENOTFOUND identity\.test/);
  assert.equal(event.errorCode, "ENOTFOUND");
  assertPrivate();
});
