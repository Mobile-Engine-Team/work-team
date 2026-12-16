import { EXECUTION_CONTEXT_HEADER, isExecutionIdentity, sameExecutionIdentity } from "@openwork/types/execution-identity";
import type { ServerConfig } from "./types.js";
import { ApiError } from "./errors.js";

export function assertServerExecutionCurrent(config: ServerConfig): void {
  try { config.assertExecutionCurrent?.(); }
  catch { throw new ApiError(409, "execution_identity_stale", "登录状态已变化，请重新发起操作"); }
}

export function assertRequestExecutionContext(request: Request, config: ServerConfig): void {
  assertServerExecutionCurrent(config);
  const raw = request.headers.get(EXECUTION_CONTEXT_HEADER);
  if (raw === null) return;
  let value: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > 4096) throw new Error("Invalid execution context");
    value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new ApiError(400, "invalid_execution_context", "执行身份格式无效");
  }
  if (!isExecutionIdentity(value) || !sameExecutionIdentity(value, config.executionIdentity)) {
    throw new ApiError(409, "execution_identity_stale", "登录状态已变化，请重新发起操作");
  }
}
