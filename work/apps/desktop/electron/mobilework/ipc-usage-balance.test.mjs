// IPC coverage for `account:fetchRemainTokenPoint`: token stays in main, origin from CMCC_BASE.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";

import { registerMobileWorkIpc } from "./ipc.mjs";
import { __rememberGatewayModelCallForTest, __resetLastGatewayModelCallsForTest } from "./model-proxy.mjs";
import { initEngineTraceRegistry } from "./engine-trace-registry.mjs";
import { setIntranetFetchForTest } from "./intranet-fetch.mjs";
import * as oidc from "./oidc.mjs";
import { _resetConfigDir, _setConfigDir, accountId, saveOidcSession } from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

// 测试自足：显式钉住 UAT 缺省网关前缀。宿主的个人覆盖文件（.env.uat.local）可能
// 带 MW_GATEWAY_PATH_PREFIX=/mw2yunxi/api（公众版新网关），泄漏进来会把派生 URL
// 改成 /mw2yunxi/api/...，与这里的桩 /mw2yunxi/tokensmgr/... 失配成 404。
const ENV_KEYS = ["CMCC_BASE", "OIDC_BASE_URL", "OIDC_CLIENT_ID", "MW_GATEWAY_PATH_PREFIX"];
const PINNED_GATEWAY_PATH_PREFIX = "/mw2yunxi";

// store.mjs 校验 account.id 必须由 claims.sub 派生（sha1 前 12 位）。
const MOCK_ACCOUNT = {
  id: accountId("usage-balance-user"),
  username: "usage",
  displayName: "Usage User",
  role: "user",
  authType: "oidc",
};

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureInvoke(options = {}) {
  const state = {};
  registerMobileWorkIpc(
    {
      handle(_channel, handler) {
        state.invoke = handler;
      },
    },
    options,
  );
  if (typeof state.invoke !== "function") throw new Error("IPC handler was not registered");
  return state.invoke;
}

let savedEnv = {};
let savedFetch = null;
let tempDir = "";

beforeEach(async () => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.MW_GATEWAY_PATH_PREFIX = PINNED_GATEWAY_PATH_PREFIX;
  savedFetch = globalThis.fetch;
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-usage-balance-"));
  _setConfigDir(tempDir);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
});

afterEach(async () => {
  oidc.stopTokenValidationTimer();
  globalThis.fetch = savedFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  _resetConfigDir();
  _resetVaultKeyAdapter();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe("account:fetchRemainTokenPoint", () => {
  it("fails closed when the portal origin is not configured", async () => {
    process.env.CMCC_BASE = "";
    process.env.OIDC_BASE_URL = "";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /门户地址未配置/);
  });

  it("fails closed when there is no OIDC session", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /未登录或登录已过期/);
  });

  it("treats a legacy bare-number payload as an interface problem", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    let postedUrl = "";
    let postedMethod = "";
    globalThis.fetch = async (url, init) => {
      postedUrl = String(url);
      postedMethod = init?.method ?? "GET";
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({ code: 200, msg: "执行成功", data: 2876 });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, true);
    // 裸数字不符合云端确认的对象契约，界面按「—」展示。
    assert.equal(result.balance, null);
    assert.equal(result.total, null);
    assert.equal(
      postedUrl,
      "http://gw.example.com:9070/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint",
    );
    assert.equal(postedMethod, "POST");
  });

  it("returns ok with null balance when API data is null", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({ code: 200, msg: "执行成功", data: null });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, true);
    assert.equal(result.balance, null);
    assert.equal(result.total, null);
  });

  it("reads remianTokenPoint / totaltokenPoint confirmed by the cloud", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({
          code: 200,
          msg: "执行成功",
          data: { remianTokenPoint: 2876, totaltokenPoint: 3000 },
        });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, true);
    assert.equal(result.balance, 2876);
    assert.equal(result.total, 3000);
  });

  it("ignores extra keys alongside the confirmed fields", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({
          code: 200,
          msg: "执行成功",
          data: {
            remianTokenPoint: 2876,
            remainPoint: 1,
            totaltokenPoint: 3000,
            totalPoint: 2,
          },
        });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.balance, 2876);
    assert.equal(result.total, 3000);
  });

  it("treats a payload without the confirmed fields as an interface problem", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    const invoke = captureInvoke();
    for (const payload of [
      { remainPoint: "640", totalPoint: "1280" },
      { remianTokenPoint: 100 },
      { totaltokenPoint: 3000 },
      { remianTokenPoint: 100, totaltokenPoint: 0 },
      { remianTokenPoint: 100, totaltokenPoint: "abc" },
      { remianTokenPoint: "abc", totaltokenPoint: 3000 },
    ]) {
      globalThis.fetch = async (url) => {
        const postedUrl = String(url);
        if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
          return makeJsonResponse({ code: 200, msg: "执行成功", data: payload });
        }
        if (postedUrl.endsWith("/gm/user/mw/info")) {
          return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
        }
        return makeJsonResponse({}, 404);
      };
      const result = await invoke(null, "account:fetchRemainTokenPoint", {});
      assert.equal(result.ok, true, JSON.stringify(payload));
      assert.equal(result.balance, null, JSON.stringify(payload));
      assert.equal(result.total, null, JSON.stringify(payload));
    }
  });

  it("treats an unknown object payload as no data instead of guessing", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({ code: 200, msg: "执行成功", data: { used: 42 } });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, true);
    assert.equal(result.balance, null);
    assert.equal(result.total, null);
  });

  it("surfaces a business failure code with the API message and payload", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith("/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
        return makeJsonResponse({ code: 4006, msg: "积分服务暂不可用", data: null });
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchRemainTokenPoint", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /积分服务暂不可用/);
    assert.deepEqual(result.apiResponse, { code: 4006, msg: "积分服务暂不可用", data: null });
  });
});


