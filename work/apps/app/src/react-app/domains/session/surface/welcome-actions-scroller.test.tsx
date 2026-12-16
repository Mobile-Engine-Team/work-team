/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { t } from "@/i18n";
import { WelcomeActionsScroller } from "./welcome-actions-scroller";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let resize = () => {};
let picked = 0;
let observed: Element[] = [];

beforeAll(async () => {
  // happy-dom 与浏览器 DOM 类型不同，仅在测试环境边界转换。
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
    document: dom.document, HTMLElement: dom.HTMLElement, Element: dom.Element,
    Node: dom.Node, Event: dom.Event, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      constructor(callback: () => void) { resize = callback; }
      observe(element: Element) { observed.push(element); }
      disconnect() { observed = []; }
    },
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
  picked = 0;
});

afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

async function renderScene(key = "office") {
  if (!root) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root?.render(
    <WelcomeActionsScroller key={key}>
      <button onClick={() => { picked++; }}>文稿写作</button>
      <button>会议纪要</button>
    </WelcomeActionsScroller>,
  ));
  const scroller = document.querySelector("[data-welcome-actions-scroll]");
  if (!(scroller instanceof HTMLElement)) throw new Error("缺少快捷操作滚动区");
  return scroller;
}

async function setMetrics(scroller: HTMLElement, clientWidth: number, scrollWidth: number) {
  const metrics = { clientWidth, scrollWidth, scrollLeft: 0 };
  const keys: (keyof typeof metrics)[] = ["clientWidth", "scrollWidth", "scrollLeft"];
  for (const key of keys) {
    Object.defineProperty(scroller, key, { configurable: true, get: () => metrics[key] });
  }
  Object.defineProperty(scroller, "scrollBy", {
    configurable: true,
    value: ({ left = 0 }: ScrollToOptions) => {
      metrics.scrollLeft = Math.max(0, Math.min(metrics.scrollWidth - metrics.clientWidth, metrics.scrollLeft + left));
      scroller.dispatchEvent(new Event("scroll"));
    },
  });
  await act(async () => resize());
  return metrics;
}

function arrow(direction: "left" | "right") {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${t(`welcome.actions_scroll_${direction}`)}"]`);
}

test("溢出时可双向翻动，到端点收起对应提示，滚动不会选择快捷操作", async () => {
  const scroller = await renderScene();
  const metrics = await setMetrics(scroller, 300, 700);
  expect(arrow("left")).toBeNull();
  expect(arrow("right")).not.toBeNull();
  await act(async () => arrow("right")?.click());
  expect(metrics.scrollLeft).toBeGreaterThan(0);
  expect(arrow("left")).not.toBeNull();
  expect(arrow("right")).not.toBeNull();
  await act(async () => arrow("right")?.click());
  expect(metrics.scrollLeft).toBe(400);
  expect(arrow("right")).toBeNull();
  await act(async () => arrow("left")?.click());
  expect(arrow("right")).not.toBeNull();
  expect(picked).toBe(0);
  await act(async () => scroller.querySelector("button")?.click());
  expect(picked).toBe(1);
});

test("容器与内容宽度变化都会重新判断溢出，全部可见时隐藏两侧提示", async () => {
  const scroller = await renderScene();
  const metrics = await setMetrics(scroller, 300, 280);
  const content = scroller.firstElementChild;
  if (!content) throw new Error("缺少快捷操作内容");
  expect(observed).toHaveLength(2);
  expect(observed[0]).toBe(scroller);
  expect(observed[1]).toBe(content);
  expect(arrow("left")).toBeNull();
  expect(arrow("right")).toBeNull();
  metrics.scrollWidth = 700;
  await act(async () => resize());
  expect(arrow("right")).not.toBeNull();
  await act(async () => arrow("right")?.click());
  metrics.clientWidth = 800;
  await act(async () => resize());
  expect(arrow("left")).toBeNull();
  expect(arrow("right")).toBeNull();
});

test("切换场景后回到最左端，不沿用上一场景的滚动位置", async () => {
  const oldScroller = await renderScene();
  await setMetrics(oldScroller, 300, 700);
  await act(async () => arrow("right")?.click());
  expect(oldScroller.scrollLeft).toBeGreaterThan(0);
  const nextScroller = await renderScene("code");
  expect(nextScroller).not.toBe(oldScroller);
  expect(nextScroller.scrollLeft).toBe(0);
  await setMetrics(nextScroller, 300, 700);
  expect(arrow("left")).toBeNull();
  expect(arrow("right")).not.toBeNull();
});
