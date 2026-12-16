import { describe, expect, test } from "bun:test";
import {
  connectorErrorIdFromCauseCode,
  MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS,
} from "@openwork/types/connector-errors";
import { ApiError, formatError } from "./errors.js";

describe("formatError", () => {
  test("连接器错误码与错误身份保持唯一", () => {
    const definitions = Object.entries(MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS);
    expect(new Set(definitions.map(([, definition]) => definition.code)).size).toBe(definitions.length);
    expect(definitions.every(([, definition]) => /^MW\d{9}$/.test(definition.code))).toBe(true);
    expect(connectorErrorIdFromCauseCode("invalid_mcp_config")).toBe("mcpConfigInvalid");
    expect(connectorErrorIdFromCauseCode("resend_network")).toBe("emailNetworkFailed");
  });

  test("用数字主码包装旧 ApiError code", () => {
    const body = formatError(new ApiError(404, "workspace_not_found", "Workspace not found"));

    expect(body).toMatchObject({
      code: "MW100012011",
      causeCode: "workspace_not_found",
      retryable: false,
      action: "REFRESH",
    });
    expect(body.traceId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("不同 HTTP 失败形态使用不同数字码", () => {
    const statuses = [400, 401, 403, 404, 408, 409, 429, 503, 500];
    const codes = statuses.map((status) => formatError(new ApiError(status, "legacy", "detail")).code);

    expect(new Set(codes).size).toBe(statuses.length);
    expect(codes.every((code) => /^MW\d{9}$/.test(code))).toBe(true);
  });

  test("保留业务源头已经指定的数字错误码", () => {
    expect(formatError(new ApiError(500, "MW103050019", "detail")).code).toBe("MW103050019");
  });

  test("MCP 兼容旧码映射到连接器域稳定身份", () => {
    expect(formatError(new ApiError(400, "invalid_mcp_name", "detail"))).toMatchObject({
      errorId: "mcpNameInvalid",
      code: "MW206010900",
      causeCode: "invalid_mcp_name",
      retryable: false,
      action: "CHECK_INPUT",
    });
    expect(formatError(new ApiError(404, "mcp_not_found", "detail"))).toMatchObject({
      errorId: "mcpServiceNotFound",
      code: "MW106012002",
      causeCode: "mcp_not_found",
    });
  });

  test("连接器诊断字段脱敏且保留 traceId", () => {
    const body = formatError(new ApiError(
      500,
      "mcp_connect_failed",
      "Failed to connect MCP",
      { cause: "Bearer secret user@example.test /Users/noah/config.json" },
    ));

    expect(body.traceId).toBeTruthy();
    expect(body.diagnosticMessage).not.toContain("secret");
    expect(body.diagnosticMessage).not.toContain("user@example.test");
    expect(body.diagnosticMessage).not.toContain("/Users/noah");
  });
});
