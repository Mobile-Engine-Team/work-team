/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "../../test/helpers/mock-window";
import { acceptIdentitySnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot } from "../../app/lib/execution-identity";
import { publishWorkspaceRegistrations, type WorkspaceRegistration } from "../../app/lib/workspace-registration";
import type { LocalContextValue } from "./local-provider";

let dom: Window;
let restoreWindow: () => void;
const saved: Array<[string, PropertyDescriptor | undefined]> = [];
let createRoot: typeof import("react-dom/client").createRoot;
let AuthProvider: typeof import("../domains/auth/auth-provider").MobileWorkAuthProvider;
let LocalProvider: typeof import("./local-provider").LocalProvider;
let useLocal: typeof import("./local-provider").useLocal;
let root: Root | null = null;
let host: HTMLElement | null = null;
let latest: LocalContextValue | null = null;
const originalFetch = globalThis.fetch;
const model = { providerID: "test-provider", modelID: "test-model" };
const workspace: WorkspaceRegistration = { id: "preferences-workspace", workspaceType: "local", path: "/test/preferences-workspace" };
function Probe() { latest = useLocal(); return null; }
function local() { if (!latest) throw new Error("本地偏好尚未挂载"); return latest; }
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    MutationObserver: dom.MutationObserver, CustomEvent: dom.CustomEvent,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ MobileWorkAuthProvider: AuthProvider } = await import("../domains/auth/auth-provider"));
  ({ LocalProvider, useLocal } = await import("./local-provider"));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove(); root = null; host = null; latest = null;
  globalThis.fetch = originalFetch;
  dom.localStorage.clear();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: null, phase: "idle", operationId: null, error: null });
});
afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

async function mount(defaultModel: typeof model | null = model) {
  const identity = { accountId: "preferences-model", authSessionId: "preferences-model-session",
    identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  const state = { snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity, phase: "idle", operationId: null, error: null };
  acceptIdentitySnapshot(state);
  dom.localStorage.setItem("openwork.preferences.preferences-model", JSON.stringify({
    workspaceModelById: { [workspace.id]: model }, defaultModel,
  }));
  const runtime = { running: true, baseUrl: "http://127.0.0.1:15124", ownerToken: "", clientToken: "token", hostToken: "host",
    identity, serverInstanceId: "preferences-model-server", snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: getRuntimeConnectionSnapshot().serverRevision + 1,
    engineConnectionRevision: getRuntimeConnectionSnapshot().engineRevision + 1, engineAvailability: "ready" };
  Object.assign(dom, { __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async (method: string) => {
      if (method === "openworkServerInfo") return runtime;
      throw new Error(`意外 IPC：${method}`);
    },
  }, __MOBILEWORK__: {
    onIdentityState() { return () => {}; },
    async invoke(action: string) {
      if (action === "auth:identity") return state;
      if (action === "auth:current") return { account: { id: identity.accountId, username: identity.accountId }, secureStorage: { state: "ready" } };
      if (action === "automations:list") return { automations: [] };
      return { ok: true };
    },
  } });
  const requests: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: init?.body });
    return Response.json({});
  };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => { root!.render(<AuthProvider prepareModels={async () => {}}><LocalProvider><Probe /></LocalProvider></AuthProvider>); });
  await act(settle);
  return requests;
}

async function publish(workspaces: WorkspaceRegistration[]) {
  await act(async () => { publishWorkspaceRegistrations(workspaces); });
  await act(settle);
}

test("首份登记未到不发送工作区模型，默认模型照常同步；首份登记到达后补发一次", async () => {
  const requests = await mount(model);
  expect(local().ready).toBe(true);
  expect(requests.map(request => request.url)).toEqual(["http://127.0.0.1:15124/runtime-model/default"]);
  await publish([workspace]);
  expect(requests.filter(request => request.url.endsWith("/workspace/preferences-workspace/runtime-model"))).toHaveLength(1);
});

test("等价登记重复发布不重复推送已同步模型", async () => {
  const requests = await mount();
  await publish([workspace]);
  expect(requests).toHaveLength(2);
  await publish([{ ...workspace }]);
  expect(requests).toHaveLength(2);
});

test("删除工作区不向已撤销登记发送模型清理请求", async () => {
  const requests = await mount();
  await publish([workspace]);
  expect(requests).toHaveLength(2);
  await publish([]);
  expect(requests).toHaveLength(2);
});

test("同编号同目录重建属于新登记，仍使用已有模型偏好重新同步", async () => {
  const requests = await mount();
  await publish([workspace]);
  await publish([]);
  await publish([workspace]);
  expect(requests).toHaveLength(3);
  expect(requests.every(request => request.body === JSON.stringify({ model: "test-provider/test-model" }))).toBe(true);
});

test("仅删除模型偏好而工作区仍登记时发送清理模型请求", async () => {
  const requests = await mount();
  await publish([workspace]);
  await act(async () => { local().setPrefs(previous => ({ ...previous, workspaceModelById: {} })); });
  await act(settle);
  expect(requests).toHaveLength(3);
  expect(requests[2]?.body).toBe(JSON.stringify({ model: null }));
});
