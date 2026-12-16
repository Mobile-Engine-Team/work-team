import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { NetworkCheckReport } from "@openwork/types/network-diagnostics";

import { runNetworkDiagnostics } from "./network-diagnostics-client";

/**
 * 三个 `__MOBILEWORK__.invoke` 动作（权限审计、意见箱上报、网络检测）都在主进程的
 * `mobilework:invoke` 通道，`mobilework:desktop` 没有网络检测的 case。这里同时装两个
 * 桥，断言只走前者——回退成 desktop 通道时本用例会失败。
 */
type BridgeHost = {
  window?: unknown;
  __MOBILEWORK_ELECTRON__?: unknown;
};

const host = globalThis as BridgeHost;

function sampleReport(): NetworkCheckReport {
  return {
    checkedAt: 1_761_600_000_000,
    overall: "pass",
    target: {
      endpoint: "https://gateway.example.test",
      host: "gateway.example.test",
      port: 443,
      protocol: "https",
      proxy: { kind: "none", address: null },
    },
    items: [
      { id: "service", status: "pass", observed: "HTTP 200", durationMs: 12, diagnostic: null },
    ],
  };
}

afterEach(() => {
  delete host.window;
  delete host.__MOBILEWORK_ELECTRON__;
  mock.restore();
});

describe("网络检测的桥调用", () => {
  test("走 mobilework:invoke 的 networkDiagnostics:run 并透传端点", async () => {
    const calls: Array<{ action: string; payload: unknown }> = [];
    let desktopCalls = 0;
    const report = sampleReport();
    host.window = {
      __MOBILEWORK__: {
        invoke: async (action: string, payload: unknown) => {
          calls.push({ action, payload });
          return { ok: true, report };
        },
      },
      // 走错通道时的样子：能调到但不该被调到。
      __MOBILEWORK_ELECTRON__: {
        invokeDesktop: async () => {
          desktopCalls += 1;
          return { ok: true, report };
        },
      },
    };

    await expect(runNetworkDiagnostics("https://gateway.example.test")).resolves.toBe(report);
    expect(calls).toEqual([
      { action: "networkDiagnostics:run", payload: { endpoint: "https://gateway.example.test" } },
    ]);
    expect(desktopCalls).toBe(0);
  });

  test("没有端点时显式传 null，由主进程取运行时端点", async () => {
    let payload: unknown = undefined;
    host.window = {
      __MOBILEWORK__: {
        invoke: async (_action: string, next: unknown) => {
          payload = next;
          return { ok: true, report: sampleReport() };
        },
      },
    };

    await runNetworkDiagnostics();
    expect(payload).toEqual({ endpoint: null });
  });

  test("只有 desktop 桥时直接失败，不会退到错误通道", async () => {
    let desktopCalls = 0;
    host.window = {
      __MOBILEWORK_ELECTRON__: {
        invokeDesktop: async () => {
          desktopCalls += 1;
          return { ok: true, report: sampleReport() };
        },
      },
    };

    await expect(runNetworkDiagnostics()).rejects.toThrow();
    expect(desktopCalls).toBe(0);
  });

  test("主进程返回失败结构时抛出其 error 文案", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    host.window = {
      __MOBILEWORK__: {
        invoke: async () => ({ ok: false, code: "network_diagnostics_failed", error: "boom" }),
      },
    };

    await expect(runNetworkDiagnostics()).rejects.toThrow("boom");
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
