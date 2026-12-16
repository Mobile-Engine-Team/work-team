import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

import {
  __resetOtelForTest,
  buildEgressResourceAttributes,
  configureOtelRuntime,
  ensureOtel,
  resolveEgressEndpoint,
  resolveEgressSampleRatios,
  resolveEgressServiceVersion,
  shutdownOtel,
} from "./otel.mjs";

async function loadRealSdk() {
  const [api, apiLogs, sdkTraceBase, sdkLogs, exporterHttp, exporterLogsHttp, resources, core] =
    await Promise.all([
      import("@opentelemetry/api"),
      import("@opentelemetry/api-logs"),
      import("@opentelemetry/sdk-trace-base"),
      import("@opentelemetry/sdk-logs"),
      import("@opentelemetry/exporter-trace-otlp-http"),
      import("@opentelemetry/exporter-logs-otlp-http"),
      import("@opentelemetry/resources"),
      import("@opentelemetry/core"),
    ]);
  return {
    api,
    apiLogs,
    ...sdkTraceBase,
    ...sdkLogs,
    ...exporterHttp,
    ...exporterLogsHttp,
    ...resources,
    ...core,
  };
}

const EGRESS_ENV = {
  MW_OTEL_PLUGIN_ENDPOINT: "http://127.0.0.1:43180",
  MOBILEWORK_ENV_NAME: "uat",
  MW_REPORT_APP_VERSION: "MW-V1.0.19",
  MOBILEWORK_DEV_MODE: "0",
};

test.beforeEach(() => {
  __resetOtelForTest();
});

test.afterEach(async () => {
  await shutdownOtel();
  __resetOtelForTest();
});

test("resolveEgressEndpoint：显式覆盖优先并去掉尾斜杠，缺省回落插件端点", () => {
  assert.equal(
    resolveEgressEndpoint({
      MW_OTEL_EGRESS_ENDPOINT: "http://127.0.0.1:43180/",
      MW_OTEL_PLUGIN_ENDPOINT: "http://36.137.202.167:8081/otelops2",
    }),
    "http://127.0.0.1:43180",
  );
  assert.equal(
    resolveEgressEndpoint({ MW_OTEL_PLUGIN_ENDPOINT: "http://36.137.202.167:8081/otelops2" }),
    "http://36.137.202.167:8081/otelops2",
  );
  assert.equal(resolveEgressEndpoint({}), "");
});

test("resolveEgressSampleRatios：默认比例 + 任意 <CLASS> 按类覆盖，非法值忽略", () => {
  assert.deepEqual(resolveEgressSampleRatios({}), { default: 1 });
  const ratios = resolveEgressSampleRatios({
    MW_OTEL_EGRESS_SAMPLE_RATIO: "0.5",
    MW_OTEL_EGRESS_MAF_SAMPLE_RATIO: "0.1",
    MW_OTEL_EGRESS_ASSETS_SAMPLE_RATIO: "abc",
    // 新模块无需改代码：类名与 egressClass 同名、大小写不敏感
    MW_OTEL_EGRESS_KNOWLEDGE_SAMPLE_RATIO: "0.25",
    MW_OTEL_EGRESS_ENDPOINT: "http://127.0.0.1:43180",
  });
  assert.equal(ratios.default, 0.5);
  assert.equal(ratios.maf, 0.1);
  assert.equal(ratios.knowledge, 0.25);
  assert.equal(Object.hasOwn(ratios, "assets"), false); // 非法值不覆盖
});

test("Resource 属性与引擎线对齐并标记 main 进程", () => {
  const attributes = buildEgressResourceAttributes(EGRESS_ENV);
  assert.equal(attributes["service.name"], "mobilework");
  assert.equal(attributes["mobilework.process"], "main");
  assert.equal(attributes["service.version"], "MW-V1.0.19");
  assert.equal(attributes["deployment.environment"], "uat");
  assert.equal(resolveEgressServiceVersion(EGRESS_ENV), "MW-V1.0.19");
});


test("端点缺失：不建 Provider（避免向未知地址盲发）", async () => {
  const runtime = await ensureOtel({
    env: { MOBILEWORK_DEV_MODE: "0" },
  });
  assert.equal(runtime.active, false);
  assert.equal(runtime.reason, "no-endpoint");
});

test("默认启用：建 Provider/全局 tracer，span 带 Resource 属性；shutdown 可 flush", async () => {
  const sdk = await loadRealSdk();
  const exporter = new sdk.InMemorySpanExporter();
  const runtime = await ensureOtel({
    env: EGRESS_ENV,
    sdk,
    exporter,
    spanProcessor: new sdk.SimpleSpanProcessor(exporter),
  });
  assert.equal(runtime.active, true);
  const span = runtime.tracer.startSpan("mobile_work.test");
  span.end();
  const [exported] = exporter.getFinishedSpans();
  assert.ok(exported);
  assert.equal(exported.name, "mobile_work.test");
  assert.equal(exported.resource.attributes["service.name"], "mobilework");
  assert.equal(exported.resource.attributes["mobilework.process"], "main");
  await shutdownOtel();
});

