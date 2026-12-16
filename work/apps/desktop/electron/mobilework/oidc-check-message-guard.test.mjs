// checkMessage 的 model-call-id 核对协议：
// - 请求头带 x-model-call-id 时，云端用它校验该轮最后一次模型调用是否已入账；
// - 未入账时云端返回 { code: 202, msg: "程序还未执行完成" }，必须 code 与 msg 同时匹配；
// - 匹配后按 2s 间隔重试，超过 10 次退回不带 model-call-id 的老请求（不做入账校验）。

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  CHECK_MESSAGE_MODEL_CALL_ATTEMPTS,
  CHECK_MESSAGE_MODEL_CALL_INTERVAL_MS,
  checkMessage,
  checkMessageWithModelCallGuard,
  isCheckMessageInProgress,
} from "./oidc.mjs";

const CHECK_MESSAGE_SUFFIX = "/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage";

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function inProgressResponse() {
  return makeJsonResponse({ code: 202, msg: "程序还未执行完成", data: 0 });
}

function successResponse(points = 0) {
  return makeJsonResponse({ code: 200, msg: "执行成功", data: points });
}

let originalFetch;
let originalBase;
let originalOidcBase;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalBase = process.env.CMCC_BASE;
  originalOidcBase = process.env.OIDC_BASE_URL;
  process.env.CMCC_BASE = "http://gw.example.com:9070";
  process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  // env 也要还原：同进程跑多个测试文件时不能把网关地址串给其它用例。
  if (originalBase === undefined) delete process.env.CMCC_BASE;
  else process.env.CMCC_BASE = originalBase;
  if (originalOidcBase === undefined) delete process.env.OIDC_BASE_URL;
  else process.env.OIDC_BASE_URL = originalOidcBase;
});

describe("checkMessage 的 model-call-id 请求头", () => {
  it("带 model-call-id 时附加 x-model-call-id，和 x-msg-id / x-msg-status 同源发出", async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return successResponse(0);
    };

    const result = await checkMessage("access-token", "msg_u1", "success", "mcall_turn_last");
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith(CHECK_MESSAGE_SUFFIX));
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("x-msg-id"), "msg_u1");
    assert.equal(headers.get("x-msg-status"), "success");
    assert.equal(headers.get("x-model-call-id"), "mcall_turn_last");
  });

  it("没有 model-call-id 时不发该请求头（老行为不变）", async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return successResponse(0);
    };

    const result = await checkMessage("access-token", "msg_u1", "fail");
    assert.equal(result.ok, true);
    assert.equal(new Headers(calls[0].init.headers).get("x-model-call-id"), null);
  });
});

describe("isCheckMessageInProgress：严格 code + msg", () => {
  it("只有 202 与「程序还未执行完成」同时匹配才算未完成", () => {
    assert.equal(
      isCheckMessageInProgress({ ok: false, apiResponse: { code: 202, msg: "程序还未执行完成", data: 0 } }),
      true,
    );
    assert.equal(
      isCheckMessageInProgress({ ok: false, apiResponse: { code: 202, msg: "其他提示", data: 0 } }),
      false,
    );
    assert.equal(
      isCheckMessageInProgress({ ok: false, apiResponse: { code: 203, msg: "程序还未执行完成", data: 0 } }),
      false,
    );
    assert.equal(isCheckMessageInProgress({ ok: true }), false);
  });
});

describe("checkMessageWithModelCallGuard：202 重试与无 id 回退", () => {
  it("云端入账后返回成功，重试间隔取产品口径 2s", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return calls < 3 ? inProgressResponse() : successResponse(7.5);
    };

    const waits = [];
    const result = await checkMessageWithModelCallGuard("access-token", "msg_u1", "success", "mcall_turn_last", {
      attempts: 5,
      wait: async (ms) => {
        waits.push(ms);
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.refundedPoints, 7.5);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [CHECK_MESSAGE_MODEL_CALL_INTERVAL_MS, CHECK_MESSAGE_MODEL_CALL_INTERVAL_MS]);
  });

  it("只有 code 匹配、msg 不匹配时不重试（严格双条件）", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return makeJsonResponse({ code: 202, msg: "其他提示", data: 0 });
    };

    const result = await checkMessageWithModelCallGuard("access-token", "msg_u1", "success", "mcall_turn_last", {
      attempts: 5,
      wait: async () => {},
    });

    assert.equal(result.ok, false);
    assert.equal(calls, 1);
    assert.equal(isCheckMessageInProgress(result), false);
  });

  it("连续 10 次未完成后退回不带 model-call-id 的请求", async () => {
    const sentHeaders = [];
    globalThis.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      sentHeaders.push(headers);
      return headers.get("x-model-call-id") ? inProgressResponse() : successResponse(0);
    };

    const result = await checkMessageWithModelCallGuard("access-token", "msg_u1", "success", "mcall_turn_last", {
      attempts: CHECK_MESSAGE_MODEL_CALL_ATTEMPTS,
      wait: async () => {},
    });

    assert.equal(result.ok, true);
    assert.equal(sentHeaders.length, CHECK_MESSAGE_MODEL_CALL_ATTEMPTS + 1);
    assert.equal(sentHeaders.slice(0, -1).every((h) => h.get("x-model-call-id") === "mcall_turn_last"), true);
    assert.equal(sentHeaders.at(-1).get("x-model-call-id"), null);
  });

  it("没有 model-call-id 时只调用一次（不进重试循环）", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return successResponse(0);
    };

    const result = await checkMessageWithModelCallGuard("access-token", "msg_u1", "success", "", {
      attempts: 10,
      wait: async () => {},
    });

    assert.equal(result.ok, true);
    assert.equal(calls, 1);
  });
});
