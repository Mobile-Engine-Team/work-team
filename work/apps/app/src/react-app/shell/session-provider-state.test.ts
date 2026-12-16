import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";

/**
 * 会话页服务商状态读取的冷/热门闩（片 21 / `H4-01b` 剩余）。
 *
 * 测试不 mock 业务模块：`hasModelEngineBridge()` 由 `window.__MOBILEWORK__` 桥桩
 * 驱动（`__MOBILEWORK_ELECTRON__` 不设，故 `createClient` 走 `globalThis.fetch`），
 * 引擎读走真实 HTTP（本地回环 server 记录请求路径），服务端 `getConfig` 是桩。
 *
 * 核心回归点：catalog 就绪的 `status` 同样是 `"ready"`，只看 status 会把冷工作区
 * 误判成热、把工作区根焐热 —— 门闩必须显式判定 `purpose === "runtime"`。
 */

type BridgeStub = { invoke: (action: string, payload?: unknown) => Promise<unknown> };
type BridgeWindow = { __MOBILEWORK__?: BridgeStub };

type SessionProviderStateModule = typeof import("./session-provider-state");
type ReadinessInput = Parameters<
  SessionProviderStateModule["useSessionProviderState"]
>[0]["readiness"];

let mod: SessionProviderStateModule;
let createClient: typeof import("../../app/lib/opencode").createClient;
let getReactQueryClient: typeof import("../infra/query-client").getReactQueryClient;
let createRoot: (typeof import("react-dom/client"))["createRoot"];
let happyWindow: Window;
let bridgeWindow: BridgeWindow;

let server: Server;
let baseUrl = "";
/** 引擎收到的请求路径（含 query）：冷路径必须一条都没有。 */
let engineRequests: string[] = [];
/** 引擎 `/config` 的应答（热路径的 disabled_providers 来源）。 */
let engineConfig: Record<string, unknown> = {};
/** 引擎 `/provider` 的应答（热路径的全量 catalog）。 */
let engineProviderList: Record<string, unknown> = {};

const WS_ROOT = "/tmp/ws-provider-state";
const WS_ID = "ws_1";

const mountedRoots: Root[] = [];

