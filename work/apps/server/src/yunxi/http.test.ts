/**
 * `fetchJson` 出站 OTel 追踪测试。
 *
 * 覆盖两类运行环境：
 * - standalone（无全局 Provider）：请求 init 逐字节不变、不注入 traceparent；
 * - 内嵌桌面主进程（主进程已注册全局 Provider / Propagator）：span 名与属性、
 *   traceparent 注入、错误与 401 路径、userinfo 接线。
 *
 * OTel 全局状态是进程级的：afterAll 必须注销 provider / propagator，避免污染同
 * 进程的其它测试文件。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";

import { loadYunxiConfig } from "./config.js";
import { fetchJson, YunxiError } from "./http.js";
import { createYunxiUserProfileProvider } from "./user.js";

const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
/** 带 query 与 hash：断言 url.path 只取 path、query 不进 span。 */
const YUNXI_URL = "https://yunxi.test/api/gm/user/mw/info?token=secret#section";

type FetchCall = { url: string; init: RequestInit };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/**
 * 测试替身：bun-types 的 `typeof fetch` 带 `preconnect` 附加方法，裸函数不实现它
 * （调用方只发请求），按仓库既有 fake fetch 同口径断言。
 */
function fakeFetch(handler: (call: FetchCall) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: FetchCall = { url: String(url), init: init ?? {} };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** 等到 YunxiError 并返回；不是 YunxiError 或没抛错都视为断言失败。 */
async function catchYunxiError(run: () => Promise<unknown>): Promise<YunxiError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof YunxiError) return error;
    throw error;
  }
  throw new Error("预期抛出 YunxiError，实际请求成功");
}

