// 出站 OTel 埋点与业务收口的接线测试：验证「真实业务函数 → 建 span → 注入
// traceparent」这条链在收口处生效，而不只是 wrapper 单测。
//
// 用真实 @opentelemetry SDK + InMemorySpanExporter 初始化全局 Provider（与
// otel.mjs 生产路径同一套 API），再调用被埋点的业务函数。
import assert from "node:assert/strict";
import test from "node:test";

import * as api from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { W3CTraceContextPropagator } from "@opentelemetry/core";

import { __resetOtelForTest, ensureOtel, shutdownOtel } from "./otel.mjs";
import { setIntranetFetchForTest } from "./intranet-fetch.mjs";
import { checkMessage, fetchPointUsed, fetchRemainTokenPoint } from "./oidc.mjs";
import { createAuthorizedFetch } from "../update/auth-fetch.mjs";

const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

const OTel_ENV = {
  MW_OTEL_EGRESS_ENDPOINT: "http://127.0.0.1:43180",
  MOBILEWORK_ENV_NAME: "uat",
  MW_REPORT_APP_VERSION: "MW-V-test",
  MOBILEWORK_DEV_MODE: "0",
};

let exporter;

test.before(async () => {
  api.propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  exporter = new InMemorySpanExporter();
  __resetOtelForTest();
  const runtime = await ensureOtel({
    env: OTel_ENV,
    // 复用真实 SDK 模块，导出器换成内存（不真的出网）
    sdk: await loadRealSdk(),
    exporter,
    spanProcessor: new SimpleSpanProcessor(exporter),
  });
  assert.equal(runtime.active, true);
});

test.after(async () => {
  await shutdownOtel();
  __resetOtelForTest();
});

async function loadRealSdk() {
  const [mods, apiMod] = await Promise.all([
    Promise.all([
      import("@opentelemetry/sdk-trace-base"),
      import("@opentelemetry/exporter-trace-otlp-http"),
      import("@opentelemetry/resources"),
      import("@opentelemetry/core"),
    ]),
    import("@opentelemetry/api"),
  ]);
  const [sdkTraceBase, exporterHttp, resources, core] = mods;
  return { api: apiMod, ...sdkTraceBase, ...exporterHttp, ...resources, ...core };
}

test.beforeEach(() => {
  exporter.reset();
});

test("云犀用量：fetchRemainTokenPoint 产出 usage span 并注入 traceparent", async () => {
  const previousBase = process.env.CMCC_BASE;
  process.env.CMCC_BASE = "http://test-yunxi.example.com:9070";
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ code: 200, data: { balance: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const result = await fetchRemainTokenPoint("access-token");
    assert.equal(result.ok, true);
  } finally {
    setIntranetFetchForTest(undefined);
    if (previousBase === undefined) delete process.env.CMCC_BASE;
    else process.env.CMCC_BASE = previousBase;
  }
  assert.equal(calls.length, 1);
  const headers = calls[0].init.headers;
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get("authorization"), "Bearer access-token");
  assert.match(headers.get("traceparent"), TRACEPARENT_PATTERN);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.yunxi.usage.remain_token_point");
  assert.equal(span.attributes["mobilework.egress.class"], "yunxi");
  assert.equal(span.attributes["mobilework.operation"], "usage.remain_token_point");
  assert.equal(headers.get("traceparent").split("-")[1], span.spanContext().traceId);
});

test("云犀用量：fetchPointUsed 产出 span、注入 traceparent 并携带 x-msg-id", async () => {
  const previousBase = process.env.CMCC_BASE;
  process.env.CMCC_BASE = "http://test-yunxi.example.com:9070";
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ code: 200, msg: "执行成功", data: 44 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const result = await fetchPointUsed("access-token", "msg_turn_1");
    assert.equal(result.ok, true);
    assert.equal(result.points, 44);
  } finally {
    setIntranetFetchForTest(undefined);
    if (previousBase === undefined) delete process.env.CMCC_BASE;
    else process.env.CMCC_BASE = previousBase;
  }
  assert.equal(calls.length, 1);
  const headers = calls[0].init.headers;
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get("authorization"), "Bearer access-token");
  assert.equal(headers.get("x-msg-id"), "msg_turn_1");
  assert.match(headers.get("traceparent"), TRACEPARENT_PATTERN);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.yunxi.usage.point_used");
  assert.equal(span.attributes["mobilework.egress.class"], "yunxi");
  assert.equal(span.attributes["mobilework.operation"], "usage.point_used");
});

test("云犀用量：checkMessage 产出 span 并携带 x-msg-id / x-msg-status", async () => {
  const previousBase = process.env.CMCC_BASE;
  process.env.CMCC_BASE = "http://test-yunxi.example.com:9070";
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ code: 200, msg: "执行成功", data: 10 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const result = await checkMessage("access-token", "msg_turn_1", "fail");
    assert.equal(result.ok, true);
    assert.equal(result.refundedPoints, 10);
  } finally {
    setIntranetFetchForTest(undefined);
    if (previousBase === undefined) delete process.env.CMCC_BASE;
    else process.env.CMCC_BASE = previousBase;
  }
  assert.equal(calls.length, 1);
  const headers = calls[0].init.headers;
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get("authorization"), "Bearer access-token");
  assert.equal(headers.get("x-msg-id"), "msg_turn_1");
  assert.equal(headers.get("x-msg-status"), "fail");
  assert.match(headers.get("traceparent"), TRACEPARENT_PATTERN);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "mobile_work.yunxi.usage.check_message");
  assert.equal(span.attributes["mobilework.egress.class"], "yunxi");
  assert.equal(span.attributes["mobilework.operation"], "usage.check_message");
});

test("OTA：createAuthorizedFetch 的每类更新请求按 path 建对应 span", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  };
  const authorizedFetch = createAuthorizedFetch({
    fetchImpl,
    resolveAccessToken: async () => "token-1",
  });
  await authorizedFetch("http://test-ota.example.com/ota/management/api/v1/app/check-update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await authorizedFetch("http://test-ota.example.com/ota/management/api/v1/app/download/report", {
    method: "POST",
  });
  const names = exporter.getFinishedSpans().map((span) => span.name);
  assert.deepEqual(names, ["mobile_work.ota.check_update", "mobile_work.ota.download_report"]);
  const headers = calls[0].init.headers;
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get("authorization"), "Bearer token-1");
  assert.match(headers.get("traceparent"), TRACEPARENT_PATTERN);
  const [firstSpan] = exporter.getFinishedSpans();
  assert.equal(firstSpan.attributes["http.request.method"], "POST");
  assert.equal(firstSpan.attributes["mobilework.egress.class"], "ota");
});
