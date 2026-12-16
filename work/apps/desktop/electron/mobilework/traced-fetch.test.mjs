import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as api from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { W3CTraceContextPropagator } from "@opentelemetry/core";

import {
  describeEgress,
  summarizeError,
  tracedEgress,
  tracedFetch,
  tracedRequestIntranet,
  withEgressSpan,
} from "./traced-fetch.mjs";
import { setIntranetFetchForTest } from "./intranet-fetch.mjs";
import { initEngineTraceRegistry } from "./engine-trace-registry.mjs";
import { runWithSessionTraceContext } from "./session-trace-context.mjs";

api.propagation.setGlobalPropagator(new W3CTraceContextPropagator());

function createRuntime() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({ "service.name": "mobilework" }),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  return {
    exporter,
    provider,
    runtime: {
      active: true,
      api,
      tracer: provider.getTracer("mobilework.desktop.test"),
      debug: false,
    },
  };
}

function inactiveRuntime() {
  return { active: false };
}

const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

test("describeEgress：span 名缺省、method 大写、path 不含 query", () => {
  const descriptor = describeEgress(
    "https://example.test/mw2yunxi/api/asset/api/v1/admin/x?token=secret#hash",
    { method: "post" },
    { egressClass: "yunxi", operation: "assets.fetch", attributes: { "assets.method": "POST" } },
  );
  assert.equal(descriptor.spanName, "mobile_work.yunxi.assets.fetch");
  assert.equal(descriptor.attributes["http.request.method"], "POST");
  assert.equal(descriptor.attributes["server.address"], "example.test");
  assert.equal(descriptor.attributes["url.path"], "/mw2yunxi/api/asset/api/v1/admin/x");
  assert.equal(descriptor.attributes["mobilework.egress.class"], "yunxi");
  assert.equal(descriptor.attributes["mobilework.operation"], "assets.fetch");
  assert.equal(descriptor.attributes["assets.method"], "POST");
  assert.equal(JSON.stringify(descriptor.attributes).includes("token"), false);
});

test("开关关闭时字节级透传：不建 span、不加头", async () => {
  const calls = [];
  const baseFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  };
  const init = { method: "GET", headers: { Authorization: "Bearer token" } };
  await tracedFetch(baseFetch, "https://example.test/x", init, {
    egressClass: "yunxi",
    operation: "test",
  }, { ensureOtel: async () => inactiveRuntime() });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].init, init);
});

test("启用时建 CLIENT span、注入 traceparent、保留原头并记录状态码", async () => {
  const { exporter, runtime } = createRuntime();
  const calls = [];
  const baseFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  };
  const response = await tracedFetch(
    baseFetch,
    "https://example.test/mw2yunxi/api/tokensmgr/api/tokensCheck/getRemainTokenPoint?x=1",
    { method: "POST", headers: { Authorization: "Bearer token", "Content-Type": "application/json" } },
    { egressClass: "yunxi", operation: "usage.remain_token_point" },
    { ensureOtel: async () => runtime },
  );
  assert.equal(response.status, 200);
  const sentHeaders = calls[0].init.headers;
  assert.ok(sentHeaders instanceof Headers);
  assert.equal(sentHeaders.get("authorization"), "Bearer token");
  assert.equal(sentHeaders.get("content-type"), "application/json");
  const traceparent = sentHeaders.get("traceparent");
  assert.match(traceparent, TRACEPARENT_PATTERN);

  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.yunxi.usage.remain_token_point");
  assert.equal(span.kind, api.SpanKind.CLIENT);
  assert.equal(span.attributes["http.request.method"], "POST");
  assert.equal(span.attributes["http.response.status_code"], 200);
  assert.equal(span.attributes["user.name"], undefined); // 身份由共享处理器写入 Resource
  assert.equal(span.attributes["mobilework.egress.class"], "yunxi");
  assert.equal(span.attributes["url.path"], "/mw2yunxi/api/tokensmgr/api/tokensCheck/getRemainTokenPoint");
  // traceparent 的 trace-id 与导出 span 一致
  assert.equal(traceparent.split("-")[1], span.spanContext().traceId);
});

