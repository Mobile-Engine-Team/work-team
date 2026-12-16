import { describe, expect, test } from "bun:test";
import {
  createMobileWorkIpcErrorBody,
  normalizeMobileWorkIpcResult,
} from "@openwork/types/ipc-errors";
import { localizeMobileWorkIpcResult, toMobileWorkIpcError } from "./ipc-error";

describe("Electron IPC error adapter", () => {
  test("remote method 原文只保留在诊断字段", () => {
    const error = toMobileWorkIpcError(
      createMobileWorkIpcErrorBody(new Error("Error invoking remote method 'mobilework:desktop': /private/path"), {
        causeCode: "workspaceCreate",
        traceId: "trace-ipc-1",
      }),
    );

    expect(error.code).toBe("MW109000001");
    expect(error.causeCode).toBe("workspaceCreate");
    expect(error.message).toContain("MW109000001");
    expect(error.message).not.toContain("remote method");
    expect(error.message).not.toContain("/private/path");
    expect(error.diagnosticMessage).toContain("remote method");
  });

  test("ok=false 兼容结果转为本地化文案并保留诊断对象", () => {
    const result = localizeMobileWorkIpcResult({
      ok: false,
      error: createMobileWorkIpcErrorBody("raw asset gateway response", {
        causeCode: "assets:fetch",
        traceId: "trace-ipc-2",
      }),
    });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("MW109000001"),
      ipcError: {
        causeCode: "assets:fetch",
        diagnosticMessage: "raw asset gateway response",
        traceId: "trace-ipc-2",
      },
    });
  });

  test("业务错误穿过 IPC 时保留错误标识与数字错误码", () => {
    const normalized = normalizeMobileWorkIpcResult({
      ok: false,
      errorId: "modelConfigWriteFailed",
      errorCode: "MW104050016",
      causeCode: "models-store-write-failed",
      retryable: "conditional",
      action: "RETRY",
      error: "EACCES: /private/config/models.json",
    });
    const result = localizeMobileWorkIpcResult(normalized);
    const localizedMessage = Reflect.get(result as object, "error");

    expect(result).toMatchObject({
      ok: false,
      errorId: "modelConfigWriteFailed",
      errorCode: "MW104050016",
      error: expect.stringContaining("MW104050016"),
      ipcError: {
        id: "modelConfigWriteFailed",
        code: "MW104050016",
        causeCode: "models-store-write-failed",
        diagnosticMessage: "EACCES: /private/config/models.json",
        retryable: "conditional",
        action: "RETRY",
      },
    });
    expect(typeof localizedMessage).toBe("string");
    expect(String(localizedMessage)).not.toContain("/private/config");
  });
});
