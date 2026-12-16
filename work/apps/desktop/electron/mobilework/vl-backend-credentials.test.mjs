import test from "node:test";
import assert from "node:assert/strict";

import {
  startVlBackendCredentialSync,
  stopVlBackendCredentialSync,
  runVlBackendCredentialRoundNow,
  resetVlBackendCredentialStateForTest,
} from "./vl-backend-credentials.mjs";

const CONFIG_KEYS = ["MOBILEWORK_VL_APPID", "MOBILEWORK_VL_APPKEY"];

/** 可编程桩依赖；calls 记录请求与退避，供断言契约与节奏。 */
function stubDeps(over = {}) {
  const calls = { fetch: [], sleeps: [], decrypt: [] };
  const fetchImpl = over.fetchImpl ?? (async () => jsonResponse({ code: 200, data: { requestId: "req-1" } }));
  const deps = {
    tokenResolver: over.tokenResolver ?? (async () => "token-1"),
    resolveUrl: over.resolveUrl ?? (() => "http://gateway.test/resolve"),
    newRequestId: over.newRequestId ?? (() => "req-1"),
    decrypt: over.decrypt ?? ((token, requestId, data) => {
      calls.decrypt.push({ token, requestId, data });
      return { MOBILEWORK_VL_APPID: "app-x", MOBILEWORK_VL_APPKEY: "key-x" };
    }),
    sleep: async (ms) => { calls.sleeps.push(ms); },
    log: { info: () => {}, warn: () => {} },
    fetchImpl: async (url, init) => {
      calls.fetch.push({ url, init });
      return fetchImpl(url, init);
    },
  };
  return { deps, calls };
}