test("HTTP 5xx 标记 SpanStatus=ERROR；网络异常记录 error 并原样抛出", async () => {
  const { exporter, runtime } = createRuntime();
  const error = new Error("boom");
  await assert.rejects(
    tracedFetch(
      async () => {
        throw error;
      },
      "https://example.test/x",
      {},
      { egressClass: "maf", operation: "moderate" },
      { ensureOtel: async () => runtime },
    ),
    (thrown) => thrown === error,
  );
  const [errorSpan] = exporter.getFinishedSpans();
  assert.equal(errorSpan.status.code, api.SpanStatusCode.ERROR);
  assert.equal(errorSpan.attributes["error.type"], "Error");

  exporter.reset();
  await tracedFetch(
    async () => new Response(null, { status: 503 }),
    "https://example.test/x",
    {},
    { egressClass: "ota", operation: "check_update" },
    { ensureOtel: async () => runtime },
  );
  const [serverErrorSpan] = exporter.getFinishedSpans();
  assert.equal(serverErrorSpan.attributes["http.response.status_code"], 503);
  assert.equal(serverErrorSpan.status.code, api.SpanStatusCode.ERROR);
});

test("tracedEgress：请求 + 解析写入同一条 span（MAF 送检样式），不泄漏内容", async () => {
  const { exporter, runtime } = createRuntime();
  const result = await tracedEgress(
    {
      spanName: "mobile_work.maf.moderate",
      attributes: {
        "maf.facet": "streamOutput",
        "maf.content_chars": 12,
        "maf.session_id": "session-1",
        "maf.run_id": "run-1",
      },
    },
    async (scope) => {
      const response = new Response(JSON.stringify({ decision: 2 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      scope.setHttpStatus(response.status);
      scope.setAttributes({ "maf.decision": 2 });
      return response.json();
    },
    { ensureOtel: async () => runtime },
  );
  assert.deepEqual(result, { decision: 2 });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.maf.moderate");
  assert.equal(span.attributes["maf.facet"], "streamOutput");
  assert.equal(span.attributes["maf.decision"], 2);
  assert.equal(span.attributes["maf.session_id"], "session-1");
  assert.equal(span.attributes["maf.run_id"], "run-1");
  assert.equal(JSON.stringify(span.attributes).includes("History"), false);
});

test("tracedRequestIntranet：包住 net.fetch 入口并注入追踪头", async () => {
  const { exporter, runtime } = createRuntime();
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  });
  try {
    await tracedRequestIntranet(
      "https://example.test/mw2yunxi/api/rbacmgr/api/gm/user/mw/info",
      { method: "GET", headers: { Authorization: "Bearer t" } },
      { egressClass: "yunxi", operation: "auth.userinfo" },
      { ensureOtel: async () => runtime },
    );
  } finally {
    setIntranetFetchForTest(undefined);
  }
  assert.equal(calls.length, 1);
  const headers = calls[0].init.headers;
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get("authorization"), "Bearer t");
  assert.match(headers.get("traceparent"), TRACEPARENT_PATTERN);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.yunxi.auth.userinfo");
  assert.equal(headers.get("traceparent").split("-")[1], span.spanContext().traceId);
});

test("withEgressSpan：业务流程 span 作为父级，内部请求自动成为子 span（同一条 trace）", async () => {
  const { exporter, runtime } = createRuntime();
  const response = await withEgressSpan(
    {
      spanName: "mobile_work.flow.example",
      attributes: { "mobilework.flow": "example", "mobilework.egress.class": "yunxi" },
    },
    async (scope) => {
      scope.setAttributes({ "flow.step": "start" });
      return tracedFetch(
        async () => new Response(null, { status: 200 }),
        "https://example.test/flow/step",
        { method: "GET" },
        { egressClass: "sample", operation: "inner" },
        { ensureOtel: async () => runtime },
      );
    },
    { ensureOtel: async () => runtime },
  );
  assert.equal(response.status, 200);
  const spans = exporter.getFinishedSpans();
  assert.equal(spans.length, 2);
  const flow = spans.find((span) => span.name === "mobile_work.flow.example");
  const inner = spans.find((span) => span.name === "mobile_work.sample.inner");
  assert.ok(flow);
  assert.ok(inner);
  assert.equal(flow.kind, api.SpanKind.INTERNAL);
  assert.equal(inner.kind, api.SpanKind.CLIENT);
  assert.equal(inner.spanContext().traceId, flow.spanContext().traceId);
  assert.equal(inner.parentSpanContext?.spanId, flow.spanContext().spanId);
});