test("初始化异常 fail-open：不抛出、不启用", async () => {
  const brokenSdk = {
    get api() {
      throw new Error("sdk load failed");
    },
  };
  const runtime = await ensureOtel({ env: EGRESS_ENV, sdk: brokenSdk });
  assert.equal(runtime.active, false);
  assert.equal(runtime.reason, "init-failed");
});

test("默认启用：logs 也走同一端点，带 context 的日志自动附 trace_id/span_id", async () => {
  const sdk = await loadRealSdk();
  const spanExporter = new sdk.InMemorySpanExporter();
  const logExporter = new sdk.InMemoryLogRecordExporter();
  const runtime = await ensureOtel({
    env: EGRESS_ENV,
    sdk,
    exporter: spanExporter,
    spanProcessor: new sdk.SimpleSpanProcessor(spanExporter),
    logProcessor: new sdk.SimpleLogRecordProcessor(logExporter),
  });
  assert.equal(runtime.active, true);
  const span = runtime.tracer.startSpan("mobile_work.log.link");
  const context = runtime.api.trace.setSpan(runtime.api.context.active(), span);
  runtime.emitLog({ body: "maf.moderate", attributes: { "event.name": "maf.moderate" }, context });
  span.end();
  const [record] = logExporter.getFinishedLogRecords();
  assert.ok(record);
  assert.equal(record.body, "maf.moderate");
  assert.equal(record.attributes["event.name"], "maf.moderate");
  assert.equal(record.spanContext?.traceId, span.spanContext().traceId);
  assert.equal(record.spanContext?.spanId, span.spanContext().spanId);
  await shutdownOtel();
});

test("上报副本脱敏，身份进入 Resource；登录、换号、登出与在途记录互不串号", async () => {
  const root = fileURLToPath(new URL("../../../../outputs/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, "mobileops-account-"));
  try {
    const accountPath = path.join(dir, "current-account.json");
    configureOtelRuntime({ currentAccountPath: accountPath });
    const sdk = await loadRealSdk();
    const spans = new sdk.InMemorySpanExporter();
    const logs = new sdk.InMemoryLogRecordExporter();
    const runtime = await ensureOtel({ env: EGRESS_ENV, sdk,
      spanProcessor: new sdk.SimpleSpanProcessor(spans), logProcessor: new sdk.SimpleLogRecordProcessor(logs),
    });
    const anonymous = runtime.tracer.startSpan("before-login");
    anonymous.end();
    const account = (username, phone) => writeFileSync(accountPath, JSON.stringify({ account: { username, reportPhone: phone } }));
    account("张三", "13812345678");
    const sensitive = "13812345678 alice@example.com 6222021234567890";
    const span = runtime.tracer.startSpan(sensitive, { attributes: { input: sensitive, "user.name": "stale" },
      links: [{ context: anonymous.spanContext(), attributes: { content: sensitive } }],
    });
    span.addEvent(sensitive, { content: sensitive });
    span.recordException(new Error(sensitive));
    span.setStatus({ code: sdk.api.SpanStatusCode.ERROR, message: sensitive });
    const context = runtime.api.trace.setSpan(runtime.api.context.active(), span);
    account("李四", "13987654321");
    runtime.emitLog({ body: { nested: [sensitive] }, attributes: { content: sensitive }, context });
    span.end();
    runtime.emitLog({ body: "after-switch" });
    const next = runtime.tracer.startSpan("after-switch");
    next.end();
    rmSync(accountPath);
    runtime.emitLog({ body: "after-logout" });
    const signedOut = runtime.tracer.startSpan("after-logout");
    signedOut.end();
    const exported = spans.getFinishedSpans();
    const records = logs.getFinishedLogRecords();
    assert.equal(exported[0].resource.attributes["user.name"], undefined);
    assert.equal(exported[1].resource.attributes["user.name"], "张三");
    assert.equal(exported[1].resource.attributes["user.phone"], "138****5678");
    assert.equal(exported[1].attributes["user.name"], undefined);
    assert.equal(records[0].resource, exported[1].resource);
    assert.equal(records[0].spanContext.traceId, span.spanContext().traceId);
    assert.equal(exported[2].resource.attributes["user.phone"], "139****4321");
    assert.equal(records[1].resource.attributes["user.phone"], "139****4321");
    assert.equal(exported[3].resource.attributes["user.phone"], undefined);
    assert.equal(records[2].resource.attributes["user.name"], undefined);
    const payload = JSON.stringify({ name: exported[1].name, attributes: exported[1].attributes,
      status: exported[1].status, events: exported[1].events, links: exported[1].links,
      body: records[0].body, logAttributes: records[0].attributes,
    });
    for (const secret of sensitive.split(" ")) assert.equal(payload.includes(secret), false, secret);
    assert.ok(payload.includes("138****5678"));
    assert.equal(span.attributes.input, sensitive);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
