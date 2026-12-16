import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecutionIdentityStaleError, EXECUTION_IDENTITY_ERROR } from "./execution-identity.mjs";
import { createMobileWorkIpcErrorBody } from "./ipc-errors.mjs";

test("身份失效经 IPC 仍保留正式错误身份，不要求退出当前账号", () => {
  const body = createMobileWorkIpcErrorBody(new ExecutionIdentityStaleError());
  for (const [key, value] of Object.entries(EXECUTION_IDENTITY_ERROR)) assert.equal(body[key], value);
  assert.ok(body.traceId);
});