beforeAll(async () => {
  happyWindow = new Window();
  Object.assign(globalThis, {
    window: happyWindow,
    document: happyWindow.document,
    navigator: happyWindow.navigator,
    HTMLElement: happyWindow.HTMLElement,
    Element: happyWindow.Element,
    Node: happyWindow.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  bridgeWindow = happyWindow as unknown as BridgeWindow;

  server = createServer((req, res) => {
    const url = req.url ?? "";
    engineRequests.push(url);
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url.startsWith("/config")) {
      res.end(JSON.stringify(engineConfig));
      return;
    }
    if (url.startsWith("/provider")) {
      res.end(JSON.stringify(engineProviderList));
      return;
    }
    res.end(JSON.stringify({}));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address: string | AddressInfo | null = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not bind a TCP port");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;

  mod = await import("./session-provider-state");
  ({ createClient } = await import("../../app/lib/opencode"));
  ({ getReactQueryClient } = await import("../infra/query-client"));
  ({ createRoot } = await import("react-dom/client"));
});

afterAll(() => {
  server.close();
  // 不污染同进程内其他测试文件的环境判定。
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "IS_REACT_ACT_ENVIRONMENT",
  ]) {
    Reflect.deleteProperty(globalThis, key);
  }
});

beforeEach(() => {
  engineRequests = [];
  engineConfig = { disabled_providers: ["anthropic"] };
  engineProviderList = {
    all: [
      {
        id: "juzhi",
        name: "聚智",
        source: "api",
        env: ["JUZHI_API_KEY"],
        options: {},
        models: { dsv4: { id: "dsv4", name: "DSV4" } },
      },
      // 白标/云托管与内置 Zen：filterProviderList 会剔除，热路径不得出现在结果里。
      { id: "openwork", name: "OpenWork Models", source: "api", env: [], options: {}, models: {} },
      { id: "lpr_abc", name: "LPR", source: "api", env: [], options: {}, models: {} },
      { id: "opencode", name: "Zen", source: "api", env: [], options: {}, models: {} },
    ],
    connected: ["juzhi", "openwork", "lpr_abc"],
    default: { juzhi: "dsv4" },
  };
  // 全量 catalog 走 React Query 缓存（staleTime 5min）：用例之间必须清掉，否则
  // 第二个热路径用例会命中缓存、不再打引擎。
  getReactQueryClient().clear();
  // 有桌面桥 ⇒ hasModelEngineBridge() 为 true，门闩按「本地 + 有桥」判定。
  bridgeWindow.__MOBILEWORK__ = { invoke: async () => ({ ok: true }) };
});

afterEach(async () => {
  while (mountedRoots.length > 0) {
    const root = mountedRoots.pop();
    if (!root) continue;
    await act(async () => {
      root.unmount();
    });
  }
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("等待会话页服务商状态超时");
    await flush();
  }
}

type Harness = {
  state: () => ReturnType<SessionProviderStateModule["useSessionProviderState"]>;
  rerender: (input: Parameters<SessionProviderStateModule["useSessionProviderState"]>[0]) => Promise<void>;
};

async function mount(
  input: Parameters<SessionProviderStateModule["useSessionProviderState"]>[0],
): Promise<Harness> {
  const captured: {
    current: ReturnType<SessionProviderStateModule["useSessionProviderState"]> | null;
  } = { current: null };
  function Probe(
    props: Parameters<SessionProviderStateModule["useSessionProviderState"]>[0],
  ): ReactElement | null {
    captured.current = mod.useSessionProviderState(props);
    return null;
  }
  const host = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  mountedRoots.push(root);
  await act(async () => {
    root.render(createElement(Probe, input));
  });
  await flush();
  return {
    state: () => {
      if (!captured.current) throw new Error("hook 未渲染");
      return captured.current;
    },
    rerender: async (next) => {
      await act(async () => {
        root.render(createElement(Probe, next));
      });
      await flush();
    },
  };
}

function readiness(input: {
  status: ReadinessInput["status"];
  purpose: ReadinessInput["purpose"];
  providerIDs?: string[];
}): ReadinessInput {
  return {
    status: input.status,
    purpose: input.purpose,
    options: (input.providerIDs ?? []).map((providerID) => ({
      providerID,
      modelID: `${providerID}-model`,
      title: `${providerID}-model`,
      providerName: providerID,
    })),
  };
}

type HookInput = Parameters<SessionProviderStateModule["useSessionProviderState"]>[0];

function inputFor(overrides: Partial<HookInput> & Pick<HookInput, "readiness">): HookInput {
  return {
    client: createClient(baseUrl, WS_ROOT),
    baseUrl,
    workspaceRoot: WS_ROOT,
    workspaceId: WS_ID,
    serverClient: {
      getConfig: async () => ({
        opencode: { disabled_providers: ["openai"] },
        openwork: {},
      }),
    },
    workspaceType: "local",
    ...overrides,
  };
}

describe("shouldReadProviderStateFromEngine 真值表", () => {
  const cases: Array<{
    name: string;
    hasEngineBridge: boolean;
    workspaceType: "local" | "remote" | null | undefined;
    status: ReadinessInput["status"];
    purpose: ReadinessInput["purpose"];
    expected: boolean;
  }> = [
    { name: "本地 + 桥 + runtime ready ⇒ 热路径", hasEngineBridge: true, workspaceType: "local", status: "ready", purpose: "runtime", expected: true },
    // 陷阱本身：catalog 就绪的 status 同样是 "ready"，只有 purpose 能区分。
    { name: "本地 + 桥 + catalog ready ⇒ 冷路径（purpose 陷阱）", hasEngineBridge: true, workspaceType: "local", status: "ready", purpose: "catalog", expected: false },
    { name: "本地 + 桥 + loading(catalog) ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "loading", purpose: "catalog", expected: false },
    { name: "本地 + 桥 + loading(runtime) ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "loading", purpose: "runtime", expected: false },
    { name: "本地 + 桥 + retrying(catalog) ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "retrying", purpose: "catalog", expected: false },
    { name: "本地 + 桥 + empty ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "empty", purpose: "catalog", expected: false },
    { name: "本地 + 桥 + auth-required ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "auth-required", purpose: "catalog", expected: false },
    { name: "本地 + 桥 + unreachable ⇒ 冷路径", hasEngineBridge: true, workspaceType: "local", status: "unreachable", purpose: "catalog", expected: false },
    // selectedWorkspace 未就绪时 workspaceType 为 undefined：按本地处理，不当作 remote。
    { name: "工作区未就绪（workspaceType undefined）+ catalog ready ⇒ 冷路径", hasEngineBridge: true, workspaceType: undefined, status: "ready", purpose: "catalog", expected: false },
    { name: "工作区未就绪（workspaceType undefined）+ runtime ready ⇒ 热路径", hasEngineBridge: true, workspaceType: undefined, status: "ready", purpose: "runtime", expected: true },
    // fail-open：远端用本地配置回答不了冷热，回落引擎路径。
    { name: "远端 + catalog ready ⇒ 热路径（fail-open）", hasEngineBridge: true, workspaceType: "remote", status: "ready", purpose: "catalog", expected: true },
    { name: "远端 + loading ⇒ 热路径（fail-open）", hasEngineBridge: true, workspaceType: "remote", status: "loading", purpose: "catalog", expected: true },
    // fail-open：无桌面桥时同样不得声称冷（否则会把服务商状态静默清零）。
    { name: "无桌面桥 + catalog ready ⇒ 热路径（fail-open）", hasEngineBridge: false, workspaceType: "local", status: "ready", purpose: "catalog", expected: true },
    { name: "无桌面桥 + remote ⇒ 热路径（fail-open）", hasEngineBridge: false, workspaceType: "remote", status: "ready", purpose: "runtime", expected: true },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(
        mod.shouldReadProviderStateFromEngine({
          hasEngineBridge: testCase.hasEngineBridge,
          workspaceType: testCase.workspaceType,
          readiness: { status: testCase.status, purpose: testCase.purpose },
        }),
      ).toBe(testCase.expected);
    });
  }
});

describe("connectedProviderIdsFromModelOptions", () => {
  it("按 providerID 去重并剔除 openwork / lpr_* / opencode", () => {
    const options = [
      { providerID: "juzhi", modelID: "a", title: "a", providerName: "聚智" },
      { providerID: "openwork", modelID: "b", title: "b", providerName: "OpenWork" },
      { providerID: "lpr_abc", modelID: "c", title: "c", providerName: "LPR" },
      { providerID: "opencode", modelID: "d", title: "d", providerName: "Zen" },
      { providerID: "juzhi", modelID: "e", title: "e", providerName: "聚智" },
      { providerID: "deepseek", modelID: "f", title: "f", providerName: "DeepSeek" },
    ];
    expect(mod.connectedProviderIdsFromModelOptions(options)).toEqual(["juzhi", "deepseek"]);
  });
});

describe("冷工作区（catalog 就绪）打开会话页", () => {
  it("零引擎请求：disabledProviderIds 取服务端 config，providers 置空，connected 由模型就绪派生", async () => {
    const harness = await mount(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
      }),
    );
    await waitFor(() => harness.state().disabledProviderIds.length > 0);

    // 冷路径零引擎请求：config.get(directory) 与全量 /provider 都没打。
    expect(engineRequests).toEqual([]);
    expect(harness.state().disabledProviderIds).toEqual(["openai"]);
    expect(harness.state().providers).toEqual([]);
    expect(harness.state().providerDefaults).toEqual({});
    expect(harness.state().providerConnectedIds).toEqual(["juzhi"]);
  });

  it("冷态 connected 剔除 lpr_ / openwork / opencode 并去重", async () => {
    const harness = await mount(
      inputFor({
        readiness: readiness({
          status: "ready",
          purpose: "catalog",
          providerIDs: ["juzhi", "lpr_abc", "openwork", "opencode", "juzhi"],
        }),
      }),
    );
    await waitFor(() => harness.state().providerConnectedIds.length > 0);

    expect(harness.state().providerConnectedIds).toEqual(["juzhi"]);
    expect(engineRequests).toEqual([]);
  });

  it("从热态切回冷态：providers 置空且不再新增引擎请求", async () => {
    const harness = await mount(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "runtime", providerIDs: ["juzhi"] }),
      }),
    );
    await waitFor(() => harness.state().providers.length > 0);
    expect(engineRequests.some((url) => url.startsWith("/config"))).toBe(true);
    expect(engineRequests.some((url) => url.startsWith("/provider"))).toBe(true);
    const hotRequestCount = engineRequests.length;

    await harness.rerender(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
      }),
    );
    await flush();

    expect(harness.state().providers).toEqual([]);
    expect(engineRequests).toHaveLength(hotRequestCount);
  });

  it("getConfig 失败时保留上一次 disabledProviderIds（不写成空）", async () => {
    let fail = false;
    const harness = await mount(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
        serverClient: {
          getConfig: async () => {
            if (fail) throw new Error("服务端 config 读取失败");
            return { opencode: { disabled_providers: ["openai"] }, openwork: {} };
          },
        },
      }),
    );
    await waitFor(() => harness.state().disabledProviderIds.length > 0);
    expect(harness.state().disabledProviderIds).toEqual(["openai"]);

    fail = true;
    await harness.rerender(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
        serverClient: {
          getConfig: async () => {
            if (fail) throw new Error("服务端 config 读取失败");
            return { opencode: { disabled_providers: ["openai"] }, openwork: {} };
          },
        },
      }),
    );
    await flush();

    // 写成 [] 等于声称「没有禁用」，被禁用的服务商会在模型选择器里重新可点。
    expect(harness.state().disabledProviderIds).toEqual(["openai"]);
    expect(engineRequests).toEqual([]);
  });
});

