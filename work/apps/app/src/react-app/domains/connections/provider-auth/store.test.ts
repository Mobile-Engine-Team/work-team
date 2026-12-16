import { beforeEach, expect, test } from "bun:test";

import type { Client } from "../../../../app/types";
import type { EngineReloadResult } from "../../../kernel/engine-reload";
import { getReactQueryClient } from "../../../infra/query-client";
import { createProviderAuthStore, type ProviderAuthOpenworkServerSource } from "./store";

/**
 * 渲染层不得直调引擎的实例释放与配置写入：服务商配置失效统一走服务端重载门禁
 * （defer），配置写不落盘时明确失败而不是回退成引擎侧 config.update。
 *
 * 片 21 追加：授权弹窗改为「打开时刷新服务商列表」（会话页冷路径不再挂载期预取
 * 全量 catalog，providers 为空，而 API Key 方式需要 provider 的 env 清单）。
 */

beforeEach(() => {
  // 服务商全量列表走 React Query 缓存（staleTime 5min）：用例之间必须清掉，
  // 否则 refreshProviders 会命中缓存、不打 provider.list，顺序断言失效。
  getReactQueryClient().clear();
});

function setup(input: { runtimeWorkspaceId: string | null }) {
  const calls: string[] = [];
  const reloads: Array<[string, { mode: "defer" }]> = [];
  const forbidden = (name: string) => async () => {
    calls.push(name);
    throw new Error(`${name} 不得经代理直达引擎`);
  };
  const client = {
    instance: { dispose: forbidden("instance.dispose") },
    config: { get: async () => { throw new Error("配置读取不可用"); }, update: forbidden("config.update") },
    provider: { list: async () => { throw new Error("服务商列表不可用"); } },
  } as unknown as Client;
  const openworkServer: ProviderAuthOpenworkServerSource = {
    getSnapshot: () => ({ openworkServerStatus: "disconnected", openworkServerClient: null, openworkServerCapabilities: null }),
  };
  const store = createProviderAuthStore({
    client: () => client,
    providers: () => [],
    providerDefaults: () => ({}),
    providerConnectedIds: () => [],
    disabledProviders: () => [],
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () => ({ id: "ws_1", name: "测试", workspaceType: "remote", path: "" }) as never,
    selectedWorkspaceRoot: () => "",
    runtimeWorkspaceId: () => input.runtimeWorkspaceId,
    openworkServer,
    setProviders: () => {},
    setProviderDefaults: () => {},
    setProviderConnectedIds: () => {},
    setDisabledProviders: () => {},
    markOpencodeConfigReloadRequired: () => { calls.push("mark-reload"); },
    requestEngineReload: async (workspaceId, reloadOptions): Promise<EngineReloadResult> => {
      reloads.push([workspaceId, reloadOptions]);
      return { reloaded: false, deferred: true, cancelled: false };
    },
  });
  return { store, calls, reloads };
}

test("服务商刷新经统一重载门禁以 defer 请求，不直调引擎实例释放", async () => {
  const f = setup({ runtimeWorkspaceId: " ws_1 " });
  await f.store.refreshProviders({ dispose: true });
  expect(f.reloads).toEqual([["ws_1", { mode: "defer" }]]);
  expect(f.calls).toEqual([]);

  const noTarget = setup({ runtimeWorkspaceId: null });
  await noTarget.store.refreshProviders({ dispose: true });
  expect(noTarget.reloads).toEqual([]);
  expect(noTarget.calls).toEqual([]);

  const plain = setup({ runtimeWorkspaceId: "ws_1" });
  await plain.store.refreshProviders();
  expect(plain.reloads).toEqual([]);
});

test("没有服务端配置写入能力时明确失败，不回退为引擎配置写入", async () => {
  const f = setup({ runtimeWorkspaceId: null });
  await expect(f.store.ensureProjectProviderDisabledState("openai", true)).rejects.toThrow();
  expect(f.calls).toEqual([]);
});

/**
 * 授权弹窗按需取服务商列表：setup 里的 client 记录调用顺序，provider.auth 返回空
 * 方法表（弹窗只需打开，不要求真有可授权服务商）。
 *
 * `disabledProviders` 访问器抛错是让 `refreshProviders` **真的 reject** 的唯一缝隙：
 * 它内部的 try/catch 已吞掉 config.get 与 provider.list 的失败（那两条只退回 null），
 * 用来验证 openProviderAuthModal 的 `.catch(console.warn)` 护栏。
 */
function setupOpenProviderAuthModal(options?: { disabledProvidersThrows?: boolean }) {
  const calls: string[] = [];
  const client = {
    config: {
      get: async () => {
        calls.push("config.get");
        return { data: { disabled_providers: [] } };
      },
    },
    provider: {
      list: async () => {
        calls.push("provider.list");
        return { data: { all: [], connected: [], default: {} } };
      },
      auth: async () => {
        calls.push("provider.auth");
        return { data: {} };
      },
    },
  } as unknown as Client;
  const store = createProviderAuthStore({
    client: () => client,
    providers: () => [],
    providerDefaults: () => ({}),
    providerConnectedIds: () => [],
    disabledProviders: () => {
      if (options?.disabledProvidersThrows) throw new Error("禁用列表访问器失败");
      return [];
    },
    checkDesktopAppRestriction: () => false,
    selectedWorkspaceDisplay: () =>
      ({ id: "ws_1", name: "测试", workspaceType: "remote", path: "" }) as never,
    selectedWorkspaceRoot: () => "",
    runtimeWorkspaceId: () => "ws_1",
    openworkServer: {
      getSnapshot: () => ({
        openworkServerStatus: "disconnected",
        openworkServerClient: null,
        openworkServerCapabilities: null,
      }),
    },
    setProviders: () => {},
    setProviderDefaults: () => {},
    setProviderConnectedIds: () => {},
    setDisabledProviders: () => {},
    markOpencodeConfigReloadRequired: () => {},
    requestEngineReload: async (): Promise<EngineReloadResult> => ({
      reloaded: false,
      deferred: true,
      cancelled: false,
    }),
  });
  return { store, calls };
}

test("打开授权弹窗前先 refreshProviders", async () => {
  const f = setupOpenProviderAuthModal();
  await f.store.openProviderAuthModal();

  expect(f.calls).toContain("provider.list");
  expect(f.calls).toContain("provider.auth");
  // 先刷新服务商列表（API Key 方式需要 provider 的 env 清单），再取授权方法表。
  expect(f.calls.indexOf("provider.list")).toBeLessThan(f.calls.indexOf("provider.auth"));
  expect(f.store.getSnapshot().providerAuthModalOpen).toBe(true);
});

test("refreshProviders 失败仍打开弹窗且仅告警", async () => {
  const f = setupOpenProviderAuthModal({ disabledProvidersThrows: true });
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    await expect(f.store.openProviderAuthModal()).resolves.toBeUndefined();
  } finally {
    console.warn = originalWarn;
  }

  expect(warnings).toHaveLength(1);
  expect(f.store.getSnapshot().providerAuthModalOpen).toBe(true);
});
