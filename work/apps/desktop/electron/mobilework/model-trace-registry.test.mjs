import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  MODEL_TRACE_REGISTRY_MAX_BYTES,
  getModelTraceRegistryPath,
  initModelTraceRegistry,
  recordModelTrace,
} from "./model-trace-registry.mjs";

let tempDir = "";

afterEach(async () => {
  if (tempDir) await rm(tempDir, { force: true, recursive: true });
  tempDir = "";
  // 路径未配置的默认状态，避免用例间泄漏。
  initModelTraceRegistry("");
});

async function makeTempDir() {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-model-trace-"));
  return tempDir;
}

describe("initModelTraceRegistry", () => {
  it("空路径 = 本轮不写 registry", async () => {
    assert.equal(initModelTraceRegistry(""), false);
    assert.equal(getModelTraceRegistryPath(), null);
    assert.equal(
      recordModelTrace({ sessionId: "ses-1", xTraceId: "t-1" }),
      false,
    );
  });

  it("应用启动时清空上一次运行留下的条目（重启即重置）", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    appendFileSync(file, `${JSON.stringify({ v: 1, sessionId: "ses-last-run", at: 1 })}\n`, "utf8");

    assert.equal(initModelTraceRegistry(file), true);
    assert.equal(getModelTraceRegistryPath(), file);
    assert.equal(await readFile(file, "utf8"), "");
  });
});

describe("recordModelTrace", () => {
  it("追加一条 NDJSON 记录，字段口径正确（trace id 可缺为 null）", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    initModelTraceRegistry(file);

    assert.equal(
      recordModelTrace({
        sessionId: "ses-1",
        msgId: "msg-1",
        // 入站 W3C traceparent 拆出的上下文：插件按 traceId/spanId 精确匹配 llm span。
        traceId: "92395f37c58fd171c564d5dfb7778f14",
        spanId: "21cc3b2d7ea431b3",
        modelCallId: "mcall_abc",
        xTraceId: "trace-123",
        apiTraceId: null,
        providerId: "moma",
        model: "moma/auto",
        reason: "completed",
      }),
      true,
    );

    const lines = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.v, 1);
    assert.equal(entry.sessionId, "ses-1");
    assert.equal(entry.msgId, "msg-1");
    assert.equal(entry.traceId, "92395f37c58fd171c564d5dfb7778f14");
    assert.equal(entry.spanId, "21cc3b2d7ea431b3");
    assert.equal(entry.modelCallId, "mcall_abc");
    assert.equal(entry.xTraceId, "trace-123");
    assert.equal(entry.apiTraceId, null);
    assert.equal(entry.providerId, "moma");
    assert.equal(entry.model, "moma/auto");
    assert.equal(entry.reason, "completed");
    assert.equal(typeof entry.at, "number");
  });

  it("traceId/spanId 缺失（入站无 traceparent）记空串，插件退回按序消费", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    initModelTraceRegistry(file);

    recordModelTrace({ sessionId: "ses-1", msgId: "msg-1", reason: "completed" });

    const entry = JSON.parse((await readFile(file, "utf8")).trim());
    assert.equal(entry.traceId, "");
    assert.equal(entry.spanId, "");
  });

  it("按调用顺序追加：多条记录的键与顺序保持写入序（插件游标对齐的前提）", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    initModelTraceRegistry(file);

    recordModelTrace({ sessionId: "ses-1", msgId: "msg-1", xTraceId: "t-1", reason: "upstream-error" });
    recordModelTrace({ sessionId: "ses-1", msgId: "msg-1", xTraceId: "t-2", reason: "completed" });
    recordModelTrace({ sessionId: "ses-1", msgId: "msg-2", xTraceId: "t-3", reason: "completed" });

    const entries = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      entries.map((entry) => `${entry.msgId}:${entry.xTraceId}:${entry.reason}`),
      ["msg-1:t-1:upstream-error", "msg-1:t-2:completed", "msg-2:t-3:completed"],
    );
  });

  it("无 sessionId 不写（与 callCapture 同口径）", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    initModelTraceRegistry(file);

    assert.equal(recordModelTrace({ sessionId: "", xTraceId: "t-1" }), false);
    assert.equal(recordModelTrace({ sessionId: "   ", xTraceId: "t-1" }), false);
    assert.equal(recordModelTrace({ xTraceId: "t-1" }), false);
    assert.equal(await readFile(file, "utf8"), "");
  });

  it("未初始化路径时不写（standalone server 等无桌面主进程场景）", () => {
    assert.equal(recordModelTrace({ sessionId: "ses-1", xTraceId: "t-1" }), false);
  });

  it("落盘失败静默返回 false，不抛错", async () => {
    const dir = await makeTempDir();
    // 用一个目录路径充当 registry 文件：append 必然 EISDIR。
    initModelTraceRegistry(dir);
    assert.equal(recordModelTrace({ sessionId: "ses-1", xTraceId: "t-1" }), false);
  });

  it("超过容量阈值时截断重建（只保留尾部一半行）", async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, "model-trace-registry.ndjson");
    mkdirSync(dir, { recursive: true });
    // 精确预置 100 行、总行字节略超阈值（每行约 21KB）的文件，截断后半部 = 后 50 行。
    const pad = "x".repeat(21 * 1024);
    const body = Array.from({ length: 100 }, (_, i) =>
      JSON.stringify({ v: 1, sessionId: "ses-fill", msgId: `m${i}`, pad }),
    ).join("\n") + "\n";
    writeFileSync(file, body, "utf8");
    assert.ok(body.length > MODEL_TRACE_REGISTRY_MAX_BYTES, "预置文件必须超过阈值");

    initModelTraceRegistry(file);
    // init 会清空，重新写同样的 100 行再触发截断。
    writeFileSync(file, body, "utf8");

    assert.equal(recordModelTrace({ sessionId: "ses-1", msgId: "msg-new", xTraceId: "t-new", reason: "completed" }), true);
    const kept = (await readFile(file, "utf8")).trim().split("\n");
    // 尾部一半（50 行）+ 新追加 1 行。
    assert.equal(kept.length, 51);
    const last = JSON.parse(kept[kept.length - 1]);
    assert.equal(last.msgId, "msg-new");
    assert.equal(last.xTraceId, "t-new");
    const keptMsgIds = kept.slice(0, -1).map((line) => JSON.parse(line).msgId);
    assert.deepEqual(keptMsgIds, Array.from({ length: 50 }, (_, i) => `m${50 + i}`));
  });
});
