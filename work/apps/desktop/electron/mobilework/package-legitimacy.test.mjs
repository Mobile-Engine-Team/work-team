// 安装包合法性校验的结论矩阵：默认 fail-closed，只有版本命中可见列表才放行；
// PACKAGE_LEGITIMACY_ENFORCE=false 时所有失败都放行（见 package-legitimacy.mjs 文件头）。
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  PACKAGE_LEGITIMACY_ENFORCE,
  PACKAGE_LEGITIMACY_ERROR_ID,
  isPackageLegitimacyEnforced,
  verifyPackageLegitimacy,
} from "./package-legitimacy.mjs";

const VERSION = "JZA-MW-2026.02.01";
const URL = "http://gateway.test/ota/management/api/v1/webversion/available";

const resolveIdentity = async () => ({ productVersion: VERSION });
const resolveUrl = () => URL;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function run(options = {}) {
  return verifyPackageLegitimacy("token", {
    resolveIdentity,
    resolveUrl,
    isEnforced: () => true,
    ...options,
  });
}

describe("安装包合法性校验（fail-closed）", () => {
  it("版本在可见列表中：放行", async () => {
    const result = await run({
      fetchHandler: async () => jsonResponse({ code: 0, data: [{ versionName: VERSION }] }),
    });
    assert.deepEqual(result, { ok: true });
  });

  it("列表为空：阻断，按「版本不在可见列表」提示", async () => {
    const result = await run({ fetchHandler: async () => jsonResponse({ code: 0, data: [] }) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.blocked);
    assert.match(result.error ?? "", new RegExp(VERSION));
  });

  it("502：阻断，登录页展示服务端返回的 message", async () => {
    const result = await run({ fetchHandler: async () => jsonResponse({ message: "bad gateway" }, 502) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "bad gateway");
  });

  it("503 且正文为空：阻断，第二行回落到中文兜底", async () => {
    const result = await run({ fetchHandler: async () => new Response("", { status: 503 }) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "版本校验失败（HTTP 503）");
  });

  it("网络错误：阻断，第二行回落到中文兜底", async () => {
    const result = await run({ fetchHandler: async () => Promise.reject(new TypeError("fetch failed")) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "版本校验服务暂不可用，请稍后重试");
  });

  it("服务端业务错误（code ≠ 0）：阻断，展示服务端 message", async () => {
    const result = await run({ fetchHandler: async () => jsonResponse({ code: 1, message: "缺少 token" }) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "缺少 token");
  });

  it("响应结构异常（data 非数组）：阻断，第二行带业务码", async () => {
    const result = await run({ fetchHandler: async () => jsonResponse({ code: 0, data: null }) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "版本校验失败（code=0）");
  });

  it("200 但正文不是 JSON（如门户页回退）：阻断且不抛出", async () => {
    const result = await run({
      fetchHandler: async () => new Response("<html>portal</html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
    assert.equal(result.error, "版本校验服务暂不可用，请稍后重试");
  });

  it("版本标识读取失败：阻断", async () => {
    const result = await run({ resolveIdentity: async () => Promise.reject(new Error("build-info missing")) });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
  });

  it("接口地址未配置：阻断", async () => {
    const result = await run({ resolveUrl: () => null });
    assert.equal(result.ok, false);
    assert.equal(result.errorId, PACKAGE_LEGITIMACY_ERROR_ID.unavailable);
  });

  it("调试开关关闭：失败一律放行（不发起请求也放行）", async () => {
    const isEnforced = () => false;
    const httpFailure = await run({ isEnforced, fetchHandler: async () => jsonResponse({}, 502) });
    assert.deepEqual(httpFailure, { ok: true });

    const notListed = await run({ isEnforced, fetchHandler: async () => jsonResponse({ code: 0, data: [] }) });
    assert.deepEqual(notListed, { ok: true });

    const missingEndpoint = await run({ isEnforced, resolveUrl: () => null });
    assert.deepEqual(missingEndpoint, { ok: true });
  });
});

describe("调试开关常量", () => {
  it("默认强制阻断，且不读环境变量", () => {
    assert.equal(PACKAGE_LEGITIMACY_ENFORCE, true);
    assert.equal(isPackageLegitimacyEnforced(), true);

    const saved = process.env.MOBILEWORK_PACKAGE_LEGITIMACY_ENFORCE;
    process.env.MOBILEWORK_PACKAGE_LEGITIMACY_ENFORCE = "off";
    try {
      assert.equal(isPackageLegitimacyEnforced(), true);
    } finally {
      if (saved === undefined) delete process.env.MOBILEWORK_PACKAGE_LEGITIMACY_ENFORCE;
      else process.env.MOBILEWORK_PACKAGE_LEGITIMACY_ENFORCE = saved;
    }
  });
});
