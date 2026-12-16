/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let MafConnectionBar: typeof import("./maf-connection-bar").MafConnectionBar;
let useMafConnectionStore: typeof import("../maf/maf-connection-store").useMafConnectionStore;

const workspaceId = "ws_maf_card";
const sessionId = "ses_maf_card";
const key = "ws_maf_card::ses_maf_card";

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [name, value] of Object.entries({
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ MafConnectionBar } = await import("./maf-connection-bar"));
  ({ useMafConnectionStore } = await import("../maf/maf-connection-store"));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(() => {
  restoreWindow();
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

beforeEach(() => {
  useMafConnectionStore.setState({ phases: {} });
});

async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(
    <MafConnectionBar
      workspaceId={workspaceId}
      sessionId={sessionId}
      onReconnect={() => undefined}
      onDisableCheck={() => undefined}
      onEndTask={() => undefined}
    />,
  ));
  return host;
}

test("连接超时：统一卡标题/说明/按钮", async () => {
  useMafConnectionStore.setState({ phases: { [key]: "timeout" } });
  const host = await mount();
  const text = host.textContent ?? "";
  expect(text).toContain("安全校验服务不可用");
  expect(text).toContain("当前应用防火墙服务连接超时，智能体任务暂停执行");
  expect(text).toContain("重新连接");
  expect(text).toContain("结束本次任务");
  expect(host.innerHTML).toContain("rounded-[16px] bg-[var(--mw-surface)]");
  expect(host.innerHTML).toContain("flex h-14 items-center gap-4 rounded-t-[15px] px-6");
  expect(host.innerHTML).toContain("h-[26px] min-w-[76px]");
  expect(host.innerHTML).toContain("bg-[var(--mw-failure-header-bg)]");
});

test("重连失败：给出关闭校验与结束对话", async () => {
  useMafConnectionStore.setState({ phases: { [key]: "failed" } });
  const host = await mount();
  const text = host.textContent ?? "";
  expect(text).toContain("安全校验服务连接失败");
  expect(text).toContain("任务暂时无法执行");
  expect(text).toContain("关闭校验");
  expect(text).toContain("结束本次对话");
});

test("重连中：只有标题与转圈图标，不给按钮、不占说明区", async () => {
  useMafConnectionStore.setState({ phases: { [key]: "reconnecting" } });
  const host = await mount();
  const text = host.textContent ?? "";
  expect(text).toContain("正在重新连接安全校验服务");
  expect(host.innerHTML).not.toContain("min-h-[54px]");
  expect(text).not.toContain("结束本次任务");
  expect(host.innerHTML).toContain("animate-spin");
});
