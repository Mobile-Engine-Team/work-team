import { describe, expect, test } from "bun:test";

import { loadYunxiConfig } from "./config.js";
import { YunxiError } from "./http.js";
import type { YunxiSession } from "./session.js";
import { createTicketClient } from "./ticket.js";

const SESSION: YunxiSession = {
  token: "jwt-test",
  userId: "1",
  oaAccount: "zhangsan",
  staffCode: "C10086",
  realName: "张三",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(handler: (call: FetchCall, index: number) => Response): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: FetchCall = { url: String(url), init: init ?? {} };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const sessionProvider = async () => SESSION;

function makeClient(overrides: Parameters<typeof createTicketClient>[0] = {}) {
  return createTicketClient({
    config: loadYunxiConfig({}),
    sessionProvider,
    ttlMs: 5 * 60 * 1000,
    ...overrides,
  });
}

describe("createTicketClient", () => {
  test("GET /sso/js/ticket?target= 带 Bearer，解包 ResponseResult.data", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ code: 200, message: "ok", data: "ticket-1" }));
    const client = makeClient({ fetch: fetchImpl });
    await expect(client.getTicket("imeet")).resolves.toBe("ticket-1");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://172.21.159.16:9070/mw2yunxi/rbacmgr/api/sso/js/ticket?target=imeet");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer jwt-test");
  });

  test("按 target 缓存：TTL 内第二次调用不再发请求", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ code: 200, data: "ticket-1" }));
    let now = 1000;
    const client = makeClient({ fetch: fetchImpl, now: () => now });
    await client.getTicket("imeet");
    await client.getTicket("imeet");
    expect(calls).toHaveLength(1);
    await client.getTicket("mail");
    expect(calls).toHaveLength(2);
    // TTL 过期后重新获取
    now += 5 * 60 * 1000 + 1;
    await client.getTicket("imeet");
    expect(calls).toHaveLength(3);
  });

  test("401 → 清缓存 + 强制重读登录态后重试一次", async () => {
    const { fetchImpl, calls } = fakeFetch((_, index) =>
      index === 0 ? jsonResponse({ code: 401 }, 401) : jsonResponse({ code: 200, data: "ticket-fresh" }),
    );
    const refreshFlags: boolean[] = [];
    const client = makeClient({
      fetch: fetchImpl,
      sessionProvider: async (options) => {
        refreshFlags.push(options?.forceRefresh === true);
        return SESSION;
      },
    });
    await expect(client.getTicket("imeet")).resolves.toBe("ticket-fresh");
    expect(calls).toHaveLength(2);
    expect(refreshFlags).toEqual([false, true]);
  });

  test("重试仍 401 → auth_required", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ code: 401 }, 401));
    const client = makeClient({ fetch: fetchImpl });
    const error = await client.getTicket("imeet").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(YunxiError);
    expect((error as YunxiError).code).toBe("auth_required");
  });

  test("业务码非 200 → upstream_error 并带 message", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ code: 5001, message: "目标系统未开通" }));
    const client = makeClient({ fetch: fetchImpl });
    const error = await client.getTicket("imeet").catch((e: unknown) => e);
    expect((error as YunxiError).code).toBe("upstream_error");
    expect((error as YunxiError).message).toContain("目标系统未开通");
  });

  test("无登录态 → auth_required，不发请求", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ code: 200, data: "x" }));
    const client = makeClient({ fetch: fetchImpl, sessionProvider: async () => null });
    const error = await client.getTicket("imeet").catch((e: unknown) => e);
    expect((error as YunxiError).code).toBe("auth_required");
    expect(calls).toHaveLength(0);
  });

  test("data 非字符串 → upstream_error", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ code: 200, data: { nested: true } }));
    const client = makeClient({ fetch: fetchImpl });
    const error = await client.getTicket("imeet").catch((e: unknown) => e);
    expect((error as YunxiError).code).toBe("upstream_error");
  });
});
