import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";
import { invokeWithMobileWorkIpcBoundary } from "./ipc-error-boundary.mjs";

describe("preload IPC error boundary", () => {
  it("keeps successful values backward compatible", async () => {
    const result = await invokeWithMobileWorkIpcBoundary(async () => ({ value: 42 }), "mobilework:test");
    assert.deepEqual(result, { value: 42 });
  });

  it("replaces Electron remote-method rejections with a structured body", async () => {
    await assert.rejects(
      invokeWithMobileWorkIpcBoundary(
        async () => {
          throw new Error("Error invoking remote method 'mobilework:test': /private/path");
        },
        "mobilework:test",
      ),
      (error) =>
        isMobileWorkIpcErrorBody(error) &&
        error.code === "MW109000001" &&
        error.causeCode === "mobilework:test" &&
        error.diagnosticMessage.includes("remote method"),
    );
  });
});