describe("account:fetchRemainTokenPoint 会话 trace 关联", () => {
  const TP1 = "00-11111111111111111111111111111111-2222222222222222-01";
  const TP2 = "00-33333333333333333333333333333333-4444444444444444-01";


  it("sessionId 预检把出站 traceparent 挂到该会话最近 run trace（端到端 header）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mobilework-usage-trace-e2e-"));
    const file = path.join(dir, "engine-trace-registry.ndjson");
    const traceparent = "00-11111111111111111111111111111111-2222222222222222-01";
    const savedEndpoint = process.env.MW_OTEL_EGRESS_ENDPOINT;
    const savedPluginEndpoint = process.env.MW_OTEL_PLUGIN_ENDPOINT;
    try {
      initEngineTraceRegistry(file);
      writeFileSync(file, `${JSON.stringify({ s: "ses_trace", r: "msg_1", tp: traceparent, at: 1 })}\n`);
      process.env.MW_OTEL_EGRESS_ENDPOINT = "http://127.0.0.1:43180";
      process.env.MW_OTEL_PLUGIN_ENDPOINT = "http://127.0.0.1:43180";
      process.env.CMCC_BASE = "http://gw.example.com:9070";
      process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
      process.env.OIDC_CLIENT_ID = "test-client";
      await saveOidcSession(MOCK_ACCOUNT, {
        type: "oidc",
        accessToken: "at-live",
        refreshToken: "rt-live",
        idToken: "id-live",
        accessTokenExpiresAt: Date.now() + 3600_000,
        claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
        updatedAt: Date.now(),
      });
      /** @type {Headers | null} */
      let capturedHeaders = null;
      setIntranetFetchForTest(async (url, init) => {
        if (String(url).endsWith("/tokensmgr/api/tokensCheck/getRemainTokenPoint")) {
          capturedHeaders = new Headers(init?.headers);
          return makeJsonResponse({ code: 200, msg: "执行成功", data: 1_000_000 });
        }
        return makeJsonResponse({}, 404);
      });
      const invoke = captureInvoke();
      const result = await invoke(null, "account:fetchRemainTokenPoint", { sessionId: "ses_trace" });
      assert.equal(result.ok, true);
      assert.ok(capturedHeaders);
      if (!capturedHeaders) throw new Error("没有捕获到请求头");
      const sent = capturedHeaders.get("traceparent");
      assert.match(sent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
      assert.equal(sent.split("-")[1], traceparent.split("-")[1]);
    } finally {
      setIntranetFetchForTest(undefined);
      initEngineTraceRegistry("");
      if (savedEndpoint === undefined) delete process.env.MW_OTEL_EGRESS_ENDPOINT;
      else process.env.MW_OTEL_EGRESS_ENDPOINT = savedEndpoint;
      if (savedPluginEndpoint === undefined) delete process.env.MW_OTEL_PLUGIN_ENDPOINT;
      else process.env.MW_OTEL_PLUGIN_ENDPOINT = savedPluginEndpoint;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("account:fetchPointUsed", () => {
  const POINT_USED_SUFFIX = "/mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed";

  async function saveSession() {
    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });
  }

  /** 只接管积分消耗接口，其余回环请求（mw/info 等）保持既有桩。 */
  function mockPointUsed(response) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith(POINT_USED_SUFFIX)) {
        calls.push({ url: postedUrl, init });
        return response;
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };
    return calls;
  }

  it("fails closed when the portal origin is not configured", async () => {
    process.env.CMCC_BASE = "";
    process.env.OIDC_BASE_URL = "";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchPointUsed", { msgId: "msg_u1" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /门户地址未配置/);
  });

  it("rejects a missing x-msg-id before issuing any request", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    let requested = false;
    globalThis.fetch = async () => {
      requested = true;
      return makeJsonResponse({}, 500);
    };
    const invoke = captureInvoke();
    for (const msgId of [undefined, "", "   "]) {
      const result = await invoke(null, "account:fetchPointUsed", msgId === undefined ? {} : { msgId });
      assert.equal(result.ok, false);
      assert.ok(isMobileWorkIpcErrorBody(result.error));
      assert.match(result.error.diagnosticMessage, /缺少 x-msg-id/);
    }
    assert.equal(requested, false);
  });

  it("fails closed when there is no OIDC session", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchPointUsed", { msgId: "msg_u1" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /未登录或登录已过期/);
  });

  it("POSTs to getPointUsed with x-msg-id and returns the consumed points", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    const calls = mockPointUsed(makeJsonResponse({ code: 200, msg: "执行成功", data: 44 }));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchPointUsed", { msgId: "  msg_u1  " });
    assert.equal(result.ok, true);
    assert.equal(result.points, 44);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://gw.example.com:9070/mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed");
    assert.equal(calls[0].init.method, "POST");
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("x-msg-id"), "msg_u1");
    assert.equal(headers.get("authorization"), "Bearer at-live");
  });

  it("accepts a numeric string and rejects malformed data without guessing", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();

    const invoke = captureInvoke();
    const cases = [
      { data: "44.5", expected: 44.5 },
      { data: null, expected: null },
      { data: undefined, expected: null },
      { data: "abc", expected: null },
      { data: -1, expected: null },
      { data: { points: 44 }, expected: null },
    ];
    for (const { data, expected } of cases) {
      mockPointUsed(makeJsonResponse({ code: 200, msg: "执行成功", data }));
      const result = await invoke(null, "account:fetchPointUsed", { msgId: "msg_u1" });
      assert.equal(result.ok, true);
      assert.equal(result.points, expected);
    }
  });

  it("surfaces a business failure code with the API message and payload", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    mockPointUsed(makeJsonResponse({ code: 4006, msg: "积分服务暂不可用", data: null }));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchPointUsed", { msgId: "msg_u1" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /积分服务暂不可用/);
    assert.deepEqual(result.apiResponse, { code: 4006, msg: "积分服务暂不可用", data: null });
  });

  it("surfaces an HTTP failure with status and payload", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    mockPointUsed(makeJsonResponse({ code: 500, msg: "gateway" }, 500));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:fetchPointUsed", { msgId: "msg_u1" });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 500);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /HTTP 500/);
  });
});

