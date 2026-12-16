import test from "node:test";
import assert from "node:assert/strict";
import { MODEL_POLICY_DEFINITIONS, MODEL_POLICY_IDS } from "@openwork/types/model-policy-contract";
import { encrypted } from "./test-support/cloud-config-response.mjs";
import { createCloudModelPolicies } from "./cloud-model-policies.mjs";

const policyId = MODEL_POLICY_IDS.autoRouterAllowedModels;
const allowedModels = Object.freeze(["jiutian/jiutian-lan-236b", "deepseek/deepseek-v4-flash"]);
const values = { ALLOWED_MODELS: JSON.stringify(allowedModels) };

/** @typedef {{ token: string, requestId: string, configType: string, moduleName: string, configKey: string[] }} CloudRequestBody */

/**
 * @param {CloudRequestBody} body
 * @param {Record<string, string>} [config]
 */
function response(body, config = values) {
  return Response.json({ code: 200, data: encrypted(body.token, body.requestId, config) });
}

/**
 * @param {{
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
 *   tokenResolver?: () => Promise<string>,
 *   resolveUrl?: () => string | null,
 *   retryBudgetMs?: number,
 * }} [overrides]
 */
function fixture(overrides = {}) {
  /** @type {CloudRequestBody[]} */
  const requests = [];
  /** @type {string[]} */
  const warnings = [];
  let generation = 1;
  const manager = createCloudModelPolicies({
    getGeneration: () => generation,
    tokenResolver: async () => `token-${generation}`,
    resolveUrl: () => "https://gateway.test/resolve",
    warn: (message) => warnings.push(message),
    // 测试不等真实退避、不让墙钟耗尽重试预算。
    retryDelaysMs: [0, 0, 0],
    now: () => 0,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      return response(body);
    },
    ...overrides,
  });
  return {
    manager,
    requests,
    warnings,
    changeIdentity() {
      generation += 1;
      manager.clear();
    },
  };
}

test("启动预取覆盖全部已登记策略，并与发送前补拉共享同一在途请求", async () => {
  const f = fixture();
  const startup = f.manager.prefetchAll();
  // 预取尚未返回时发送前的补拉必须复用同一个在途请求，不能重复出网。
  const sendBeforeReady = f.manager.prefetch(policyId);
  assert.deepEqual(await Promise.all([startup, sendBeforeReady]), [[true], true]);
  const policyCount = Object.keys(MODEL_POLICY_DEFINITIONS).length;
  assert.equal(f.requests.length, policyCount);
  const body = f.requests[0];
  assert.deepEqual(body, {
    token: "token-1",
    requestId: body.requestId,
    configType: "skill",
    moduleName: "mobilework-models",
    configKey: ["ALLOWED_MODELS"],
  });
  assert.match(body.requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(f.manager.peek(policyId), allowedModels);
  // 已缓存后再次预取（下次发送/下一次启动触发）不重复出网。
  assert.deepEqual(await f.manager.prefetchAll(), [true]);
  assert.equal(f.requests.length, policyCount);
});

test("可重试失败在本次拉取内静默重试并成功，不把失败留给下一次发送", async () => {
  let calls = 0;
  const f = fixture({
    fetchImpl: async (_url, init) => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
      const body = JSON.parse(String(init?.body));
      return response(body);
    },
  });
  assert.equal(await f.manager.prefetch(policyId), true);
  assert.equal(calls, 2);
  assert.deepEqual(f.manager.peek(policyId), allowedModels);
  assert.deepEqual(f.warnings, []);
});

test("首发 + 3 次重试全失败才放弃；诊断不落异常文本，下一次发送可补拉恢复", async () => {
  let calls = 0;
  const f = fixture({
    fetchImpl: async (_url, init) => {
      calls += 1;
      if (calls <= 4) throw new Error("do-not-log-token");
      const body = JSON.parse(String(init?.body));
      return response(body);
    },
  });
  assert.equal(await f.manager.prefetch(policyId), false);
  assert.equal(calls, 4);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /^\[model-policy\] auto-router-allowed-models 云端配置获取失败/);
  assert.doesNotMatch(f.warnings.join(), /do-not-log-token/);
  assert.equal(f.manager.peek(policyId), null);
  // 失败不缓存：下一次发送前的补拉会真正重试并恢复。
  assert.equal(await f.manager.prefetch(policyId), true);
  assert.equal(calls, 5);
  assert.deepEqual(f.manager.peek(policyId), allowedModels);
  assert.equal(f.warnings.length, 1);
});

