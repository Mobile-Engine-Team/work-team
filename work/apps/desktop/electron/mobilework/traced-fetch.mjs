/**
 * 主进程出站请求的 OTel 追踪包装（OTel SDK 手写 span，不是自动插桩）。
 *
 * 三类请求（云犀 / OTA / MAF）各自在既有单点收口处调用本模块：
 * - `tracedFetch(baseFetch, url, init, descriptor)`：包任意 fetch 实现
 *   （OTA 主链路的注入式 `fetchImpl`、assets-proxy 的全局 fetch）；
 * - `tracedRequestIntranet(url, init, descriptor)`：包 `intranet-fetch.mjs` 的
 *   net.fetch 入口（云犀认证/用量、OTA 强更/版本校验、MAF 送检与配置拉取）；
 * - `tracedEgress(descriptor, run)`：需要把「请求 + 解析」纳入同一条 span 时用
 *   （MAF 需要把判决结果写回 span）。
 *
 * 行为约定：
 * - 开关关闭或 SDK 未初始化时**原样透传**：不加任何头、不建 span、不改 init；
 * - 启用时用 `propagation.inject` 注入 W3C `traceparent`/`tracestate`（只追加，
 *   不重建、不覆盖 Authorization / Range / x-api-key 等既有头）；
 * - 属性白名单由调用方给出；本模块只补会话属性与
 *   `http.*` 由 `describeEgress` 从 URL 推导的字段——URL 只取 path，query/hash
 *   一律不记（logout token / ticket / 预签名 downloadUrl 都在 query 里）。
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { requestIntranet } from "./intranet-fetch.mjs";
import { ensureOtel } from "./otel.mjs";
import { currentSessionTraceContext } from "./session-trace-context.mjs";

const EGRESS_CLASS_ATTR = "mobilework.egress.class";
const EGRESS_OPERATION_ATTR = "mobilework.operation";

/**
 * 流程 span 的父级上下文（`withEgressSpan` 内部维护，并发安全）。
 * 不依赖全局 context manager：主进程 SDK 不注册 @opentelemetry/context-async-hooks，
 * 本模块只用 wrapper 路径，内部用 AsyncLocalStorage 就够；显式父级仍可经
 * `options.parentContext` 传入。
 */
const flowContextStorage = new AsyncLocalStorage();

/** 未启用时的空 scope：所有操作都是惰性 no-op，headers 原样返回。 */
const INACTIVE_SCOPE = Object.freeze({
  withHeaders(headers) {
    return headers;
  },
  setAttributes() {},
  setHttpStatus() {},
  log() {},
});

function toUrl(url) {
  if (url instanceof URL) return url;
  try {
    return new URL(String(url));
  } catch {
    return null;
  }
}

function methodOf(init) {
  return String(init?.method ?? "GET").toUpperCase();
}

/**
 * 构造出站 span 描述：span 名缺省 `mobile_work.<class>.<operation>`，属性含
 * HTTP 方法、目标 host、path（不含 query）与业务属性。
 *
 * @param {string | URL} url
 * @param {RequestInit | undefined} init
 * @param {{ egressClass: string, operation: string, spanName?: string, attributes?: Record<string, unknown> }} spec
 */
export function describeEgress(url, init, spec) {
  const parsed = toUrl(url);
  const attributes = {
    "http.request.method": methodOf(init),
    [EGRESS_CLASS_ATTR]: spec.egressClass,
    [EGRESS_OPERATION_ATTR]: spec.operation,
  };
  if (parsed) {
    attributes["server.address"] = parsed.hostname;
    attributes["url.path"] = parsed.pathname;
  }
  return {
    spanName: spec.spanName ?? `mobile_work.${spec.egressClass}.${spec.operation}`,
    attributes: { ...attributes, ...(spec.attributes ?? {}) },
  };
}

