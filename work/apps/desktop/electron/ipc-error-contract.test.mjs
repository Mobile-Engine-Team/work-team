import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createMobileWorkIpcErrorBody,
  isMobileWorkIpcErrorBody,
  normalizeMobileWorkIpcResult,
} from "@openwork/types/ipc-errors";
import { normalizeMobileWorkExtensionFailure } from "@openwork/types/extension-errors";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

describe("MobileWork IPC error contract", () => {
  it("keeps raw diagnostics out of the numeric primary code", () => {
    const body = createMobileWorkIpcErrorBody(
      Object.assign(new Error("raw provider token response"), { errorCode: "provider-auth-failed" }),
      { traceId: "trace-ipc-1" },
    );

    assert.equal(body.code, "MW109000001");
    assert.equal(body.causeCode, "provider-auth-failed");
    assert.equal(body.diagnosticMessage, "raw provider token response");
    assert.equal(body.traceId, "trace-ipc-1");
    assert.equal(isMobileWorkIpcErrorBody(body), true);
  });

  it("normalizes legacy ok=false string results without changing successes", () => {
    const success = { ok: true, value: 42 };
    assert.equal(normalizeMobileWorkIpcResult(success), success);

    const failure = normalizeMobileWorkIpcResult(
      { ok: false, errorCode: "invalid-path", error: "/private/path leaked" },
      { traceId: "trace-ipc-2" },
    );
    assert.ok(isRecord(failure));
    const error = Reflect.get(failure, "error");
    assert.equal(Reflect.get(failure, "ok"), false);
    assert.equal(Reflect.get(failure, "errorCode"), "invalid-path");
    assert.ok(isMobileWorkIpcErrorBody(error));
    assert.equal(error.causeCode, "invalid-path");
    assert.equal(error.diagnosticMessage, "/private/path leaked");
  });

  it("preserves a structured business error identity across the IPC envelope", () => {
    const failure = normalizeMobileWorkIpcResult({
      ok: false,
      errorId: "modelConfigWriteFailed",
      errorCode: "MW104050016",
      causeCode: "models-store-write-failed",
      retryable: "conditional",
      action: "RETRY",
      error: "raw models.json write failure",
    });
    assert.ok(isRecord(failure));
    const error = Reflect.get(failure, "error");
    assert.ok(isMobileWorkIpcErrorBody(error));
    assert.equal(error.id, "modelConfigWriteFailed");
    assert.equal(error.code, "MW104050016");
    assert.equal(error.causeCode, "models-store-write-failed");
    assert.equal(error.retryable, "conditional");
    assert.equal(error.action, "RETRY");
    assert.equal(error.diagnosticMessage, "raw models.json write failure");
  });

  it("maps legacy expert causes to a stable numeric business error", () => {
    const enriched = normalizeMobileWorkExtensionFailure({
      ok: false,
      errorCode: "revision-conflict",
      error: "raw package revision and path",
    });
    assert.ok(isRecord(enriched));
    assert.equal(enriched.errorId, "expertRevisionConflict");
    assert.equal(enriched.code, "MW105013902");
    assert.equal(enriched.causeCode, "revision-conflict");

    const failure = normalizeMobileWorkIpcResult(enriched);
    assert.ok(isRecord(failure));
    const error = Reflect.get(failure, "error");
    assert.ok(isMobileWorkIpcErrorBody(error));
    assert.equal(error.id, "expertRevisionConflict");
    assert.equal(error.code, "MW105013902");
    assert.equal(error.causeCode, "revision-conflict");
    assert.equal(error.diagnosticMessage, "raw package revision and path");
  });
});