test("统一会话 trace 上下文：出站 span 自动续接会话 trace 并补 session.id", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mobilework-session-trace-"));
  const file = path.join(dir, "engine-trace-registry.ndjson");
  const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  try {
    initEngineTraceRegistry(file);
    writeFileSync(file, `${JSON.stringify({ s: "ses_ambient", r: "msg_1", tp: traceparent, at: 1 })}\n`);
    const { exporter, runtime } = createRuntime();
    const calls = [];
    setIntranetFetchForTest(async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 200 });
    });
    try {
      await runWithSessionTraceContext({ sessionId: "ses_ambient" }, async () => {
        await tracedRequestIntranet(
          "https://example.test/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint",
          { method: "POST" },
          { egressClass: "yunxi", operation: "usage.remain_token_count" },
          { ensureOtel: async () => runtime },
        );
      });
    } finally {
      setIntranetFetchForTest(undefined);
    }
    const sent = new Headers(calls[0].init.headers);
    assert.equal(sent.get("traceparent").split("-")[1], "4bf92f3577b34da6a3ce929d0e0e4736");
    const [span] = exporter.getFinishedSpans();
    assert.equal(span.spanContext().traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
    assert.equal(span.parentSpanContext?.spanId, "00f067aa0ba902b7");
    assert.equal(span.attributes["session.id"], "ses_ambient");
  } finally {
    initEngineTraceRegistry("");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tracedRequestIntranet：parentTraceparent（会话 run）让 checkTokens 出站头与会话同 trace", async () => {
  const { exporter, runtime } = createRuntime();
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  });
  const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  try {
    await tracedRequestIntranet(
      "https://example.test/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint",
      { method: "POST", headers: { Authorization: "Bearer token" } },
      { egressClass: "yunxi", operation: "usage.remain_token_count" },
      { ensureOtel: async () => runtime, parentTraceparent: traceparent },
    );
  } finally {
    setIntranetFetchForTest(undefined);
  }
  const sent = new Headers(calls[0].init.headers);
  const header = sent.get("traceparent");
  assert.match(header, TRACEPARENT_PATTERN);
  assert.equal(header.split("-")[1], "4bf92f3577b34da6a3ce929d0e0e4736");
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.spanContext().traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(span.parentSpanContext?.spanId, "00f067aa0ba902b7");
});

test("withEgressSpan：显式 parentContext 可把流程挂到已有父级", async () => {
  const { exporter, runtime } = createRuntime();
  const root = runtime.tracer.startSpan("upstream.root");
  const parentContext = api.trace.setSpan(api.context.active(), root);
  await withEgressSpan(
    { spanName: "mobile_work.flow.child" },
    (scope) => {
      scope.setHttpStatus(204);
    },
    { ensureOtel: async () => runtime, parentContext },
  );
  root.end();
  const child = exporter.getFinishedSpans().find((span) => span.name === "mobile_work.flow.child");
  assert.ok(child);
  assert.equal(child.spanContext().traceId, root.spanContext().traceId);
  assert.equal(child.parentSpanContext?.spanId, root.spanContext().spanId);
});

test("withEgressSpan：开关关闭时仍执行 run，且不建 span", async () => {
  const result = await withEgressSpan(
    { spanName: "mobile_work.flow.disabled" },
    async (scope) => {
      scope.setAttributes({ ignored: true });
      return "ok";
    },
    { ensureOtel: async () => inactiveRuntime() },
  );
  assert.equal(result, "ok");
});

test("tracedEgress：parentTraceparent（引擎注入）让 span 挂进远程 trace", async () => {
  const { exporter, runtime } = createRuntime();
  const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  await tracedEgress(
    { spanName: "mobile_work.maf.moderate" },
    (scope) => {
      scope.setHttpStatus(200);
    },
    { ensureOtel: async () => runtime, parentTraceparent: traceparent },
  );
  const [span] = exporter.getFinishedSpans();
  assert.ok(span);
  assert.equal(span.spanContext().traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(span.parentSpanContext?.spanId, "00f067aa0ba902b7");
});

test("tracedEgress：非法 parentTraceparent 被忽略，退回 root trace", async () => {
  const { exporter, runtime } = createRuntime();
  await tracedEgress(
    { spanName: "mobile_work.maf.moderate" },
    (scope) => {
      scope.setHttpStatus(200);
    },
    { ensureOtel: async () => runtime, parentTraceparent: "not-a-traceparent" },
  );
  const [span] = exporter.getFinishedSpans();
  assert.ok(span);
  assert.equal(span.parentSpanContext, undefined);
});

test("scope.log：以当前 span context 发 OTel log record（trace_id 同 span）", async () => {
  const { exporter, runtime } = createRuntime();
  const captured = [];
  const runtimeWithLog = {
    ...runtime,
    emitLog(entry) {
      captured.push(entry);
    },
  };
  await tracedEgress(
    { spanName: "mobile_work.log.scope", attributes: { "mobilework.egress.class": "maf" } },
    async (scope) => {
      scope.log("maf.moderate", { "event.name": "maf.moderate", "maf.decision": 1 });
    },
    { ensureOtel: async () => runtimeWithLog },
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0].body, "maf.moderate");
  assert.equal(captured[0].attributes["event.name"], "maf.moderate");
  const [span] = exporter.getFinishedSpans();
  const logSpanContext = api.trace.getSpan(captured[0].context)?.spanContext();
  assert.equal(logSpanContext.traceId, span.spanContext().traceId);
  assert.equal(logSpanContext.spanId, span.spanContext().spanId);
});

