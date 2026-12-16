// auth-fetch.mjs：更新链路鉴权头注入的测试（无 electron / 无网络）。
//
// 覆盖：四类请求都带 Bearer；逐请求解析（token 变化随之下发）；未登录按匿名发送；
// 解析失败 fail-open 且留日志；Range / content-type 等原有头部不被覆盖；自定义头名；
// 缺少 resolver 直接拒绝构造；不修改调用方传入的 init。

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createAuthorizedFetch, UPDATE_AUTH_HEADER_NAME } from "./auth-fetch.mjs";

/** 记录每次调用的假 fetch，返回真实 Response（调用方只读 ok/status/json 等）。 */
function createRecordingFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

describe("createAuthorizedFetch", () => {
  it("给每类更新请求都注入 Bearer token", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => "token-1",
    });

    // 四类更新请求：check-update（POST JSON）、下载前 HEAD 探测、Range 下载、下载上报。
    await authorizedFetch("http://ota.local/check-update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    await authorizedFetch("http://ota.local/download", { method: "HEAD", redirect: "manual" });
    await authorizedFetch("http://nginx.local/pkg.deb", { headers: { Range: "bytes=1024-" } });
    await authorizedFetch("http://ota.local/download/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    assert.equal(calls.length, 4);
    for (const { init } of calls) {
      const headers = new Headers(init.headers);
      assert.equal(headers.get(UPDATE_AUTH_HEADER_NAME), "Bearer token-1");
    }
  });

  it("保留调用方原有头部与 init 其余字段", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => "token-1",
    });
    const controller = new AbortController();

    await authorizedFetch("http://nginx.local/pkg.deb", {
      method: "GET",
      headers: { Range: "bytes=2048-", "x-trace-id": "t-1" },
      signal: controller.signal,
    });

    const { init } = calls[0];
    const headers = new Headers(init.headers);
    assert.equal(headers.get("range"), "bytes=2048-");
    assert.equal(headers.get("x-trace-id"), "t-1");
    assert.equal(headers.get(UPDATE_AUTH_HEADER_NAME), "Bearer token-1");
    assert.equal(init.method, "GET");
    assert.equal(init.signal, controller.signal);
  });

  it("逐请求解析 token：登录态变化后的请求用新 token", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    let resolved = 0;
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => {
        resolved += 1;
        return resolved === 1 ? "token-1" : "token-2";
      },
    });

    await authorizedFetch("http://ota.local/check-update", { method: "POST" });
    await authorizedFetch("http://ota.local/download/report", { method: "POST" });

    assert.equal(resolved, 2);
    assert.equal(new Headers(calls[0].init.headers).get(UPDATE_AUTH_HEADER_NAME), "Bearer token-1");
    assert.equal(new Headers(calls[1].init.headers).get(UPDATE_AUTH_HEADER_NAME), "Bearer token-2");
  });

  it("未登录（空 token）按匿名发送，不带鉴权头", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    let token = "";
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => token,
    });

    await authorizedFetch("http://ota.local/check-update", { method: "POST" });
    assert.equal(calls[0].init.headers.has(UPDATE_AUTH_HEADER_NAME), false);

    // null / 纯空白 与空串等价
    token = null;
    await authorizedFetch("http://ota.local/check-update", { method: "POST" });
    token = "   ";
    await authorizedFetch("http://ota.local/check-update", { method: "POST" });
    assert.equal(calls[1].init.headers.has(UPDATE_AUTH_HEADER_NAME), false);
    assert.equal(calls[2].init.headers.has(UPDATE_AUTH_HEADER_NAME), false);
  });

  it("token 解析失败：请求照发（fail-open）且留告警日志", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    const warnings = [];
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => {
        throw new Error("store unavailable");
      },
      log: (message) => warnings.push(message),
    });

    await authorizedFetch("http://ota.local/check-update", { method: "POST" });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.has(UPDATE_AUTH_HEADER_NAME), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /resolve access token failed/);
    assert.match(warnings[0], /store unavailable/);
  });

  it("token 前后空白被裁剪，且支持自定义头名", async () => {
    const { calls, fetchImpl } = createRecordingFetch();
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => "  token-1\n",
      headerName: "x-update-token",
    });

    await authorizedFetch("http://ota.local/check-update", { method: "POST" });

    assert.equal(calls[0].init.headers.get("x-update-token"), "Bearer token-1");
    assert.equal(calls[0].init.headers.has(UPDATE_AUTH_HEADER_NAME), false);
  });

  it("不修改调用方传入的 init 与 headers 对象", async () => {
    const { fetchImpl } = createRecordingFetch();
    const authorizedFetch = createAuthorizedFetch({
      fetchImpl,
      resolveAccessToken: async () => "token-1",
    });
    const init = { method: "GET", headers: { Range: "bytes=0-" } };

    await authorizedFetch("http://nginx.local/pkg.deb", init);

    assert.deepEqual(init, { method: "GET", headers: { Range: "bytes=0-" } });
  });

  it("缺少 resolveAccessToken 时拒绝构造", () => {
    assert.throws(
      // @ts-expect-error 故意省略必填的 resolveAccessToken，验证构造期守卫。
      () => createAuthorizedFetch({ fetchImpl: async () => new Response("{}") }),
      /resolveAccessToken is required/,
    );
  });
});
