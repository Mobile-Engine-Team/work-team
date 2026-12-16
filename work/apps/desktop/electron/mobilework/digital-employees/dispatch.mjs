import {
  createMobileWorkIpcErrorBody,
  isMobileWorkIpcErrorBody,
} from "@openwork/types/ipc-errors";

import { normalizeDigitalEmployeeError } from "./errors.mjs";
import {
  requireCurrentDigitalEmployeeTraceId,
  runWithDigitalEmployeeTraceContext,
} from "./trace-context.mjs";
import {
  digitalEmployeeLogger,
  inspectLogValue,
} from "./logger.mjs";
import {
  failure as createDigitalEmployeeIpcFailure,
  isDigitalEmployeeIpcResponse,
} from "./transport-contract.mjs";
import { syncByAgentId, deleteAgent } from "./service.mjs";

/** 数智员工二级 IPC action 的统一命名空间，具体 action 在业务路由落地时追加。 */
export const DIGITAL_EMPLOYEE_IPC_ENDPOINT_PREFIX = "digitalEmployee:";

export function canHandle(action) {
  return typeof action === "string"
    && action.startsWith(DIGITAL_EMPLOYEE_IPC_ENDPOINT_PREFIX)
    && action.length > DIGITAL_EMPLOYEE_IPC_ENDPOINT_PREFIX.length;
}

async function routeAction(action, payload, sender = null) {
  switch (action) {
    case "digitalEmployee:doSummonDev":
      return syncByAgentId(payload?.agentId, payload?.requestId, sender);
    case "digitalEmployee:doRemoveDev":
      return deleteAgent(payload?.agentId);
    default:
      throw new Error(`Unknown mobilework action: ${action}`);
  }
}

function isFailureResult(value) {
  return Boolean(value && typeof value === "object" && Reflect.get(value, "ok") === false);
}

function createFailureResult(value, traceId) {
  const rawError = isFailureResult(value) ? Reflect.get(value, "error") : value;
  if (isMobileWorkIpcErrorBody(rawError) && rawError.traceId === traceId) {
    return createDigitalEmployeeIpcFailure(rawError);
  }

  const error = normalizeDigitalEmployeeError(
    isMobileWorkIpcErrorBody(rawError) ? rawError.diagnosticMessage : rawError,
  );
  return createDigitalEmployeeIpcFailure(
    createMobileWorkIpcErrorBody(error, { traceId }),
  );
}

/**
 * 创建数智员工统一 dispatch。具体 action 由 routeAction 负责，本层只建立链路与错误出边界。
 *
 * @param {object} options 创建参数。
 * @param {Function} options.routeAction 处理具体 action 和 payload 的路由函数。
 * @returns {Function} 统一建立 trace 上下文并规范化失败结果的 dispatch 函数。
 * @throws {TypeError} routeAction 不是函数时抛出。
 */
export function createDigitalEmployeeDispatch({ routeAction }) {
  if (typeof routeAction !== "function") throw new TypeError("routeAction must be a function");

  return async function dispatch(action, payload, sender = null, requestContext = {}) {
    return runWithDigitalEmployeeTraceContext(requestContext?.traceId, async () => {
      const traceId = requireCurrentDigitalEmployeeTraceId();
      try {
        const result = await routeAction(action, payload, sender);
        const response = isFailureResult(result) ? createFailureResult(result, traceId) : result;
        if (!isDigitalEmployeeIpcResponse(response)) {
          throw new TypeError("Digital employee routeAction must return a valid IPC response");
        }
        return response;
      } catch (cause) {
        digitalEmployeeLogger.error(
          `处理数智员工的IPC动作过程出现异常，动作名：${action}，请求参数：${inspectLogValue(payload)}`,
          cause,
        );
        return createFailureResult(cause, traceId);
      }
    });
  };
}

const dispatch = createDigitalEmployeeDispatch({ routeAction });

/** 数智员工 IPC 路由入口；具体 endpoint case 将在对应业务模块实现时补充。 */
export function handle(action, payload, sender, requestContext = {}) {
  return dispatch(action, payload, sender, requestContext);
}
