import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Window } from "happy-dom";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";

import type { RouteWorkspace } from "./session-route-workspaces";
import type { ResolvedWorkspaceEndpoint } from "../../app/lib/workspace-endpoint";
import { createOpenworkServerClient } from "../../app/lib/openwork-server";

// 使用真实桌面桥接线与本机 HTTP 读回，验证展示和运行时核对都不注册或重载。

type BridgeStub = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
};

type FeedbackWindow = { __MOBILEWORK__?: BridgeStub };

const CONFIGURED_MODEL = {
  id: "p1",
  name: "Provider One",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  modelId: "model-x",
  enabled: true,
  limit: { input: 4096, output: 1024 },
};

let useModelReadinessWiring: typeof import("./use-model-readiness-wiring").useModelReadinessWiring;
let readiness: typeof import("../domains/connections/workspace-model-readiness");
let setEngineReloadClientResolverForTests: typeof import("../kernel/engine-reload").setEngineReloadClientResolverForTests;

let server: Server;
let baseUrl = "";
let bridgeWindow: FeedbackWindow;

const registeredProviders: unknown[] = [];
let registerOk = true;
let runtimeOk = true;
/** 引擎收到的请求路径：catalog 读必须零请求，runtime 读必须命中 /provider。 */
const engineRequests: string[] = [];
const bridgeActions: string[] = [];
const nativeOption = { providerID: "openai", modelID: "gpt-6-sol-fast", title: "GPT-6 Sol Fast", providerName: "OpenAI" };
let nativeOptions: typeof nativeOption[] = [];

beforeAll(async () => {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document });
  bridgeWindow = window as unknown as FeedbackWindow;

  server = createServer((req, res) => {
    engineRequests.push(req.url ?? "");
    res.writeHead(runtimeOk ? 200 : 503, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        all: [
          {
            id: "p1",
            name: "Provider One",
            source: "api",
            env: [],
            options: {},
            models: { "model-x": { id: "model-x", name: "Model X" } },
          },
        ],
        connected: ["p1"],
        default: { p1: "model-x" },
      }),
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address: string | AddressInfo | null = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not bind a TCP port");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;

  ({ useModelReadinessWiring } = await import("./use-model-readiness-wiring"));
  readiness = await import("../domains/connections/workspace-model-readiness");
  ({ setEngineReloadClientResolverForTests } = await import("../kernel/engine-reload"));
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => ({ ok: true, reloaded: true, deferred: false }),
  }));
});

afterAll(() => {
  setEngineReloadClientResolverForTests(null);
  server.close();
  // 不污染同进程内其他测试文件的环境判定。
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

beforeEach(() => {
  registeredProviders.length = 0;
  registerOk = true;
  runtimeOk = true;
  engineRequests.length = 0;
  bridgeActions.length = 0;
  nativeOptions = [];
  bridgeWindow.__MOBILEWORK__ = {
    invoke: async (action, payload) => {
      bridgeActions.push(action);
      if (action === "models:listNativeCatalog") return { options: nativeOptions };
      if (action === "models:list") {
        return {
          ok: true,
          models: [CONFIGURED_MODEL],
          revision: "r1",
          adopted: [],
          unrecoverable: [],
          modified: [],
          officialMaf: true,
        };
      }
      if (action === "engine:registerGlobalModelProvider") {
        if (payload && typeof payload === "object" && "provider" in payload) {
          registeredProviders.push(payload.provider);
        }
        return registerOk ? { ok: true } : { ok: false, error: "projection failed" };
      }
      throw new Error(`unexpected bridge action: ${action}`);
    },
  };
});

type WiringProps = Parameters<typeof useModelReadinessWiring>[0];
type WiringResult = ReturnType<typeof useModelReadinessWiring>;

function renderWiring(
  workspaceId: string,
  endpointForWorkspaceOverride?: (
    workspace: RouteWorkspace | null | undefined,
  ) => ResolvedWorkspaceEndpoint | null,
): { wiring: WiringResult; target: RouteWorkspace; endpoint: ResolvedWorkspaceEndpoint; props: WiringProps } {
  const target: RouteWorkspace = {
    id: workspaceId,
    name: "Test",
    path: "/tmp/ws-test",
    preset: "default",
    workspaceType: "local",
    displayNameResolved: "Test",
  };
  const endpoint: ResolvedWorkspaceEndpoint = {
    localWorkspaceId: workspaceId,
    assertCurrent: () => {},
    kind: "local-openwork",
    baseUrl,
    token: "",
    workspaceId,
    isRemote: false,
    client: createOpenworkServerClient({ baseUrl }),
    mountedBaseUrl: `${baseUrl}/workspace/${workspaceId}`,
    opencodeBaseUrl: baseUrl,
    opencodeDirectory: "/tmp/ws-test",
  };
  const props: WiringProps = {
    endpointForWorkspace:
      endpointForWorkspaceOverride ?? ((workspace) => (workspace ? endpoint : null)),
    modelReadinessCoordinatorRef: {
      current: new readiness.WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] }),
    },
    modelPrepareInFlightRef: { current: new Map() },
  };
  let captured: WiringResult | null = null;
  function Probe(): ReactElement | null {
    captured = useModelReadinessWiring(props);
    return null;
  }
  renderToString(createElement(Probe));
  if (!captured) throw new Error("hook did not render");
  return { wiring: captured, target, endpoint, props };
}

