import { AsyncLocalStorage } from "node:async_hooks";

import { createMobileWorkTraceId } from "@openwork/types/error-diagnostics";

const TRACE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const traceStorage = new AsyncLocalStorage();

/**
 * 判断输入是否为可沿用的数智员工 traceId。
 *
 * @param {unknown} value 待校验的输入值。
 * @returns {boolean} 是否为长度不超过 128 且仅包含允许字符的 traceId。
 */
export function isValidDigitalEmployeeTraceId(value) {
  return typeof value === "string" && TRACE_ID_PATTERN.test(value);
}

/**
 * 在独立的异步上下文中运行回调；沿用合法外部 traceId，否则生成新 traceId。
 * 模块内其它组件只能读取该上下文。
 *
 * @template T
 * @param {unknown} externalTraceId 外部请求携带的 traceId；不合法或缺失时不会沿用。
 * @param {() => T} callback 需要在数智员工 trace 上下文中执行的同步或异步回调。
 * @returns {T} callback 的原始返回值。
 */
export function runWithDigitalEmployeeTraceContext(externalTraceId, callback) {
  const traceId = isValidDigitalEmployeeTraceId(externalTraceId)
    ? externalTraceId
    : createMobileWorkTraceId("digital-employee");
  return traceStorage.run(Object.freeze({ traceId }), callback);
}

/**
 * 读取当前异步上下文中的数智员工 traceId。
 *
 * @returns {string | null} 当前 traceId；不在数智员工 trace 上下文中时返回 null。
 */
export function getCurrentDigitalEmployeeTraceId() {
  return traceStorage.getStore()?.traceId ?? null;
}

/**
 * 读取当前异步上下文中的数智员工 traceId，并要求上下文必须存在。
 *
 * @returns {string} 当前 traceId。
 * @throws {Error} 不在数智员工 trace 上下文中时抛出。
 */
export function requireCurrentDigitalEmployeeTraceId() {
  const traceId = getCurrentDigitalEmployeeTraceId();
  if (!traceId) throw new Error("Digital employee trace context is required");
  return traceId;
}
