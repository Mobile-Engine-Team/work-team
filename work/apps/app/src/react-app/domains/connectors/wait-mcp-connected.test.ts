import { describe, expect, test } from "bun:test";

import { waitForMcpConnect } from "./wait-mcp-connected";

describe("waitForMcpConnect", () => {
  test("首轮已 connected 立即返回", async () => {
    const outcome = await waitForMcpConnect({
      timeoutMs: 200,
      intervalMs: 10,
      fetchStatus: async () => ({ status: "connected" }),
    });
    expect(outcome).toEqual({ status: "connected" });
  });

  test("重载后的 failed 是权威结果，立即返回错误原因", async () => {
    let calls = 0;
    const outcome = await waitForMcpConnect({
      timeoutMs: 5_000,
      intervalMs: 10,
      fetchStatus: async () => {
        calls += 1;
        return { status: "failed", error: "bad key" };
      },
    });
    expect(outcome).toEqual({ status: "failed", error: "bad key" });
    expect(calls).toBe(1);
  });

  test("需要授权立即返回 needs_auth，不再等到超时", async () => {
    const outcome = await waitForMcpConnect({
      timeoutMs: 5_000,
      intervalMs: 10,
      fetchStatus: async () => ({ status: "needs_auth" }),
    });
    expect(outcome).toEqual({ status: "needs_auth" });
  });

  test("动态注册中同样按需要授权处理", async () => {
    const outcome = await waitForMcpConnect({
      timeoutMs: 5_000,
      intervalMs: 10,
      fetchStatus: async () => ({ status: "needs_client_registration", error: "registering" }),
    });
    expect(outcome).toEqual({ status: "needs_auth" });
  });

  test("状态还没出现时继续轮询，连上后返回 connected", async () => {
    let n = 0;
    const outcome = await waitForMcpConnect({
      timeoutMs: 400,
      intervalMs: 10,
      fetchStatus: async () => {
        n += 1;
        if (n < 3) return undefined;
        return { status: "connected" };
      },
    });
    expect(outcome).toEqual({ status: "connected" });
    expect(n).toBe(3);
  });

  test("被禁用按失败返回", async () => {
    const outcome = await waitForMcpConnect({
      timeoutMs: 200,
      intervalMs: 10,
      fetchStatus: async () => ({ status: "disabled" }),
    });
    expect(outcome).toEqual({ status: "failed", error: "disabled" });
  });

  test("读取状态抛错时继续轮询，不把异常当成功", async () => {
    let n = 0;
    const outcome = await waitForMcpConnect({
      timeoutMs: 400,
      intervalMs: 10,
      fetchStatus: async () => {
        n += 1;
        if (n === 1) throw new Error("transport down");
        return { status: "connected" };
      },
    });
    expect(outcome).toEqual({ status: "connected" });
  });

  test("一直拿不到状态直到超时", async () => {
    const outcome = await waitForMcpConnect({
      timeoutMs: 80,
      intervalMs: 20,
      fetchStatus: async () => undefined,
    });
    expect(outcome).toEqual({ status: "timeout" });
  });
});
