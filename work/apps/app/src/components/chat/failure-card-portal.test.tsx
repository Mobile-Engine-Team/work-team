/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let Portal: typeof import("./failure-card-portal").FailureCardPortal;
let Provider: typeof import("./failure-card-portal").FailureCardPortalProvider;
let createRoot: typeof import("react-dom/client").createRoot;

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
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
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ FailureCardPortal: Portal, FailureCardPortalProvider: Provider } = await import("./failure-card-portal"));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(() => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function render(node: React.ReactNode) {
  // 用全局 document（已被 happy-dom 接管）：类型是 DOM 的 Element，可直接喂给 createRoot。
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

test("当前轮：卡片渲染到输入框上方的槽位，消息流里不重复", () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  const container = render(
    <Provider target={slot}>
      <Portal>
        <p>网络连接异常，已停止本次请求</p>
      </Portal>
    </Provider>,
  );
  expect(slot.textContent).toContain("网络连接异常，已停止本次请求");
  expect(container.textContent).not.toContain("网络连接异常");
});

test("历史轮次（没有挂载点）：卡片留在消息流原位", () => {
  const container = render(
    <Provider target={null}>
      <Portal>
        <p>执行已中断</p>
      </Portal>
    </Provider>,
  );
  expect(container.textContent).toContain("执行已中断");
});
