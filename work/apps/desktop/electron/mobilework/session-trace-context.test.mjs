import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { initEngineTraceRegistry } from "./engine-trace-registry.mjs";
import {
  currentSessionTraceContext,
  normalizeSessionId,
  resolveSessionTraceparent,
  runWithSessionTraceContext,
} from "./session-trace-context.mjs";

const TP1 = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const TP2 = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

function withRegistry(entries, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mobilework-session-trace-context-"));
  const file = path.join(dir, "engine-trace-registry.ndjson");
  try {
    initEngineTraceRegistry(file);
    writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    return fn();
  } finally {
    initEngineTraceRegistry("");
    rmSync(dir, { recursive: true, force: true });
  }
}

test("normalizeSessionId 只认引擎会话 id，new-task/空值/路径一律无效", () => {
  assert.equal(normalizeSessionId("ses_e7cb6a151ffeLYMv0dEYzZhlkw"), "ses_e7cb6a151ffeLYMv0dEYzZhlkw");
  assert.equal(normalizeSessionId("  ses_x  "), "ses_x");
  assert.equal(normalizeSessionId("new-task"), "");
  assert.equal(normalizeSessionId("workspace/1"), "");
  assert.equal(normalizeSessionId(undefined), "");
});

test("resolveSessionTraceparent 取该会话最近 run；无会话/未初始化 fail-open", () => {
  withRegistry([
    { s: "ses_a", r: "msg_1", tp: TP1, at: 1 },
    { s: "ses_a", r: "msg_2", tp: TP2, at: 2 },
    { s: "ses_b", r: "msg_3", tp: TP1, at: 3 },
  ], () => {
    assert.equal(resolveSessionTraceparent("ses_a"), TP2);
    assert.equal(resolveSessionTraceparent("ses_b"), TP1);
    assert.equal(resolveSessionTraceparent("ses_missing"), null);
    assert.equal(resolveSessionTraceparent("new-task"), null);
  });
  assert.equal(resolveSessionTraceparent("ses_a"), null);
});

test("runWithSessionTraceContext 在会话作用域内提供父 context；非法会话不建立作用域", async () => {
  await withRegistry([
    { s: "ses_a", r: "msg_1", tp: TP1, at: 1 },
  ], async () => {
    await runWithSessionTraceContext({ sessionId: "ses_a" }, async () => {
      const current = currentSessionTraceContext();
      assert.equal(current?.sessionId, "ses_a");
      assert.equal(current?.traceparent, TP1);
      const { trace } = await import("@opentelemetry/api");
      const spanContext = trace.getSpanContext(current.parentContext);
      assert.equal(spanContext?.traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
    });
    assert.equal(currentSessionTraceContext(), null);
  });
  await runWithSessionTraceContext({ sessionId: "new-task" }, async () => {
    assert.equal(currentSessionTraceContext(), null);
  });
});
