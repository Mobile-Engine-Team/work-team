import { describe, expect, test } from "bun:test";

import { loadYunxiConfig } from "./config.js";
import type { SessionProvider, YunxiSession } from "./session.js";
import { createYunxiUserProfileProvider } from "./user.js";

const CONFIG = loadYunxiConfig({ YUNXI_BASE_URL: "http://yunxi.test", YUNXI_API_PREFIX: "/api" });

const SESSION: YunxiSession = {
  token: "jwt-test",
  userId: "1",
  oaAccount: "zhangsan@hq.cmcc",
  staffCode: "C10086",
  realName: "张三",
};

const PROFILE_BODY = {
  code: 200,
  data: {
    id: 1001,
    realName: "张三",
    userName: "z***n",
    email: "z***@chinamobile.com",
    phoneNumber: "138****0000",
    orgId: "ORG-1",
    orgName: "中国移动集团公司/信息技术中心",
    roleNames: ["普通员工"],
    digitalEmployeeDid: "did:example:1",
  },
};

function makeProvider(options: {
  session?: YunxiSession | null;
  fetchImpl?: typeof fetch;
  ttlMs?: number;
}) {
  const calls: string[] = [];
  const inner =
    options.fetchImpl ??
    ((async (url: string | URL | Request) => {
      return new Response(JSON.stringify(PROFILE_BODY), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch);
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(url));
    return inner(url, init);
  }) as typeof fetch;
  const sessionProvider: SessionProvider = async () =>
    options.session === undefined ? SESSION : options.session;
  const provider = createYunxiUserProfileProvider({
    config: CONFIG,
    fetch: fetchImpl,
    sessionProvider,
    ttlMs: options.ttlMs,
  });
  return { provider, calls };
}

describe("createYunxiUserProfileProvider", () => {
  test("正常返回：响应字段映射 + 请求路径/鉴权头", async () => {
    const captured: { authHeader?: string } = {};
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured.authHeader = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "");
      expect(String(url)).toBe("http://yunxi.test/api/gm/user/mw/info");
      return new Response(JSON.stringify(PROFILE_BODY), { status: 200 });
    }) as typeof fetch;
    const { provider } = makeProvider({ fetchImpl });
    const profile = await provider();
    expect(captured.authHeader).toBe("Bearer jwt-test");
    expect(profile).toEqual({
      userId: "1001",
      realName: "张三",
      email: "z***@chinamobile.com",
      phoneNumber: "138****0000",
      orgName: "中国移动集团公司/信息技术中心",
      roleNames: ["普通员工"],
    });
  });

  test("未登录 → null，不发请求", async () => {
    const { provider, calls } = makeProvider({ session: null });
    expect(await provider()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("HTTP 失败 / 业务码非 200 / 响应格式异常 → null，且不缓存", async () => {
    let body: object = { code: 500, message: "boom" };
    const fetchImpl = (async (_url: string | URL | Request) =>
      new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
    const { provider, calls } = makeProvider({ fetchImpl });
    expect(await provider()).toBeNull();
    expect(calls).toHaveLength(1);
    // 失败不缓存：恢复后重试成功
    body = PROFILE_BODY;
    const profile = await provider();
    expect(calls).toHaveLength(2);
    expect(profile?.userId).toBe("1001");
  });

  test("token 不变且 TTL 内 → 命中缓存；token 变化 / forceRefresh → 重取", async () => {
    const clock = { value: 1000 };
    const session = { current: SESSION };
    const sessionProvider: SessionProvider = async () => session.current;
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(JSON.stringify(PROFILE_BODY), { status: 200 });
    }) as typeof fetch;
    const provider = createYunxiUserProfileProvider({
      config: CONFIG,
      fetch: fetchImpl,
      sessionProvider,
      now: () => clock.value,
    });

    await provider();
    await provider();
    expect(calls).toHaveLength(1);

    // TTL（默认 10 分钟）过期后重取
    clock.value += 10 * 60_000 + 1;
    await provider();
    expect(calls).toHaveLength(2);

    // token 变化立即失效重取
    session.current = { ...SESSION, token: "jwt-new" };
    await provider();
    expect(calls).toHaveLength(3);

    // forceRefresh 跳过缓存
    await provider({ forceRefresh: true });
    expect(calls).toHaveLength(4);
  });
});
