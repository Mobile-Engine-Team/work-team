import { readContextUsage } from "./context-usage.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer, ServerResponse } from "node:http";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AUTO_MODEL_ID,
  AUTO_PROVIDER_ID,
  AUTO_TARGET_MODEL_ID,
  AUTO_TARGET_PROVIDER_ID,
} from "@openwork/mobilework-paths/constants";
import { MOBILEWORK_MODEL_ERROR_DEFINITIONS } from "@openwork/types/model-errors";
import {
  GATEWAY_INTERNAL_KIND_HEADER,
  GATEWAY_MEMORY_CURATION_REQ_PROMPT,
  GATEWAY_OWN_MSG_ID_HEADER,
  GATEWAY_PARENT_MSG_ID_HEADER,
  GATEWAY_REQ_PROMPT_HEADER,
  truncateGatewayReqPrompt,
} from "@openwork/types/reporting";

import { initModelTraceRegistry } from "./model-trace-registry.mjs";
import {
  createThinkRewriter,
  extractCacheUsage,
  getRecentModelProxyStreamOutcomes,
  resolveLastGatewayModelCallId,
  __rememberGatewayModelCallForTest,
  __resetLastGatewayModelCallsForTest,
  injectMomaModerationFlag,
  injectMomaAutoRouterPlugin,
  MOMA_AUTO_ROUTER_PLUGIN,
  rewriteAutoRequestBody,
  rewriteSseChunk,
  pipeUpstream,
  startModelProxy,
  stopModelProxy,
  hydrateFromStore,
  upsertProxyProvider,
  removeProxyProvider,
  proxyBaseUrl,
  setAutoRouterAllowedModelsResolver,
  setGatewayTokenResolver,
  __setProxyTimeoutsForTest,
  __resetProxyTimeoutsForTest,
  __setMoma507RetryForTest,
  __resetMoma507RetryForTest,
  __resetReqPromptTurnsForTest,
} from "./model-proxy.mjs";

// Direct MoMA selection keeps its own provider identity.
const MOMA_AUTO_DIRECT_MODEL_ID = "moma/auto";

function collectWrites() {
  const chunks = [];
  return {
    res: {
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
        return true;
      },
      end() {},
      on() {},
      destroy() {},
    },
    text: () => chunks.join(""),
  };
}

/** 把 SSE 正文解析回 [{ data }] 事件序列，便于断言。 */
function parseEvents(text) {
  return text
    .split(/\r?\n\r?\n/)
    .filter((event) => event.trim())
    .flatMap((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim()),
    );
}

describe("rewriteAutoRequestBody", () => {
  it("rewrites only the model field for a valid Auto request", () => {
    const original = Buffer.from(JSON.stringify({
      model: "auto",
      messages: [{ role: "user", content: "hello" }],
      stream: true,
    }));

    const result = rewriteAutoRequestBody(original, AUTO_TARGET_MODEL_ID);

    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(result.body.toString("utf8")), {
      model: AUTO_TARGET_MODEL_ID,
      messages: [{ role: "user", content: "hello" }],
      stream: true,
    });
    assert.equal(JSON.parse(original.toString("utf8")).model, "auto");
  });

  it("rejects malformed or forged Auto payloads", () => {
    for (const body of ["{", "[]", "{}", JSON.stringify({ model: "dsv4" })]) {
      const result = rewriteAutoRequestBody(Buffer.from(body), AUTO_TARGET_MODEL_ID);
      assert.equal(result.ok, false, body);
      assert.equal(
        result.errorCode,
        MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
        body,
      );
    }
  });

  it("returns the exact original Buffer for ordinary providers", () => {
    const original = Buffer.from('{  "model" : "manual-model", "messages" : [] }');
    const result = rewriteAutoRequestBody(original, undefined);

    assert.equal(result.ok, true);
    assert.strictEqual(result.body, original);
  });
});

describe("injectMomaAutoRouterPlugin", () => {
  it("adds the gateway candidates after auto rewrite and for direct selection", () => {
    for (const auto of [true, false]) {
      const body = Buffer.from(JSON.stringify({ model: auto ? "auto" : AUTO_TARGET_MODEL_ID, messages: [], stream: true }));
      const rewritten = rewriteAutoRequestBody(body, auto ? AUTO_TARGET_MODEL_ID : undefined);
      const outgoing = JSON.parse(injectMomaAutoRouterPlugin(rewritten.body, AUTO_TARGET_MODEL_ID));
      assert.equal(outgoing.model, AUTO_TARGET_MODEL_ID);
      assert.equal(outgoing.stream, true);
      assert.deepEqual(outgoing.plugins, [{ id: "auto-router", allowed_models: [
        "jiutian/jiutian-lan-236b", "deepseek/deepseek-v4-flash", "z.ai/glm-5.2",
      ] }]);
    }
  });
  it("preserves other plugins and replaces an existing router without duplication", () => {
    const body = Buffer.from(JSON.stringify({ plugins: [{ id: "other" }, { id: "auto-router", allowed_models: ["old"] }] }));
    const once = injectMomaAutoRouterPlugin(body, AUTO_TARGET_MODEL_ID);
    assert.deepEqual(JSON.parse(once).plugins[0], { id: "other" });
    assert.equal(JSON.parse(once).plugins.length, 2);
    assert.deepEqual(injectMomaAutoRouterPlugin(once, AUTO_TARGET_MODEL_ID), once);
  });
  it("leaves VIP alternative targets and legacy auto untouched", () => {
    const body = Buffer.from('{ "messages": [] }');
    for (const model of ["GLM5.2", "moma/auto", "moma/dsv4"]) {
      assert.strictEqual(injectMomaAutoRouterPlugin(body, model), body);
    }
  });
  it("uses an explicit candidate list instead of the built-in fallback", () => {
    const body = Buffer.from(JSON.stringify({ model: AUTO_TARGET_MODEL_ID, messages: [], stream: true }));
    const outgoing = JSON.parse(injectMomaAutoRouterPlugin(
      body,
      AUTO_TARGET_MODEL_ID,
      ["cloud/deepseek-v5", "cloud/glm-6"],
    ));
    assert.deepEqual(outgoing.plugins, [{
      id: "auto-router",
      allowed_models: ["cloud/deepseek-v5", "cloud/glm-6"],
    }]);
  });
  it("falls back to the built-in candidates for invalid explicit lists", () => {
    const body = Buffer.from(JSON.stringify({ model: AUTO_TARGET_MODEL_ID, messages: [] }));
    const invalidLists = [undefined, null, [], "cloud/deepseek-v5", [""], [42], ["cloud/deepseek-v5", null]];
    for (const invalid of invalidLists) {
      const outgoing = JSON.parse(
        injectMomaAutoRouterPlugin(body, AUTO_TARGET_MODEL_ID, invalid),
      );
      assert.deepEqual(
        outgoing.plugins,
        [{ id: MOMA_AUTO_ROUTER_PLUGIN.id, allowed_models: MOMA_AUTO_ROUTER_PLUGIN.allowed_models }],
        `非法候选清单必须回退内置清单：${JSON.stringify(invalid)}`,
      );
    }
  });
});

describe("injectMomaModerationFlag", () => {
  it("preserves the automatic route policy after the gateway rename", () => {
    assert.equal(AUTO_TARGET_MODEL_ID, "moma/coding-auto");
    const request = Buffer.from(JSON.stringify({ model: "auto", messages: [] }));
    const rewritten = rewriteAutoRequestBody(request, AUTO_TARGET_MODEL_ID);
    assert.equal(rewritten.ok, true);
    const outgoing = JSON.parse(injectMomaModerationFlag(rewritten.body, rewritten.effectiveModelId));
    assert.equal(outgoing.model, "moma/coding-auto");
    assert.equal(outgoing.enable_moderation, false);
  });
  // Moderation policy is tied to this gateway model route.
  const MOMA_AUTO = "moma/auto";

  it("adds enable_moderation:false only for moma/auto", () => {
    const original = Buffer.from(JSON.stringify({
      model: MOMA_AUTO,
      messages: [{ role: "user", content: "你能做什么" }],
      stream: true,
    }));

    const injected = injectMomaModerationFlag(original, MOMA_AUTO);

    assert.deepEqual(JSON.parse(injected.toString("utf8")), {
      model: MOMA_AUTO,
      messages: [{ role: "user", content: "你能做什么" }],
      stream: true,
      enable_moderation: false,
    });
    assert.equal(JSON.parse(original.toString("utf8")).enable_moderation, undefined);
  });

  it("adds enable_moderation:false for moma gateway entries (authType BEARER_TOKEN)", () => {
    // 九天直选：provider moma-jiutian-lan-35b，body model 为目录 modelName。
    const jiutian = Buffer.from(JSON.stringify({
      model: "jiutian-lan-35b",
      messages: [{ role: "user", content: "你能做什么" }],
      stream: true,
    }));
    const momaEntry = { type: "gateway", upstreamUrl: "https://gw/chat/completions", moma: true };
    const injected = injectMomaModerationFlag(jiutian, "jiutian-lan-35b", momaEntry);
    assert.equal(JSON.parse(injected.toString("utf8")).enable_moderation, false);

    // auto 路由到 moma 目标：auto 条目继承目标 auth → 同样带 moma 标志。
    const autoRequest = Buffer.from(JSON.stringify({ model: "auto", messages: [] }));
    const autoEntry = {
      type: "gateway",
      upstreamUrl: "https://gw/chat/completions",
      moma: true,
      autoTargetModelId: "deepseek-v4-flash",
      autoTargetProviderId: "moma-dsv4",
    };
    const rewritten = rewriteAutoRequestBody(autoRequest, autoEntry.autoTargetModelId);
    assert.equal(rewritten.ok, true);
    assert.equal(
      JSON.parse(injectMomaModerationFlag(rewritten.body, rewritten.effectiveModelId, autoEntry).toString("utf8"))
        .enable_moderation,
      false,
    );
  });

  it("returns the exact original Buffer for non-moma entries and models", () => {
    // 聚智（PANZHI 目录 → gateway 条目但无 moma 标志）与无条目模型都不注入。
    const juzhiEntry = { type: "gateway", upstreamUrl: "https://gw", appId: "a", appKey: "k" };
    const original = Buffer.from(JSON.stringify({
      model: "GLM5.2",
      messages: [],
      stream: true,
    }));
    assert.strictEqual(injectMomaModerationFlag(original, "GLM5.2", juzhiEntry), original);
    assert.strictEqual(injectMomaModerationFlag(original, "dsv4"), original);
  });

  it("keeps an already-disabled flag without rewriting the Buffer", () => {
    const original = Buffer.from(JSON.stringify({
      model: MOMA_AUTO,
      enable_moderation: false,
    }));

    const result = injectMomaModerationFlag(original, MOMA_AUTO);
    assert.strictEqual(result, original);
  });
});

describe("createThinkRewriter", () => {
  it("passes plain text through as content", () => {
    const rw = createThinkRewriter();
    assert.deepEqual(rw.feed("你好，世界"), [{ field: "content", text: "你好，世界" }]);
    assert.deepEqual(rw.flush(), []);
  });

  it("moves a full <think> block into reasoning_content", () => {
    const rw = createThinkRewriter();
    assert.deepEqual(rw.feed("前文<think>秘密</think>正文"), [
      { field: "content", text: "前文" },
      { field: "reasoning_content", text: "秘密" },
      { field: "content", text: "正文" },
    ]);
  });

  it("handles tags split across deltas", () => {
    const rw = createThinkRewriter();
    assert.deepEqual(rw.feed("abc<thi"), [{ field: "content", text: "abc" }]);
    assert.deepEqual(rw.feed("nk>思考中</th"), [
      { field: "reasoning_content", text: "思考中" },
    ]);
    assert.deepEqual(rw.feed("ink>回答"), [{ field: "content", text: "回答" }]);
    assert.deepEqual(rw.flush(), []);
  });

  it("holds a dangling '<' until the stream flushes", () => {
    const rw = createThinkRewriter();
    assert.deepEqual(rw.feed("比较 a <"), [{ field: "content", text: "比较 a " }]);
    assert.deepEqual(rw.feed("b 即可"), [{ field: "content", text: "<b 即可" }]);
  });

  it("flush emits leftover think text as reasoning_content", () => {
    const rw = createThinkRewriter();
    rw.feed("<think>没说完");
    assert.deepEqual(rw.flush(), []);
    const rw2 = createThinkRewriter();
    assert.deepEqual(rw2.feed("<think>没说完</th"), [
      { field: "reasoning_content", text: "没说完" },
    ]);
    assert.deepEqual(rw2.flush(), [{ field: "reasoning_content", text: "</th" }]);
  });
});

describe("rewriteSseChunk", () => {
  const base = { id: "c1", model: "glm-5", created: 1 };
  const chunk = (delta) => ({
    ...base,
    choices: [{ index: 0, delta, finish_reason: null }],
  });

  it("splits a delta crossing </think> into two frames", () => {
    const rewriters = new Map();
    const templates = new Map();
    rewriteSseChunk(chunk({ content: "<think>" }), rewriters, templates);
    const frames = rewriteSseChunk(
      chunk({ content: "想完了</think>答" }),
      rewriters,
      templates,
    );
    assert.equal(frames.length, 2);
    assert.equal(frames[0].choices[0].delta.reasoning_content, "想完了");
    assert.equal("content" in frames[0].choices[0].delta, false);
    assert.equal(frames[1].choices[0].delta.content, "答");
    assert.equal("reasoning_content" in frames[1].choices[0].delta, false);
  });

  it("keeps frames without textual content untouched in shape", () => {
    const rewriters = new Map();
    const templates = new Map();
    const role = chunk({ role: "assistant", content: "" });
    const frames = rewriteSseChunk(role, rewriters, templates);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].choices[0].delta.role, "assistant");
    // 空 content 不触发状态机
    assert.equal(rewriters.size, 0);
  });

  it("drops a frame whose text is fully held, but keeps other delta fields", () => {
    const rewriters = new Map();
    const templates = new Map();
    const frames = rewriteSseChunk(
      chunk({ role: "assistant", content: "<thi" }),
      rewriters,
      templates,
    );
    assert.equal(frames.length, 1);
    assert.equal(frames[0].choices[0].delta.role, "assistant");
    assert.equal("content" in frames[0].choices[0].delta, false);
  });
});

