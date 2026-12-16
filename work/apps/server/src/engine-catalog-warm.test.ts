import { describe, expect, test } from "bun:test";

import { ENGINE_CATALOG_WARM_STEP_BUDGET_MS, warmManagedEngineCatalog } from "./engine-catalog-warm.js";

/**
 * 后台预热只读两个**目录级 catalog**（`/provider`、`/agent`），且**不带目录**——它走引擎默认实例，
 * 不实例化任何用户工作区（片 16/21 的契约）。失败必须只落在日志和返回值里，绝不影响启动与请求路径。
 */

type Call = { url: string; method: string; directoryParam: string | null; directoryHeader: string | null };

function recorder(responses: Array<{ status: number; body?: string } | "throw">) {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(url);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      directoryParam: parsed.searchParams.get("directory"),
      directoryHeader: headers.get("x-opencode-directory"),
    });
    const next = responses[index++] ?? { status: 200 };
    if (next === "throw") throw new Error("engine unreachable");
    return new Response(next.body ?? "{}", { status: next.status });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("warmManagedEngineCatalog", () => {
  test("按顺序只读 /provider 与 /agent，且都只指向调用方的 scratch 目录（绝不碰用户工作区）", async () => {
    const { calls, fetchImpl } = recorder([{ status: 200 }, { status: 200 }]);
    const logs: string[] = [];
    const result = await warmManagedEngineCatalog({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/scratch/engine-warm",
      authHeader: "Basic xxx",
      fetchImpl,
      log: (level, message, attributes) => logs.push(`${level}:${message}:${JSON.stringify(attributes ?? {})}`),
    });

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/provider", "/agent"]);
    for (const call of calls) {
      expect(call.method).toBe("GET");
      expect(call.directoryParam).toBe("/scratch/engine-warm");
      // 只用 query 传目录（SDK/引擎两侧都认这条），不额外塞 header。
      expect(call.directoryHeader).toBe(null);
    }
    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.ok)).toEqual([true, true]);
    expect(logs[0]).toContain("engine catalog warm start");
    expect(logs.at(-1)).toContain("engine catalog warm done");
  });

  test("认证头只在提供时附带；未提供时不带 Authorization", async () => {
    const seen: Array<string | null> = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("Authorization"));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await warmManagedEngineCatalog({ baseUrl: "http://127.0.0.1:1", directory: "/scratch/w", fetchImpl });
    expect(seen).toEqual([null, null]);
    await warmManagedEngineCatalog({ baseUrl: "http://127.0.0.1:1", directory: "/scratch/w", authHeader: "Basic abc", fetchImpl });
    expect(seen).toEqual([null, null, "Basic abc", "Basic abc"]);
  });

  test("非 2xx 与传输异常都不抛错：记 warn 并继续下一步", async () => {
    const { calls, fetchImpl } = recorder([{ status: 500, body: "boom" }, "throw"]);
    const warnings: string[] = [];
    const result = await warmManagedEngineCatalog({
      baseUrl: "http://127.0.0.1:1",
      directory: "/scratch/w",
      fetchImpl,
      log: (level, message, attributes) => {
        if (level === "warn") warnings.push(`${message}:${JSON.stringify(attributes ?? {})}`);
      },
    });

    // 两步都发出去（前一步失败不阻断后一步），结果如实反映失败。
    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(false);
    expect(result.steps[0]).toMatchObject({ path: "/provider", ok: false, status: 500 });
    expect(result.steps[1]).toMatchObject({ path: "/agent", ok: false });
    expect(result.steps[1]?.error).toContain("engine unreachable");
    expect(warnings.filter((line) => line.startsWith("engine catalog warm step failed"))).toHaveLength(2);
    expect(warnings.at(-1)).toContain("engine catalog warm done");
  });

  test("单步预算是有界值（不让预热永远挂着）", () => {
    expect(ENGINE_CATALOG_WARM_STEP_BUDGET_MS).toBeGreaterThanOrEqual(60_000);
    expect(Number.isFinite(ENGINE_CATALOG_WARM_STEP_BUDGET_MS)).toBe(true);
  });
});
