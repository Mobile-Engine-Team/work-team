import test from "node:test";
import assert from "node:assert/strict";
import { encrypted } from "./test-support/cloud-config-response.mjs";
import { MAF_CONFIG_KEYS, MAF_OPTIONAL_CONFIG_KEYS, MAF_SCREENING_CONFIG_KEYS, DEFAULT_MAF_SCREENING } from "@openwork/maf-shield/host-contract";
import { createMafCredentials } from "./maf-credentials.mjs";

/** 云端只下发总开关 + 完整旁路检测地址 + 可选类别开关；旧 APP_ID/API_KEY 已退役。 */
const values = { MAF_ENABLED: "true", MAF_URL: "https://maf.test/maf/chat/completions" };
/** @param {Record<string, string>} body @param {Record<string, string>} [config] */
function response(body, config = values) {
  return Response.json({ code: 200, data: encrypted(body.token, body.requestId, config) });
}
function fixture(overrides = {}) {
  const requests = [], warnings = [];
  let generation = 1;
  const manager = createMafCredentials({
    getGeneration: () => generation, tokenResolver: async () => `token-${generation}`,
    resolveUrl: () => "https://gateway.test/resolve", warn: message => warnings.push(message),
    // 测试不等真实退避、不让墙钟耗尽重试预算。
    retryDelaysMs: [0, 0, 0], now: () => 0,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body)); requests.push(body); return response(body);
    }, ...overrides,
  });
  return { manager, requests, warnings, changeIdentity() { generation++; manager.clear(); } };
}

test("旧云端缺省、空值与部分下发均默认开启，显式关闭按类别生效", async () => {
  for (const key of MAF_OPTIONAL_CONFIG_KEYS) {
    for (const value of [undefined, null, "", "false", "0", "FALSE", "true", "1"]) {
      const config = { ...values, ...(value === undefined ? {} : { [key]: value }) };
      const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), config) });
      const result = await f.manager.resolve();
      assert.ok(result);
      const closed = ["false", "0", "FALSE"].includes(value);
      assert.equal(Object.values(result.screening).filter(v => !v).length, closed ? 1 : 0);
      assert.deepEqual(f.warnings, []);
    }
  }
});

test("输入/工具/终稿非法值仍拒绝配置；必需项只剩 MAF_ENABLED 与 MAF_URL", async () => {
  for (const key of MAF_OPTIONAL_CONFIG_KEYS) {
    if (key === MAF_SCREENING_CONFIG_KEYS.streamOutput) continue;
    const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), { ...values, [key]: "off" }) });
    assert.equal(await f.manager.resolve(), null);
  }
  for (const key of ["MAF_ENABLED", "MAF_URL"]) {
    const config = { ...values };
    delete config[key];
    const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), config) });
    assert.equal(await f.manager.resolve(), null);
  }
});

test("MAF_STREAM_OUTPUT_ENABLED 放宽解析：非法值只影响该面且不拖垮配置", async () => {
  const key = MAF_SCREENING_CONFIG_KEYS.streamOutput;
  for (const value of ["off", "unknown", ""]) {
    const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), { ...values, [key]: value }) });
    const config = await f.manager.resolve();
    // 空值在协议层就被当作「未下发」；非空非法值按关闭处理，其余面保持开启。
    if (value === "") {
      assert.deepEqual(config.screening, DEFAULT_MAF_SCREENING);
    } else {
      assert.deepEqual(config.screening, { ...DEFAULT_MAF_SCREENING, streamOutput: false });
    }
    assert.deepEqual(f.warnings, []);
  }
});

test("登录主动预取与首次审核共享请求；解密后两种送检面复用同一配置", async () => {
  const f = fixture();
  assert.deepEqual(await Promise.all([f.manager.prefetch(), f.manager.prefetch()]), [true, true]);
  const config = await f.manager.resolve();
  assert.deepEqual(config, { enabled: true, url: values.MAF_URL, screening: DEFAULT_MAF_SCREENING });
  assert.equal(await f.manager.resolve(), config);
  assert.equal(f.requests.length, 1);
  const body = f.requests[0];
  assert.deepEqual(body, { token: "token-1", requestId: body.requestId, configType: "skill", moduleName: "mobilework-maf", configKey: [...MAF_CONFIG_KEYS] });
  assert.match(body.requestId, /^[a-f0-9-]{36}$/);
  f.changeIdentity();
  await f.manager.prefetch();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].token, "token-2");
});

test("MAF_URL 是完整接口地址：原样使用并去掉尾斜杠，不再拼 /v2/moderate", async () => {
  const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), {
    ...values, MAF_URL: "https://maf.test/maf/chat/completions///",
  }) });
  assert.equal((await f.manager.resolve()).url, "https://maf.test/maf/chat/completions");
});

