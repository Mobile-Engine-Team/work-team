/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { SecureStorageStatus } from "@openwork/types/secure-storage";
import { deferred } from "../../../test/helpers/deferred";
import { installWindowMock } from "../../../test/helpers/mock-window";
import { getIdentitySnapshot, type IdentitySnapshot } from "../../../app/lib/execution-identity";

type Auth = ReturnType<typeof import("./auth-provider").useAuth>;
let dom: Window;
let restoreWindow: () => void;
const saved: Array<[string, PropertyDescriptor | undefined]> = [];
let createRoot: typeof import("react-dom/client").createRoot;
let Provider: typeof import("./auth-provider").MobileWorkAuthProvider;
let useAuth: typeof import("./auth-provider").useAuth;
let root: Root | null = null;
let host: HTMLElement | null = null;
let latest: Auth | null = null;
function Probe() { latest = useAuth(); return null; }
const unavailable: SecureStorageStatus = { state: "unavailable", reason: "access-unavailable", recovery: "retry" };
const account = (id: string) => ({ id, username: id });
function state(id: string | null): IdentitySnapshot {
  return { snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: id ? { accountId: id, authSessionId: `${id}-session`, identityGeneration: 1 } : null,
    operationId: null, phase: "idle", error: null };
}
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
  ({ MobileWorkAuthProvider: Provider, useAuth } = await import("./auth-provider"));
});
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); latest = null; });
afterAll(() => {
  restoreWindow();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
});
async function mount() {
  let current = state(null);
  let listener: ((value: IdentitySnapshot) => void) | undefined;
  const h = {
    reads: 0,
    read: async (): Promise<unknown> => ({ account: null, secureStorage: unavailable }),
    publish(id: string) { current = state(id); listener?.(current); },
  };
  Object.assign(dom, { __MOBILEWORK_ELECTRON__: {}, __MOBILEWORK__: {
    onIdentityState(callback: (value: IdentitySnapshot) => void) { listener = callback; return () => { listener = undefined; }; },
    async invoke(action: string) {
      if (action === "auth:identity") return current;
      if (action === "auth:current") { h.reads++; return h.read(); }
      if (action === "auth:storage:retry") return { secureStorage: { state: "ready" } };
      if (action === "automations:list") return { automations: [] };
      return { ok: true };
    },
  } });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Provider prepareModels={async () => {}}><Probe /></Provider>); });
  return h;
}
test("桌面 null 身份仍显示安全存储不可用与重试入口", async () => {
  const h = await mount();
  expect(h.reads).toBeGreaterThan(0);
  expect(latest!.status).toBe("signed-out");
  expect(latest!.secureStorage).toEqual(unavailable);
});
test("存储重试恢复原身份的事件驱动同一账号刷新", async () => {
  const h = await mount();
  let restored = false;
  h.read = async () => {
    if (!restored) { restored = true; h.publish("A"); }
    return { account: account("A"), secureStorage: { state: "ready" } };
  };
  await act(async () => { await latest!.retryStorage(); });
  expect(latest!.status).toBe("signed-in");
  expect(latest!.account?.id).toBe("A");
  expect(latest!.identityState.identity?.accountId).toBe("A");
  expect(latest!.secureStorage).toEqual({ state: "ready" });
});
test("重试中的旧账号读取晚到不能覆盖新账号", async () => {
  const h = await mount();
  const pending = deferred<unknown>();
  h.read = () => pending.promise;
  let retry: Promise<void> | undefined;
  await act(async () => { retry = latest!.retryStorage(); await Promise.resolve(); });
  h.read = async () => ({ account: account("B"), secureStorage: { state: "ready" } });
  await act(async () => { h.publish("B"); });
  expect(latest!.account?.id).toBe("B");
  await act(async () => { pending.resolve({ account: account("A"), secureStorage: { state: "ready" } }); await retry; });
  expect(latest!.account?.id).toBe("B");
  expect(latest!.identityState.identity?.accountId).toBe("B");
  expect(latest!.storageRetryFailed).toBe(false);
});
