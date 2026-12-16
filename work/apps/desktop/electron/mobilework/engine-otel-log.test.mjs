import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseOtelLogText, readEngineOtelLog } from "./engine-otel-log.mjs";

function record(service, message, options = {}) {
  return JSON.stringify({ schema: "mobile-coder.log.v1", timestamp: "2026-11-03T00:00:00Z", level: "INFO", service, message, ...options });
}
const SAMPLE = [
  record("default", "booting"),
  record("openwork-otel", "telemetry disabled"),
  record("openwork-otel", "telemetry configured", { attributes: { endpoint: "https://otel.example", serviceVersion: "MW-V1.0.1" } }),
  record("opencode-plugin-otel", "OTLP endpoint reachable"),
  record("opencode-plugin-otel", "OTLP endpoint unreachable", { level: "WARN" }),
  record("openwork-otel", "init failed", { level: "ERROR" }),
  "{truncated",
].join("\n");

describe("parseOtelLogText", () => {
  it("只解析当前引擎遥测记录，保留诊断属性与级别", () => {
    const entries = parseOtelLogText(SAMPLE);
    assert.equal(entries.length, 5);
    assert.deepEqual(entries[0], { ts: Date.parse("2026-11-03T00:00:00Z"), level: "info", service: "openwork-otel", message: "telemetry disabled", detail: undefined });
    assert.deepEqual(JSON.parse(entries[1].detail), { endpoint: "https://otel.example", serviceVersion: "MW-V1.0.1" });
    assert.equal(entries[2].message, "OTLP endpoint reachable");
    assert.equal(entries[3].level, "warn");
    assert.equal(entries[4].level, "error");
  });
  it("只保留数量上限内的最新条目", () => {
    const text = Array.from({ length: 150 }, (_, i) => record("openwork-otel", `msg${i}`)).join("\n");
    const entries = parseOtelLogText(text, 100);
    assert.equal(entries.length, 100);
    assert.equal(entries[0].message, "msg50");
    assert.equal(entries.at(-1).message, "msg149");
  });
  it("拒绝旧日志格式、非法时间和非日志结构", () => {
    assert.deepEqual(parseOtelLogText([
      "INFO  2026-08-21T01:00:00 +0ms service=openwork-otel legacy",
      record("openwork-otel", "bad time", { timestamp: "invalid" }),
      "null", "42", record("openwork-otel", "wrong schema", { schema: "other" }),
    ].join("\n")), []);
  });
});

describe("readEngineOtelLog", () => {
  async function withTempDir(fn) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "engine-otel-log-test-"));
    try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  it("缺少日志目录时返回空列表", async () => {
    await withTempDir(async dir => assert.deepEqual(await readEngineOtelLog({ logRoot: path.join(dir, "missing") }), { entries: [], logFile: null }));
  });
  it("读取账号下嵌套诊断日志，排除旧目录、业务审计与其他账号", async () => {
    await withTempDir(async dir => {
      const account = path.join(dir, "account-a");
      const sdk = path.join(account, "production/server/sdk");
      for (const location of [sdk, path.join(sdk, "audit"), path.join(dir, "account-b"), path.join(dir, "opencode/log")]) mkdirSync(location, { recursive: true });
      const logFile = path.join(sdk, "backend--1.ndjson");
      writeFileSync(logFile, SAMPLE);
      for (const file of [path.join(sdk, "audit/records.ndjson"), path.join(dir, "account-b/other.ndjson"), path.join(dir, "opencode/log/old.log")]) writeFileSync(file, record("openwork-otel", "outside"));
      const result = await readEngineOtelLog({ logRoot: account });
      assert.equal(result.logFile, logFile);
      assert.equal(result.entries.length, 5);
      assert.ok(!result.entries.some(entry => entry.message === "outside"));
    });
  });
  it("没有遥测条目时仍返回当前日志文件位置", async () => {
    await withTempDir(async dir => {
      const file = path.join(dir, "backend.ndjson");
      writeFileSync(file, record("default", "booting"));
      assert.deepEqual(await readEngineOtelLog({ logRoot: dir }), { entries: [], logFile: file });
    });
  });
  it("多个组件合并并截取最新记录，超长文件只读尾部", async () => {
    await withTempDir(async dir => {
      writeFileSync(path.join(dir, "backend.ndjson"), "x".repeat(600 * 1024) + "\n" + record("openwork-otel", "backend"));
      writeFileSync(path.join(dir, "worker.ndjson"), record("opencode-plugin-otel", "worker", { timestamp: "2026-11-03T00:00:01Z" }));
      assert.deepEqual((await readEngineOtelLog({ logRoot: dir })).entries.map(entry => entry.message), ["backend", "worker"]);
    });
  });
});
