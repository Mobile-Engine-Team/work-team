/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useQueryCacheState } from "./use-query-cache-state";

const dom = new Window();
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | undefined;
let client: QueryClient;
const empty: string[] = [];
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeAll(async () => {
  for (const [name, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});
afterEach(async () => {
  await act(async () => { root?.unmount(); await flush(); });
  root = undefined;
  client.clear();
  document.body.innerHTML = "";
});
afterAll(() => {
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});
function Child({ revision }: { revision: string }) {
  useQuery({ queryKey: ["child", revision], queryFn: () => revision, enabled: false });
  return null;
}
function View({ workspace = "ws1", session = "s1", enabled = true }) {
  const items = useQueryCacheState(client, enabled ? ["permissions", workspace, session] : null, empty);
  return <><span>{items.join(",")}</span><Child revision={items.join(",")} /></>;
}
async function mount() {
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render(<View />);
  return host;
}
async function render(view: React.ReactNode) {
  await act(async () => { root?.render(<QueryClientProvider client={client}>{view}</QueryClientProvider>); await flush(); });
}
async function change(fn: () => void) {
  await act(async () => { fn(); await flush(); });
}

test("父组件缓存更新时子组件建立查询，不在渲染中通知父组件；删除和重建仍可见", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const host = await mount();
    const key = ["permissions", "ws1", "s1"];
    await change(() => { client.setQueryData(key, ["待确认"]); });
    expect(host.textContent).toBe("待确认");
    expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(0);
    await change(() => client.removeQueries({ queryKey: key }));
    expect(host.textContent).toBe("");
    await change(() => { client.setQueryData(key, ["重新出现"]); });
    expect(host.textContent).toBe("重新出现");
    await change(() => client.clear());
    expect(host.textContent).toBe("");
    expect(errors.mock.calls).toEqual([]);
  } finally { errors.mockRestore(); }
});

test("切换工作区、会话和禁用读取不保留旧审批，卸载后移除订阅", async () => {
  const host = await mount();
  await change(() => {
    client.setQueryData(["permissions", "ws1", "s1"], ["旧会话"]);
    client.setQueryData(["permissions", "ws2", "s2"], ["新会话"]);
  });
  await render(<View workspace="ws2" session="s2" />);
  expect(host.textContent).toBe("新会话");
  await render(<View enabled={false} />);
  expect(host.textContent).toBe("");
  await act(async () => { root?.unmount(); root = undefined; });
  expect(client.getQueryCache().hasListeners()).toBe(false);
  await change(() => { client.setQueryData(["permissions", "ws2", "s2"], ["迟到通知"]); });
});