describe("pipeUpstream", () => {
  it("rewrites an SSE stream end to end", async () => {
    const sse = [
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })}\n\n`,
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "<think>1+1" } }] })}\n\n`,
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "=2</think>答案" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    const { res, text } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(sse)]), res);
    const events = parseEvents(text());
    assert.deepEqual(events[0], JSON.stringify({ id: "x", choices: [{ index: 0, delta: { role: "assistant", content: "" } }] }));
    const reasoning = JSON.parse(events[1]);
    assert.equal(reasoning.choices[0].delta.reasoning_content, "1+1");
    const reasoning2 = JSON.parse(events[2]);
    assert.equal(reasoning2.choices[0].delta.reasoning_content, "=2");
    const answer = JSON.parse(events[3]);
    assert.equal(answer.choices[0].delta.content, "答案");
    assert.equal(events[4], "[DONE]");
  });

  it("emits expanded frames as separate SSE events, never two data lines in one event", async () => {
    const sse = `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "<think>想</think>答" } }] })}\n\n`;
    const { res, text } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(sse)]), res);
    for (const event of text().split(/\r?\n\r?\n/).filter((e) => e.trim())) {
      assert.equal(event.split(/\r?\n/).filter((l) => l.startsWith("data:")).length, 1);
    }
  });

  it("passes non-SSE bodies through byte-verbatim", async () => {
    const body = JSON.stringify({ error: "bad key", detail: "含中文与<think>字样" });
    const { res, text } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(body)]), res);
    assert.equal(text(), body);
  });

  it("passes tag-free SSE content through unchanged", async () => {
    const sse = [
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "没有思考" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    const { res, text } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(sse)]), res);
    const events = parseEvents(text());
    assert.equal(JSON.parse(events[0]).choices[0].delta.content, "没有思考");
    assert.equal(events[1], "[DONE]");
  });

  it("observes parsed SSE chunks via onChunk without altering the stream", async () => {
    const usageFrame = { id: "x", choices: [], usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 } };
    const sse = [
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "答" } }] })}\n\n`,
      `data: ${JSON.stringify(usageFrame)}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    const seen = [];
    const { res, text } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(sse)]), res, {
      onChunk: (chunk) => seen.push(chunk),
    });
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[1], usageFrame);
    // 观察不改变下发内容：usage 帧原样透传
    const events = parseEvents(text());
    assert.deepEqual(JSON.parse(events[1]), usageFrame);
    assert.equal(events[2], "[DONE]");
  });

  it("does not invoke onChunk for non-SSE bodies", async () => {
    const body = JSON.stringify({ usage: { prompt_cache_hit_tokens: 1 } });
    const seen = [];
    const { res } = collectWrites();
    await pipeUpstream(Readable.from([Buffer.from(body)]), res, {
      onChunk: (chunk) => seen.push(chunk),
    });
    assert.equal(seen.length, 0);
  });
});

describe("extractCacheUsage", () => {
  it("reads DeepSeek-style prompt_cache_hit_tokens", () => {
    assert.deepEqual(
      extractCacheUsage({ usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 } }),
      { hit: 800, prompt: 1000, completion: 50, source: "deepseek" },
    );
  });

  it("reads OpenAI-style prompt_tokens_details.cached_tokens", () => {
    assert.deepEqual(
      extractCacheUsage({ usage: { prompt_tokens: 500, prompt_tokens_details: { cached_tokens: 320 } } }),
      { hit: 320, prompt: 500, completion: 0, source: "openai" },
    );
  });

  it("reads Responses-style input_tokens_details.cached_tokens", () => {
    assert.deepEqual(
      extractCacheUsage({ usage: { input_tokens: 500, output_tokens: 10, input_tokens_details: { cached_tokens: 320 } } }),
      { hit: 320, prompt: 500, completion: 10, source: "openai" },
    );
  });

  it("reads Anthropic-style cache_read_input_tokens with input_tokens denominator", () => {
    assert.deepEqual(
      extractCacheUsage({ usage: { input_tokens: 700, output_tokens: 90, cache_read_input_tokens: 640, cache_creation_input_tokens: 60 } }),
      { hit: 640, prompt: 700, completion: 90, source: "anthropic" },
    );
  });

  it("reads plain OpenAI-compatible usage without any cache detail (GLM-style gateways)", () => {
    // 2026-09-09 事故回归：GLM-5.2-w4a8 经 moma 网关只回三件套、无缓存明细，
    // 旧逻辑整帧拒收 → 内部调用（标题/压缩）捕获无 token，上报按 0 与网关对不上。
    assert.deepEqual(
      extractCacheUsage({ usage: { prompt_tokens: 18896, completion_tokens: 90, total_tokens: 18986 } }),
      { hit: 0, prompt: 18896, completion: 90, source: "plain" },
    );
    assert.deepEqual(
      extractCacheUsage({ usage: { input_tokens: 700, output_tokens: 90 } }),
      { hit: 0, prompt: 700, completion: 90, source: "plain" },
    );
  });

  it("returns null when usage carries no usable token counts", () => {
    assert.equal(extractCacheUsage({ usage: { total_tokens: 18986 } }), null);
    assert.equal(extractCacheUsage({ usage: {} }), null);
    assert.equal(extractCacheUsage({ choices: [] }), null);
    assert.equal(extractCacheUsage(null), null);
  });
});

// ---- streaming lifecycle invariant (two-stage timeout + logged outcomes) ----
// Tests for the model signing proxy's streaming invariant: every proxied
// request's downstream connection ends with a definite, logged outcome
// (completed | empty-stream | upstream-error | idle-timeout | client-abort),
// governed by a two-stage connect/idle timeout with NO absolute cap on stream
// duration. A zero-byte body never counts as `completed`.
//
// Uses real loopback servers: a fake upstream per test plus the real proxy
// from startModelProxy(). Short connect/idle windows are injected via the
// test-only __setProxyTimeoutsForTest hook and reset in afterEach. Hooks are
// scoped to this describe so the pure-transform suites above stay untouched.