describe("prepareWorkspaceModels 只读校验", () => {
  it("冷启动聊天目录包含原生 OAuth 模型，设置源列表及引擎配置不变", async () => {
    nativeOptions = [nativeOption];
    const { wiring, target } = renderWiring("ws_native_catalog");
    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    expect(snapshot.status).toBe("ready");
    expect(snapshot.options).toContainEqual(nativeOption);
    expect(registeredProviders).toEqual([]);
    expect(engineRequests).toEqual([]);
    expect(bridgeActions).toEqual(["models:list", "models:listNativeCatalog"]);
  });

  it("原生目录 IPC 明确失败时不把错误当作成功空目录", async () => {
    const original = bridgeWindow.__MOBILEWORK__;
    if (!original) throw new Error("missing fixture bridge");
    bridgeWindow.__MOBILEWORK__ = {
      invoke: async (action, payload) => action === "models:listNativeCatalog"
        ? { ok: false, error: "Native model catalog file is invalid" }
        : original.invoke(action, payload),
    };
    const { wiring, target } = renderWiring("ws_native_catalog_invalid");
    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    expect(snapshot.status).toBe("unreachable");
    expect(engineRequests).toEqual([]);
    expect(registeredProviders).toEqual([]);
  });
  it("运行时目录保留模型元数据，准备过程不写入模型配置", async () => {
    const { wiring, target } = renderWiring("ws_wiring_ready");

    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });

    expect(snapshot.status).toBe("ready");
    expect(snapshot.purpose).toBe("runtime");
    expect(snapshot.options).toHaveLength(1);
    expect(snapshot.options[0]).toMatchObject({
      providerID: "p1",
      modelID: "model-x",
      title: "Model X",
      providerName: "Provider One",
    });
    // 引擎模型对象原样带上：行为档位与附件直传判定共用这一份，不再各拉一次 /provider。
    expect(snapshot.options[0]?.metadata?.name).toBe("Model X");
    expect(snapshot.runtimeDefault).toEqual({ providerID: "p1", modelID: "model-x" });
    expect(registeredProviders).toEqual([]);
    expect(engineRequests).toHaveLength(1);
    expect(engineRequests[0]).toContain("/provider");
  });

  it("引擎读回失败 → 协调器如实进入 unreachable 终态", async () => {
    runtimeOk = false;
    const { wiring, target } = renderWiring("ws_wiring_register_fail");

    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });

    expect(snapshot.status).toBe("unreachable");
    expect(registeredProviders).toHaveLength(0);
    expect(engineRequests).toHaveLength(1);
  });

  it("显式 endpoint 优先于端点解析：现场解析已失效时仍能读通（首发 unreachable 回归）", async () => {
    // 现场复现：首发路径在动作起点同步解析过一次端点（`connection lost` 前置校验
    // 通过），但模型就绪读回是另一个时间点取端点——`refreshRouteState` 的断开态
    // 分支会把端点 ref 清空，于是 loader 现场解析拿到 null，以
    // `Workspace model runtime is unreachable` 失败，而调用方刚校验过端点有效。
    const { wiring, target, endpoint } = renderWiring("ws_wiring_explicit_endpoint", () => null);

    const snapshot = await wiring.prepareWorkspaceModels(target, {
      purpose: "runtime",
      endpoint,
    });

    expect(snapshot.status).toBe("ready");
    expect(snapshot.options.map((option) => option.modelID)).toEqual(["model-x"]);
    // 读回确实打到了显式端点（而不是被某个短路路径伪造出 ready）。
    expect(engineRequests).toHaveLength(1);
    expect(engineRequests[0]).toContain("/provider");
  });

  it("不传显式 endpoint 时保持历史语义：现场解析失败仍是 unreachable", async () => {
    const { wiring, target } = renderWiring("ws_wiring_stale_ref", () => null);

    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });

    expect(snapshot.status).toBe("unreachable");
    expect(snapshot.error).toBe("Workspace model runtime is unreachable");
    expect(engineRequests).toEqual([]);
  });

  it("诊断埋点：端点解析失败与非 ready 终态各落一行可 grep 的结构化日志", async () => {
    // 这两行是「这条错误到底多频繁、属于哪一类」的唯一现场证据（界面把全部终态
    // 压成同一句文案，failureReason 没有消费方）。断言它们真的从真实链路发出。
    const lines: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const { wiring, target } = renderWiring("ws_wiring_diagnostics", () => null);
      await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });
    } finally {
      console.warn = originalWarn;
    }

    const endpointLines = lines.filter((line) => line.includes("event=endpoint-unresolved"));
    expect(endpointLines).toHaveLength(1);
    expect(endpointLines[0]).toContain("[model-readiness]");
    // 关键区分：`explicitEndpoint=no` 说明是现场解析读到的端点 ref 为空。
    expect(endpointLines[0]).toContain("workspace=ws_wiring_diagnostics");
    expect(endpointLines[0]).toContain("explicitEndpoint=no");
    expect(endpointLines[0]).toContain("purpose=runtime");

    const terminalLines = lines.filter((line) => line.includes("event=prepare-not-ready"));
    expect(terminalLines).toHaveLength(1);
    expect(terminalLines[0]).toContain("status=unreachable");
    expect(terminalLines[0]).toContain("reason=unreachable");
    // 不泄漏端点地址与凭据。
    for (const line of lines) {
      expect(line).not.toContain("http");
      expect(line).not.toContain("Bearer");
    }
  });

  it("诊断埋点：显式端点读通时不产生噪音日志", async () => {
    const lines: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const { wiring, target, endpoint } = renderWiring("ws_wiring_diag_quiet", () => null);
      const snapshot = await wiring.prepareWorkspaceModels(target, {
        purpose: "runtime",
        endpoint,
      });
      expect(snapshot.status).toBe("ready");
    } finally {
      console.warn = originalWarn;
    }
    expect(lines.filter((line) => line.includes("[model-readiness]"))).toEqual([]);
  });
});

