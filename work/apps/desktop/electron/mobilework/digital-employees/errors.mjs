import { MOBILEWORK_IPC_ERROR_DEFINITIONS } from "@openwork/types/ipc-errors";

import { getCurrentDigitalEmployeeTraceId } from "./trace-context.mjs";

// ipc-errors 当前未导出单个错误 ID；此键必须与共享契约中的 definition 名保持一致。
const ERROR_ID = "ipcDesktopFailed";
const ERROR_DEFINITION = MOBILEWORK_IPC_ERROR_DEFINITIONS[ERROR_ID];

/**
 * 数智员工模块创建的默认 IPC 异常。
 * 本类创建的异常统一使用 ipcDesktopFailed；已有的合法 MobileWorkIpcErrorBody 可由 dispatch 原样透传。
 */
export class DigitalEmployeeError extends Error {
  /**
   * @param {unknown} diagnostic 当前层的诊断文本。
   * @param {{ cause?: unknown }} [options] 标准 Error 选项；cause 保存被当前异常包装的底层异常。
   */
  constructor(diagnostic, options = {}) {
    super(String(diagnostic || ERROR_ID), options);
    this.name = "DigitalEmployeeError";
    this.traceId = getCurrentDigitalEmployeeTraceId();
  }

  get errorId() {
    return ERROR_ID;
  }

  get errorCode() {
    return ERROR_DEFINITION.code;
  }

  get causeCode() {
    return ERROR_ID;
  }

  get diagnosticMessage() {
    return this.message;
  }

  get retryable() {
    return ERROR_DEFINITION.retryable;
  }

  get action() {
    return ERROR_DEFINITION.action;
  }
}

/**
 * 判断值是否为当前模块创建的标准错误实例。
 *
 * @param {unknown} value 待判断的任意值。
 * @returns {value is DigitalEmployeeError} value 是否为 DigitalEmployeeError 实例。
 */
export function isDigitalEmployeeError(value) {
  return value instanceof DigitalEmployeeError;
}

/**
 * 将当前层异常收敛为 ipcDesktopFailed，保留当前 message、底层 cause 并绑定当前 traceId。
 *
 * @param {unknown} value 当前层 Error 或错误消息。
 * @returns {DigitalEmployeeError} 绑定当前 traceId 且保留底层 cause 的标准 IPC 错误。
 */
export function normalizeDigitalEmployeeError(value) {
  const currentTraceId = getCurrentDigitalEmployeeTraceId();
  if (isDigitalEmployeeError(value) && value.traceId === currentTraceId) return value;

  const message = value instanceof Error
    ? value.message
    : typeof value === "string"
      ? value
      : "Digital employee operation failed";
  return value instanceof Error
    ? new DigitalEmployeeError(message, { cause: value })
    : new DigitalEmployeeError(message);
}
