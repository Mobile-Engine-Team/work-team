import { describe, expect, test } from "bun:test";

import type { EngineReloadResult } from "../../kernel/engine-reload";
import { runMcpConnect } from "./connect-connector";

function reloaded(): EngineReloadResult {
  return { reloaded: true, deferred: false, cancelled: false };
}

function reloadFailure(): EngineReloadResult {
  return { reloaded: false, deferred: false, cancelled: false, failure: "rejected" };
}

function deps(overrides: Partial<Parameters<typeof runMcpConnect>[0]> = {}) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      register: async () => {
        calls.push("register");
        return { ok: true };
      },
      reload: async () => {
        calls.push("reload");
        return reloaded();
      },
      fetchStatus: async () => {
        calls.push("status");
        return { status: "connected" as const };
      },
      disable: async () => {
        calls.push("disable");
      },
      intervalMs: 5,
      timeoutMs: 200,
      ...overrides,
    },
  };
}

describe("runMcpConnect", () => {
  test("注册 → 重载 → 校验 的顺序，连上后返回 connected", async () => {
    const { calls, deps: input } = deps();
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: true, status: "connected" });
    expect(calls).toEqual(["register", "reload", "status"]);
  });

  test("注册失败时不重载、不回滚", async () => {
    const { calls, deps: input } = deps({
      register: async () => {
        calls.push("register");
        return { ok: false, error: "no-workspace" };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "register", error: "no-workspace" });
    expect(calls).toEqual(["register"]);
  });

  test("用户取消：不算成功，也不回滚配置", async () => {
    const { calls, deps: input } = deps({
      reload: async () => {
        calls.push("reload");
        return { reloaded: false, deferred: false, cancelled: true };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "cancelled" });
    expect(calls).toEqual(["register", "reload"]);
  });

  test("用户选择等任务结束：返回 deferred，保留配置", async () => {
    const { calls, deps: input } = deps({
      reload: async () => {
        calls.push("reload");
        return { reloaded: false, deferred: true, cancelled: false };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "deferred" });
    expect(calls).toEqual(["register", "reload"]);
  });

  test("重载失败：不带运行时结论，交给调用方回滚", async () => {
    const { calls, deps: input } = deps({
      reload: async () => {
        calls.push("reload");
        return reloadFailure();
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "reload", error: "rejected" });
    expect(calls).toEqual(["register", "reload"]);
  });

  test("运行时失败：回滚成未连接，并带出引擎错误", async () => {
    const { calls, deps: input } = deps({
      fetchStatus: async () => {
        calls.push("status");
        return { status: "failed" as const, error: "bad key" };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "runtime", error: "bad key" });
    expect(calls).toEqual(["register", "reload", "status", "disable"]);
  });

  test("运行时超时：同样回滚", async () => {
    const { calls, deps: input } = deps({
      fetchStatus: async () => {
        calls.push("status");
        return undefined;
      },
      timeoutMs: 40,
      intervalMs: 10,
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "runtime", error: "timeout" });
    expect(calls).toContain("disable");
  });

  test("需要授权：算配置成功，但不算连接失败", async () => {
    const { calls, deps: input } = deps({
      fetchStatus: async () => {
        calls.push("status");
        return { status: "needs_auth" as const };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: true, status: "needs_auth" });
    expect(calls).toEqual(["register", "reload", "status"]);
  });

  test("状态读取抛错不会把连接当成功", async () => {
    let n = 0;
    const { calls, deps: input } = deps({
      fetchStatus: async () => {
        calls.push("status");
        n += 1;
        if (n === 1) throw new Error("transport down");
        return { status: "failed" as const, error: "bad key" };
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "runtime", error: "bad key" });
  });

  test("重载抛错按重载失败收口，不进入运行时判断", async () => {
    const { calls, deps: input } = deps({
      reload: async () => {
        calls.push("reload");
        throw new Error("reload transport down");
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "reload", error: "reload transport down" });
    expect(calls).toEqual(["register", "reload"]);
  });

  test("回滚本身失败不改变「连接失败」的结论", async () => {
    const { deps: input } = deps({
      fetchStatus: async () => ({ status: "failed" as const, error: "bad key" }),
      disable: async () => {
        throw new Error("ipc down");
      },
    });
    const result = await runMcpConnect(input);
    expect(result).toEqual({ ok: false, reason: "runtime", error: "bad key" });
  });
});