describe("model-proxy streaming invariant", () => {
  const CONNECT_MS = 300;
  const IDLE_MS = 300;

  const originalLog = console.log;
  let proxyLogs = [];
  let upstreams = [];
  let registeredProviders = [];
  // 上报调用捕获（call capture）默认关：仓库内置 .env.uat 预置
  // MW_REPORT_PLUGIN_ENABLED=true，会经 loadDemoEnvFile 泄入测试进程，让既有
  // 网关用例误写捕获文件到真实用户目录。显式以 process.env 覆盖为关。
  let originalReportEnabled;
  // moma trace id registry 用临时文件：每个用例独立 init（= 启动即清空的语义）。
  let registryFile = "";
  let registryDir = "";

  function captureLog(...args) {
    proxyLogs.push(args.map(String).join(" "));
    originalLog.apply(console, args);
  }

  /** Parsed JSON payloads of `[model-proxy] <event> {...}` lines. */
  function proxyEvents(name) {
    const prefix = `[model-proxy] ${name} `;
    return proxyLogs.filter((l) => l.startsWith(prefix)).map((l) => JSON.parse(l.slice(prefix.length)));
  }

  async function waitFor(pred, what, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  function startUpstream(handler) {
    return new Promise((resolve) => {
      const s = createServer(handler);
      s.listen(0, "127.0.0.1", () => resolve(s));
    });
  }

  function registerPanzhi(providerId, upstreamUrl) {
    // panzhi entries carry no Host header → forwardWithFetch path.
    upsertProxyProvider(providerId, { type: "panzhi", upstreamUrl, appId: "appid", appKey: "appkey" });
    registeredProviders.push(providerId);
  }

  /** @param {{ moma?: boolean, officialLimit?: { input: number, output: number } }} [options] */
  function registerGateway(providerId, upstreamBase, options = {}) {
    const { moma = false, officialLimit } = options;
    // gateway entries set a Host header → forwardWithHostHeader path. apiKey is
    // the static-token fallback of resolveGatewayToken (no OIDC resolver here).
    upsertProxyProvider(providerId, {
      type: "gateway",
      upstreamUrl: upstreamBase,
      appId: "appid",
      appKey: "appkey",
      capability: "",
      apiKey: "static-token",
      host: "",
      moma,
      ...(officialLimit ? { officialLimit } : {}),
    });
    registeredProviders.push(providerId);
  }

  function registerAuto(upstreamBase) {
    upsertProxyProvider(AUTO_PROVIDER_ID, {
      type: "gateway",
      upstreamUrl: upstreamBase,
      appId: "appid",
      appKey: "appkey",
      capability: "",
      apiKey: "static-token",
      host: "",
      moma: true,
      autoTargetModelId: AUTO_TARGET_MODEL_ID,
    });
    registeredProviders.push(AUTO_PROVIDER_ID);
  }

  /**
   * 「这次下游交互以传输层错误收场吗」——代理 destroy 下游时，客户端可能在响应头
   * flush 前就 fetch reject，也可能拿到状态码后读 body 抛错，取决于内核缓冲时序。
   * 两者对引擎等价（都进 error 路径重试），所以断言合并成这一个谓词。
   */
  async function failsDownstream(send) {
    try {
      const resp = await send();
      if (!resp.body) return true; // 无 body 可读：连接已被判死，读不到任何产出
      const reader = resp.body.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) return false;
      }
    } catch {
      return true;
    }
  }

  function postToProxy(providerId) {
    return fetch(`${proxyBaseUrl(providerId)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
  }

  beforeEach(async () => {
    proxyLogs = [];
    console.log = captureLog;
    originalReportEnabled = process.env.MW_REPORT_PLUGIN_ENABLED;
    process.env.MW_REPORT_PLUGIN_ENABLED = "false";
    registryDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-model-proxy-trace-"));
    registryFile = path.join(registryDir, "model-trace-registry.ndjson");
    initModelTraceRegistry(registryFile);
    __setProxyTimeoutsForTest({ connectMs: CONNECT_MS, idleMs: IDLE_MS });
    __resetMoma507RetryForTest();
    const started = await startModelProxy();
    assert.equal(started.ok, true, "model proxy should start");
  });

  afterEach(async () => {
    __resetProxyTimeoutsForTest();
    initModelTraceRegistry("");
    if (originalReportEnabled === undefined) delete process.env.MW_REPORT_PLUGIN_ENABLED;
    else process.env.MW_REPORT_PLUGIN_ENABLED = originalReportEnabled;
    for (const id of registeredProviders) removeProxyProvider(id);
    registeredProviders = [];
    // stopModelProxy's close callback waits out undici keep-alive sockets; the
    // module state resets synchronously, so racing a short wait is safe.
    await Promise.race([stopModelProxy(), new Promise((r) => setTimeout(r, 2000))]);
    for (const s of upstreams) {
      s.closeAllConnections();
      await new Promise((r) => s.close(() => r()));
    }
    upstreams = [];
    await rm(registryDir, { recursive: true, force: true });
    registryDir = "";
    registryFile = "";
    console.log = originalLog;
  });

  it("slow-but-healthy stream completes fully — no absolute duration cap", async () => {
    const chunks = Array.from({ length: 8 }, (_, i) => `data: chunk-${i}\n\n`);
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      let i = 0;
      const tick = () => {
        if (i >= chunks.length) {
          res.end();
          return;
        }
        res.write(chunks[i++]);
        // each gap is under the idle timeout, but the total (~1.2s) is > 3x it
        setTimeout(tick, 150);
      };
      tick();
    });
    upstreams.push(upstream);
    registerPanzhi("test-panzhi", `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`);

    const resp = await postToProxy("test-panzhi");
    assert.equal(resp.status, 200);
    const text = await resp.text();
    assert.equal(text, chunks.join(""), "downstream must receive every byte verbatim");

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const end = proxyEvents("stream_end")[0];
    assert.equal(end.reason, "completed");
    assert.equal(end.bytes, Buffer.byteLength(chunks.join("")));
    assert.ok(
      end.durationMs > IDLE_MS * 2,
      `stream outlived 2x the idle window (${end.durationMs}ms) — proving no absolute cap`,
    );
  });

  it("rewrites Auto to coding-auto and sends the router plugin and moderation policy", async () => {
    let receivedBody = "";
    const upstream = await startUpstream((req, res) => {
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        receivedBody += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    upstreams.push(upstream);
    registerAuto(`http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl(AUTO_PROVIDER_ID)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: AUTO_MODEL_ID, messages: [{ role: "user", content: "hello" }] }),
    });

    assert.equal(response.status, 200);
    await response.text();
    assert.deepEqual(JSON.parse(receivedBody), {
      enable_moderation: false,
      model: AUTO_TARGET_MODEL_ID,
      messages: [{ role: "user", content: "hello" }],
      plugins: [{ id: "auto-router", allowed_models: [
        "jiutian/jiutian-lan-236b", "deepseek/deepseek-v4-flash", "z.ai/glm-5.2",
      ] }],
    });
  });

  it("adds enable_moderation:false when forwarding a direct moma/auto selection", async () => {
    let receivedBody = "";
    const upstream = await startUpstream((req, res) => {
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        receivedBody += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    upstreams.push(upstream);
    registerGateway(AUTO_TARGET_PROVIDER_ID, `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl(AUTO_TARGET_PROVIDER_ID)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MOMA_AUTO_DIRECT_MODEL_ID,
        messages: [{ role: "user", content: "你能做什么" }],
        stream: true,
      }),
    });

    assert.equal(response.status, 200);
    await response.text();
    assert.deepEqual(JSON.parse(receivedBody), {
      model: MOMA_AUTO_DIRECT_MODEL_ID,
      messages: [{ role: "user", content: "你能做什么" }],
      stream: true,
      enable_moderation: false,
    });
  });

  it("adds enable_moderation:false when forwarding a direct jiutian moma selection", async () => {
    let receivedBody = "";
    const upstream = await startUpstream((req, res) => {
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        receivedBody += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    upstreams.push(upstream);
    // 目录 authType=BEARER_TOKEN 的九天模型条目：gateway + moma 标志
    // （engine.mjs buildProviderEntry / model-proxy hydrateFromStore 透传）。
    const providerId = "moma-jiutian-lan-35b";
    upsertProxyProvider(providerId, {
      type: "gateway",
      upstreamUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
      appId: "appid",
      appKey: "appkey",
      capability: "",
      apiKey: "static-token",
      host: "",
      moma: true,
    });
    registeredProviders.push(providerId);

    const response = await fetch(`${proxyBaseUrl(providerId)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "jiutian-lan-35b",
        messages: [{ role: "user", content: "你能做什么" }],
        stream: true,
      }),
    });

    assert.equal(response.status, 200);
    await response.text();
    assert.deepEqual(JSON.parse(receivedBody), {
      model: "jiutian-lan-35b",
      messages: [{ role: "user", content: "你能做什么" }],
      stream: true,
      enable_moderation: false,
    });
  });

  it("returns 400 for invalid Auto requests without contacting upstream", async () => {
    let upstreamRequests = 0;
    const upstream = await startUpstream((_req, res) => {
      upstreamRequests += 1;
      res.writeHead(500).end();
    });
    upstreams.push(upstream);
    registerAuto(`http://127.0.0.1:${upstream.address().port}/v1`);

    for (const body of ["{", "[]", "{}", JSON.stringify({ model: "dsv4" })]) {
      const response = await fetch(`${proxyBaseUrl(AUTO_PROVIDER_ID)}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      assert.equal(response.status, 400, body);
      const payload = await response.json();
      assert.match(payload.error, /auto model request/);
      assert.equal(
        payload.code,
        MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
      );
    }
    assert.equal(upstreamRequests, 0);
  });

  it("returns a stable code when the Auto target model is missing", async () => {
    upsertProxyProvider(AUTO_PROVIDER_ID, {
      type: "gateway",
      upstreamUrl: "http://127.0.0.1:1/v1",
      appId: "appid",
      appKey: "appkey",
      apiKey: "static-token",
    });
    registeredProviders.push(AUTO_PROVIDER_ID);

    const response = await fetch(`${proxyBaseUrl(AUTO_PROVIDER_ID)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: AUTO_MODEL_ID, messages: [] }),
    });

    assert.equal(response.status, 502);
    const payload = await response.json();
    assert.equal(payload.code, MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoTargetMissing.code);
  });

  it("forwards an ordinary provider body byte-for-byte unchanged", async () => {
    let receivedBody = "";
    const upstream = await startUpstream((req, res) => {
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        receivedBody += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    upstreams.push(upstream);
    registerGateway("ordinary-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);
    const body = '{  "model" : "manual-model", "messages" : [] }';

    const response = await fetch(`${proxyBaseUrl("ordinary-gateway")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    assert.equal(response.status, 200);
    await response.text();
    assert.equal(receivedBody, body);
  });

  it("允许超过旧 8 MB 上限的图片请求及 32 MB 边界，拒绝超过 32 MB 的请求", async () => {
    __setProxyTimeoutsForTest({ connectMs: 10000, idleMs: 10000 });
    const receivedSizes = [];
    const upstream = await startUpstream((req, res) => {
      let size = 0;
      req.on("data", (chunk) => { size += chunk.length; });
      req.on("end", () => {
        receivedSizes.push(size);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    upstreams.push(upstream);
    registerGateway("large-image-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);
    const prefix = '{"model":"test-model","messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,';
    const suffix = '"}}]}]}';
    const send = (bytes) => fetch(`${proxyBaseUrl("large-image-gateway")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: prefix + "A".repeat(bytes - prefix.length - suffix.length) + suffix,
    });
    for (const bytes of [11_000_000, 32_000_000]) {
      const response = await send(bytes);
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(await failsDownstream(() => send(32_000_001)), true);
    assert.deepEqual(receivedSizes, [11_000_000, 32_000_000]);
  });

  it("logs trace ids from upstream response headers", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "x-trace-id": "trace-from-upstream",
        "api-trace-id": "api-trace-from-upstream",
      });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);

    registerGateway("trace-response-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);
    const response = await postToProxy("trace-response-gateway");
    await response.text();

    const event = proxyEvents("upstream_response").find(
      (entry) => entry.providerId === "trace-response-gateway",
    );
    assert.ok(event);
    assert.equal(event["x-trace-id"], "trace-from-upstream");
    assert.equal(event["api-trace-id"], "api-trace-from-upstream");
  });

  it("carries upstream trace ids and modelCallId into stream_end", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "x-trace-id": "trace-for-stream-end",
        "api-trace-id": "api-trace-for-stream-end",
      });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);

    registerGateway("trace-stream-end-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);
    const response = await postToProxy("trace-stream-end-gateway");
    await response.text();

    const event = proxyEvents("stream_end").find(
      (entry) => entry.providerId === "trace-stream-end-gateway",
    );
    const requestStart = proxyEvents("request_start").find(
      (entry) => entry.providerId === "trace-stream-end-gateway",
    );
    assert.ok(event);
    assert.ok(requestStart);
    assert.match(event.modelCallId, /^mcall_[0-9a-f-]{36}$/);
    assert.equal(requestStart.modelCallId, event.modelCallId);
    assert.equal(event["x-trace-id"], "trace-for-stream-end");
    assert.equal(event["api-trace-id"], "api-trace-for-stream-end");
  });

  it("网关分支一次完整请求后向 trace registry 写恰好一条且字段正确", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-1",
        "api-trace-id": "api-trace-registry-1",
      });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("trace-registry-gateway")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-session-id": "ses-registry-1",
        "x-msg-id": "msg-registry-1",
      },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const lines = (await readFile(registryFile, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1, "每次模型调用恰好一条 registry 记录");
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.v, 1);
    assert.equal(entry.sessionId, "ses-registry-1");
    assert.equal(entry.msgId, "msg-registry-1");
    assert.equal(entry.xTraceId, "trace-registry-1");
    assert.equal(entry.apiTraceId, "api-trace-registry-1");
    assert.equal(entry.providerId, "trace-registry-gateway");
    assert.equal(entry.model, "test-model");
    assert.equal(entry.reason, "completed");
    assert.equal(typeof entry.at, "number");
    // modelCallId 与 stream_end 日志同源（插件侧按它把遥测记录与网关对账）。
    const end = proxyEvents("stream_end")[0];
    assert.equal(entry.modelCallId, end.modelCallId);
    assert.match(entry.modelCallId, /^mcall_[0-9a-f-]{36}$/);
  });

  it("网关分支把入站 traceparent 的 traceId/spanId 写入 registry（插件按 llm span 精确匹配的键）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-span",
      });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-span", `http://127.0.0.1:${upstream.address().port}/v1`);

    // 入站 traceparent = 引擎 otel 插件按本次模型调用的 llm span 注入；代理只拆分
    // traceId/spanId 写 registry（不生成/改写 traceparent）。
    const traceparent = "00-92395f37c58fd171c564d5dfb7778f14-21cc3b2d7ea431b3-01";
    const response = await fetch(`${proxyBaseUrl("trace-registry-span")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-session-id": "ses-registry-span",
        "x-msg-id": "msg-registry-span",
        traceparent,
      },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const lines = (await readFile(registryFile, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.sessionId, "ses-registry-span");
    assert.equal(entry.traceId, "92395f37c58fd171c564d5dfb7778f14");
    assert.equal(entry.spanId, "21cc3b2d7ea431b3");
  });

  it("非法 traceparent 不写 traceId/spanId（只做格式校验，不猜 W3C 上下文）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-bad-span",
      });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-bad-span", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("trace-registry-bad-span")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-session-id": "ses-registry-bad-span",
        "x-msg-id": "msg-registry-bad-span",
        traceparent: "not-a-valid-traceparent",
      },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const lines = (await readFile(registryFile, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.traceId, "");
    assert.equal(entry.spanId, "");
  });

  it("网关分支无 sessionId 时不写 trace registry（与 callCapture 同口径）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-none",
      });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-no-session", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await postToProxy("trace-registry-no-session");
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    assert.equal(await readFile(registryFile, "utf8"), "");
  });

  it("上游缺 trace 响应头时 registry 记录 trace id 为 null（按序对齐占位，不丢条数）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-null-ids", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("trace-registry-null-ids")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-id": "ses-registry-null" },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const lines = (await readFile(registryFile, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.sessionId, "ses-registry-null");
    assert.equal(entry.msgId, "");
    // 无入站 traceparent（trace 未开启）：两个 W3C 字段记空串，插件退回按序消费。
    assert.equal(entry.traceId, "");
    assert.equal(entry.spanId, "");
    assert.equal(entry.xTraceId, null);
    assert.equal(entry.apiTraceId, null);
    assert.equal(entry.responseModel, "");
    // 响应体无 provider 帧，兜底到请求侧 providerId（本测试注册的是 trace-registry-null-ids）。
    assert.equal(entry.responseProvider, "trace-registry-null-ids");
    assert.equal(entry.reason, "completed");
  });

  it("从响应 SSE 帧提取 model/provider 写入 trace registry（末帧非空值生效）", async () => {
    // 本测试只关心 registry 内容，不关心超时行为；套件默认 idle=300ms 在事件
    // 循环偶发停顿时会在 FIN 处理前误判 idle-timeout 拆流（实测复现过），放大
    // 窗口消除偶发，afterEach/beforeEach 会自动恢复。
    __setProxyTimeoutsForTest({ idleMs: 5000 });
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-echo",
      });
      res.write('data: {"id":"c1","model":"moma/auto","provider":"zhipu","choices":[]}\n\n');
      // 后续帧覆盖前值：auto 改写 / 网关侧漂移时以最终响应为准。
      res.write('data: {"id":"c2","model":"glm-5.1","provider":"zhipu-bj","choices":[]}\n\n');
      // 无 model 字段的帧（如 usage 帧）不影响已记录值。
      res.write('data: {"id":"c3","choices":[],"usage":{"total_tokens":1}}\n\n');
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-echo", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("trace-registry-echo")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-id": "ses-registry-echo" },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const lines = (await readFile(registryFile, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    // entry.model 仍是请求侧 effective model id；响应体身份走独立字段。
    assert.equal(entry.model, "test-model");
    assert.equal(entry.responseModel, "glm-5.1");
    assert.equal(entry.responseProvider, "zhipu-bj");
    assert.equal(entry.reason, "completed");
  });

  it("trace registry 落盘先于流尾 flush（引擎完成消息时 entry 必已可见）", async () => {
    // 实机 bug（2026-09-24）：上游 end 处理先 res.end() 后 finish()，回环下引擎
    // 可能先于 registry 落盘标记消息完成，OTEL 插件 resolve 拿到空、moma 字段丢失。
    // 用 ServerResponse.prototype.end 钩子在同进程同步观测：代理对引擎的 end() 被
    // 调用那一刻，registry 文件必须已含本次调用的 entry（finish 必须先于 flush）。
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-trace-id": "trace-registry-order",
      });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-order", `http://127.0.0.1:${upstream.address().port}/v1`);

    const providerPath = `/p/trace-registry-order/chat/completions`;
    /** @type {string | null} */
    let registryAtProxyEnd = null;
    const origEnd = ServerResponse.prototype.end;
    ServerResponse.prototype.end = function (...args) {
      // 只看代理对引擎的响应（ mock upstream 的响应也在同进程，需按请求路径区分）。
      if (registryAtProxyEnd === null && this.req?.url === providerPath) {
        try {
          registryAtProxyEnd = readFileSync(registryFile, "utf8").trim();
        } catch {
          registryAtProxyEnd = "";
        }
      }
      return origEnd.apply(this, args);
    };
    try {
      const response = await fetch(`${proxyBaseUrl("trace-registry-order")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-session-id": "ses-registry-order",
          "x-msg-id": "msg-registry-order",
        },
        body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
      });
      assert.equal(response.status, 200);
      await response.text();
    } finally {
      ServerResponse.prototype.end = origEnd;
    }

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    assert.ok(registryAtProxyEnd, "代理 end() 被调用时 registry 记录必须已落盘");
    assert.ok(registryAtProxyEnd, "registry 记录必须已落盘");
    const lines = registryAtProxyEnd.split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.sessionId, "ses-registry-order");
    assert.equal(entry.msgId, "msg-registry-order");
    assert.equal(entry.xTraceId, "trace-registry-order");
    assert.equal(entry.reason, "completed");
  });

  it("injects MoMA business headers only for moma-flagged gateway providers", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

    const register = (providerId, extra) => {
      upsertProxyProvider(providerId, {
        type: "gateway",
        upstreamUrl,
        appId: "appid",
        appKey: "appkey",
        capability: "",
        apiKey: "static-token",
        host: "",
        ...extra,
      });
      registeredProviders.push(providerId);
    };
    register("moma-flagged", { moma: true }); // store.defaultModels 的 moma-* 形态
    register("plain-gateway"); // 聚智/auto 形态：不带 moma 标记

    const momaResp = await postToProxy("moma-flagged");
    await momaResp.text();
    const plainResp = await postToProxy("plain-gateway");
    await plainResp.text();

    assert.equal(captured.length, 2);
    // node http server 收到的头字段名一律小写;中文值按 MoMA 文档要求 URLEncode。
    assert.equal(captured[0]["x-ai-domain"], encodeURIComponent("研发设计领域"));
    assert.equal(captured[0]["x-ai-industry"], encodeURIComponent("科创管理领域"));
    assert.equal(captured[0]["x-ai-scene-name"], encodeURIComponent("研发需求管理"));
    assert.equal(captured[0]["x-ai-app-name"], "MobileWork");
    assert.ok(!("x-server-param" in captured[0]), "MoMA must not receive PANZHI signature headers");
    assert.ok(!("x-curtime" in captured[0]), "MoMA must not receive PANZHI signature headers");
    assert.ok(!("x-checksum" in captured[0]), "MoMA must not receive PANZHI signature headers");
    assert.ok(!("x-ai-domain" in captured[1]), "聚智/auto 请求不得携带 X-Ai-*");
    assert.ok(!("x-ai-app-name" in captured[1]), "聚智/auto 请求不得携带 X-Ai-*");
    assert.ok(captured[1]["x-server-param"], "PANZHI gateway must retain its signature headers");
    assert.ok(captured[1]["x-curtime"], "PANZHI gateway must retain its signature headers");
    assert.ok(captured[1]["x-checksum"], "PANZHI gateway must retain its signature headers");
  });

  it("forwards inbound W3C traceparent/tracestate to the gateway (trace continuity)", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("traceparent-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const traceparent = "00-92395f37c58fd171c564d5dfb7778f14-21cc3b2d7ea431b3-01";
    const response = await fetch(`${proxyBaseUrl("traceparent-gateway")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Session-Id": "sess_tp",
        traceparent,
        tracestate: "congo=t61rcWkgMzE",
      },
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    // 网关分支重建全套出站头（forwardWithHostHeader 路径），W3C Trace Context
    // 必须随转发逐跳到达网关，否则可观测链路断在网关前（2026-10-09 抓包）。
    assert.equal(captured[0]["traceparent"], traceparent);
    assert.equal(captured[0]["tracestate"], "congo=t61rcWkgMzE");
  });

  it("forwards inbound traceparent on the panzhi branch too (forwardWithFetch path)", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerPanzhi("traceparent-panzhi", `http://127.0.0.1:${upstream.address().port}/largemodel/api/v3/chat/completions`);

    const traceparent = "00-92395f37c58fd171c564d5dfb7778f14-21cc3b2d7ea431b3-01";
    const response = await fetch(`${proxyBaseUrl("traceparent-panzhi")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", traceparent },
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    assert.equal(captured[0]["traceparent"], traceparent);
  });

  it("drops malformed traceparent and orphan tracestate instead of forwarding garbage", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("malformed-traceparent-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("malformed-traceparent-gateway")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        traceparent: "not-a-valid-traceparent",
        tracestate: "congo=t61rcWkgMzE",
      },
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    assert.ok(!("traceparent" in captured[0]), "非法 traceparent 不得透传给网关");
    assert.ok(!("tracestate" in captured[0]), "孤立的 tracestate 无意义，随非法 traceparent 一起丢弃");
  });

  it("forwards the engine's X-Session-Id and computes x-model-name for gateway requests", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("ordinary-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("ordinary-gateway")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-Id": "sess_123" },
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    assert.equal(captured[0]["x-session-id"], "sess_123");
    // x-model-name 与上报 modelName 同口径：<providerID>/<modelID>。
    assert.equal(captured[0]["x-model-name"], "ordinary-gateway/test-model");
  });

  it("accepts the packaged engine 1.16.2 session affinity header", async () => {
    // sidecar 引擎 1.16.2 对非 opencode provider 注入 x-session-affinity
    // （更高版本才改带 X-Session-Id），两种头名都被归一为出站 x-session-id。
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("affinity-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl("affinity-gateway")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-Affinity": "sess_1162" },
      body: JSON.stringify({ model: "test-model", messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    assert.equal(captured[0]["x-session-id"], "sess_1162");
  });

  it("reports auto requests' x-model-name as the auto identity (reporting parity)", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerAuto(`http://127.0.0.1:${upstream.address().port}/v1`);

    const response = await fetch(`${proxyBaseUrl(AUTO_PROVIDER_ID)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Session-Id": "sess_auto" },
      body: JSON.stringify({ model: AUTO_MODEL_ID, messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();

    assert.equal(captured.length, 1);
    assert.equal(captured[0]["x-session-id"], "sess_auto");
    // 上报载荷同口径：auto 原样报智能推荐身份，不再映射实际目标。
    assert.equal(
      captured[0]["x-model-name"],
      `${AUTO_PROVIDER_ID}/${AUTO_MODEL_ID}`,
    );
  });

  it("omits x-session-id when the inbound request carries no session header", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("plain-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("plain-gateway");
    await resp.text();

    assert.equal(captured.length, 1);
    assert.ok(!("x-session-id" in captured[0]), "无入站会话头时不得发送空 x-session-id");
    assert.equal(captured[0]["x-model-name"], "plain-gateway/test-model");
  });

  it("records gateway_trace_headers when MW_TRACE_GATEWAY_HEADERS=1", async () => {
    const prevTrace = process.env.MW_TRACE_GATEWAY_HEADERS;
    process.env.MW_TRACE_GATEWAY_HEADERS = "1";
    try {
      const upstream = await startUpstream((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      upstreams.push(upstream);
      registerGateway("trace-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

      const traceparent = "00-92395f37c58fd171c564d5dfb7778f14-21cc3b2d7ea431b3-01";
      const response = await fetch(`${proxyBaseUrl("trace-gateway")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session-Id": "sess_trace", traceparent },
        body: JSON.stringify({ model: "test-model", messages: [] }),
      });
      assert.equal(response.status, 200);
      await response.text();

      const events = proxyEvents("gateway_trace_headers");
      assert.equal(events.length, 1);
      assert.equal(events[0]["x-session-id"], "sess_trace");
      assert.equal(events[0]["x-model-name"], "trace-gateway/test-model");
      assert.match(events[0].url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/chat\/completions$/);
      // 日志记录透传后的最终出站头：traceparent 缺省时为 null（引擎未注入）。
      assert.equal(events[0].traceparent, traceparent);
      assert.equal(events[0].tracestate, null);
    } finally {
      if (prevTrace === undefined) {
        delete process.env.MW_TRACE_GATEWAY_HEADERS;
      } else {
        process.env.MW_TRACE_GATEWAY_HEADERS = prevTrace;
      }
    }
  });

  it("upstream that stalls mid-stream is cut at the idle timeout and logged", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: first\n\n");
      // then hangs forever: never writes again, never ends
    });
    upstreams.push(upstream);
    registerGateway("test-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("test-gateway");
    assert.equal(resp.status, 200);
    let received = "";
    let readError = null;
    try {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
    } catch (err) {
      readError = err;
    }
    assert.ok(received.includes("data: first"), "the one live chunk still arrived");
    assert.ok(readError, "destroyed downstream socket must surface as a read error, not a clean end");

    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "idle-timeout"),
      "idle-timeout stream_end log",
    );

    // 渲染层归因数据源：掐流结局必须进 recentStreamOutcomes（modelProxyStreamOutcomes IPC）。
    await waitFor(
      () => getRecentModelProxyStreamOutcomes()
        .some((o) => o.reason === "idle-timeout" && o.providerId === "test-gateway"),
      "idle-timeout recorded in recent stream outcomes",
    );
    const recorded = getRecentModelProxyStreamOutcomes()
      .filter((o) => o.reason === "idle-timeout" && o.providerId === "test-gateway")
      .at(-1);
    assert.ok(recorded.finishedAt > 0, "outcome carries finishedAt for the since-window correlation");
    assert.ok(recorded.durationMs > 0, "outcome carries durationMs for diagnostics");
  });

  // 网关 200 + 整条流零字节若按 completed 干净收尾，引擎会收到一条零产出的
  // 「正常」assistant 消息、直接 exiting loop，把未完成的任务渲染成「已完成」。
  // 零字节必须是死流，不是成功。
  it("upstream 200 with a zero-byte stream settles as empty-stream, not completed", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(); // headers only — not a single byte of body
    });
    upstreams.push(upstream);
    registerGateway("test-empty-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    // 下游必须以传输层错误收场——这才让引擎走 error 路径重试。具体是在响应头
    // flush 之前就 RST（fetch 直接 reject）还是 200 之后读 body 抛错，取决于内核
    // 缓冲时序；两者对引擎等价，故断言「整个交互以错误收场」而非某一种形态。
    assert.ok(
      await failsDownstream(() => postToProxy("test-empty-gateway")),
      "downstream must be destroyed so the engine takes its error path and retries",
    );

    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "empty-stream"),
      "empty-stream stream_end log",
    );
    const end = proxyEvents("stream_end").find((e) => e.reason === "empty-stream");
    assert.equal(end.bytes, 0);
    assert.ok(
      !proxyEvents("stream_end").some((e) => e.reason === "completed"),
      "a zero-byte body must never be logged as completed",
    );

    // 渲染层归因数据源：空响应结局必须进 recentStreamOutcomes（modelProxyStreamOutcomes IPC）。
    const recorded = getRecentModelProxyStreamOutcomes()
      .filter((o) => o.reason === "empty-stream" && o.providerId === "test-empty-gateway")
      .at(-1);
    assert.ok(recorded, "empty-stream recorded in recent stream outcomes");
    assert.ok(recorded.finishedAt > 0, "outcome carries finishedAt for the since-window correlation");
  });

  // 姊妹分支：上游连 body 都没有（204 / HEAD）同样适用「必有确定且有日志的
  // 结局」不变量——不能像空流一样被引擎当成正常收尾。
  it("upstream response without a body is settled and logged like a zero-byte stream", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(204);
      res.end();
    });
    upstreams.push(upstream);
    registerPanzhi("test-empty-panzhi", `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`);

    await failsDownstream(() => postToProxy("test-empty-panzhi"));

    await waitFor(
      () => proxyEvents("stream_end").some(
        (e) => e.reason === "empty-stream" && e.providerId === "test-empty-panzhi",
      ),
      "empty-stream stream_end log for a body-less upstream response",
    );
    const recorded = getRecentModelProxyStreamOutcomes()
      .filter((o) => o.reason === "empty-stream" && o.providerId === "test-empty-panzhi")
      .at(-1);
    assert.ok(recorded, "body-less response recorded in recent stream outcomes");
  });

  // 反向守卫：零字节判定不得误伤真实产出，哪怕只有一个字节。
  it("a single-byte stream still completes normally", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("x");
    });
    upstreams.push(upstream);
    registerGateway("test-onebyte-gateway", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("test-onebyte-gateway");
    await resp.text();

    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    const end = proxyEvents("stream_end").at(-1);
    assert.equal(end.reason, "completed", "one byte of real output is still a completed stream");
    assert.equal(end.bytes, 1);
  });

  it("upstream that never sends response headers fails fast with a logged 502", async () => {
    const upstream = await startUpstream(() => {
      // accepts the connection, then hangs without ever sending headers
    });
    upstreams.push(upstream);
    registerPanzhi("test-panzhi", `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`);

    const started = Date.now();
    const resp = await postToProxy("test-panzhi");
    const elapsed = Date.now() - started;
    assert.equal(resp.status, 502);
    const body = await resp.json();
    assert.match(body.error, /upstream request failed/);
    assert.ok(body.hint, "502 keeps the VPN/auth hint");
    assert.ok(elapsed < CONNECT_MS + 2500, `connect timeout fired promptly (${elapsed}ms)`);

    await waitFor(() => proxyEvents("request_failed").length > 0, "request_failed log");
    const failed = proxyEvents("request_failed")[0];
    assert.equal(failed.stage, "connect");
    assert.equal(failed.providerId, "test-panzhi");
  });

  for (const scenario of [
    {
      name: "Host Header",
      providerId: "preheaders-gateway",
      register(providerId, upstreamPort) {
        registerGateway(providerId, `http://127.0.0.1:${upstreamPort}/v1`);
      },
    },
    {
      name: "fetch",
      providerId: "preheaders-panzhi",
      register(providerId, upstreamPort) {
        registerPanzhi(providerId, `http://127.0.0.1:${upstreamPort}/v1/chat/completions`);
      },
    },
  ]) {
    it(`client disconnect before ${scenario.name} upstream response headers aborts upstream without a 502`, async () => {
      __setProxyTimeoutsForTest({ connectMs: 5_000, idleMs: IDLE_MS });
      let markUpstreamStarted = () => {};
      const upstreamStarted = new Promise((resolve) => {
        markUpstreamStarted = () => {
          resolve(undefined);
        };
      });
      let upstreamClosed = false;
      const upstream = await startUpstream((req, res) => {
        res.on("close", () => {
          upstreamClosed = true;
        });
        req.resume();
        req.on("end", markUpstreamStarted);
        // Deliberately do not send response headers.
      });
      upstreams.push(upstream);
      scenario.register(scenario.providerId, upstream.address().port);

      const controller = new AbortController();
      const pending = fetch(`${proxyBaseUrl(scenario.providerId)}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
        signal: controller.signal,
      }).then(
        () => ({ resolved: true }),
        (error) => ({ resolved: false, error }),
      );

      await upstreamStarted;
      const abortedAt = Date.now();
      controller.abort();
      const outcome = await pending;
      assert.equal(outcome.resolved, false, "the aborted downstream request must reject");

      await waitFor(() => upstreamClosed, `${scenario.name} upstream socket to close`, 1_500);
      await waitFor(
        () => proxyEvents("stream_end").some(
          (event) => event.providerId === scenario.providerId && event.reason === "client-abort",
        ),
        `${scenario.name} pre-header client-abort log`,
        1_500,
      );
      const aborted = proxyEvents("stream_end").find(
        (event) => event.providerId === scenario.providerId && event.reason === "client-abort",
      );
      assert.equal(aborted.stage, "connect");
      assert.equal(aborted.bytes, 0);
      assert.ok(Date.now() - abortedAt < 1_500, "abort must not wait for the connect timeout");

      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(
        proxyEvents("request_failed").some((event) => event.providerId === scenario.providerId),
        false,
        "client abort must not be reported as an upstream failure or write a 502",
      );
      assert.equal(
        proxyEvents("upstream_response").some((event) => event.providerId === scenario.providerId),
        false,
        "the stalled upstream never produced response headers",
      );
    });
  }

  it("client disconnect mid-stream destroys the upstream request and logs client-abort", async () => {
    let upstreamClosed = false;
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: first\n\n");
      const iv = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write("data: more\n\n");
      }, 50);
      res.on("close", () => {
        upstreamClosed = true;
        clearInterval(iv);
      });
    });
    upstreams.push(upstream);
    registerPanzhi("test-panzhi", `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`);

    const controller = new AbortController();
    const resp = await fetch(`${proxyBaseUrl("test-panzhi")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "test-model", messages: [], stream: true }),
      signal: controller.signal,
    });
    assert.equal(resp.status, 200);
    const reader = resp.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false, "stream started before the client left");
    controller.abort();
    await reader.read().catch(() => {});

    await waitFor(() => upstreamClosed, "upstream server to observe its socket close");
    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "client-abort"),
      "client-abort stream_end log",
    );
  });

  it("<think> rewriting still applies through the lifecycle pipe, with a logged completed end", async () => {
    const sse = [
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "<think>想一下</think>回答" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" }); // 网关同款错标，靠嗅探
      res.end(sse);
    });
    upstreams.push(upstream);
    registerPanzhi("test-panzhi", `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`);

    const resp = await postToProxy("test-panzhi");
    assert.equal(resp.status, 200);
    const events = parseEvents(await resp.text());
    const reasoning = JSON.parse(events[0]);
    assert.equal(reasoning.choices[0].delta.reasoning_content, "想一下");
    const answer = JSON.parse(events[1]);
    assert.equal(answer.choices[0].delta.content, "回答");
    assert.equal(events[2], "[DONE]");
    assert.ok(!events.some((e) => e.includes("<think>")), "no <think> tag leaks downstream");

    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "completed"),
      "completed stream_end log",
    );
  });

  // 请求完整转发：上下文预算和压缩统一由引擎决策。

  function postJson(providerId, payload, headers = {}) {
    return fetch(`${proxyBaseUrl(providerId)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    });
  }

  function sseWithUsage(promptTokens) {
    return [
      `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: "ok" } }] })}\n\n`,
      `data: ${JSON.stringify({
        id: "x",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: promptTokens, completion_tokens: 1, prompt_cache_hit_tokens: 0 },
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
  }

  /** 总字节数约等于 targetBytes 的合法请求体(纯 x 填充,无转义偏差)。 */
  function paddedPayload(model, targetBytes) {
    const shell = { model, max_tokens: 32_000, stream: true, messages: [{ role: "user", content: "" }] };
    const overhead = JSON.stringify(shell).length;
    return {
      ...shell,
      messages: [{ role: "user", content: "x".repeat(Math.max(0, targetBytes - overhead)) }],
    };
  }

  it("fail-open: without calibration an oversized body still reaches upstream", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1_000));
    });
    upstreams.push(upstream);
    registerGateway("gate-open", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postJson("gate-open", paddedPayload("dsv4", 1_000_000));
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(hits, 1, "request must be forwarded when no calibration exists yet");
  });

  it("校准后的大图片与大文本仍完整转发，由引擎决定上下文预算", async () => {
    const received = [];
    const upstream = await startUpstream((req, res) => {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        received.push(JSON.parse(body));
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(sseWithUsage(1_000));
      });
    });
    upstreams.push(upstream);
    registerGateway("gate-hit", `http://127.0.0.1:${upstream.address().port}/v1`);
    const calibration = await postJson("gate-hit", paddedPayload("dsv4", 10_000));
    await calibration.text();
    await waitFor(() => proxyEvents("stream_end").length > 0);
    const image = "data:image/png;base64," + "A".repeat(1_220_000);
    const payloads = [paddedPayload("dsv4", 1_000_000), {
      model: "dsv4", max_tokens: 32_000, stream: true,
      messages: [{ role: "user", content: [{ type: "text", text: "这是谁" }, { type: "image_url", image_url: { url: image } }] }],
    }];
    for (const payload of payloads) {
      const response = await postJson("gate-hit", payload);
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(received.length, 3);
    assert.equal(received[1].messages[0].content.length, payloads[0].messages[0].content.length);
    assert.equal(received[2].messages[0].content[1].image_url.url, image);
    assert.equal(proxyEvents("preflight_overflow").length, 0);
  });

  it("成功响应保存预计算分类，后续失败不覆盖已有观测", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      if (hits > 1) { res.writeHead(400); res.end("invalid request"); return; }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1000));
    });
    upstreams.push(upstream);
    registerGateway("observation-success", `http://127.0.0.1:${upstream.address().port}/v1`);
    const headers = { "x-session-id": "observation-s", "x-msg-id": "u1", "x-mw-context-agent": "mobilework" };
    const resp = await postJson("observation-success", paddedPayload("dsv4", 10000), headers);
    assert.equal(resp.status, 200);
    await resp.text();
    await waitFor(() => proxyEvents("stream_end").some(e => e.reason === "completed"), "successful observation");
    const completedAt = Date.now();
    const read = () => readContextUsage({ sessionId: "observation-s", models: [{ id: "observation-success", modelId: "dsv4" }],
      messages: [{ info: { id: "a1", parentID: "u1", role: "assistant", providerID: "observation-success", modelID: "dsv4", time: { created: completedAt - 1, completed: completedAt }, tokens: { input: 1000, output: 10 }, finish: "stop" }, parts: [] }] });
    const before = read();
    assert.ok(before.breakdown.length > 0);
    const failed = await postJson("observation-success", { model: "dsv4", messages: [{ role: "system", content: "不同分类" }] }, { ...headers, "x-msg-id": "u2" });
    assert.equal(failed.status, 400);
    await failed.text();
    assert.deepEqual(read(), before);
  });

  it("目录配额不在代理侧拦截请求或改写实际输出预算", async () => {
    const requests = [];
    const upstream = await startUpstream((req, res) => {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        requests.push(JSON.parse(body));
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(sseWithUsage(1_000));
      });
    });
    upstreams.push(upstream);
    registerGateway("catalog-gate", `http://127.0.0.1:${upstream.address().port}/v1`, {
      moma: true, officialLimit: { input: 163_840, output: 32_768 },
    });
    for (const [size, output] of [[10_000, 32_000], [1_500_000, 50_000], [1_700_000, 32_000]]) {
      const response = await postJson("catalog-gate", { ...paddedPayload("moma/coding-auto", size), max_tokens: output });
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.deepEqual(requests.map(request => request.max_tokens), [32_000, 50_000, 32_000]);
    assert.equal(proxyEvents("preflight_overflow").length, 0);
  });

  it("keeps official catalog quotas when startup hydration replaces a proxy registration", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1_000));
    });
    upstreams.push(upstream);
    const providerId = "catalog-hydrated";
    const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
    const limit = { input: 163_840, output: 32_768 };
    registerGateway(providerId, upstreamUrl, { moma: true, officialLimit: limit });
    await hydrateFromStore(async () => [{
      id: providerId,
      baseUrl: upstreamUrl,
      modelId: "moma/glm52-w4a8",
      officialRemote: true,
      limit,
      auth: { type: "gateway", apiKey: "static-token", host: "", moma: true },
    }]);

    const calibrated = await postJson(providerId, paddedPayload("moma/glm52-w4a8", 10_000));
    assert.equal(calibrated.status, 200);
    await calibrated.text();
    await waitFor(() => proxyEvents("stream_end").some((event) => event.providerId === providerId));

    // 代理不再根据目录配额拒绝请求，恢复注册信息也不改变转发行为。
    const resp = await postJson(providerId, paddedPayload("moma/glm52-w4a8", 1_650_000));
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(hits, 2, "目录恢复后的请求仍由引擎决策，代理完整转发");
    assert.equal(proxyEvents("preflight_overflow").length, 0);
  });

  it("exhausts MOMA GLM5.2 507 retries, then passes the last error frame through to the engine", async () => {
    // 重试穷尽后错误帧逐字节透传（不翻译语义、不触发压缩）；穷尽事件带 trace id
    // 与次数，供支持侧对账 MoMA。
    __setMoma507RetryForTest({ maxAttempts: 2, intervalMs: 5, totalBudgetMs: 2000 });
    let hits = 0;
    const gatewayError = `data:${JSON.stringify({
      id: "x",
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ delta: {}, finish_reason: "error", index: 0 }],
      model: "GLM-5.2-w4a8",
      object: "chat.completion.chunk",
    })}\n\n`;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(gatewayError);
    });
    upstreams.push(upstream);
    registerGateway(
      "moma-glm52",
      `http://127.0.0.1:${upstream.address().port}/v1`,
      { moma: true },
    );

    const resp = await postJson("moma-glm52", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    const events = parseEvents(await resp.text());
    assert.equal(events.length, 1);
    const chunk = JSON.parse(events[0]);
    assert.equal(chunk.error.code, 507);
    assert.equal(chunk.model, "GLM-5.2-w4a8");
    assert.equal(hits, 3, "1 original + 2 retry attempts");
    const retries = proxyEvents("moma_507_retry");
    assert.equal(retries.length, 2);
    assert.deepEqual(retries.map((event) => event.attempt), [1, 2]);
    const exhausted = proxyEvents("moma_507_retry_exhausted")[0];
    assert.ok(exhausted, "exhausted event must be logged");
    // attempts = 收到的 507 总次数（原始 1 次 + 重发 2 次全部失败）。
    assert.equal(exhausted.attempts, 3);
    assert.equal(exhausted.modelId, "moma/coding-auto");
    assert.ok("x-trace-id" in exhausted, "exhausted event must carry the gateway trace id");
    assert.equal(proxyEvents("moma_context_overflow_507").length, 0);
    assert.equal(proxyEvents("downstream_response_released").length, 0);
  });

  it("recovers transparently when a MOMA GLM5.2 507 frame is followed by a healthy retry", async () => {
    // 前两次 507、第三次健康流：下游收到完整正常流（零错误帧），用户无感。
    __setMoma507RetryForTest({ maxAttempts: 5, intervalMs: 5, totalBudgetMs: 5000 });
    let hits = 0;
    const healthy = "data: chunk-ok\n\n";
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (hits < 3) {
        res.end(`data:${JSON.stringify({
          id: "x",
          error: { code: 507, message: "模型异常，请稍后重试" },
          choices: [{ delta: {}, finish_reason: "error", index: 0 }],
          model: "glm5.2",
        })}\n\n`);
        return;
      }
      res.end(healthy);
    });
    upstreams.push(upstream);
    registerGateway(
      "moma-glm52-recover",
      `http://127.0.0.1:${upstream.address().port}/v1`,
      { moma: true },
    );

    const resp = await postJson("moma-glm52-recover", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    assert.equal(await resp.text(), healthy);
    assert.equal(hits, 3);
    assert.equal(proxyEvents("moma_507_retry").length, 2);
    assert.equal(proxyEvents("moma_507_retry_exhausted").length, 0);
    const end = proxyEvents("stream_end")[0];
    assert.equal(end.reason, "completed");
  });

  it("retries a fragmented 507 after heartbeat frames, starting the budget at the error", async () => {
    __setMoma507RetryForTest({ maxAttempts: 1, intervalMs: 5, totalBudgetMs: 30 });
    let hits = 0;
    const gatewayError = JSON.stringify({
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ delta: {}, finish_reason: "error", index: 0 }],
      model: "GLM5.2",
    });
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (hits === 2) {
        res.end("data: healthy\n\n");
        return;
      }
      res.write(":ping\n\n");
      setTimeout(() => {
        res.write(":ping\n\n");
        res.write(`data: ${gatewayError.slice(0, 30)}`);
        setTimeout(() => res.end(`${gatewayError.slice(30)}\n\n`), 5);
      }, 60);
    });
    upstreams.push(upstream);
    registerGateway("moma-507-after-ping", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("moma-507-after-ping", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    const body = await resp.text();
    assert.ok(body.startsWith(":ping\n\n:ping\n\n"));
    assert.deepEqual(parseEvents(body), ["healthy"]);
    assert.equal(hits, 2);
    assert.equal(proxyEvents("moma_507_retry").length, 1);
  });

  it("retries the reported mw-auto shape: 19 heartbeats followed by GLM5.2 SSE 507", async () => {
    __setMoma507RetryForTest({ maxAttempts: 1, intervalMs: 5, totalBudgetMs: 30 });
    let hits = 0;
    const upstreamModels = [];
    const errorFrame = `data: ${JSON.stringify({
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ index: 0, delta: {}, finish_reason: "error" }],
      model: "GLM5.2",
    })}\n\n`;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => upstreamModels.push(JSON.parse(Buffer.concat(chunks).toString("utf8")).model));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (hits === 2) {
        res.end('data: {"choices":[{"delta":{"content":"recovered"}}]}\n\n');
        return;
      }
      let pings = 0;
      const tick = () => {
        res.write(`:ping - ${pings}\n\n`);
        pings += 1;
        if (pings === 19) res.end(errorFrame);
        else setTimeout(tick, 4);
      };
      tick();
    });
    upstreams.push(upstream);
    registerAuto(`http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postJson(AUTO_PROVIDER_ID, {
      model: AUTO_MODEL_ID,
      messages: [{ role: "user", content: "test" }],
      stream: true,
    });
    assert.equal(resp.status, 200);
    const body = await resp.text();
    assert.equal((body.match(/:ping - /g) ?? []).length, 19);
    assert.deepEqual(parseEvents(body), ['{"choices":[{"delta":{"content":"recovered"}}]}']);
    assert.equal(hits, 2);
    assert.deepEqual(upstreamModels, [AUTO_TARGET_MODEL_ID, AUTO_TARGET_MODEL_ID]);
    assert.equal(proxyEvents("moma_507_retry").length, 1);
  });

  it("retries a GLM5.2 507 after role metadata without requiring finish_reason or choices", async () => {
    __setMoma507RetryForTest({ maxAttempts: 1, intervalMs: 5, totalBudgetMs: 1000 });
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (hits === 1) {
        res.end('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"model":"GLM5.2","error":{"code":507}}\n\n');
        return;
      }
      res.end('data: {"choices":[{"delta":{"content":"recovered"}}]}\n\n');
    });
    upstreams.push(upstream);
    registerGateway("moma-507-metadata", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("moma-507-metadata", paddedPayload("moma/coding-auto", 10_000));
    const events = parseEvents(await resp.text());
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(events[0]).choices[0].delta.content, "recovered");
    assert.equal(hits, 2);
    assert.equal(proxyEvents("moma_507_retry").length, 1);
  });

  it("does not retry 507 after an earlier business frame", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: first-output\n\n");
      res.end(`data: ${JSON.stringify({
        error: { code: 507, message: "模型异常，请稍后重试" },
        choices: [{ delta: {}, finish_reason: "error", index: 0 }],
        model: "GLM5.2",
      })}\n\n`);
    });
    upstreams.push(upstream);
    registerGateway("moma-507-after-output", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("moma-507-after-output", paddedPayload("moma/coding-auto", 10_000));
    const events = parseEvents(await resp.text());
    assert.equal(events[0], "first-output");
    assert.equal(JSON.parse(events[1]).error.code, 507);
    assert.equal(hits, 1);
    assert.equal(proxyEvents("moma_507_retry").length, 0);
  });

  it("passes a non-SSE response through for the eligible model", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"answer":"ok"}');
    });
    upstreams.push(upstream);
    registerGateway("moma-507-json", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("moma-507-json", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(await resp.text(), '{"answer":"ok"}');
    assert.equal(hits, 1);
    assert.equal(proxyEvents("moma_507_retry").length, 0);
  });

  it("does not retry a 507 frame that already carries business output", async () => {
    // 已有业务输出后中途报 507：重发会造成重复生成，直接透传。
    const partialThenError = `data:${JSON.stringify({
      id: "x",
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ delta: { content: "partial answer" }, finish_reason: "error", index: 0 }],
      model: "glm5.2",
    })}\n\n`;
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(partialThenError);
    });
    upstreams.push(upstream);
    registerGateway(
      "moma-glm52-partial",
      `http://127.0.0.1:${upstream.address().port}/v1`,
      { moma: true },
    );

    const resp = await postJson("moma-glm52-partial", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(parseEvents(await resp.text())[0]).error.code, 507);
    assert.equal(hits, 1, "no retry once any business output has been produced");
    assert.equal(proxyEvents("moma_507_retry").length, 0);
  });

  it("caps MOMA GLM5.2 507 retries by the total time budget before the attempt cap", async () => {
    // 预算封顶先于次数封顶：间隔超出剩余预算即停止重发。
    __setMoma507RetryForTest({ maxAttempts: 10, intervalMs: 600, totalBudgetMs: 700 });
    __setProxyTimeoutsForTest({ idleMs: 1500 });
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data:${JSON.stringify({
        id: "x",
        error: { code: 507, message: "模型异常，请稍后重试" },
        choices: [{ delta: {}, finish_reason: "error", index: 0 }],
        model: "glm5.2",
      })}\n\n`);
    });
    upstreams.push(upstream);
    registerGateway(
      "moma-glm52-budget",
      `http://127.0.0.1:${upstream.address().port}/v1`,
      { moma: true },
    );

    const resp = await postJson("moma-glm52-budget", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(parseEvents(await resp.text())[0]).error.code, 507);
    assert.equal(hits, 2, "budget blocks the second retry even with 10 allowed");
    assert.equal(proxyEvents("moma_507_retry_exhausted").length, 1);
  });

  it("does not reinterpret an HTTP status 507 response as context overflow", async () => {
    const upstreamBody = "upstream storage error";
    const upstream = await startUpstream((req, res) => {
      res.writeHead(507, { "Content-Type": "text/plain" });
      res.end(upstreamBody);
    });
    upstreams.push(upstream);
    registerGateway("http-507", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("http-507", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 507);
    assert.equal(await resp.text(), upstreamBody);
    assert.equal(proxyEvents("moma_context_overflow_507").length, 0);
  });

  it("does not reinterpret another model's SSE error.code=507 as context overflow", async () => {
    const gatewayError = `data:${JSON.stringify({
      id: "x",
      error: { code: 507, message: "temporary upstream failure" },
      choices: [{ delta: {}, finish_reason: "error", index: 0 }],
      model: "another-model",
    })}\n\n`;
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(gatewayError);
    });
    upstreams.push(upstream);
    registerGateway("other-507", `http://127.0.0.1:${upstream.address().port}/v1`, { moma: true });

    const resp = await postJson("other-507", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    const events = parseEvents(await resp.text());
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(events[0]).error.code, 507);
    assert.equal(JSON.parse(events[0]).model, "another-model");
    assert.equal(proxyEvents("moma_context_overflow_507").length, 0);
  });

  it("does not inspect another MOMA request target even if its body resembles GLM5.2 SSE 507", async () => {
    const gatewayError = `data:${JSON.stringify({
      id: "x",
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ delta: {}, finish_reason: "error", index: 0 }],
      model: "GLM-5.2-w4a8",
    })}\n\n`;
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(gatewayError);
    });
    upstreams.push(upstream);
    registerGateway("other-moma-target", `http://127.0.0.1:${upstream.address().port}/v1`, {
      moma: true,
    });

    const resp = await postJson("other-moma-target", paddedPayload("moma/dsv4", 10_000));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(parseEvents(await resp.text())[0]).error.code, 507);
    assert.equal(proxyEvents("moma_context_overflow_507").length, 0);
    assert.equal(proxyEvents("downstream_response_released").length, 0);
  });

  it("does not reinterpret the GLM5.2 SSE 507 contract for a non-MOMA provider", async () => {
    const gatewayError = `data:${JSON.stringify({
      id: "x",
      error: { code: 507, message: "模型异常，请稍后重试" },
      choices: [{ delta: {}, finish_reason: "error", index: 0 }],
      model: "GLM-5.2-w4a8",
      object: "chat.completion.chunk",
    })}\n\n`;
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(gatewayError);
    });
    upstreams.push(upstream);
    registerGateway("plain-glm52-507", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postJson("plain-glm52-507", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    const events = parseEvents(await resp.text());
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(events[0]).error.code, 507);
    assert.equal(proxyEvents("moma_context_overflow_507").length, 0);
    assert.equal(
      proxyEvents("downstream_response_released").length,
      0,
      "non-MOMA providers must stay on the immediate passthrough path",
    );
  });

  it("展示校准比例不再成为发送拦截条件", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // 第一发 1000 tokens(→10 b/t),第二发 2000(→5 b/t,成为最小值)。
      res.end(sseWithUsage(hits === 1 ? 1_000 : 2_000));
    });
    upstreams.push(upstream);
    registerGateway("gate-min", `http://127.0.0.1:${upstream.address().port}/v1`);

    for (let i = 0; i < 2; i++) {
      const resp = await postJson("gate-min", paddedPayload("dsv4", 10_000));
      assert.equal(resp.status, 200);
      await resp.text();
    }
    await waitFor(
      () => proxyEvents("stream_end").filter((e) => e.reason === "completed").length >= 2,
      "both calibration streams completed",
    );

    // 即使展示校准比例会把大文本估为超限，代理也必须完整转发。
    const resp = await postJson("gate-min", paddedPayload("dsv4", 500_000));
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(hits, 3);
    assert.equal(proxyEvents("preflight_overflow").length, 0);
  });

  it("in-window requests still pass after calibration", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1_000));
    });
    upstreams.push(upstream);
    registerGateway("gate-pass", `http://127.0.0.1:${upstream.address().port}/v1`);

    const calResp = await postJson("gate-pass", paddedPayload("dsv4", 10_000));
    await calResp.text();
    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "completed"),
      "calibration stream_end",
    );

    // ~50kB → 估 5k prompt token + 32k max_tokens = 37k,远在包络内。
    const resp = await postJson("gate-pass", paddedPayload("dsv4", 50_000));
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(proxyEvents("preflight_overflow").length, 0, "no false positive");
  });

  it("models outside the limits table are never gated, even with calibration", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1_000));
    });
    upstreams.push(upstream);
    registerGateway("gate-unknown", `http://127.0.0.1:${upstream.address().port}/v1`);

    // 先给表外模型建立校准(否则「放行」可能只是 fail-open,测不出查表分支)。
    const calResp = await postJson("gate-unknown", paddedPayload("totally-unknown-model", 10_000));
    await calResp.text();
    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "completed"),
      "calibration stream_end",
    );

    const resp = await postJson("gate-unknown", paddedPayload("totally-unknown-model", 1_000_000));
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(hits, 2, "table-unknown models bypass the gate by design");
  });

  it("智能推荐模型改写后同样不启用代理预检", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseWithUsage(1_000));
    });
    upstreams.push(upstream);
    registerAuto(`http://127.0.0.1:${upstream.address().port}/v1`);

    const calResp = await postJson(AUTO_PROVIDER_ID, {
      model: AUTO_MODEL_ID,
      max_tokens: 32_000,
      stream: true,
      messages: [{ role: "user", content: "x".repeat(10_000) }],
    });
    await calResp.text();
    await waitFor(
      () => proxyEvents("stream_end").some((e) => e.reason === "completed"),
      "calibration stream_end",
    );

    const resp = await postJson(AUTO_PROVIDER_ID, {
      model: AUTO_MODEL_ID,
      max_tokens: 32_000,
      stream: true,
      messages: [{ role: "user", content: "x".repeat(1_700_000) }],
    });
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(proxyEvents("preflight_overflow").length, 0);
  });

  it("passes a >64KB output-less body through unchanged", async () => {
    let hits = 0;
    const upstream = await startUpstream((req, res) => {
      hits += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("x".repeat(65_537));
    });
    upstreams.push(upstream);
    registerGateway(
      "guard-fail-open",
      `http://127.0.0.1:${upstream.address().port}/v1`,
      { moma: true },
    );

    const resp = await postJson("guard-fail-open", paddedPayload("moma/coding-auto", 10_000));
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("content-type"), "text/plain");
    assert.equal((await resp.text()).length, 65_537);
    await waitFor(() => proxyEvents("stream_end").length > 0, "stream_end log");
    assert.equal(proxyEvents("stream_end").at(-1).reason, "completed");
    assert.equal(hits, 1);
  });

  // ---- auto-router 云端候选清单解析（setAutoRouterAllowedModelsResolver）----
  // 解析器由 main.mjs 装配：按会话/父会话查云端策略缓存。这里只验证代理侧的调用
  // 边界与回退语义（云端缓存、能力登记由各自模块的测试覆盖）。
  describe("auto-router allowed_models resolver", () => {
    let resolverCalls;
    let resolverResult;

    /** 起一个记录出站请求体的假上游（网关 JSON 响应，流正常收尾）。 */
    async function upstreamCapturingBody() {
      const captured = { body: "" };
      const upstream = await startUpstream((req, res) => {
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
          captured.body += chunk;
        });
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        });
      });
      upstreams.push(upstream);
      return { captured, baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` };
    }

    function autoPost(headers, body = { model: AUTO_MODEL_ID, messages: [] }) {
      return fetch(`${proxyBaseUrl(AUTO_PROVIDER_ID)}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    }

    /** 断言出站请求体带 auto-router 插件并返回其候选清单。 */
    function sentAllowedModels(captured) {
      const payload = JSON.parse(captured.body);
      const plugin = (payload.plugins ?? []).find((candidate) => candidate?.id === "auto-router");
      assert.ok(plugin, "auto 目标请求必须带 auto-router 插件");
      return plugin.allowed_models;
    }

    beforeEach(() => {
      resolverCalls = [];
      resolverResult = () => null;
      setAutoRouterAllowedModelsResolver((context) => {
        resolverCalls.push(context);
        return resolverResult(context);
      });
    });

    afterEach(() => {
      setAutoRouterAllowedModelsResolver(null);
    });

    it("resolver 命中时以云端清单替换内置候选", async () => {
      const { captured, baseUrl } = await upstreamCapturingBody();
      registerAuto(baseUrl);
      resolverResult = () => ["cloud/deepseek-v5", "cloud/glm-6"];

      const response = await autoPost({ "X-Session-Affinity": "sess_main" });
      assert.equal(response.status, 200);
      await response.text();

      assert.deepEqual(sentAllowedModels(captured), ["cloud/deepseek-v5", "cloud/glm-6"]);
      assert.deepEqual(resolverCalls, [{
        providerId: AUTO_PROVIDER_ID,
        modelId: AUTO_TARGET_MODEL_ID,
        sessionId: "sess_main",
        parentSessionId: "",
      }]);
    });

    it("resolver 返回空值/空数组时回退内置清单", async () => {
      const { captured, baseUrl } = await upstreamCapturingBody();
      registerAuto(baseUrl);

      for (const fallback of [null, undefined, []]) {
        captured.body = "";
        resolverResult = () => fallback;
        const response = await autoPost({ "X-Session-Affinity": "sess_fallback" });
        assert.equal(response.status, 200);
        await response.text();
        assert.deepEqual(
          sentAllowedModels(captured),
          MOMA_AUTO_ROUTER_PLUGIN.allowed_models,
          String(fallback),
        );
      }
      assert.equal(resolverCalls.length, 3);
    });

    it("resolver 抛异常时回退内置清单且请求正常放行", async () => {
      const { captured, baseUrl } = await upstreamCapturingBody();
      registerAuto(baseUrl);
      resolverResult = () => {
        throw new Error("policy boom");
      };

      const response = await autoPost({ "X-Session-Affinity": "sess_throw" });
      assert.equal(response.status, 200, "resolver 失败不得让模型请求 500");
      await response.text();

      assert.deepEqual(sentAllowedModels(captured), MOMA_AUTO_ROUTER_PLUGIN.allowed_models);
      const failures = proxyEvents("auto_router_resolver_failed");
      assert.equal(failures.length, 1);
      assert.equal(failures[0].sessionId, "sess_throw");
      assert.match(failures[0].error, /policy boom/);
    });

    it("resolver 收到的会话身份来自 x-session-affinity / x-session-id / x-parent-session-id", async () => {
      const { baseUrl } = await upstreamCapturingBody();
      registerAuto(baseUrl);

      // 引擎 1.16.2：affinity = 当前会话，子代理会话额外带父会话头。
      let response = await autoPost({
        "X-Session-Affinity": "sess_child",
        "x-parent-session-id": "sess_parent",
      });
      await response.text();
      // 更高版本引擎：X-Session-Id 与 affinity 同时存在时优先 X-Session-Id。
      response = await autoPost({
        "X-Session-Id": "sess_preferred",
        "X-Session-Affinity": "sess_affinity",
      });
      await response.text();
      // 完全缺失：归一为空串（解析器侧按未命中处理）。
      response = await autoPost({});
      await response.text();

      assert.deepEqual(
        resolverCalls.map(({ sessionId, parentSessionId }) => ({ sessionId, parentSessionId })),
        [
          { sessionId: "sess_child", parentSessionId: "sess_parent" },
          { sessionId: "sess_preferred", parentSessionId: "" },
          { sessionId: "", parentSessionId: "" },
        ],
      );
    });

    it("非 auto 目标模型不调用 resolver", async () => {
      const { baseUrl } = await upstreamCapturingBody();
      registerGateway("resolver-non-auto-gateway", baseUrl);
      registerAuto(baseUrl);

      const requests = [
        ["resolver-non-auto-gateway", "test-model"],
        ["resolver-non-auto-gateway", "moma/auto"],
        ["resolver-non-auto-gateway", "moma/dsv4"],
      ];
      for (const [providerId, model] of requests) {
        const response = await fetch(`${proxyBaseUrl(providerId)}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages: [] }),
        });
        assert.equal(response.status, 200, `${providerId}/${model}`);
        await response.text();
      }
      assert.equal(resolverCalls.length, 0, "非 auto 目标模型不得触发云端候选解析");
    });

    it("setAutoRouterAllowedModelsResolver 传非函数即清除", async () => {
      const { captured, baseUrl } = await upstreamCapturingBody();
      registerAuto(baseUrl);
      // 故意传非函数：验证运行期「非函数即清除」的防御语义，类型检查在此按预期报错。
      // @ts-expect-error
      setAutoRouterAllowedModelsResolver("not-a-function");

      const response = await autoPost({ "X-Session-Affinity": "sess_cleared" });
      assert.equal(response.status, 200);
      await response.text();

      assert.deepEqual(sentAllowedModels(captured), MOMA_AUTO_ROUTER_PLUGIN.allowed_models);
      assert.equal(resolverCalls.length, 0, "解析器已被清除，不得再被调用");
    });
  });
});

describe("签名代理端口持久化", () => {
  let root;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "mw-model-proxy-port-"));
  });

  afterEach(async () => {
    await stopModelProxy();
    await rm(root, { recursive: true, force: true });
  });

  // 端口落不下去 → 下次启动换端口 → providers.jsonc 里全部内置模型的
  // baseURL 一起失效；dev 态运行时数据根可能不存在，写入必须自建目录。
  it("父目录不存在时自建目录并写入端口", async () => {
    const portFilePath = path.join(root, "missing", "nested", "model-proxy-port");
    const started = await startModelProxy({ portFilePath });

    assert.equal(started.ok, true);
    assert.equal(await readFile(portFilePath, "utf8"), String(started.port));
  });

  it("持久化失败时告警，不静默降级", async () => {
    // 把父目录占成普通文件 → mkdir/write 必失败。
    const blocked = path.join(root, "blocked");
    await writeFile(blocked, "not a directory", "utf8");
    const portFilePath = path.join(blocked, "model-proxy-port");

    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const started = await startModelProxy({ portFilePath });
      assert.equal(started.ok, true, "端口写不下去不应阻断代理启动");
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(
      warnings.some((line) => line.includes("failed to persist port")),
      `期望有持久化失败告警，实际：${JSON.stringify(warnings)}`,
    );
  });

  it("端口已落盘时下次启动复用同一端口", async () => {
    const portFilePath = path.join(root, "model-proxy-port");
    const first = await startModelProxy({ portFilePath });
    await stopModelProxy();

    const second = await startModelProxy({ portFilePath });
    assert.equal(second.port, first.port);
  });
});

// ---- 网关调用元数据捕获（上报 §3.8）----
// 采集链路端到端：代理在会话流终局把 modelCallId/上报身份/网关 usage 原子
// 落盘到 reportingModelRawDir 的 <sessionId>/ 子目录，供上报插件按时间窗关联。

describe("model-proxy call capture（上报调用元数据）", () => {
  const originalLog = console.log;
  const savedEnv = {};
  let proxyLogs = [];
  let upstreams = [];
  let registeredProviders = [];
  let dataRoot = "";
  let registryFile = "";

  function captureLog(...args) {
    proxyLogs.push(args.map(String).join(" "));
  }

  function captureDirFor(sessionId) {
    return path.join(dataRoot, "plugin-reporting", "model-raw", sessionId);
  }

  async function readCaptures(sessionId) {
    try {
      const names = (await readdir(captureDirFor(sessionId))).filter((n) => n.endsWith(".json"));
      const parsed = [];
      for (const name of names) {
        parsed.push(JSON.parse(await readFile(path.join(captureDirFor(sessionId), name), "utf8")));
      }
      return parsed;
    } catch {
      return [];
    }
  }

  async function waitFor(pred, what, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  function startUpstream(handler) {
    return new Promise((resolve) => {
      const s = createServer(handler);
      s.listen(0, "127.0.0.1", () => resolve(s));
    });
  }

  function registerGateway(providerId, upstreamBase) {
    upsertProxyProvider(providerId, {
      type: "gateway",
      upstreamUrl: upstreamBase,
      appId: "appid",
      appKey: "appkey",
      capability: "",
      apiKey: "static-token",
      host: "",
    });
    registeredProviders.push(providerId);
  }

  /** @param {string} providerId @param {{ body?: string, headers?: Record<string, string> }} [options] */
  function postToProxy(providerId, { body, headers = {} } = {}) {
    return fetch(`${proxyBaseUrl(providerId)}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: body ?? JSON.stringify({ model: "test-model", messages: [], stream: true }),
    });
  }

  beforeEach(async () => {
    proxyLogs = [];
    console.log = captureLog;
    for (const key of ["MOBILEWORK_DATA_DIR", "MW_REPORT_PLUGIN_ENABLED", "MOBILEWORK_MODEL_PROXY_DUMP_DIR"]) {
      savedEnv[key] = process.env[key];
    }
    dataRoot = await mkdtemp(path.join(os.tmpdir(), "mw-raw-capture-"));
    process.env.MOBILEWORK_DATA_DIR = dataRoot;
    process.env.MW_REPORT_PLUGIN_ENABLED = "true";
    registryFile = path.join(dataRoot, "model-trace-registry.ndjson");
    initModelTraceRegistry(registryFile);
    __resetReqPromptTurnsForTest();
    const started = await startModelProxy();
    assert.equal(started.ok, true, "model proxy should start");
  });

  afterEach(async () => {
    for (const id of registeredProviders) removeProxyProvider(id);
    registeredProviders = [];
    await Promise.race([stopModelProxy(), new Promise((r) => setTimeout(r, 2000))]);
    for (const s of upstreams) {
      s.closeAllConnections();
      await new Promise((r) => s.close(() => r()));
    }
    upstreams = [];
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    initModelTraceRegistry("");
    registryFile = "";
    await rm(dataRoot, { recursive: true, force: true });
    console.log = originalLog;
  });

  it("会话流正常收尾后落盘捕获，关联字段与网关 usage 齐全", async () => {
    const frames = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "你好" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "！" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 30 } } })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const frame of frames) res.write(frame);
      res.end();
    });
    upstreams.push(upstream);
    registerGateway("capture-gw", `http://127.0.0.1:${upstream.address().port}/v1`);

    const requestBody = JSON.stringify({ model: "test-model", messages: [{ role: "user", content: "hi" }] });
    const resp = await postToProxy("capture-gw", {
      body: requestBody,
      headers: { "x-session-id": "sess-capture-1" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    await waitFor(async () => (await readCaptures("sess-capture-1")).length > 0, "capture file");
    const captures = await readCaptures("sess-capture-1");
    assert.equal(captures.length, 1);
    const capture = captures[0];
    assert.equal(capture.sessionId, "sess-capture-1");
    assert.equal(capture.providerId, "capture-gw");
    assert.equal(capture.modelRef, "capture-gw/test-model");
    assert.equal(capture.status, "completed");
    assert.ok(capture.startedAt > 0);
    assert.ok(capture.finishedAt >= capture.startedAt);
    // 引擎所见上报身份（非 auto 与路由身份同值）+ 网关 usage 拆缓存读。
    assert.equal(capture.requestProviderId, "capture-gw");
    assert.equal(capture.requestModelRef, "capture-gw/test-model");
    assert.equal(capture.inputTokens, 70);
    assert.equal(capture.outputTokens, 7);
    assert.equal(capture.cacheReadTokens, 30);
  });

  it("显式设置 MOBILEWORK_MODEL_PROXY_DUMP_DIR 时落全量请求（含 system 消息便捷视图，不截断）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    upstreams.push(upstream);
    registerGateway("dump-gw", `http://127.0.0.1:${upstream.address().port}/v1`);

    const dumpDir = path.join(dataRoot, "model-dump");
    process.env.MOBILEWORK_MODEL_PROXY_DUMP_DIR = dumpDir;
    // 超长 system prompt：dump 必须拿到完整内容，不受长度限制。
    const systemPrompt = `SYS-${"长".repeat(5000)}`;
    const resp = await postToProxy("dump-gw", {
      body: JSON.stringify({
        model: "test-model",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "system", content: "第二条 system" },
          { role: "user", content: "hi" },
        ],
      }),
      headers: { "x-session-id": "sess-dump" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    const readDumps = async () => {
      try {
        const names = (await readdir(dumpDir)).filter((name) => name.endsWith(".json"));
        const parsed = [];
        for (const name of names) parsed.push(JSON.parse(await readFile(path.join(dumpDir, name), "utf8")));
        return parsed;
      } catch {
        return [];
      }
    };
    await waitFor(async () => (await readDumps()).length > 0, "dump file");

    const [dump] = await readDumps();
    assert.equal(dump.sessionId, "sess-dump");
    assert.equal(dump.providerId, "dump-gw");
    // 便捷视图：直接看到几条 system、各自全文
    assert.equal(dump.systemMessageCount, 2);
    assert.equal(dump.systemMessages[0].content, systemPrompt);
    assert.equal(dump.systemMessages[1].content, "第二条 system");
    // 完整请求体原样保留
    assert.equal(dump.request.messages[0].content, systemPrompt);
  });

  it("上报开关关闭时不落盘", async () => {
    process.env.MW_REPORT_PLUGIN_ENABLED = "false";
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("capture-off", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("capture-off", {
      headers: { "x-session-id": "sess-disabled" },
    });
    assert.equal(resp.status, 200);
    await resp.text();
    await new Promise((r) => setTimeout(r, 100));

    assert.deepEqual(await readCaptures("sess-disabled"), []);
    let exists = false;
    try {
      await readdir(path.join(dataRoot, "plugin-reporting", "model-raw"));
      exists = true;
    } catch {
      exists = false;
    }
    assert.equal(exists, false, "model-raw 根目录不应被创建");
  });

  it("引擎未带会话头时不落盘（无从关联）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("capture-nosess", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("capture-nosess");
    assert.equal(resp.status, 200);
    await resp.text();
    await new Promise((r) => setTimeout(r, 100));

    let exists = false;
    try {
      await readdir(path.join(dataRoot, "plugin-reporting", "model-raw"));
      exists = true;
    } catch {
      exists = false;
    }
    assert.equal(exists, false, "model-raw 根目录不应被创建");
  });

  // ---- 网关追踪头（新旧轮次与调用头共享同一身份）----
  // x-msg-id 取上报插件写的 current-turn 指针（或引擎入站头透传），
  // x-model-call-id 代理生成 mcall_<UUID> 随捕获落盘，上报复用同值。

  function proxyEvents(name) {
    const prefix = "[model-proxy] ";
    return proxyLogs
      .filter((l) => l.startsWith(`${prefix}${name} `))
      .map((l) => JSON.parse(l.slice(prefix.length + name.length + 1)));
  }

  async function writeCurrentTurn(sessionId, turnId, fields = {}) {
    const dir = path.join(dataRoot, "plugin-reporting", "current-turn");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, `${sessionId}.json`),
      JSON.stringify({
        turnId,
        at: Date.now(),
        ...(fields.prompt ? { prompt: fields.prompt } : {}),
        ...(fields.internal ? { internal: fields.internal } : {}),
      }),
      "utf8",
    );
  }

  it("网关请求带 x-model-call-id 与 x-msg-id（读 current-turn 指针）", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace3-gw", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-3hdr", "msg_turn_1");

    const resp = await postToProxy("trace3-gw", {
      headers: { "x-session-id": "sess-3hdr" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    assert.equal(captured.length, 1);
    assert.equal(captured[0]["x-session-id"], "sess-3hdr");
    assert.equal(captured[0]["x-msg-id"], "msg_turn_1");
    assert.match(captured[0]["x-model-call-id"], /^mcall_[0-9a-f-]{36}$/);
    assert.equal(captured[0]["x-turn-id"], captured[0]["x-msg-id"]);
    assert.equal(captured[0]["x-step-id"], captured[0]["x-model-call-id"]);
    // 结算核对锚点：checkMessage 用该轮最后一条 model-call-id 校验云端是否已入账。
    assert.equal(resolveLastGatewayModelCallId("msg_turn_1"), captured[0]["x-model-call-id"]);
  });

  it("同一轮多次网关调用只保留最后一次 model-call-id（结算核对用）", () => {
    __resetLastGatewayModelCallsForTest();
    __rememberGatewayModelCallForTest("msg_turn_map", "mcall_first");
    __rememberGatewayModelCallForTest("msg_turn_map", "mcall_last");
    assert.equal(resolveLastGatewayModelCallId("msg_turn_map"), "mcall_last");
    // 入参首尾空白按同一轮处理；空值不猜。
    assert.equal(resolveLastGatewayModelCallId("  msg_turn_map  "), "mcall_last");
    assert.equal(resolveLastGatewayModelCallId(""), "");
    assert.equal(resolveLastGatewayModelCallId("msg_turn_unknown"), "");
    __resetLastGatewayModelCallsForTest();
  });

  it("无指针且无入站头时不发 x-msg-id，x-model-call-id 仍生成", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace3-nomsg", `http://127.0.0.1:${upstream.address().port}/v1`);

    const resp = await postToProxy("trace3-nomsg", {
      headers: { "x-session-id": "sess-nomsg" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    assert.ok(!("x-msg-id" in captured[0]), "无轮次来源时不得发送空 x-msg-id");
    assert.ok(!("x-turn-id" in captured[0]), "无轮次来源时不得发送空 x-turn-id");
    assert.match(captured[0]["x-model-call-id"], /^mcall_/);
    assert.equal(captured[0]["x-step-id"], captured[0]["x-model-call-id"]);
  });

  it("入站 x-msg-id 头优先于 current-turn 指针（引擎就绪后透传）", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace3-inbound", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-inbound", "msg_from_pointer");

    const resp = await postToProxy("trace3-inbound", {
      headers: { "x-session-id": "sess-inbound", "x-msg-id": "msg_from_engine" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    assert.equal(captured[0]["x-msg-id"], "msg_from_engine");
    assert.equal(captured[0]["x-turn-id"], captured[0]["x-msg-id"]);
    assert.equal(captured[0]["x-step-id"], captured[0]["x-model-call-id"]);
  });

  it("捕获文件携带 msgId/modelCallId，与网关头同值", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    registerGateway("trace3-capture", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-capture-3hdr", "msg_turn_9");

    const resp = await postToProxy("trace3-capture", {
      headers: { "x-session-id": "sess-capture-3hdr" },
    });
    assert.equal(resp.status, 200);
    await resp.text();

    await waitFor(async () => (await readCaptures("sess-capture-3hdr")).length > 0, "capture file");
    const [capture] = await readCaptures("sess-capture-3hdr");
    assert.equal(capture.msgId, "msg_turn_9");
    assert.equal(capture.modelCallId, captured[0]["x-model-call-id"]);
  });

  it("MW_TRACE_GATEWAY_HEADERS=1 的 trace 行携带三头", async () => {
    const prevTrace = process.env.MW_TRACE_GATEWAY_HEADERS;
    process.env.MW_TRACE_GATEWAY_HEADERS = "1";
    try {
      const upstream = await startUpstream((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      upstreams.push(upstream);
      registerGateway("trace3-log", `http://127.0.0.1:${upstream.address().port}/v1`);
      await writeCurrentTurn("sess-trace3", "msg_trace_3", { prompt: "追踪用提示词" });

      const resp = await postToProxy("trace3-log", {
        headers: { "x-session-id": "sess-trace3" },
      });
      assert.equal(resp.status, 200);
      await resp.text();

      const events = proxyEvents("gateway_trace_headers");
      assert.equal(events.length, 1);
      assert.equal(events[0]["x-session-id"], "sess-trace3");
      assert.equal(events[0]["x-msg-id"], "msg_trace_3");
      assert.match(events[0]["x-model-call-id"], /^mcall_/);
      assert.equal(events[0]["x-model-name"], "trace3-log/test-model");
      assert.equal(
        events[0]["x-req-prompt"],
        "set",
        "trace 行只记是否带，不把用户提示词原文写进 main.log",
      );
    } finally {
      if (prevTrace === undefined) {
        delete process.env.MW_TRACE_GATEWAY_HEADERS;
      } else {
        process.env.MW_TRACE_GATEWAY_HEADERS = prevTrace;
      }
    }
  });

  it("无委派头时子代理回退父会话当前轮 msgId；首请求带父轮提示词，后续不重复", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-parent", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("parent-s", "msg_parent_turn", { prompt: "父轮用户问题" });
    await writeCurrentTurn("child-s", "msg_child_turn");
    const childHeaders = {
      "x-session-id": "child-s",
      "x-parent-session-id": "parent-s",
      "x-msg-id": "msg_child_turn",
      [GATEWAY_OWN_MSG_ID_HEADER]: "msg_child_turn",
    };

    const first = await postToProxy("trace-parent", { headers: childHeaders });
    assert.equal(first.status, 200);
    await first.text();
    assert.equal(captured[0]["x-msg-id"], "msg_parent_turn");
    assert.equal(captured[0]["x-turn-id"], "msg_parent_turn");
    // 父轮的首个网关请求如果走了别的 provider，子代理这次就是该轮第一个
    // 网关请求：用父轮提示词补上；同轮后续调用不重复。
    assert.equal(
      decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]),
      "父轮用户问题",
    );

    const second = await postToProxy("trace-parent", { headers: childHeaders });
    await second.text();
    assert.ok(!(GATEWAY_REQ_PROMPT_HEADER in captured[1]));
  });

  it("引擎 x-mw-parent-msg-id 优先于父会话 current-turn 指针（父会话排队新消息不串轮）", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-parent-delegated", `http://127.0.0.1:${upstream.address().port}/v1`);
    // 父会话指针已经前移到排队的新轮；子代理仍属于发起委派的旧轮。
    await writeCurrentTurn("parent-h", "msg_parent_next", { prompt: "父轮排队的新消息" });
    await writeCurrentTurn("child-h", "msg_child_turn");

    const resp = await postToProxy("trace-parent-delegated", {
      headers: {
        "x-session-id": "child-h",
        "x-parent-session-id": "parent-h",
        "x-msg-id": "msg_parent_delegated",
        [GATEWAY_PARENT_MSG_ID_HEADER]: "msg_parent_delegated",
        [GATEWAY_OWN_MSG_ID_HEADER]: "msg_child_turn",
      },
    });
    assert.equal(resp.status, 200);
    await resp.text();
    assert.equal(captured[0]["x-msg-id"], "msg_parent_delegated");
    assert.equal(captured[0]["x-turn-id"], "msg_parent_delegated");
    // 指针是新轮、委派轮是旧轮：子代理不重复带提示词（父轮首请求已经带过）。
    assert.ok(!(GATEWAY_REQ_PROMPT_HEADER in captured[0]));
  });

  it("子代理网关请求的 registry msgId 仍用本会话轮锚（x-mw-own-msg-id）", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-registry-child", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("parent-otlp", "msg_parent_turn");
    await writeCurrentTurn("child-otlp", "msg_child_turn");

    const resp = await postToProxy("trace-registry-child", {
      headers: {
        "x-session-id": "child-otlp",
        "x-parent-session-id": "parent-otlp",
        "x-msg-id": "msg_parent_turn",
        [GATEWAY_PARENT_MSG_ID_HEADER]: "msg_parent_turn",
        [GATEWAY_OWN_MSG_ID_HEADER]: "msg_child_turn",
      },
    });
    assert.equal(resp.status, 200);
    await resp.text();
    await waitFor(() => {
      try {
        return readFileSync(registryFile, "utf8").trim().length > 0;
      } catch {
        return false;
      }
    }, "model trace registry entry");

    const entry = JSON.parse(
      readFileSync(registryFile, "utf8").trim().split("\n").at(-1),
    );
    assert.equal(
      entry.sessionId,
      "child-otlp",
      "registry 按子会话自己的 sessionID 消费",
    );
    assert.equal(
      entry.msgId,
      "msg_child_turn",
      "registry 必须用子会话自己的轮锚，不能被网关父轮 x-msg-id 覆盖，否则 OTEL join key 错位",
    );
  });

  it("x-req-prompt：每轮第一个网关请求带提示词，同轮后续请求不重复", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-prompt", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-prompt", "msg_prompt_1", { prompt: "帮我写一份周报" });

    const send = (msgId) => postToProxy("trace-prompt", {
      headers: { "x-session-id": "sess-prompt", "x-msg-id": msgId },
    });
    const first = await send("msg_prompt_1");
    assert.equal(first.status, 200);
    await first.text();
    assert.equal(
      decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]),
      "帮我写一份周报",
    );

    // 同一轮的第二/第三次模型调用（工具续跑）：首请求已经带过。
    const second = await send("msg_prompt_1");
    await second.text();
    assert.ok(!(GATEWAY_REQ_PROMPT_HEADER in captured[1]));

    // 新轮：换轮锚后重新带一次。
    await writeCurrentTurn("sess-prompt", "msg_prompt_2", { prompt: "第二个问题" });
    const third = await send("msg_prompt_2");
    await third.text();
    assert.equal(
      decodeURIComponent(captured[2][GATEWAY_REQ_PROMPT_HEADER]),
      "第二个问题",
    );
  });

  it("x-req-prompt 按 100 字截断；无指针时从请求体最后一条 user 消息兜底", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-prompt-body", `http://127.0.0.1:${upstream.address().port}/v1`);

    const longPrompt = "长".repeat(120);
    await writeCurrentTurn("sess-long", "msg_long", { prompt: longPrompt });
    const truncated = await postToProxy("trace-prompt-body", {
      headers: { "x-session-id": "sess-long", "x-msg-id": "msg_long" },
    });
    await truncated.text();
    const decoded = decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]);
    assert.equal([...decoded].length, 100);
    assert.equal(decoded, truncateGatewayReqPrompt(longPrompt));

    const body = JSON.stringify({
      model: "test-model",
      messages: [{ role: "user", content: "从请求体取的提示词" }],
    });
    const fallback = await postToProxy("trace-prompt-body", {
      body,
      headers: { "x-session-id": "sess-body-only", "x-msg-id": "msg_body" },
    });
    await fallback.text();
    assert.equal(
      decodeURIComponent(captured[1][GATEWAY_REQ_PROMPT_HEADER]),
      "从请求体取的提示词",
    );

    // 最后一条 user 只有图片/附件、没有文本：不能把更早一轮的提示词顶上来。
    const attachmentOnly = JSON.stringify({
      model: "test-model",
      messages: [
        { role: "user", content: "上一轮的旧提示词" },
        { role: "assistant", content: "上一轮回答" },
        { role: "user", content: [{ type: "image_url", image_url: { url: "file:///tmp/a.png" } }] },
      ],
    });
    const noText = await postToProxy("trace-prompt-body", {
      body: attachmentOnly,
      headers: { "x-session-id": "sess-body-attachment", "x-msg-id": "msg_attach" },
    });
    await noText.text();
    assert.ok(
      !(GATEWAY_REQ_PROMPT_HEADER in captured[2]),
      "最后一条 user 没有文本时宁可不发，不能回退到上一轮",
    );
  });

  it("x-req-prompt 在连接失败重试时仍保留，成功后同轮不再重复", async () => {
    const captured = [];
    let calls = 0;
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      calls += 1;
      if (calls === 1) {
        req.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-retry", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-retry", "msg_retry", { prompt: "重试提示词" });
    const send = () => postToProxy("trace-retry", {
      headers: { "x-session-id": "sess-retry", "x-msg-id": "msg_retry" },
    });

    const failed = await send();
    assert.equal(failed.status, 502, "首次连接失败按既有协议回 502");
    await failed.text();
    assert.equal(
      decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]),
      "重试提示词",
      "首次请求确实带了提示词（只是没到达上游）",
    );

    const retried = await send();
    assert.equal(retried.status, 200);
    await retried.text();
    assert.equal(
      decodeURIComponent(captured[1][GATEWAY_REQ_PROMPT_HEADER]),
      "重试提示词",
      "上游未收到时，重试必须补上首请求提示词",
    );

    const afterSuccess = await send();
    await afterSuccess.text();
    assert.ok(
      !(GATEWAY_REQ_PROMPT_HEADER in captured[2]),
      "上游已收到后，同轮后续调用不再重复带",
    );
  });

  it("内部调用（title）先跑时用指针提示词补首请求，主请求不再重复", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-prompt-title", `http://127.0.0.1:${upstream.address().port}/v1`);
    await writeCurrentTurn("sess-title", "msg_title_turn", { prompt: "用户真正的问题" });

    // 标题生成先于主请求：它也是本轮第一个网关请求，用指针提示词补上，
    // 避免压缩把主请求换到合成轮后整轮提示词丢失。
    const title = await postToProxy("trace-prompt-title", {
      headers: {
        "x-session-id": "sess-title",
        "x-msg-id": "msg_title_turn",
        "x-mw-context-agent": encodeURIComponent("title"),
      },
    });
    await title.text();
    assert.equal(
      decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]),
      "用户真正的问题",
    );

    const main = await postToProxy("trace-prompt-title", {
      headers: {
        "x-session-id": "sess-title",
        "x-msg-id": "msg_title_turn",
        "x-mw-context-agent": encodeURIComponent("build"),
      },
    });
    await main.text();
    assert.ok(!(GATEWAY_REQ_PROMPT_HEADER in captured[1]));
  });

  it("无指针时内部调用的请求体不当提示词；主请求才从请求体兜底", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-prompt-title-body", `http://127.0.0.1:${upstream.address().port}/v1`);

    const title = await postToProxy("trace-prompt-title-body", {
      body: JSON.stringify({
        model: "test-model",
        messages: [{ role: "user", content: "Generate a title for this conversation:" }],
      }),
      headers: {
        "x-session-id": "sess-title-body",
        "x-msg-id": "msg_title_body",
        "x-mw-context-agent": encodeURIComponent("title"),
      },
    });
    await title.text();
    assert.ok(!(GATEWAY_REQ_PROMPT_HEADER in captured[0]));

    const main = await postToProxy("trace-prompt-title-body", {
      body: JSON.stringify({
        model: "test-model",
        messages: [{ role: "user", content: "用户真正的问题" }],
      }),
      headers: {
        "x-session-id": "sess-title-body",
        "x-msg-id": "msg_title_body",
        "x-mw-context-agent": encodeURIComponent("build"),
      },
    });
    await main.text();
    assert.equal(
      decodeURIComponent(captured[1][GATEWAY_REQ_PROMPT_HEADER]),
      "用户真正的问题",
    );
  });

  it("记忆整理请求的 x-req-prompt 固定为 MobileWork记忆整理", async () => {
    const captured = [];
    const upstream = await startUpstream((req, res) => {
      captured.push(req.headers);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    upstreams.push(upstream);
    registerGateway("trace-prompt-memory", `http://127.0.0.1:${upstream.address().port}/v1`);

    await writeCurrentTurn("sess-mem", "msg_mem", {
      prompt: "【已有记忆】\n大量对话转写",
      internal: "memory",
    });
    const fromPointer = await postToProxy("trace-prompt-memory", {
      headers: { "x-session-id": "sess-mem", "x-msg-id": "msg_mem" },
    });
    await fromPointer.text();
    assert.equal(
      decodeURIComponent(captured[0][GATEWAY_REQ_PROMPT_HEADER]),
      GATEWAY_MEMORY_CURATION_REQ_PROMPT,
    );

    // 指针缺失（插件重载/关上报）时，引擎插件头仍能标记内部会话。
    await writeCurrentTurn("sess-mem-header", "msg_mem_header");
    const fromHeader = await postToProxy("trace-prompt-memory", {
      headers: {
        "x-session-id": "sess-mem-header",
        "x-msg-id": "msg_mem_header",
        [GATEWAY_INTERNAL_KIND_HEADER]: "memory",
      },
    });
    await fromHeader.text();
    assert.equal(
      decodeURIComponent(captured[1][GATEWAY_REQ_PROMPT_HEADER]),
      GATEWAY_MEMORY_CURATION_REQ_PROMPT,
    );
  });

  it("auto 请求捕获双身份：上报身份不变，路由身份跟随 VIP 目录目标", async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: [DONE]\n\n");
    });
    upstreams.push(upstream);
    upsertProxyProvider(AUTO_PROVIDER_ID, {
      type: "gateway",
      upstreamUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
      appId: "appid",
      appKey: "appkey",
      capability: "",
      apiKey: "static-token",
      host: "",
      autoTargetModelId: "vip-model",
      autoTargetProviderId: "juzhi-vip-model",
    });
    registeredProviders.push(AUTO_PROVIDER_ID);

    // The request already captured its entry before awaiting the login token.
    // Simulate a catalog refresh replacing that entry during the await.
    setGatewayTokenResolver(async () => {
      upsertProxyProvider(AUTO_PROVIDER_ID, {
        type: "gateway", upstreamUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
        autoTargetModelId: "next-model", autoTargetProviderId: "moma-next-model",
      });
      return "test-token";
    });
    let resp;
    try {
      resp = await postToProxy(AUTO_PROVIDER_ID, {
        body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "hi" }] }),
        headers: { "x-session-id": "sess-capture-auto" },
      });
    } finally {
      setGatewayTokenResolver(null);
    }
    assert.equal(resp.status, 200);
    await resp.text();

    await waitFor(async () => (await readCaptures("sess-capture-auto")).length > 0, "capture file");
    const [capture] = await readCaptures("sess-capture-auto");
    assert.equal(capture.requestProviderId, AUTO_PROVIDER_ID);
    assert.equal(capture.requestModelRef, `${AUTO_PROVIDER_ID}/${AUTO_MODEL_ID}`);
    assert.equal(capture.providerId, "juzhi-vip-model");
    assert.equal(capture.modelRef, "juzhi-vip-model/vip-model");
  });
});


