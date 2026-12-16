import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MOBILEWORK_IPC_ERROR_DEFINITIONS } from "@openwork/types/ipc-errors";
import {
  DigitalEmployeeError,
  isDigitalEmployeeError,
  normalizeDigitalEmployeeError,
} from "./errors.mjs";
import { runWithDigitalEmployeeTraceContext } from "./trace-context.mjs";

const IPC_FAILURE = MOBILEWORK_IPC_ERROR_DEFINITIONS.ipcDesktopFailed;

describe("digital employee errors", () => {
  // 场景：在有效 trace 上下文中创建错误时，统一使用 IPC 失败定义，同时保留当前层原始 message 并复用实例。
  it("creates traceable IPC failures and preserves the original message", () => {
    runWithDigitalEmployeeTraceContext("trace-known", () => {
      const cause = new Error("lower-level failure");
      const error = new DigitalEmployeeError(
        "bad input from user@example.test at /Users/noah/input.json",
        { cause },
      );

      assert.equal(isDigitalEmployeeError(error), true);
      assert.equal(normalizeDigitalEmployeeError(error), error);
      assert.equal(error.errorId, "ipcDesktopFailed");
      assert.equal(error.errorCode, IPC_FAILURE.code);
      assert.equal(error.causeCode, "ipcDesktopFailed");
      assert.equal(error.retryable, IPC_FAILURE.retryable);
      assert.equal(error.action, IPC_FAILURE.action);
      assert.equal(error.traceId, "trace-known");
      assert.equal(error.cause, cause);
      assert.equal(
        error.message,
        "bad input from user@example.test at /Users/noah/input.json",
      );
      assert.equal(error.diagnosticMessage, error.message);
      for (const field of ["errorId", "errorCode", "causeCode", "diagnosticMessage", "retryable", "action"]) {
        assert.equal(Object.hasOwn(error, field), false);
      }
    });
  });

  // 场景：外部结构化业务错误和不同系统异常统一收敛到 IPC 失败，不透传原身份与原因码。
  it("collapses error identities and cause codes", () => {
    const source = Object.assign(new Error("login expired"), {
      errorId: "httpUnauthenticated",
      errorCode: "MW101020003",
      causeCode: "SESSION_EXPIRED",
    });
    const collapsed = runWithDigitalEmployeeTraceContext(
      "trace-collapsed",
      () => normalizeDigitalEmployeeError(source),
    );
    assert.equal(collapsed.errorId, "ipcDesktopFailed");
    assert.equal(collapsed.errorCode, IPC_FAILURE.code);
    assert.equal(collapsed.causeCode, "ipcDesktopFailed");
    assert.equal(collapsed.traceId, "trace-collapsed");
    assert.equal(collapsed.cause, source);

    const cases = [
      Object.assign(new Error("aborted"), { name: "AbortError" }),
      Object.assign(new Error("offline"), { code: "ECONNRESET" }),
      Object.assign(new Error("missing"), { code: "ENOENT" }),
      Object.assign(new Error("denied"), { code: "EACCES" }),
    ];
    for (const cause of cases) {
      const normalized = runWithDigitalEmployeeTraceContext(
        "trace-system",
        () => normalizeDigitalEmployeeError(cause),
      );
      assert.equal(normalized.errorId, "ipcDesktopFailed");
      assert.equal(normalized.errorCode, IPC_FAILURE.code);
      assert.equal(normalized.causeCode, "ipcDesktopFailed");
      assert.equal(normalized.cause, cause);
      assert.equal(normalized.traceId, "trace-system");
    }
  });

  // 场景：无法识别身份和原因码的异常使用 ipcDesktopFailed 作为错误身份与原因码。
  it("uses the generic IPC failure for unknown errors", () => {
    const error = normalizeDigitalEmployeeError({ unknown: true });
    assert.equal(error.errorId, "ipcDesktopFailed");
    assert.equal(error.errorCode, IPC_FAILURE.code);
    assert.equal(error.causeCode, "ipcDesktopFailed");
    assert.equal(error.message, "Digital employee operation failed");
  });

  // 场景：脱离统一入口直接构造错误时，不自行生成 trace，traceId 仅由统一上下文提供。
  it("does not generate a trace id outside the unified context", () => {
    const error = new DigitalEmployeeError("probe");
    assert.equal(error.traceId, null);
  });

  // 场景：既有错误来自上下文外或另一请求时，使用当前层 message 重新绑定当前 trace。
  it("rebuilds domain errors when the current trace context differs", () => {
    const outside = new DigitalEmployeeError("outside");
    const fromFirstRequest = runWithDigitalEmployeeTraceContext(
      "trace-first",
      () => new DigitalEmployeeError("first"),
    );

    const reboundOutside = runWithDigitalEmployeeTraceContext(
      "trace-current",
      () => normalizeDigitalEmployeeError(outside),
    );
    const reboundOtherRequest = runWithDigitalEmployeeTraceContext(
      "trace-second",
      () => normalizeDigitalEmployeeError(fromFirstRequest),
    );

    assert.notEqual(reboundOutside, outside);
    assert.equal(reboundOutside.traceId, "trace-current");
    assert.equal(reboundOutside.cause, outside);
    assert.notEqual(reboundOtherRequest, fromFirstRequest);
    assert.equal(reboundOtherRequest.traceId, "trace-second");
    assert.equal(reboundOtherRequest.cause, fromFirstRequest);
    assert.equal(reboundOtherRequest.errorId, "ipcDesktopFailed");
    assert.equal(reboundOtherRequest.errorCode, IPC_FAILURE.code);
    assert.equal(reboundOtherRequest.causeCode, "ipcDesktopFailed");
    assert.equal(reboundOtherRequest.message, "first");
  });

  // 场景：归一化只使用直接异常的 message，同时把原异常及其既有 cause 链完整保留下来。
  it("uses the current message and preserves the Error cause chain", () => {
    const network = new TypeError("fetch failed", {
      cause: Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
    });
    const tooDeep = new Error("outer", {
      cause: new Error("middle", {
        cause: Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
      }),
    });

    const networkError = normalizeDigitalEmployeeError(network);
    const boundedError = normalizeDigitalEmployeeError(tooDeep);

    for (const error of [networkError, boundedError]) {
      assert.equal(error.errorId, "ipcDesktopFailed");
      assert.equal(error.errorCode, IPC_FAILURE.code);
      assert.equal(error.causeCode, "ipcDesktopFailed");
    }
    assert.equal(networkError.cause, network);
    assert.equal(boundedError.cause, tooDeep);
    assert.equal(networkError.message, "fetch failed");
    assert.equal(boundedError.message, "outer");
    assert.doesNotMatch(
      [networkError, boundedError]
        .map((error) => error.message)
        .join(" "),
      /socket closed|middle/,
    );
  });
});