test("可重试失败在本次拉取内静默重试并成功，不把失败留给下一次送检", async () => {
  let calls = 0;
  const f = fixture({ fetchImpl: async (_url, init) => {
    if (++calls === 1) throw new Error("transient");
    return response(JSON.parse(String(init.body)));
  } });
  assert.equal(await f.manager.prefetch(), true);
  assert.equal(calls, 2);
  assert.equal((await f.manager.resolve()).url, values.MAF_URL);
  assert.equal(f.warnings.length, 0);
});

test("未登录不请求；首发 + 3 次重试全失败才放弃，且不冒充 mock 或关闭审核；后续请求可恢复", async () => {
  const anonymous = fixture({ tokenResolver: async () => "" });
  assert.equal(await anonymous.manager.resolve(), null);
  assert.equal(anonymous.requests.length, 0);
  let calls = 0;
  const f = fixture({ fetchImpl: async (_url, init) => {
    if (++calls <= 4) throw new Error("do-not-log-token");
    return response(JSON.parse(String(init.body)));
  } });
  assert.equal(await f.manager.prefetch(), false);
  assert.equal(calls, 4);
  assert.equal(f.warnings.length, 1);
  assert.doesNotMatch(f.warnings.join(), /do-not-log-token/);
  assert.equal((await f.manager.resolve()).enabled, true);
  assert.equal(calls, 5);
});

test("确定性失败只拉一次：4xx 与不合法配置都不空转重试", async () => {
  let calls = 0;
  const rejected = fixture({ fetchImpl: async () => { calls++; return new Response("", { status: 404 }); } });
  assert.equal(await rejected.manager.prefetch(), false);
  assert.equal(calls, 1);
  assert.equal(rejected.warnings.length, 1);
  let badCalls = 0;
  const bad = fixture({ fetchImpl: async (_url, init) => {
    badCalls++;
    return response(JSON.parse(String(init.body)), { ...values, MAF_URL: "file:///secret" });
  } });
  assert.equal(await bad.manager.resolve(), null);
  assert.equal(badCalls, 1);
});

test("重试预算耗尽后不再发起新尝试（网关黑洞不拖成 4×超时）", async () => {
  let calls = 0;
  const f = fixture({ retryBudgetMs: 0, fetchImpl: async () => { calls++; throw new Error("hang"); } });
  assert.equal(await f.manager.prefetch(), false);
  assert.equal(calls, 1);
});

test("换号取消旧请求，旧登录迟到响应不覆盖新配置", async () => {
  /** @type {() => void} */
  let finishOld = () => { throw new Error("旧请求未开始"); };
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  /** @type {{ signal?: AbortSignal }} */
  const oldRequest = {};
  const nextUrl = "https://maf-new.test/maf/chat/completions";
  const f = fixture({ fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init.body));
    if (body.token === "token-1") {
      oldRequest.signal = init.signal; started();
      return new Promise(resolve => { finishOld = () => resolve(response(body)); });
    }
    return response(body, { ...values, MAF_URL: nextUrl });
  } });
  const old = f.manager.resolve();
  await ready;
  f.changeIdentity();
  assert.equal(oldRequest.signal?.aborted, true);
  assert.equal((await f.manager.resolve()).url, nextUrl);
  finishOld();
  assert.equal(await old, null);
  assert.equal((await f.manager.resolve()).url, nextUrl);
});

test("同一次登录 token 刷新仍使用请求快照解密，恢复登录重新预取", async () => {
  let token = "old-token";
  const f = fixture({ tokenResolver: async () => token, fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init.body)); token = "refreshed-token"; return response(body);
  } });
  assert.equal(await f.manager.prefetch(), true);
  assert.equal((await f.manager.resolve()).url, values.MAF_URL);
  f.changeIdentity();
  assert.equal(await f.manager.prefetch(), true);
});

test("协议篡改、缺键、无效开关或地址均拒绝；明确关闭可缓存", async () => {
  for (const config of [ { ...values, MAF_ENABLED: "" }, { ...values, MAF_ENABLED: "off" },
    { ...values, MAF_URL: "file:///secret" }, { ...values, MAF_URL: "https://u:p@maf.test" },
    { ...values, MAF_URL: "https://maf.test/maf/chat/completions?x=1" },
    { ...values, unexpected: "key" }, {} ]) {
    const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), config) });
    assert.equal(await f.manager.resolve(), null);
  }
  const bad = fixture({ fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init.body)); return response({ ...body, token: "wrong-token" });
  } });
  assert.equal(await bad.manager.resolve(), null);
  for (const enabled of ["false", "0", "FALSE"]) {
    const f = fixture({ fetchImpl: async (_url, init) => response(JSON.parse(String(init.body)), { ...values, MAF_ENABLED: enabled }) });
    assert.equal((await f.manager.resolve()).enabled, false);
  }
});
