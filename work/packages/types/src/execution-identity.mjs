export const EXECUTION_IDENTITY_ERROR = Object.freeze({
  id: "executionIdentityStale", code: "MW101013001", causeCode: "execution_identity_stale",
  retryable: false, action: "REFRESH",
});

export const EXECUTION_CONTEXT_HEADER = "X-MobileWork-Execution-Context";

/** 运行时变更在 IPC 排队前固定身份；查询不要求登录。 */
export function runtimeCommandRequiresIdentity(command) {
  return ["engineStart", "prepareFreshRuntime", "runtimeBootstrap", "engineStop", "engineRestart", "engineDoctor",
    "sandboxStop", "sandboxCleanupOpenworkContainers", "openworkServerRestart"].includes(command);
}

/** 执行身份只用于匹配所属登录，不授予任何权限。 */
export function isExecutionIdentity(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && typeof value.accountId === "string" && value.accountId.length > 0
    && typeof value.authSessionId === "string" && value.authSessionId.length > 0
    && Number.isSafeInteger(value.identityGeneration) && value.identityGeneration >= 0;
}

export function sameExecutionIdentity(left, right) {
  return isExecutionIdentity(left) && isExecutionIdentity(right)
    && left.accountId === right.accountId
    && left.authSessionId === right.authSessionId
    && left.identityGeneration === right.identityGeneration;
}

export class ExecutionIdentityStaleError extends Error {
  constructor() {
    super("登录状态已变化，请重新发起操作");
    this.name = "ExecutionIdentityStaleError";
    this.errorId = EXECUTION_IDENTITY_ERROR.id;
    this.errorCode = EXECUTION_IDENTITY_ERROR.code;
    this.causeCode = EXECUTION_IDENTITY_ERROR.causeCode;
    this.retryable = EXECUTION_IDENTITY_ERROR.retryable;
    this.action = EXECUTION_IDENTITY_ERROR.action;
  }
}

export function assertExecutionIdentity(expected, current) {
  if (!sameExecutionIdentity(expected, current)) throw new ExecutionIdentityStaleError();
}