test("确定性失败只拉一次：401/403/404 与非法云端值都不空转重试", async () => {
  for (const status of [401, 403, 404]) {
    let calls = 0;
    const f = fixture({
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status });
      },
    });
    assert.equal(await f.manager.prefetch(policyId), false);
    assert.equal(calls, 1, `${status} 属确定性失败，不应重试`);
    assert.equal(f.manager.peek(policyId), null);
    assert.equal(f.warnings.length, 1);
  }
  for (const ALLOWED_MODELS of ['["not-a-model-ref"]', '["a/b",]', "a/b"]) {
    let calls = 0;
    const f = fixture({
      fetchImpl: async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body));
        return response(body, { ALLOWED_MODELS });
      },
    });
    assert.equal(await f.manager.prefetch(policyId), false);
    assert.equal(calls, 1, `非法值 ${ALLOWED_MODELS} 属确定性失败，不应重试`);
    assert.equal(f.manager.peek(policyId), null);
    assert.equal(f.warnings.length, 1);
  }
});

test("重试预算耗尽后不再发起新尝试（网关黑洞不拖成 4×超时）", async () => {
  let calls = 0;
  const f = fixture({
    retryBudgetMs: 0,
    fetchImpl: async () => {
      calls += 1;
      throw new Error("hang");
    },
  });
  assert.equal(await f.manager.prefetch(policyId), false);
  assert.equal(calls, 1);
});

test("未登录不请求；本地解析不出地址不重试且只告警一次", async () => {
  const anonymous = fixture({ tokenResolver: async () => "" });
  assert.equal(await anonymous.manager.prefetch(policyId), false);
  assert.equal(anonymous.requests.length, 0);
  assert.deepEqual(anonymous.warnings, []);

  let calls = 0;
  const noUrl = fixture({
    resolveUrl: () => null,
    fetchImpl: async () => {
      calls += 1;
      throw new Error("不应出网");
    },
  });
  assert.equal(await noUrl.manager.prefetch(policyId), false);
  assert.equal(calls, 0);
  assert.equal(noUrl.warnings.length, 1);
  assert.match(noUrl.warnings[0], /^\[model-policy\] auto-router-allowed-models /);
});

test("换号取消旧请求，旧身份的迟到响应不覆盖新缓存", async () => {
  /** @type {() => void} */
  let finishOld = () => {
    throw new Error("旧请求未开始");
  };
  /** @type {() => void} */
  let markStarted = () => {};
  const ready = new Promise((resolve) => {
    markStarted = () => {
      resolve(undefined);
    };
  });
  /** @type {{ signal?: AbortSignal }} */
  const oldRequest = {};
  const f = fixture({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.token === "token-1") {
        oldRequest.signal = init?.signal ?? undefined;
        markStarted();
        return new Promise((resolve) => {
          finishOld = () => {
            resolve(response(body, { ALLOWED_MODELS: '["old/model"]' }));
          };
        });
      }
      return response(body, { ALLOWED_MODELS: '["new/model"]' });
    },
  });
  const old = f.manager.prefetch(policyId);
  await ready;
  f.changeIdentity();
  assert.equal(oldRequest.signal?.aborted, true);
  assert.equal(await f.manager.prefetch(policyId), true);
  assert.deepEqual(f.manager.peek(policyId), ["new/model"]);
  finishOld();
  assert.equal(await old, false);
  assert.deepEqual(f.manager.peek(policyId), ["new/model"]);
});

test("peek 只读缓存绝不触发网络；清空后返回 null", async () => {
  const f = fixture();
  assert.equal(f.manager.peek(policyId), null);
  assert.equal(f.manager.peek("unknown-policy"), null);
  assert.equal(f.requests.length, 0);
  assert.equal(await f.manager.prefetch(policyId), true);
  const cached = f.manager.peek(policyId);
  assert.deepEqual(cached, allowedModels);
  assert.equal(f.manager.peek(policyId), cached);
  assert.equal(f.requests.length, 1);
  f.changeIdentity();
  assert.equal(f.manager.peek(policyId), null);
  assert.equal(f.requests.length, 1);
});

test("未知策略不请求网络、不占缓存、不告警", async () => {
  const f = fixture();
  assert.equal(await f.manager.prefetch("unknown-policy"), false);
  assert.equal(await f.manager.prefetch(""), false);
  assert.equal(f.requests.length, 0);
  assert.equal(f.manager.peek("unknown-policy"), null);
  assert.deepEqual(f.warnings, []);
});