test("开关关闭：scope.log no-op，不抛错", async () => {
  const captured = [];
  const runtime = { active: false };
  assert.equal(
    await tracedEgress(
      { spanName: "mobile_work.log.disabled" },
      async (scope) => {
        scope.log("disabled.event", { x: 1 });
        return "ok";
      },
      { ensureOtel: async () => runtime },
    ),
    "ok",
  );
  assert.deepEqual(captured, []);
});

test("异常：fetch failed 展开 cause 链，span status/exception 带真实网络原因", async () => {
  const { exporter, runtime } = createRuntime();
  const cause = Object.assign(new Error("getaddrinfo ENOTFOUND assets.example.test"), {
    code: "ENOTFOUND",
    syscall: "getaddrinfo",
    hostname: "assets.example.test",
  });
  const failure = new TypeError("fetch failed", { cause });
  await assert.rejects(
    tracedEgress(
      { spanName: "mobile_work.yunxi.assets.fetch", attributes: { "server.address": "assets.example.test" } },
      async () => {
        throw failure;
      },
      { ensureOtel: async () => runtime },
    ),
    /fetch failed/,
  );
  const [span] = exporter.getFinishedSpans();
  assert.ok(span);
  assert.equal(span.status.code, api.SpanStatusCode.ERROR);
  assert.match(span.status.message, /fetch failed: getaddrinfo ENOTFOUND assets\.example\.test/);
  assert.equal(span.attributes["error.type"], "TypeError");
  assert.equal(span.attributes["error.cause.type"], "Error");
  assert.equal(span.attributes["error.cause.code"], "ENOTFOUND");
  assert.equal(span.attributes["error.cause.syscall"], "getaddrinfo");
  assert.equal(span.attributes["error.cause.hostname"], "assets.example.test");
  const exception = span.events.find((event) => event.name === "exception");
  assert.ok(exception);
  assert.match(String(exception.attributes["exception.message"]), /ENOTFOUND/);
  assert.match(String(exception.attributes["exception.stacktrace"]), /Caused by:/);
});

test("summarizeError：多层 cause、无 cause、非 Error 兜底", () => {
  const inner = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:43180"), {
    code: "ECONNREFUSED",
    address: "127.0.0.1",
    port: 43180,
  });
  const middle = new Error("fetch failed", { cause: inner });
  const outer = new Error("request aborted", { cause: middle });
  // 原因文本里已包含 code 时不重复追加；不含时补 (CODE)。
  assert.equal(
    summarizeError(outer),
    "request aborted: fetch failed <- connect ECONNREFUSED 127.0.0.1:43180",
  );
  const refused = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
  assert.equal(
    summarizeError(new TypeError("fetch failed", { cause: refused })),
    "fetch failed: connection refused (ECONNREFUSED)",
  );
  assert.equal(summarizeError(new TypeError("fetch failed")), "fetch failed");
  assert.equal(summarizeError("boom"), "boom");
});

test("异常：失败同时发一条带 span context 的 egress.error 日志（Loki 可关联）", async () => {
  const { exporter, runtime } = createRuntime();
  const logs = [];
  const runtimeWithLog = { ...runtime, emitLog: (entry) => logs.push(entry) };
  const cause = Object.assign(new Error("getaddrinfo ENOTFOUND assets.example.test"), {
    code: "ENOTFOUND",
    syscall: "getaddrinfo",
  });
  const failure = new TypeError("fetch failed", { cause });
  await assert.rejects(
    tracedEgress(
      { spanName: "mobile_work.yunxi.assets.fetch", attributes: { "mobilework.egress.class": "yunxi" } },
      async () => {
        throw failure;
      },
      { ensureOtel: async () => runtimeWithLog },
    ),
    /fetch failed/,
  );
  assert.equal(logs.length, 1);
  assert.equal(logs[0].body, "egress.error");
  assert.equal(logs[0].attributes["event.name"], "egress.error");
  assert.equal(logs[0].attributes["mobilework.egress.class"], "yunxi");
  assert.match(String(logs[0].attributes["error.message"]), /ENOTFOUND/);
  assert.equal(logs[0].attributes["error.cause.code"], "ENOTFOUND");
  const [span] = exporter.getFinishedSpans();
  const logSpanContext = api.trace.getSpan(logs[0].context)?.spanContext();
  assert.equal(logSpanContext.traceId, span.spanContext().traceId);
  assert.equal(logSpanContext.spanId, span.spanContext().spanId);
});
