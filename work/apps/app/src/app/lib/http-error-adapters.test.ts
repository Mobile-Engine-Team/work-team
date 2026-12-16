import { describe, expect, test } from "bun:test";
import { createOpenworkServerClient, OpenworkServerError } from "./openwork-server";
import { EXECUTION_IDENTITY_ERROR } from "@openwork/types/execution-identity";

test("身份失效 HTTP 错误不误归类为连接器错误", () => {
  const definition = EXECUTION_IDENTITY_ERROR;
  const error = new OpenworkServerError(409, definition.code, "原始诊断", undefined, {
    errorId: definition.id, causeCode: definition.causeCode, retryable: definition.retryable, action: definition.action,
  });
  expect(error.code).toBe(definition.code);
  expect(error.message).toContain("登录状态已变化");
  expect(error.retryable).toBe(false);
  expect(error.action).toBe("REFRESH");
});
import { OpencodeRequestError, unwrap } from "./opencode";

describe("HTTP error adapters", () => {
  // 保真发生在 unwrap 自身（所有 SDK 调用的公共出口），调用方无需各自包一层。
  test("OpenCode SDK unwrap 保留结构化工作空间错误身份", () => {
    const request = new Request("http://127.0.0.1/workspace/missing/opencode/agent");
    const response = new Response(null, { status: 404 });
    let caught: unknown;

    try {
      unwrap({
        error: {
          code: "MW100012011",
          causeCode: "workspace_not_found",
          message: "Workspace not found",
        },
        request,
        response,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(OpencodeRequestError);
    expect(caught).toMatchObject({
      status: 404,
      code: "MW100012011",
      causeCode: "workspace_not_found",
      // message 缺省时回落为诊断上下文，不参与展示。
      diagnosticMessage: "Workspace not found",
    });
  });

  test("普通 SDK 失败不会凭空长出错误身份字段", () => {
    let caught: unknown;

    try {
      unwrap({ error: new Error("boom"), request: new Request("http://127.0.0.1/x"), response: undefined });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(OpencodeRequestError);
    expect(caught).toMatchObject({ status: 0, code: undefined, causeCode: undefined });
  });

  test("OpenworkServerError 只把本地化错误展示给用户", () => {
    const error = new OpenworkServerError(404, "MW100012011", "raw upstream path leaked", undefined, {
      causeCode: "workspace_not_found",
      traceId: "trace-1",
    });

    expect(error.code).toBe("MW100012011");
    expect(error.causeCode).toBe("workspace_not_found");
    expect(error.message).toContain("MW100012011");
    expect(error.message).not.toContain("raw upstream path leaked");
    expect(error.diagnosticMessage).toBe("raw upstream path leaked");
  });

  test("网络失败在本地服务边界统一转为服务不可用", async () => {
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: () => Promise.reject(new Error("raw network failure")),
    });

    try {
      const local = createOpenworkServerClient({ baseUrl: "https://local.invalid" });
      await expect(local.health()).rejects.toMatchObject({ code: "MW109030010" });
    } finally {
      Object.defineProperty(globalThis, "fetch", { configurable: true, value: originalFetch });
    }
  });
});