describe("account:checkMessage", () => {
  const CHECK_MESSAGE_SUFFIX = "/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage";

  async function saveSession() {
    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "usage-balance-user", username: "usage", displayName: "Usage User" },
      updatedAt: Date.now(),
    });
  }

  function mockCheckMessage(response) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const postedUrl = String(url);
      if (postedUrl.endsWith(CHECK_MESSAGE_SUFFIX)) {
        calls.push({ url: postedUrl, init });
        return response;
      }
      if (postedUrl.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Usage User" } });
      }
      return makeJsonResponse({}, 404);
    };
    return calls;
  }

  it("fails closed when the portal origin is not configured", async () => {
    process.env.CMCC_BASE = "";
    process.env.OIDC_BASE_URL = "";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "success" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /门户地址未配置/);
  });

  it("rejects a missing msg id or an unknown status before issuing any request", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    let requested = false;
    globalThis.fetch = async () => {
      requested = true;
      return makeJsonResponse({}, 500);
    };
    const invoke = captureInvoke();

    const missingId = await invoke(null, "account:checkMessage", { status: "success" });
    assert.equal(missingId.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(missingId.error));
    assert.match(missingId.error.diagnosticMessage, /缺少 x-msg-id/);

    const badStatus = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "stopped" });
    assert.equal(badStatus.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(badStatus.error));
    assert.match(badStatus.error.diagnosticMessage, /x-msg-status 非法/);
    assert.equal(requested, false);
  });

  it("fails closed when there is no OIDC session", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    const invoke = captureInvoke();
    const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "success" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /未登录或登录已过期/);
  });

  it("POSTs the turn id and status headers and returns the settlement value", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();

    const invoke = captureInvoke();
    const successCalls = mockCheckMessage(makeJsonResponse({ code: 200, msg: "执行成功", data: 0 }));
    const success = await invoke(null, "account:checkMessage", { msgId: "  msg_u1  ", status: "success" });
    assert.equal(success.ok, true);
    assert.equal(success.refundedPoints, 0);
    assert.equal(successCalls.length, 1);
    assert.equal(
      successCalls[0].url,
      "http://gw.example.com:9070/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage",
    );
    assert.equal(successCalls[0].init.method, "POST");
    let headers = new Headers(successCalls[0].init.headers);
    assert.equal(headers.get("x-msg-id"), "msg_u1");
    assert.equal(headers.get("x-msg-status"), "success");
    assert.equal(headers.get("authorization"), "Bearer at-live");

    const failCalls = mockCheckMessage(makeJsonResponse({ code: 200, msg: "执行成功", data: 10 }));
    const failed = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "fail" });
    assert.equal(failed.ok, true);
    assert.equal(failed.refundedPoints, 10);
    assert.equal(failCalls.length, 1);
    headers = new Headers(failCalls[0].init.headers);
    assert.equal(headers.get("x-msg-status"), "fail");
  });

  it("带着该轮最后一次网关调用的 model-call-id 请求（云端据此核对入账）", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();

    __resetLastGatewayModelCallsForTest();
    __rememberGatewayModelCallForTest("msg_u1", "mcall_turn_last");
    try {
      const calls = mockCheckMessage(makeJsonResponse({ code: 200, msg: "执行成功", data: 0 }));
      const invoke = captureInvoke();
      const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "success" });
      assert.equal(result.ok, true);
      assert.equal(calls.length, 1);
      const headers = new Headers(calls[0].init.headers);
      assert.equal(headers.get("x-model-call-id"), "mcall_turn_last");
    } finally {
      __resetLastGatewayModelCallsForTest();
    }
  });

  it("treats a malformed settlement value as null without failing the confirmation", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    mockCheckMessage(makeJsonResponse({ code: 200, msg: "执行成功", data: null }));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "fail" });
    assert.equal(result.ok, true);
    assert.equal(result.refundedPoints, null);
  });

  it("surfaces a business failure code with the API message and payload", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    mockCheckMessage(makeJsonResponse({ code: 4006, msg: "会话不存在", data: null }));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "success" });
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /会话不存在/);
    assert.deepEqual(result.apiResponse, { code: 4006, msg: "会话不存在", data: null });
  });

  it("surfaces an HTTP failure with status", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";
    await saveSession();
    mockCheckMessage(makeJsonResponse({ code: 500, msg: "gateway" }, 500));

    const invoke = captureInvoke();
    const result = await invoke(null, "account:checkMessage", { msgId: "msg_u1", status: "success" });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 500);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /HTTP 500/);
  });
});
