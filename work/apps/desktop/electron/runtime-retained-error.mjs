import { MOBILEWORK_RUNTIME_ERROR_DEFINITIONS } from "@openwork/types/runtime-errors";

const retainedErrorIds = { runtime_recovering: "runtimeRecovering", runtime_restart_required: "runtimeRestartRequired" };

/** 现有服务仍归当前登录所有，此类失败不允许走冷启动候选目录回退。 */
export class RuntimeRetainedError extends Error {
  constructor(causeCode, message) {
    super(message);
    this.name = "RuntimeRetainedError";
    const errorId = retainedErrorIds[causeCode];
    if (!errorId) throw new Error(`未知运行时保留原因：${causeCode}`);
    const definition = MOBILEWORK_RUNTIME_ERROR_DEFINITIONS[errorId];
    this.errorId = errorId;
    this.errorCode = definition.code;
    this.retryable = definition.retryable;
    this.action = definition.action;
    this.causeCode = causeCode;
    this.runtimeRetained = true;
  }
}

export function retainsExistingRuntime(error) {
  return error !== null && typeof error === "object" && error.runtimeRetained === true;
}
