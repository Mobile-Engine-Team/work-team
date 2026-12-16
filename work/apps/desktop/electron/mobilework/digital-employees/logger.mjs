import { inspect } from "node:util";

import { getSharedFileLog } from "../../file-log.mjs";
import { getCurrentDigitalEmployeeTraceId } from "./trace-context.mjs";

const DOMAIN_PREFIX = "[digital-employees]";

/**
 * 将任意值格式化为完整、可读且不会执行 getter/custom inspect 的日志文本。
 *
 * @param {unknown} value 待记录的诊断值。
 * @returns {string} 可直接写入文本日志的内容；无法检查时返回固定占位符。
 */
export function inspectLogValue(value) {
  try {
    return inspect(value, {
      customInspect: false,
      getters: false,
      depth: null,
      maxArrayLength: null,
      maxStringLength: null,
    });
  } catch {
    return "[Uninspectable value]";
  }
}

function appendErrorContext(args, error) {
  const seen = new Set();
  let current = error;
  let isCause = false;

  while (current instanceof Error) {
    if (seen.has(current)) {
      args.push("\nCaused by: [Circular Error cause]");
      return;
    }
    seen.add(current);

    if (isCause) args.push("\nCaused by:");
    args.push(current);

    current = current.cause;
    isCause = true;
  }

  if (current !== undefined && current !== null && !(current instanceof Error)) {
    args.push("\nCaused by:", current);
  }
}

function appendContext(args, context, traceId) {
  if (context instanceof Error) {
    appendErrorContext(args, context);
    return;
  }
  if (context === undefined) return;
  if (!traceId || !context || typeof context !== "object" || Array.isArray(context)) {
    args.push(context);
    return;
  }
  args.push({ ...context, traceId });
}

/**
 * 创建数智员工域日志适配器。文件日志存在时只写主进程日志，避免 console hook 重复落盘。
 *
 * @param {object} [options] 日志输出配置。
 * @param {{ log?: (scope: string, level: string, args: unknown[]) => void }} [options.fileLog] 主进程文件日志；提供 log 方法时优先使用。
 * @param {Partial<Pick<Console, "debug" | "info" | "warn" | "error">>} [options.console=console] 文件日志不可用时使用的控制台输出对象。
 * @returns {Readonly<{
 *   debug: (event: unknown, context?: unknown) => void,
 *   info: (event: unknown, context?: unknown) => void,
 *   warn: (event: unknown, context?: unknown) => void,
 *   error: (event: unknown, context?: unknown) => void,
 * }>} 会附加当前 traceId，并将 Error cause 链逐层交给日志输出端的分级日志接口。
 */
export function createDigitalEmployeeLogger(options = {}) {
  const fileLog = options.fileLog;
  const consoleSink = options.console ?? console;
  const hasFileLog = typeof fileLog?.log === "function";

  function write(level, event, context) {
    try {
      const traceId = getCurrentDigitalEmployeeTraceId();
      const traceLabel = traceId ? ` [${traceId}]` : "";
      /** @type {unknown[]} */
      const args = [`${DOMAIN_PREFIX}${traceLabel} ${String(event ?? "")}`];
      appendContext(args, context, traceId);

      if (hasFileLog) {
        fileLog.log("main", level, args);
        return;
      }
      const consoleMethod = consoleSink?.[level];
      if (typeof consoleMethod === "function") consoleMethod.call(consoleSink, ...args);
    } catch {
      // 诊断链路必须 fail-silent，不能影响被观测的业务流程。
    }
  }

  return Object.freeze({
    debug: (event, context) => write("debug", event, context),
    info: (event, context) => write("info", event, context),
    warn: (event, context) => write("warn", event, context),
    error: (event, context) => write("error", event, context),
  });
}

/** @type {ReturnType<typeof createDigitalEmployeeLogger> | null} */
let fileLogger = null;

/**
 * 初始化不变量：main.mjs 必须在调用任何数智员工能力前完成 initSharedFileLog()。
 * null 分支仅用于测试、独立脚本或异常早期调用时保持 fail-silent，不代表业务阶段允许缺失日志初始化。
 */
function currentLogger() {
  if (fileLogger) return fileLogger;
  const fileLog = getSharedFileLog();
  if (!fileLog) return null;
  fileLogger = createDigitalEmployeeLogger({ fileLog });
  return fileLogger;
}

/** 数智员工域共享 logger；ES module 缓存保证主进程内实例唯一。 */
export const digitalEmployeeLogger = Object.freeze({
  debug: (event, context) => currentLogger()?.debug(event, context),
  info: (event, context) => currentLogger()?.info(event, context),
  warn: (event, context) => currentLogger()?.warn(event, context),
  error: (event, context) => currentLogger()?.error(event, context),
});
