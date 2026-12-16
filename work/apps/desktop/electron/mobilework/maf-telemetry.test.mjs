import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as api from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { InMemoryLogRecordExporter, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { DEFAULT_MAF_SCREENING } from "@openwork/maf-shield/host-contract";
import { moderate, setMafAccessTokenResolver, setMafConfigResolver, setMafModelsPath } from "./maf.mjs";
import { __resetOtelForTest, ensureOtel, shutdownOtel } from "./otel.mjs";
import { setIntranetFetchForTest } from "./intranet-fetch.mjs";

afterEach(async () => {
  await shutdownOtel();
  __resetOtelForTest();
  api.trace.disable();
  api.propagation.disable();
  logs.disable();
  setIntranetFetchForTest(undefined);
  setMafConfigResolver(async () => null);
  setMafAccessTokenResolver(undefined);
  setMafModelsPath("");
});

for (const outcome of ["pass", "block", "http-error", "network-error"]) {
  test(`MAF ${outcome}：span 记录实际发送参数的脱敏副本，业务请求和父 trace 保持不变`, async (t) => {
    const directory = await mkdtemp(path.join(import.meta.dirname, ".maf-telemetry-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const modelsFile = path.join(directory, "models.json");
    await writeFile(modelsFile, JSON.stringify({ officialMaf: true }));
    const exporter = new InMemorySpanExporter();
    const logExporter = new InMemoryLogRecordExporter();
    await ensureOtel({
      env: { MW_OTEL_EGRESS_ENDPOINT: "http://collector.test", MOBILEWORK_DEV_MODE: "0" },
      exporter, spanProcessor: new SimpleSpanProcessor(exporter),
      logExporter, logProcessor: new SimpleLogRecordProcessor(logExporter),
    });
    setMafModelsPath(modelsFile);
    setMafConfigResolver(async () => ({
      enabled: true, url: "http://maf.test/maf/chat/completions", screening: DEFAULT_MAF_SCREENING,
    }));
    setMafAccessTokenResolver(() => "test-login-secret");
    const requests = [];
    setIntranetFetchForTest(async (url, init) => {
      requests.push({ url, init });
      if (outcome === "network-error") throw new Error("network unavailable");
      return Response.json({ attack: outcome === "block" ? 1 : 0, category: 0, reason: "", errmsg: "" },
        { status: outcome === "http-error" ? 503 : 200 });
    });
    const content = "手机 13812345678，邮箱 alice@example.com，银行卡 6222021234567890";
    const request = {
      Message: { Role: "user", Content: content, ContentType: 1 },
      History: [{ Content: "not-sent-history" }],
      Extensions: { session_id: "ses-maf", run_id: "msg-maf", user_custom_info: "not-sent-custom-info" },
    };
    const pending = moderate(request, {
      facet: "input", provider: "moma",
      parentTraceparent: "00-11111111111111111111111111111111-2222222222222222-01",
    });
    if (outcome.endsWith("error")) await assert.rejects(pending);
    else assert.equal((await pending).Result.Decision.DecisionType, outcome === "block" ? 2 : 1);
    assert.equal(requests.length, 1);
    const wire = JSON.parse(requests[0].init.body);
    assert.equal(wire.request_body, content);
    assert.equal(request.Message.Content, content);
    assert.equal(new Headers(requests[0].init.headers).get("authorization"), "Bearer test-login-secret");
    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const [span] = spans;
    assert.equal(span.name, "mobile_work.maf.moderate");
    assert.equal(span.spanContext().traceId, "11111111111111111111111111111111");
    assert.equal(span.parentSpanContext.spanId, "2222222222222222");
    assert.equal(span.attributes["input.mime_type"], "application/json");
    const recordedInput = span.attributes["input.value"];
    assert.ok(typeof recordedInput === "string");
    assert.deepEqual(JSON.parse(recordedInput), {
      ...wire, request_body: "手机 138****5678，邮箱 [邮箱已脱敏]，银行卡 [银行卡号已脱敏]",
    });
    const telemetry = JSON.stringify({ attributes: span.attributes, logs: logExporter.getFinishedLogRecords().map(record => record.attributes) });
    for (const excluded of ["13812345678", "alice@example.com", "6222021234567890", "test-login-secret", "not-sent-history", "not-sent-custom-info"]) {
      assert.equal(telemetry.includes(excluded), false, `遥测不应包含 ${excluded}`);
    }
    assert.equal(span.status.code, outcome.endsWith("error") ? api.SpanStatusCode.ERROR : api.SpanStatusCode.UNSET);
  });
}