describe("fetchJson 出站追踪", () => {
  test("standalone 无全局 Provider：不建 span、不改 init、不注入 traceparent", async () => {
    trace.disable();
    propagation.disable();
    const headers = { Authorization: "Bearer jwt-test", "Content-Type": "application/json" };
    const init: RequestInit = { method: "POST", headers, body: "{}" };
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ code: 200, data: { ok: true } }));

    const payload = await fetchJson(fetchImpl, YUNXI_URL, init, 1000, {
      operation: "auth.userinfo",
      attributes: { "mobilework.attempt": 1 },
    });

    expect(payload).toEqual({ code: 200, data: { ok: true } });
    expect(calls).toHaveLength(1);
    // headers 引用原样保留（没有被 Headers 化），也没有任何追踪头。
    expect(calls[0].init.headers).toBe(headers);
    expect(calls[0].init.headers instanceof Headers).toBe(false);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.body).toBe("{}");
    // 只替换 signal（既有语义），其余 init 字段不变。
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  describe("注册全局 Provider / Propagator（桌面主进程内嵌场景）", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    const finishedSpans = (): ReadableSpan[] => exporter.getFinishedSpans();

    beforeAll(() => {
      trace.disable();
      propagation.disable();
      trace.setGlobalTracerProvider(provider);
      propagation.setGlobalPropagator(
        new CompositePropagator({
          propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
        }),
      );
    });
    afterAll(async () => {
      trace.disable();
      propagation.disable();
      await provider.shutdown();
    });
    beforeEach(() => exporter.reset());

    test("建 CLIENT span：span 名/属性、traceparent 与 trace-id 一致、保留 Authorization、query 不入 url.path", async () => {
      const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ code: 200, data: {} }));

      await fetchJson(
        fetchImpl,
        YUNXI_URL,
        { method: "GET", headers: { Authorization: "Bearer jwt-test", "X-Business": "mail" } },
        5000,
        { operation: "auth.userinfo", attributes: { "mobilework.attempt": 1 } },
      );

      expect(calls).toHaveLength(1);
      const rawHeaders = calls[0].init.headers;
      expect(rawHeaders instanceof Headers).toBe(true);
      const sentHeaders = rawHeaders instanceof Headers ? rawHeaders : new Headers(rawHeaders);
      // 原有业务头保留，只追加追踪头。
      expect(sentHeaders.get("authorization")).toBe("Bearer jwt-test");
      expect(sentHeaders.get("x-business")).toBe("mail");
      const traceparent = sentHeaders.get("traceparent") ?? "";
      expect(traceparent).toMatch(TRACEPARENT_PATTERN);

      const spans = finishedSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span.name).toBe("mobile_work.yunxi.auth.userinfo");
      expect(span.kind).toBe(SpanKind.CLIENT);
      expect(span.attributes["http.request.method"]).toBe("GET");
      expect(span.attributes["mobilework.egress.class"]).toBe("yunxi");
      expect(span.attributes["mobilework.operation"]).toBe("auth.userinfo");
      expect(span.attributes["server.address"]).toBe("yunxi.test");
      expect(span.attributes["url.path"]).toBe("/api/gm/user/mw/info");
      expect(span.attributes["http.response.status_code"]).toBe(200);
      expect(span.attributes["mobilework.attempt"]).toBe(1);
      // traceparent 的 trace-id 就是这条 span 的 trace-id。
      expect(traceparent.split("-")[1]).toBe(span.spanContext().traceId);
      // 敏感 query 不进 span。
      expect(JSON.stringify(span.attributes)).not.toContain("secret");
    });

    test("未传 egress 时 span 名与 operation 回落 request", async () => {
      const { fetchImpl } = fakeFetch(() => jsonResponse({ ok: true }));

      await fetchJson(fetchImpl, "https://yunxi.test/api/x", { method: "get" }, 1000);

      const span = finishedSpans()[0];
      expect(span.name).toBe("mobile_work.yunxi.request");
      expect(span.attributes["mobilework.operation"]).toBe("request");
      expect(span.attributes["http.request.method"]).toBe("GET");
    });

    test("HTTP 5xx：保留 upstream_error 语义，span 记状态码并标 ERROR", async () => {
      const { fetchImpl } = fakeFetch(() => new Response(null, { status: 503 }));

      const error = await catchYunxiError(() => fetchJson(fetchImpl, YUNXI_URL, {}, 1000));

      expect(error.code).toBe("upstream_error");
      expect(error.message).toBe("上游接口返回 HTTP 503");
      expect(error.status).toBe(503);
      const span = finishedSpans()[0];
      expect(span.attributes["http.response.status_code"]).toBe(503);
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
    });

    test("HTTP 401：保留 auth_required 语义，span 记 401 但不标 ERROR", async () => {
      const { fetchImpl } = fakeFetch(() => jsonResponse({ code: 401 }, 401));

      const error = await catchYunxiError(() => fetchJson(fetchImpl, YUNXI_URL, {}, 1000));

      expect(error.code).toBe("auth_required");
      expect(error.message).toBe("登录态已失效，请重新登录");
      expect(error.status).toBe(401);
      const span = finishedSpans()[0];
      expect(span.attributes["http.response.status_code"]).toBe(401);
      expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    });

    test("网络异常：保留 upstream_error 文案，span 记录异常并标 ERROR", async () => {
      const networkError = new TypeError("fetch failed");
      const { fetchImpl } = fakeFetch(() => {
        throw networkError;
      });

      const error = await catchYunxiError(() => fetchJson(fetchImpl, YUNXI_URL, {}, 1000));

      expect(error.code).toBe("upstream_error");
      expect(error.message).toBe("网络连接失败，请检查内网连通性");
      expect(error.cause).toBe(networkError);
      const span = finishedSpans()[0];
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes["error.type"]).toBe("TypeError");
      expect(span.events.map((event) => event.name)).toContain("exception");
    });

    test("超时/中止：保留 timeout 文案，span 记录异常并标 ERROR", async () => {
      const timeoutError = new Error("The operation timed out.");
      timeoutError.name = "TimeoutError";
      const { fetchImpl } = fakeFetch(() => {
        throw timeoutError;
      });

      const error = await catchYunxiError(() => fetchJson(fetchImpl, YUNXI_URL, {}, 1000));

      expect(error.code).toBe("timeout");
      expect(error.message).toBe("请求超时，请检查网络或服务状态");
      const span = finishedSpans()[0];
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes["error.type"]).toBe("TimeoutError");
    });

    test("非 JSON 响应：保留解析失败文案，span 记录异常并标 ERROR", async () => {
      const { fetchImpl } = fakeFetch(() => new Response("not-json", { status: 200 }));

      const error = await catchYunxiError(() => fetchJson(fetchImpl, YUNXI_URL, {}, 1000));

      expect(error.code).toBe("upstream_error");
      expect(error.message).toBe("上游响应解析失败（非 JSON），服务可能异常");
      const span = finishedSpans()[0];
      expect(span.attributes["http.response.status_code"]).toBe(200);
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
    });

    test("userinfo 接线：createYunxiUserProfileProvider 的请求带 span 与 traceparent", async () => {
      const config = loadYunxiConfig({ YUNXI_BASE_URL: "http://yunxi.test", YUNXI_API_PREFIX: "/api" });
      const { fetchImpl, calls } = fakeFetch(() =>
        jsonResponse({
          code: 200,
          data: {
            id: 1001,
            realName: "张三",
            orgName: "中国移动集团公司/信息技术中心",
          },
        }),
      );
      const provider = createYunxiUserProfileProvider({
        config,
        fetch: fetchImpl,
        sessionProvider: async () => ({
          token: "jwt-wire",
          userId: "1",
          oaAccount: "zhangsan@hq.cmcc",
          staffCode: "C10086",
          realName: "张三",
        }),
      });

      const profile = await provider();

      expect(profile?.userId).toBe("1001");
      expect(profile?.orgName).toBe("中国移动集团公司/信息技术中心");
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("http://yunxi.test/api/gm/user/mw/info");
      const rawHeaders = calls[0].init.headers;
      const sentHeaders = rawHeaders instanceof Headers ? rawHeaders : new Headers(rawHeaders);
      expect(sentHeaders.get("authorization")).toBe("Bearer jwt-wire");
      const traceparent = sentHeaders.get("traceparent") ?? "";
      expect(traceparent).toMatch(TRACEPARENT_PATTERN);

      const span = finishedSpans().find((item) => item.name === "mobile_work.yunxi.auth.userinfo");
      if (!span) throw new Error("缺少 mobile_work.yunxi.auth.userinfo span");
      expect(span.attributes["mobilework.egress.class"]).toBe("yunxi");
      expect(span.attributes["mobilework.operation"]).toBe("auth.userinfo");
      expect(span.attributes["server.address"]).toBe("yunxi.test");
      expect(span.attributes["url.path"]).toBe("/api/gm/user/mw/info");
      expect(traceparent.split("-")[1]).toBe(span.spanContext().traceId);
    });
  });
});