describe("prepareWorkspaceModels catalog 读（零引擎）", () => {
  it("catalog 只用本地配置出选项：不注册、不 reload、不发任何引擎请求", async () => {
    const { wiring, target } = renderWiring("ws_wiring_catalog");

    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });

    expect(snapshot).toMatchObject({
      status: "ready",
      purpose: "catalog",
      runtimeDefault: null,
      options: [
        {
          providerID: "p1",
          modelID: "model-x",
          title: "model-x",
          providerName: "Provider One",
        },
      ],
    });
    // catalog 读没有任何引擎元数据 —— 消费方必须按 undefined 退化，而不是拿到假数据。
    expect(snapshot.options[0]?.metadata).toBeUndefined();
    expect(engineRequests).toEqual([]);
    expect(registeredProviders).toEqual([]);
  });

  it("catalog 含云端/官方模型：models:list 抹空凭据后仍可展示（默认全云端安装不为空）", async () => {
    // 主进程 `models:list` 返回的官方条目：appId/appKey/apiKey 已被
    // store.mjs 的 redactRemoteModel 抹空，MoMA 自动模型本就没有静态凭据。
    bridgeWindow.__MOBILEWORK__ = {
      invoke: async (action) => {
        if (action === "models:listNativeCatalog") return { options: [] };
        if (action === "models:list") {
          return {
            ok: true,
            models: [
              {
                id: "mw-auto",
                name: "智能推荐 · 自动",
                baseUrl: "https://gw.example.test/chat/completions",
                apiKey: "",
                modelId: "auto",
                enabled: true,
                officialRemote: true,
                auth: { type: "gateway", appId: "", appKey: "", capability: "", apiKey: "", host: "moma.hq.cmcc" },
              },
            ],
            revision: "r1",
            adopted: [],
            unrecoverable: [],
            modified: [],
            officialMaf: true,
          };
        }
        throw new Error(`unexpected bridge action: ${action}`);
      },
    };
    const { wiring, target } = renderWiring("ws_wiring_catalog_official");

    const snapshot = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });

    expect(snapshot.status).toBe("ready");
    expect(snapshot.options.map((option) => option.providerID)).toEqual(["mw-auto"]);
    expect(engineRequests).toEqual([]);
  });

  it("catalog 就绪的快照不满足 runtime 读：发送路径必须真正读一次引擎", async () => {
    const { wiring, target } = renderWiring("ws_wiring_catalog_then_runtime");

    const catalog = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    expect(catalog.purpose).toBe("catalog");
    // 同一工作区再次要 catalog：直接命中，不重复读本地配置，也不碰引擎。
    const catalogAgain = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    expect(catalogAgain).toBe(catalog);
    expect(engineRequests).toEqual([]);

    const runtime = await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });

    expect(runtime.status).toBe("ready");
    expect(runtime.purpose).toBe("runtime");
    expect(runtime.options[0]?.metadata?.name).toBe("Model X");
    expect(engineRequests).toHaveLength(1);
    expect(engineRequests[0]).toContain("/provider");
  });

  it("runtime 就绪的快照满足 catalog 读：反向复用，不把更弱的结论写回", async () => {
    const { wiring, target } = renderWiring("ws_wiring_runtime_then_catalog");

    const runtime = await wiring.prepareWorkspaceModels(target, { purpose: "runtime" });
    const catalog = await wiring.prepareWorkspaceModels(target, { purpose: "catalog" });

    expect(catalog).toBe(runtime);
    expect(engineRequests).toHaveLength(1);
  });
});

