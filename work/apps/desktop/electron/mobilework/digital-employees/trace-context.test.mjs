import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getCurrentDigitalEmployeeTraceId,
  isValidDigitalEmployeeTraceId,
  requireCurrentDigitalEmployeeTraceId,
  runWithDigitalEmployeeTraceContext,
} from "./trace-context.mjs";

describe("digital employee trace context", () => {
  // 场景：校验客户端 traceId 的允许字符和 128 字符长度边界，拒绝空值、空白和非 ASCII 输入。
  it("accepts only the bounded ASCII client trace format", () => {
    assert.equal(isValidDigitalEmployeeTraceId("trace.req_1:value"), true);
    assert.equal(isValidDigitalEmployeeTraceId("a".repeat(128)), true);
    for (const value of ["", "has space", "line\nbreak", "中文", "a".repeat(129), null]) {
      assert.equal(isValidDigitalEmployeeTraceId(value), false);
    }
  });

  // 场景：合法外部 traceId 被沿用，缺失或非法值生成新 ID，并在回调结束后清理上下文。
  it("preserves valid external ids and generates for missing or invalid ids", () => {
    const external = runWithDigitalEmployeeTraceContext(
      "trace-external",
      () => getCurrentDigitalEmployeeTraceId(),
    );
    const generated = runWithDigitalEmployeeTraceContext(
      "invalid trace",
      () => getCurrentDigitalEmployeeTraceId(),
    );
    const generatedForMissing = runWithDigitalEmployeeTraceContext(
      undefined,
      () => getCurrentDigitalEmployeeTraceId(),
    );

    assert.equal(external, "trace-external");
    assert.equal(isValidDigitalEmployeeTraceId(generated), true);
    assert.equal(isValidDigitalEmployeeTraceId(generatedForMissing), true);
    assert.notEqual(generated, "invalid trace");
    assert.equal(getCurrentDigitalEmployeeTraceId(), null);
  });

  // 场景：嵌套异步上下文退出后恢复外层 trace，并发任务之间分别保有自己的 traceId。
  it("restores nested contexts and isolates concurrent async work", async () => {
    await runWithDigitalEmployeeTraceContext("trace-outer", async () => {
      assert.equal(getCurrentDigitalEmployeeTraceId(), "trace-outer");
      await runWithDigitalEmployeeTraceContext("trace-inner", async () => {
        await Promise.resolve();
        assert.equal(getCurrentDigitalEmployeeTraceId(), "trace-inner");
      });
      assert.equal(getCurrentDigitalEmployeeTraceId(), "trace-outer");
    });

    const traces = await Promise.all([
      runWithDigitalEmployeeTraceContext("trace-a", async () => {
        await Promise.resolve();
        return getCurrentDigitalEmployeeTraceId();
      }),
      runWithDigitalEmployeeTraceContext("trace-b", async () => {
        await Promise.resolve();
        return getCurrentDigitalEmployeeTraceId();
      }),
    ]);
    assert.deepEqual(traces, ["trace-a", "trace-b"]);
    assert.equal(getCurrentDigitalEmployeeTraceId(), null);
  });

  // 场景：未通过统一入口建立上下文时，必须读取 traceId 的操作明确失败。
  it("rejects context-only operations outside the unified entry", () => {
    assert.throws(
      () => requireCurrentDigitalEmployeeTraceId(),
      /trace context is required/,
    );
  });
});