it("请求改写链复用解析对象并保持最终出站报文一致", () => {
  const cache = {};
  const body = Buffer.from(JSON.stringify({ model: AUTO_MODEL_ID, messages: [{ role: "user", content: "你好" }] }));
  const rewritten = rewriteAutoRequestBody(body, AUTO_TARGET_MODEL_ID, cache);
  assert.equal(rewritten.ok, true);
  assert.equal(cache.body, rewritten.body);
  // 已缓存的报文禁止再次解码；后续改写必须复用解析结果。
  rewritten.body.toString = () => { throw new Error("重复解码"); };
  const moderated = injectMomaModerationFlag(rewritten.body, AUTO_TARGET_MODEL_ID, undefined, cache);
  assert.notEqual(moderated, rewritten.body);
  moderated.toString = () => { throw new Error("重复解码"); };
  const finalBody = injectMomaAutoRouterPlugin(moderated, AUTO_TARGET_MODEL_ID, undefined, cache);
  const finalPayload = JSON.parse(finalBody.toString("utf8"));
  assert.deepEqual(cache.payload, finalPayload);
  assert.equal(cache.body, finalBody);
  assert.equal(finalPayload.model, AUTO_TARGET_MODEL_ID);
  assert.equal(finalPayload.enable_moderation, false);
  assert.deepEqual(finalPayload.messages, [{ role: "user", content: "你好" }]);
  assert.ok(finalPayload.plugins.some(plugin => plugin.id === "auto-router"));
});