/** @param {{ status?: number, headers?: { get: (name: string) => string | null } }} [options] */
function jsonResponse(body, options = {}) {
  const { status = 200, headers } = options;
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    headers: headers ?? { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

test("成功路径：登录态拉取并注册，请求体与解密入参契约正确", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({
    fetchImpl: async () => jsonResponse({ code: 200, data: { requestId: "req-1", encryptedConfig: { version: 1 } } }),
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0], { appId: "app-x", appKey: "key-x" });
  assert.equal(calls.fetch.length, 1);
  const { url, init } = calls.fetch[0];
  assert.equal(url, "http://gateway.test/resolve");
  assert.equal(init.method, "POST");
  const body = JSON.parse(init.body);
  assert.equal(body.token, "token-1");
  assert.equal(body.requestId, "req-1");
  assert.equal(body.configType, "skill");
  assert.equal(body.moduleName, "mobilework_vl");
  assert.deepEqual(body.configKey, CONFIG_KEYS);
  // 解密钥 = 请求 token，AAD 绑定 = 本次 requestId，data 原样透传。
  assert.equal(calls.decrypt.length, 1);
  assert.equal(calls.decrypt[0].token, "token-1");
  assert.equal(calls.decrypt[0].requestId, "req-1");
  assert.deepEqual(calls.decrypt[0].data, { requestId: "req-1", encryptedConfig: { version: 1 } });
});

test("未登录：整轮跳过，不发请求", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({ tokenResolver: async () => "" });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 0);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("网关地址未派生：跳过本轮", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({ resolveUrl: () => null });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 0);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("网络抖动：两次退避重试后成功", async () => {
  resetVlBackendCredentialStateForTest();
  let attempts = 0;
  const { deps, calls } = stubDeps({
    fetchImpl: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("network jitter");
      return jsonResponse({ code: 200, data: { requestId: "req-1" } });
    },
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 3);
  assert.deepEqual(calls.sleeps, [1000, 3000]);
  assert.equal(registered.length, 1);
});

test("三次尝试全部失败：不注册，等下一轮循环", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({
    fetchImpl: async () => { throw new Error("network down"); },
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 3);
  assert.deepEqual(calls.sleeps, [1000, 3000]);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("token 失效（HTTP 401）：本轮不做站内重试", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({
    fetchImpl: async () => jsonResponse({ code: 401, message: "授权失效" }, { status: 401 }),
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 1);
  assert.deepEqual(calls.sleeps, []);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("业务码 401（HTTP 200）：同样只试一次", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps, calls } = stubDeps({
    fetchImpl: async () => jsonResponse({ code: 401, message: "授权失效，请重新登录", data: null }),
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 1);
  assert.deepEqual(calls.sleeps, []);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("解密失败或键集合不符或空值：按可重试失败处理", async () => {
  for (const decrypt of [
    () => { throw new Error("CONFIG_DECRYPT_FAILED"); },
    () => ({ MOBILEWORK_VL_APPID: "app-x" }),
    () => ({ MOBILEWORK_VL_APPID: "app-x", MOBILEWORK_VL_APPKEY: "key-x", EXTRA: "1" }),
    () => ({ MOBILEWORK_VL_APPID: "", MOBILEWORK_VL_APPKEY: "key-x" }),
  ]) {
    resetVlBackendCredentialStateForTest();
    const { deps, calls } = stubDeps({ decrypt });
    const registered = [];
    startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
    await runVlBackendCredentialRoundNow();
    assert.equal(calls.fetch.length, 3, "坏响应要按网络抖动一样站内重试");
    assert.equal(registered.length, 0);
    stopVlBackendCredentialSync();
  }
});

test("周期循环：首轮失败后由定时器补拉成功并停止", async () => {
  resetVlBackendCredentialStateForTest();
  const previousInterval = process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS;
  process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS = "15";
  try {
    let attempts = 0;
    const { deps } = stubDeps({
      fetchImpl: async () => {
        attempts += 1;
        // 第一轮 3 次全失败；下一轮（定时器触发）成功。
        if (attempts <= 3) throw new Error("network down");
        return jsonResponse({ code: 200, data: { requestId: "req-1" } });
      },
    });
    const registered = [];
    startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
    await runVlBackendCredentialRoundNow();
    assert.equal(registered.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(registered.length, 1);
    assert.deepEqual(registered[0], { appId: "app-x", appKey: "key-x" });
    // 成功后循环停止：再等一个周期也不应有新请求。
    const fetchCount = attempts;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(attempts, fetchCount);
  } finally {
    if (previousInterval === undefined) delete process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS;
    else process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS = previousInterval;
    stopVlBackendCredentialSync();
  }
});

test("单飞：并发触发只跑一轮", async () => {
  resetVlBackendCredentialStateForTest();
  let inFlight = 0;
  const { deps, calls } = stubDeps({
    fetchImpl: async () => {
      inFlight += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return jsonResponse({ code: 200, data: { requestId: "req-1" } });
    },
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  const [a, b] = [runVlBackendCredentialRoundNow(), runVlBackendCredentialRoundNow()];
  assert.equal(await a, true);
  assert.equal(await b, true);
  assert.equal(inFlight, 0);
  assert.equal(calls.fetch.length, 1);
  assert.equal(registered.length, 1);
});

test("stop：停掉的循环不再触发", async () => {
  resetVlBackendCredentialStateForTest();
  const previousInterval = process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS;
  process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS = "15";
  try {
    const { deps, calls } = stubDeps({
      fetchImpl: async () => { throw new Error("network down"); },
    });
    const registered = [];
    startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
    await runVlBackendCredentialRoundNow();
    stopVlBackendCredentialSync();
    const count = calls.fetch.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(calls.fetch.length, count);
  } finally {
    if (previousInterval === undefined) delete process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS;
    else process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS = previousInterval;
  }
});

test("登录重启：循环死后由再次 start 重新武装并注册（登出→登录补拉失败场景）", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps: deadDeps } = stubDeps({
    fetchImpl: async () => { throw new Error("network down"); },
  });
  const registered = [];
  const register = (credentials) => registered.push(credentials);
  startVlBackendCredentialSync(register, deadDeps);
  await runVlBackendCredentialRoundNow();
  assert.equal(registered.length, 0);
  // 登录点：start 幂等地重新武装（立即一轮）。
  const { deps: liveDeps } = stubDeps();
  startVlBackendCredentialSync(register, liveDeps);
  await runVlBackendCredentialRoundNow();
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0], { appId: "app-x", appKey: "key-x" });
});

test("强制刷新：值变化才重注册，失败保留旧凭据", async () => {
  resetVlBackendCredentialStateForTest();
  let appId = "app-old";
  const { deps } = stubDeps({
    decrypt: () => ({ MOBILEWORK_VL_APPID: appId, MOBILEWORK_VL_APPKEY: "key-x" }),
  });
  const registered = [];
  const register = (credentials) => registered.push({ ...credentials });
  startVlBackendCredentialSync(register, deps);
  await runVlBackendCredentialRoundNow();
  assert.deepEqual(registered, [{ appId: "app-old", appKey: "key-x" }]);
  // 云端轮换后：强制刷新拿到新值并重注册。
  appId = "app-new";
  assert.equal(await runVlBackendCredentialRoundNow({ force: true }), true);
  assert.deepEqual(registered[1], { appId: "app-new", appKey: "key-x" });
  // 刷新失败（解密坏）：返回 false，旧凭据保留、不重注册。
  const broken = stubDeps({ decrypt: () => { throw new Error("CONFIG_DECRYPT_FAILED"); } });
  assert.equal(await runVlBackendCredentialRoundNow({ force: true, ...broken.deps }), false);
  assert.equal(registered.length, 2);
  // 非 force 的常规轮次被旧凭据短路，不发请求。
  const countAfter = broken.calls.fetch.length;
  assert.equal(await runVlBackendCredentialRoundNow(), true);
  assert.equal(broken.calls.fetch.length, countAfter);
});

test("确定性失败（403 无权限 / 404 未配置）不做站内重试", async () => {
  for (const fetchImpl of [
    async () => jsonResponse({ code: 404, message: "未配置" }, { status: 404 }),
    async () => jsonResponse({ code: 403, message: "无权限" }, { status: 403 }),
    async () => jsonResponse({ code: 404, message: "not configured", data: null }),
  ]) {
    resetVlBackendCredentialStateForTest();
    const { deps, calls } = stubDeps({ fetchImpl });
    const registered = [];
    startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
    await runVlBackendCredentialRoundNow();
    assert.equal(calls.fetch.length, 1, "确定性失败只应请求一次");
    assert.deepEqual(calls.sleeps, []);
    assert.equal(registered.length, 0);
    stopVlBackendCredentialSync();
  }
});

test("超大响应体：不解析，单次尝试", async () => {
  resetVlBackendCredentialStateForTest();
  const oversized = 600 * 1024;
  const { deps, calls } = stubDeps({
    fetchImpl: async () => jsonResponse({}, {
      headers: { get: (name) => (name === "content-length" ? String(oversized) : null) },
    }),
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  await runVlBackendCredentialRoundNow();
  assert.equal(calls.fetch.length, 1);
  assert.deepEqual(calls.sleeps, []);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});

test("token 解析异常：按本轮失败处理，不产生未处理 rejection", async () => {
  resetVlBackendCredentialStateForTest();
  const { deps } = stubDeps({
    tokenResolver: async () => { throw new Error("session corrupt"); },
  });
  const registered = [];
  startVlBackendCredentialSync((credentials) => registered.push(credentials), deps);
  assert.equal(await runVlBackendCredentialRoundNow(), false);
  assert.equal(registered.length, 0);
  stopVlBackendCredentialSync();
});
