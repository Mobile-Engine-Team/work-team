import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";

import {
  failure,
  isDigitalEmployeeIpcResponse,
  success,
} from "./transport-contract.mjs";

describe("digital employee IPC response", () => {
  it("creates frozen success responses", () => {
    const data = { employees: ["employee-1"] };
    const response = success(data);

    assert.equal(response.ok, true);
    assert.equal(response.data, data);
    assert.equal(Object.hasOwn(response, "error"), false);
    assert.equal(Object.isFrozen(response), true);

    const emptyResponse = success();
    assert.deepEqual(emptyResponse, { ok: true, data: undefined });
    assert.equal(Object.hasOwn(emptyResponse, "data"), true);
    assert.equal(Object.isFrozen(emptyResponse), true);
  });

  it("creates frozen failures only from standard IPC error bodies", () => {
    const error = createMobileWorkIpcErrorBody(new Error("failed"), {
      traceId: "trace-contract",
    });
    const response = failure(error);

    assert.equal(response.ok, false);
    assert.equal(response.error, error);
    assert.equal(Object.hasOwn(response, "data"), false);
    assert.equal(Object.isFrozen(response), true);
    assert.throws(
      () => Reflect.apply(
        failure,
        null,
        [new Error("raw failure")],
      ),
      /requires a standard IPC error body/,
    );
  });

  it("accepts only the declared response envelope", () => {
    const error = createMobileWorkIpcErrorBody(new Error("failed"), {
      traceId: "trace-validation",
    });

    assert.equal(isDigitalEmployeeIpcResponse(success()), true);
    assert.equal(isDigitalEmployeeIpcResponse(success({ value: 1 })), true);
    assert.equal(isDigitalEmployeeIpcResponse(failure(error)), true);
    assert.equal(isDigitalEmployeeIpcResponse(undefined), false);
    assert.equal(isDigitalEmployeeIpcResponse({ ok: true, value: 1 }), false);
    assert.equal(isDigitalEmployeeIpcResponse({ ok: false, error: new Error("raw") }), false);
  });

});