describe("热路径（runtime 就绪）", () => {
  it("只有 status=ready 且 purpose=runtime 才允许引擎读：/config 与 /provider 都出现", async () => {
    const harness = await mount(
      inputFor({
        readiness: readiness({ status: "ready", purpose: "runtime", providerIDs: ["juzhi"] }),
      }),
    );
    await waitFor(() => harness.state().providers.length > 0);

    expect(engineRequests.some((url) => url.startsWith("/config"))).toBe(true);
    expect(engineRequests.some((url) => url.startsWith("/provider"))).toBe(true);
    // disabled_providers 来自引擎 config（["anthropic"]），不是服务端桩的 ["openai"]。
    expect(harness.state().disabledProviderIds).toEqual(["anthropic"]);
    // 全量列表经 filterProviderList：openwork / lpr_* / opencode 被剔除，连接集同口径。
    expect(harness.state().providers.map((provider) => provider.id)).toEqual(["juzhi"]);
    expect(harness.state().providerConnectedIds).toEqual(["juzhi"]);
  });

  it("无桌面桥时回落引擎路径（fail-open，不静默清零）", async () => {
    Reflect.deleteProperty(bridgeWindow, "__MOBILEWORK__");
    const harness = await mount(
      inputFor({
        // catalog 就绪本应走冷路径；无桥时必须 fail-open 读引擎。
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
      }),
    );
    await waitFor(() => harness.state().providers.length > 0);

    expect(engineRequests.some((url) => url.startsWith("/provider"))).toBe(true);
    expect(harness.state().providers.map((provider) => provider.id)).toEqual(["juzhi"]);
  });

  it("远端工作区即使 catalog 就绪也走引擎路径（本地配置回答不了）", async () => {
    const harness = await mount(
      inputFor({
        workspaceType: "remote",
        readiness: readiness({ status: "ready", purpose: "catalog", providerIDs: ["juzhi"] }),
      }),
    );
    await waitFor(() => harness.state().providers.length > 0);

    expect(engineRequests.some((url) => url.startsWith("/provider"))).toBe(true);
    expect(harness.state().disabledProviderIds).toEqual(["anthropic"]);
  });
});