describe("模型准备失效竞态", () => {
  it("目录读取期间失效后重新加载，不复用已取消的目录请求", async () => {
    const original = bridgeWindow.__MOBILEWORK__;
    if (!original) throw new Error("missing fixture bridge");
    function deferred() {
      let resolve: () => void = () => { throw new Error("等待器尚未初始化"); };
      const promise = new Promise<void>((complete) => { resolve = complete; });
      return { promise, resolve };
    }
    const pending = deferred();
    const nextPending = deferred();
    let reads = 0;
    bridgeWindow.__MOBILEWORK__ = {
      invoke: async (action, payload) => {
        if (action === "models:list") {
          reads += 1;
          await (reads === 1 ? pending.promise : nextPending.promise);
        }
        return original.invoke(action, payload);
      },
    };
    const { wiring, target } = renderWiring("ws_invalidated_during_boot");
    const old = wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    wiring.invalidateWorkspaceModels(target.id);
    const replacement = wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    expect(replacement).not.toBe(old);
    pending.resolve();
    await old;
    expect(wiring.prepareWorkspaceModels(target, { purpose: "catalog" })).toBe(replacement);
    nextPending.resolve();
    expect((await replacement).status).toBe("ready");
    expect((await replacement).options).toHaveLength(1);
  });

  it("连接恢复的失效不取消在途准备，也就不会换一趟请求", async () => {
    const original = bridgeWindow.__MOBILEWORK__;
    if (!original) throw new Error("missing fixture bridge");
    let release: () => void = () => { throw new Error("等待器尚未初始化"); };
    const pending = new Promise<void>((resolve) => { release = resolve; });
    bridgeWindow.__MOBILEWORK__ = {
      invoke: async (action, payload) => {
        if (action === "models:list") await pending;
        return original.invoke(action, payload);
      },
    };
    const { wiring, target } = renderWiring("ws_preserve_inflight");
    const inFlight = wiring.prepareWorkspaceModels(target, { purpose: "catalog" });
    // 连接恢复通知：在途准备由协调器自己收尾，本次不失效（去重条目保留）。
    expect(wiring.invalidateWorkspaceModels(target.id, { preserveInFlight: true })).toBe(false);
    expect(wiring.prepareWorkspaceModels(target, { purpose: "catalog" })).toBe(inFlight);
    release();
    expect((await inFlight).status).toBe("ready");
    // 已经结束的快照仍会失效：下一次准备重新读一遍，不复用旧结论。
    expect(wiring.invalidateWorkspaceModels(target.id, { preserveInFlight: true })).toBe(true);
  });
});
