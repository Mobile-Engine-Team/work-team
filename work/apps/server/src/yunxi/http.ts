/**
 * 云犀/业务系统 HTTP 公共层：结构化错误 + ResponseResult 解包 + 超时 + 出站 OTel 追踪。
 *
 * 所有上游失败统一收敛为 `YunxiError`（code 供 executor / runner / MCP 稳定
 * 透出）：`auth_required`（未登录或登录态失效）、`config_missing`（联调前
 * 未配置的端点）、`timeout`、`upstream_error`（网络/HTTP/业务码/解析失败）。
 *
 * 出站追踪：`fetchJson` 是服务端云犀请求的唯一出网点，每次请求建一条 CLIENT
 * span `mobile_work.yunxi.<operation>`（属性名与桌面 traced-fetch 同名同义），
 * 有有效 span 上下文时用 OTel propagator 注入 W3C `traceparent`（**不手写**头部
 * 字符串）。内嵌在桌面主进程时本服务端与主进程同进程、天然共享主进程注册的
 * 全局 Provider / Propagator；standalone 运行时没有 Provider，span 是空实现，
 * 此时**完全不改动请求 init**（headers 不被 Headers 化、不注入任何头），保持
 * 既有调用语义与零副作用。
 */

import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from "@opentelemetry/api";
import { z } from "zod";

export type YunxiErrorCode = "auth_required" | "config_missing" | "invalid_input" | "timeout" | "upstream_error";

export class YunxiError extends Error {
  readonly code: YunxiErrorCode;
  /** 上游 HTTP 状态码（如有）。ticket 客户端据此识别 401 并重试。 */
  readonly status?: number;

  constructor(code: YunxiErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "YunxiError";
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
  }
}

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

const TRACER_NAME = "mobilework-server";
/** 出站业务类，与桌面 traced-fetch 的 `mobilework.egress.class` 同名同义。 */
const EGRESS_CLASS = "yunxi";
const EGRESS_CLASS_ATTR = "mobilework.egress.class";
const EGRESS_OPERATION_ATTR = "mobilework.operation";
/** 未显式命名的调用（换票、业务系统请求）统一记为 request，避免 URL 撑爆 span 名基数。 */
const DEFAULT_OPERATION = "request";

/** fetchJson 的出站追踪描述。属性只放白名单，禁止 token / query / body 等敏感内容。 */
export type YunxiFetchEgress = {
  /** 稳定的业务操作名（如 `auth.userinfo`），用于 span 名与 `mobilework.operation`；缺省 `request`。 */
  operation?: string;
  /** 额外业务属性，追加在 HTTP 语义字段之后。 */
  attributes?: Attributes;
};

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    // URL 不合法不阻断请求：仍建 span，只是没有 server.address / url.path。
    return null;
  }
}

function methodOf(init: RequestInit): string {
  return String(init.method ?? "GET").toUpperCase();
}

function buildSpanAttributes(url: string, init: RequestInit, operation: string, extra?: Attributes): Attributes {
  const attributes: Attributes = {
    "http.request.method": methodOf(init),
    [EGRESS_CLASS_ATTR]: EGRESS_CLASS,
    [EGRESS_OPERATION_ATTR]: operation,
  };
  const parsed = parseUrl(url);
  if (parsed) {
    attributes["server.address"] = parsed.hostname;
    // 只记 path：云犀的 ticket / token 都在 query 里，一律不入 span。
    attributes["url.path"] = parsed.pathname;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined || value === "") continue;
      attributes[key] = value;
    }
  }
  return attributes;
}

/**
 * 当前 span 有有效上下文时，用全局 propagator 把 W3C `traceparent`/`tracestate`
 * 追加进出站头（clone 后写回，保留 Authorization 等原头）。
 *
 * 没有 Provider（standalone）时 span 上下文无效，返回 undefined——调用方必须
 * 保持 init 原样，不能把 headers Headers 化。
 */
function injectTraceHeaders(headers: HeadersInit | undefined, span: Span): Headers | undefined {
  if (!trace.isSpanContextValid(span.spanContext())) return undefined;
  const carrier: Record<string, string> = {};
  propagation.inject(trace.setSpan(context.active(), span), carrier);
  const entries = Object.entries(carrier);
  if (entries.length === 0) return undefined;
  const injected = new Headers(headers ?? {});
  for (const [key, value] of entries) injected.set(key, value);
  return injected;
}

/** 抛出的异常（网络/超时/解析）记到 span 上；HTTP 状态错误只记状态码，与桌面 traced-fetch 同口径。 */
function recordSpanError(span: Span, error: unknown): void {
  const resolved = error instanceof Error ? error : new Error(String(error));
  span.setAttribute("error.type", resolved.name || "Error");
  span.recordException(resolved);
  span.setStatus({ code: SpanStatusCode.ERROR });
}

/**
 * 发起一次 JSON 请求并返回解析后的响应体。
 *
 * - 超时/中止 → `timeout`
 * - 连接失败 → `upstream_error`
 * - HTTP 401 → `auth_required`（携带 status，供调用方做失效重试）
 * - 其他 HTTP >= 400 / 非 JSON 响应 → `upstream_error`
 *
 * 每次请求都会建一条出站 CLIENT span（`mobile_work.yunxi.<operation>`），有
 * Provider 时自动注入 `traceparent`；`egress` 只影响追踪，不影响请求语义。
 */
export async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  egress?: YunxiFetchEgress,
): Promise<unknown> {
  const operation = egress?.operation?.trim() || DEFAULT_OPERATION;
  const span = trace.getTracer(TRACER_NAME).startSpan(`mobile_work.${EGRESS_CLASS}.${operation}`, {
    kind: SpanKind.CLIENT,
    attributes: buildSpanAttributes(url, init, operation, egress?.attributes),
  });
  try {
    const injectedHeaders = injectTraceHeaders(init.headers, span);
    const requestInit: RequestInit = {
      ...init,
      ...(injectedHeaders ? { headers: injectedHeaders } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    };

    let response: Response;
    try {
      response = await fetchImpl(url, requestInit);
    } catch (error) {
      recordSpanError(span, error);
      if (isAbortLike(error)) {
        throw new YunxiError("timeout", "请求超时，请检查网络或服务状态", { cause: error });
      }
      throw new YunxiError("upstream_error", "网络连接失败，请检查内网连通性", { cause: error });
    }

    span.setAttribute("http.response.status_code", response.status);
    if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });

    if (response.status === 401) {
      throw new YunxiError("auth_required", "登录态已失效，请重新登录", { status: 401 });
    }
    if (response.status >= 400) {
      throw new YunxiError("upstream_error", `上游接口返回 HTTP ${response.status}`, { status: response.status });
    }
    try {
      return await response.json();
    } catch (error) {
      recordSpanError(span, error);
      throw new YunxiError("upstream_error", "上游响应解析失败（非 JSON），服务可能异常", { cause: error });
    }
  } finally {
    span.end();
  }
}

const responseResultSchema = z.looseObject({
  code: z.number(),
  message: z.string().optional(),
  data: z.unknown().optional(),
});

/**
 * 解包云犀统一响应格式 ResponseResult<T>（{code, message, data}，code==200 成功）。
 */
export function unwrapResponseResult(payload: unknown, context: string): unknown {
  const parsed = responseResultSchema.safeParse(payload);
  if (!parsed.success) {
    throw new YunxiError("upstream_error", `${context}失败：响应格式异常`);
  }
  if (parsed.data.code !== 200) {
    throw new YunxiError("upstream_error", `${context}失败：${parsed.data.message ?? "未知错误"}`);
  }
  return parsed.data.data;
}