function buildSpanAttributes(runtime, attributes) {
  const resolved = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    resolved[key] = value;
  }
  // 会话 trace 上下文的统一消费点：本次 IPC 会话作用域内产生的所有出站 span/日志
  // 都带 session.id，调用方不需要各自补属性。
  const session = currentSessionTraceContext();
  if (session?.sessionId && !Object.hasOwn(resolved, "session.id")) {
    resolved["session.id"] = session.sessionId;
  }
  return resolved;
}

/** 把当前 span 的 W3C 上下文注入出站头（支持 Headers / 普通对象 / 缺省）。 */
export function injectTraceContext(runtime, span, headers) {
  const api = runtime.api;
  const context = api.trace.setSpan(api.context.active(), span);
  const carrier = new Headers(headers ?? {});
  api.propagation.inject(context, carrier, {
    set(_carrier, key, value) {
      carrier.set(key, value);
    },
  });
  return carrier;
}

/** cause 链最多展开几层（防异常对象自引用死循环）。 */
const ERROR_CAUSE_LIMIT = 5;

function errorCauseChain(error) {
  const chain = [];
  let current = error;
  for (let depth = 0; current && depth < ERROR_CAUSE_LIMIT; depth += 1) {
    if (typeof current !== "object") break;
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

function errorMessageOf(error) {
  return typeof error?.message === "string" ? error.message.trim() : "";
}

/**
 * 把 Node fetch 的 `TypeError: fetch failed` 展开成可读原因摘要。
 *
 * undici 会把真实网络错误（ENOTFOUND / ECONNREFUSED / 证书 / 超时等）放进
 * `error.cause` 链，只记顶层 message 等于丢失全部诊断信息。这里沿 cause 链
 * 收集 message + code，例如：
 * `fetch failed: getaddrinfo ENOTFOUND assets.example.test (ENOTFOUND)`。
 *
 * @param {unknown} error
 * @returns {string}
 */
export function summarizeError(error) {
  const chain = errorCauseChain(error);
  if (chain.length === 0) return String(error);
  const [head, ...causes] = chain;
  const headMessage = errorMessageOf(head) || String(head);
  const details = [];
  for (const cause of causes) {
    const message = errorMessageOf(cause);
    const code = typeof cause.code === "string" ? cause.code : "";
    const suffix = code && !message.includes(code) ? ` (${code})` : "";
    const text = `${message}${suffix}`.trim();
    if (text && !details.includes(text)) details.push(text);
  }
  return details.length > 0 ? `${headMessage}: ${details.join(" <- ")}` : headMessage;
}

function errorCauseAttributes(chain) {
  const attributes = {};
  const cause = chain[1];
  if (typeof cause?.name === "string" && cause.name) attributes["error.cause.type"] = cause.name;
  for (const source of chain.slice(1)) {
    for (const key of ["code", "syscall", "hostname", "address", "port"]) {
      const value = source?.[key];
      if ((typeof value === "string" && value) || typeof value === "number") {
        if (!Object.hasOwn(attributes, `error.cause.${key}`)) attributes[`error.cause.${key}`] = value;
      }
    }
  }
  return attributes;
}

function exceptionRecord(chain, summary) {
  const [head, ...causes] = chain;
  const stack = [
    typeof head?.stack === "string" ? head.stack : "",
    ...causes.map((cause) => {
      const causeStack = typeof cause?.stack === "string" ? cause.stack : errorMessageOf(cause);
      return causeStack ? `Caused by: ${causeStack}` : "";
    }),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    name: typeof head?.name === "string" ? head.name : "Error",
    message: summary,
    stack: stack || summary,
  };
}

function recordError(runtime, span, error) {
  const api = runtime.api;
  const resolved = error instanceof Error ? error : new Error(String(error));
  const chain = errorCauseChain(resolved);
  const summary = summarizeError(resolved);
  const causeAttributes = errorCauseAttributes(chain);
  span.setAttribute("error.type", resolved.name || "Error");
  span.setAttributes(causeAttributes);
  span.recordException(exceptionRecord(chain, summary));
  span.setStatus({ code: api.SpanStatusCode.ERROR, message: summary });
  // 失败事件同步进 logs 信号：Loki 里能按 trace_id 关联到这条 span，且错误原因
  // 已展开 cause 链（所有出站请求共用此路径，认证/OTA/资产失败都会上报）。
  const spanAttributes = span.attributes ?? {};
  runtime.emitLog?.({
    body: "egress.error",
    attributes: buildSpanAttributes(runtime, {
      "event.name": "egress.error",
      [EGRESS_CLASS_ATTR]: spanAttributes[EGRESS_CLASS_ATTR],
      [EGRESS_OPERATION_ATTR]: spanAttributes[EGRESS_OPERATION_ATTR],
      "http.request.method": spanAttributes["http.request.method"],
      "server.address": spanAttributes["server.address"],
      "url.path": spanAttributes["url.path"],
      "http.response.status_code": spanAttributes["http.response.status_code"],
      "error.type": resolved.name || "Error",
      "error.message": summary,
      ...causeAttributes,
    }),
    context: api.trace.setSpan(api.context.active(), span),
  });
}

/**
 * @typedef {{
 *   withHeaders: (headers?: HeadersInit) => Headers,
 *   setAttributes: (attributes: Record<string, unknown>) => void,
 *   setHttpStatus: (status: number) => void,
 *   log: (body: string, attributes?: Record<string, unknown>) => void,
 * }} EgressSpanScope
 */

function spanKindOf(api, kind) {
  return kind === "internal" ? api.SpanKind.INTERNAL : api.SpanKind.CLIENT;
}

function createScope(runtime, span) {
  return {
    withHeaders(headers) {
      return injectTraceContext(runtime, span, headers);
    },
    setAttributes(attributes) {
      span.setAttributes(buildSpanAttributes(runtime, attributes));
    },
    setHttpStatus(status) {
      if (!Number.isInteger(status)) return;
      span.setAttribute("http.response.status_code", status);
      if (status >= 500) span.setStatus({ code: runtime.api.SpanStatusCode.ERROR });
    },
    /** 发一条带 span 上下文的 OTel log record：Loki 里会自动带 trace_id/span_id。 */
    log(body, attributes) {
      runtime.emitLog?.({
        body,
        attributes: buildSpanAttributes(runtime, attributes),
        context: runtime.api.trace.setSpan(runtime.api.context.active(), span),
      });
    },
  };
}

async function runWithSpan(descriptor, run, options, { defaultKind, makeActive }) {
  const resolveRuntime = options.ensureOtel ?? ensureOtel;
  let runtime;
  try {
    runtime = await resolveRuntime(options.otelOptions);
  } catch {
    runtime = { active: false };
  }
  if (!runtime?.active) return run(INACTIVE_SCOPE);

  const api = runtime.api;
  let parentContext = options.parentContext ?? flowContextStorage.getStore();
  // 跨进程续接（MAF 等显式传参场景）：把调用方给的 W3C traceparent 转成远程父上下文；
  // 非法/空值时忽略，继续走后续兜底（不因此退回独立 root trace）。
  if (!parentContext && typeof options.parentTraceparent === "string" && options.parentTraceparent) {
    try {
      const extracted = api.propagation.extract(api.context.active(), {
        traceparent: options.parentTraceparent,
      });
      if (api.trace.getSpanContext(extracted)) parentContext = extracted;
    } catch {
      /* 非法 traceparent：fail-open 当作没有父级 */
    }
  }
  // 会话 trace 上下文（主进程统一提供）：IPC dispatch 的会话作用域内，出站请求自动
  // 续接到该会话最近的 run trace；无会话/首次发送时该 context 为 null，退回 active。
  if (!parentContext) {
    parentContext = currentSessionTraceContext()?.parentContext ?? api.context.active();
  }
  const span = runtime.tracer.startSpan(
    descriptor.spanName,
    {
      kind: spanKindOf(api, descriptor.kind ?? defaultKind),
      attributes: buildSpanAttributes(runtime, descriptor.attributes),
    },
    parentContext,
  );
  const scope = createScope(runtime, span);
  const startedAt = Date.now();
  try {
    if (!makeActive) return await run(scope);
    // 把本 span 放进流程上下文，内部 tracedFetch / tracedEgress 自动成为子 span。
    return await flowContextStorage.run(api.trace.setSpan(parentContext, span), () => run(scope));
  } catch (error) {
    recordError(runtime, span, error);
    throw error;
  } finally {
    span.end();
    if (runtime.debug) {
      console.log(`[otel-egress] ${descriptor.spanName} ${Date.now() - startedAt}ms`);
    }
  }
}

/**
 * 在一条 CLIENT span 内执行 `run(scope)`（单次出站请求用）；`run` 通过 scope
 * 注入出站头、写回状态码/业务属性。任何异常都会记录 error 并原样抛出。
 *
 * @template T
 * @param {{ spanName: string, attributes?: Record<string, unknown>, kind?: "client" | "internal" }} descriptor
 * @param {(scope: EgressSpanScope) => Promise<T> | T} run
 * @param {{ ensureOtel?: typeof ensureOtel, otelOptions?: Parameters<typeof ensureOtel>[0], parentTraceparent?: string }} [options]
 * @returns {Promise<T>}
 */
export async function tracedEgress(descriptor, run, options = {}) {
  return runWithSpan(descriptor, run, options, { defaultKind: "client", makeActive: false });
}

/**
 * 多步业务流程 span：SPAN_KIND=INTERNAL，运行期间作为 active span，内部调用的
 * `tracedFetch` / `tracedEgress` 自动成为子 span（同一条 trace）。需要把一段
 * 业务动作（如升级 check→probe→download→report、一次登录全链）表达成一条链路时用。
 *
 * @template T
 * @param {{ spanName: string, attributes?: Record<string, unknown>, kind?: "client" | "internal" }} descriptor
 * @param {(scope: EgressSpanScope) => Promise<T> | T} run
 * @param {{ ensureOtel?: typeof ensureOtel, otelOptions?: Parameters<typeof ensureOtel>[0], parentContext?: import("@opentelemetry/api").Context, parentTraceparent?: string }} [options]
 * @returns {Promise<T>}
 */
export async function withEgressSpan(descriptor, run, options = {}) {
  return runWithSpan(descriptor, run, options, { defaultKind: "internal", makeActive: true });
}

/**
 * 包一个 fetch 实现：建 span、注入追踪头、记录状态码/错误。
 *
 * @template {typeof fetch} F
 * @param {F} baseFetch
 * @param {string | URL} url
 * @param {RequestInit | undefined} init
 * @param {{ egressClass: string, operation: string, spanName?: string, attributes?: Record<string, unknown> }} spec
 * @param {Parameters<typeof tracedEgress>[2]} [options]
 */
export async function tracedFetch(baseFetch, url, init, spec, options) {
  return tracedEgress(
    describeEgress(url, init, spec),
    async (scope) => {
      const response = await baseFetch(url, { ...(init ?? {}), headers: scope.withHeaders(init?.headers) });
      scope.setHttpStatus(response?.status);
      return response;
    },
    options,
  );
}

/**
 * 包 `requestIntranet`（Electron net.fetch，走 Chromium 网络栈 / 系统代理）。
 * 只替换指定调用点，不在 `intranet-fetch.mjs` 内部埋点。
 */
export async function tracedRequestIntranet(url, init, spec, options) {
  return tracedFetch(requestIntranet, url, init, spec, options);
}

/** 仅测试用：暴露 class 属性名常量，避免测试里重复字符串。 */
export const EGRESS_ATTRIBUTE_NAMES = Object.freeze({
  egressClass: EGRESS_CLASS_ATTR,
  operation: EGRESS_OPERATION_ATTR,
});
