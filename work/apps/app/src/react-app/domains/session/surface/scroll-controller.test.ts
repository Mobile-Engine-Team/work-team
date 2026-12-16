import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement, type RefObject } from "react";
import type { Root } from "react-dom/client";

/**
 * useSessionScrollController.scrollMessageToTop（消息置顶）的单元测试。
 *
 * 被测模块是 React hook 且依赖 DOM（offsetTop/offsetParent/getBoundingClientRect/
 * rAF）。测试环境用 happy-dom 提供 DOM（模块加载前挂到 globalThis），用
 * react-dom/client + react 的 act 真实渲染 hook；happy-dom 无布局引擎，
 * offsetTop/scrollHeight/clientHeight/getBoundingClientRect 一律为 0，因此
 * 用 Object.defineProperty 按用例遮蔽这些布局值。
 *
 * window.requestAnimationFrame 被替换为手工队列，测试可逐帧驱动缓动，
 * 并观测取消语义（pinScrollRafRef 的取消/卸载清理）。
 */

type ScrollControllerModule = typeof import("./scroll-controller");
type ScrollStoreModule = typeof import("./scroll-store");
type ScrollControllerApi = ReturnType<ScrollControllerModule["useSessionScrollController"]>;

let useSessionScrollController: ScrollControllerModule["useSessionScrollController"];
let useSessionScrollStore: ScrollStoreModule["useSessionScrollStore"];
let createRoot: (typeof import("react-dom/client"))["createRoot"];
let happyWindow: Window;

/** 手工 rAF 队列：pending 为待执行帧，cancelled 记录取消顺序。 */
const raf = {
  nextId: 0,
  pending: new Map<number, (time: number) => void>(),
  cancelled: [] as number[],
};

function installRafStub(target: Window): void {
  Object.assign(target, {
    requestAnimationFrame: (callback: (time: number) => void): number => {
      raf.nextId += 1;
      raf.pending.set(raf.nextId, callback);
      return raf.nextId;
    },
    cancelAnimationFrame: (id: number): void => {
      raf.cancelled.push(id);
      raf.pending.delete(id);
    },
  });
}

/** 执行当前排队的所有帧（回调内新排队的帧留给下一轮）。 */
function flushRafFrame(now: number): void {
  const callbacks = [...raf.pending.values()];
  raf.pending.clear();
  for (const callback of callbacks) callback(now);
}

/** 连帧执行直到队列清空（releaseProgrammaticScrollSoon 是嵌套双帧）。 */
function flushAllRaf(now: number): void {
  for (let guard = 0; raf.pending.size > 0 && guard < 20; guard += 1) {
    flushRafFrame(now);
  }
}

beforeAll(async () => {
  happyWindow = new Window();
  Object.assign(globalThis, {
    window: happyWindow,
    document: happyWindow.document,
    navigator: happyWindow.navigator,
    HTMLElement: happyWindow.HTMLElement,
    Element: happyWindow.Element,
    Node: happyWindow.Node,
    ResizeObserver: happyWindow.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  installRafStub(happyWindow);
  // react-dom 与被测模块都在 DOM 全局就绪后动态加载。
  ({ createRoot } = await import("react-dom/client"));
  ({ useSessionScrollController } = await import("./scroll-controller"));
  ({ useSessionScrollStore } = await import("./scroll-store"));
});

afterAll(() => {
  // 不污染同进程内其他测试文件的环境判定。
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "ResizeObserver",
    "IS_REACT_ACT_ENVIRONMENT",
  ]) {
    Reflect.deleteProperty(globalThis, key);
  }
});

beforeEach(() => {
  useSessionScrollStore.setState({ sessions: {} });
  raf.nextId = 0;
  raf.pending.clear();
  raf.cancelled.length = 0;
});

const mountedRoots: Root[] = [];

afterEach(async () => {
  while (mountedRoots.length > 0) {
    const root = mountedRoots.pop();
    if (!root) continue;
    await act(async () => {
      root.unmount();
    });
  }
});

type Harness = {
  root: Root;
  container: HTMLDivElement | null;
  content: HTMLDivElement | null;
  api: () => ScrollControllerApi;
};

/**
 * 渲染 hook 并挂载 container > content > [m1, m2] 的消息 DOM。
 * 挂载副作用（会话恢复 → scrollToBottom）会排队 rAF，挂载后先消化掉，
 * 保证每个用例从静止状态开始。
 */
async function mount(sessionId: string | null, options: { withContainer?: boolean } = {}): Promise<Harness> {
  const withContainer = options.withContainer ?? true;
  const containerRef: RefObject<HTMLDivElement | null> = { current: null };
  const contentRef: RefObject<HTMLDivElement | null> = { current: null };
  let currentApi: ScrollControllerApi | null = null;

  function Probe(): ReactElement {
    currentApi = useSessionScrollController({
      selectedSessionId: sessionId,
      renderedMessages: null,
      containerRef,
      contentRef,
    });
    return createElement(
      "div",
      withContainer ? { ref: containerRef } : null,
      createElement(
        "div",
        { ref: contentRef },
        createElement("div", { "data-message-id": "m1" }, "first"),
        createElement("div", { "data-message-id": "m2" }, "second"),
      ),
    );
  }

  const host = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(host);
  // happy-dom 的元素运行时是真实 DOM 节点，但类型与 DOM lib 的 HTMLElement 不兼容，
  // react-dom 只要求真实节点——这是 happy-dom 测试基建无法避免的一次收窄。
  const root = createRoot(host as unknown as HTMLElement);
  mountedRoots.push(root);
  await act(async () => {
    root.render(createElement(Probe));
  });
  // 等一个宏任务，确保挂载副作用里的 queueMicrotask（会话恢复）已入队 rAF。
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  flushAllRaf(performance.now());

  return {
    root,
    container: containerRef.current,
    content: contentRef.current,
    api: () => {
      if (!currentApi) throw new Error("hook 尚未渲染");
      return currentApi;
    },
  };
}

async function unmount(harness: Harness): Promise<void> {
  const index = mountedRoots.indexOf(harness.root);
  if (index >= 0) mountedRoots.splice(index, 1);
  await act(async () => {
    harness.root.unmount();
  });
}

function requireElement(element: HTMLDivElement | null, name: string): HTMLDivElement {
  if (!element) throw new Error(`${name} 未挂载`);
  return element;
}

function requireMessageElement(container: HTMLElement, messageId: string): HTMLElement {
  const element = container.querySelector(`[data-message-id="${messageId}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`消息元素 ${messageId} 未挂载`);
  return element;
}

/** happy-dom 无布局，按用例遮蔽布局相关值。 */
function stubLayout(
  element: HTMLElement,
  layout: {
    offsetTop?: number;
    offsetParent?: HTMLElement | null;
    scrollHeight?: number;
    clientHeight?: number;
    rectTop?: number;
    rectHeight?: number;
  },
): void {
  if (layout.offsetTop !== undefined) {
    Object.defineProperty(element, "offsetTop", { value: layout.offsetTop, configurable: true });
  }
  if (layout.offsetParent !== undefined) {
    Object.defineProperty(element, "offsetParent", { value: layout.offsetParent, configurable: true });
  }
  if (layout.scrollHeight !== undefined) {
    Object.defineProperty(element, "scrollHeight", { value: layout.scrollHeight, configurable: true });
  }
  if (layout.clientHeight !== undefined) {
    Object.defineProperty(element, "clientHeight", { value: layout.clientHeight, configurable: true });
  }
  if (layout.rectTop !== undefined || layout.rectHeight !== undefined) {
    const top = layout.rectTop ?? 0;
    const height = layout.rectHeight ?? 0;
    Object.defineProperty(element, "getBoundingClientRect", {
      configurable: true,
      value: (): DOMRect => ({
        x: 0,
        y: top,
        top,
        left: 0,
        right: 0,
        bottom: top + height,
        width: 0,
        height,
        toJSON: () => ({}),
      }),
    });
  }
}

function storedScrollState(sessionId: string) {
  return useSessionScrollStore.getState().sessions[sessionId];
}

const SESSION_ID = "ses_scroll_pin";

describe("scrollMessageToTop —— 消息置顶", () => {
  it("auto：offsetParent 即容器时 scrollTop=offsetTop，写 manual，内容过短时扩展 minHeight", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const content = requireElement(harness.content, "content");
    const target = requireMessageElement(container, "m2");
    stubLayout(container, { clientHeight: 600, scrollHeight: 200 });
    stubLayout(target, { offsetTop: 120, offsetParent: container });

    harness.api().scrollMessageToTop("m2", "auto");

    expect(container.scrollTop).toBe(120);
    expect(storedScrollState(SESSION_ID)).toEqual({
      mode: "manual",
      scrollTop: 120,
      topClippedMessageId: null,
    });
    // 200 < 120 + 600 → 扩展 content min-height 制造置顶所需的滚动空间。
    expect(content.style.minHeight).toBe("720px");
    flushAllRaf(performance.now());
  });

  it("auto：offsetParent 链有中间祖先时逐级累加 offsetTop；内容高度足够则不扩展 minHeight", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const content = requireElement(harness.content, "content");
    const target = requireMessageElement(container, "m2");
    stubLayout(container, { clientHeight: 600, scrollHeight: 2000 });
    stubLayout(content, { offsetTop: 30, offsetParent: container });
    stubLayout(target, { offsetTop: 70, offsetParent: content });

    harness.api().scrollMessageToTop("m2", "auto");

    // 70 + 30 = 100。
    expect(container.scrollTop).toBe(100);
    expect(storedScrollState(SESSION_ID)).toMatchObject({ mode: "manual", scrollTop: 100 });
    // 2000 ≥ 100 + 600 → 无需扩展。
    expect(content.style.minHeight).toBe("");
    flushAllRaf(performance.now());
  });

  it("auto：container 不在 offsetParent 链上时回退到 rect 差值 + scrollTop", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const target = requireMessageElement(container, "m2");
    stubLayout(container, { clientHeight: 600, scrollHeight: 2000, rectTop: 100 });
    stubLayout(target, { offsetTop: 70, offsetParent: null, rectTop: 260 });
    container.scrollTop = 40;

    harness.api().scrollMessageToTop("m2", "auto");

    // 链断裂走 fallback：260 - 100 + 40 = 200（忽略 offsetTop 链）。
    expect(container.scrollTop).toBe(200);
    expect(storedScrollState(SESSION_ID)).toMatchObject({ mode: "manual", scrollTop: 200 });
    flushAllRaf(performance.now());
  });

  it("smooth：easeOutCubic 逐帧缓动到目标，结束后清理 pin 帧并释放 programmatic 锁", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const target = requireMessageElement(container, "m2");
    stubLayout(container, { clientHeight: 600, scrollHeight: 2000 });
    stubLayout(target, { offsetTop: 300, offsetParent: container });
    container.scrollTop = 0;

    const startTime = performance.now();
    harness.api().scrollMessageToTop("m2");
    // 起始即切 manual（目标值），避免流式吸底与置顶冲突。
    expect(storedScrollState(SESSION_ID)).toMatchObject({ mode: "manual", scrollTop: 300 });
    expect(raf.pending.size).toBe(1);

    // 中间帧：缓动进行但未到达，pin 帧继续排队。
    flushRafFrame(startTime + 160);
    expect(container.scrollTop).toBeGreaterThan(100);
    expect(container.scrollTop).toBeLessThan(300);
    expect(raf.pending.size).toBe(1);

    // 超过 duration 的帧：t 收敛到 1，准确落在目标位置，pin 帧清空。
    flushAllRaf(startTime + 10000);
    expect(container.scrollTop).toBe(300);
    expect(raf.pending.size).toBe(0);
  });

  it("smooth：目标已在原位（距离 < 1px）时不启动缓动，直接同步位置并释放", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const target = requireMessageElement(container, "m1");
    stubLayout(container, { clientHeight: 600, scrollHeight: 2000 });
    stubLayout(target, { offsetTop: 0, offsetParent: container });
    container.scrollTop = 0;

    harness.api().scrollMessageToTop("m1");

    expect(storedScrollState(SESSION_ID)).toMatchObject({ mode: "manual", scrollTop: 0 });
    expect(container.scrollTop).toBe(0);
    // 只剩 releaseProgrammaticScrollSoon 的释放帧，没有 pin 缓动帧。
    flushAllRaf(performance.now());
    expect(container.scrollTop).toBe(0);
    expect(raf.pending.size).toBe(0);
  });

  it("重复置顶取消上一次缓动帧；组件卸载时清理未完成的缓动帧", async () => {
    const harness = await mount(SESSION_ID);
    const container = requireElement(harness.container, "container");
    const target = requireMessageElement(container, "m2");
    stubLayout(container, { clientHeight: 600, scrollHeight: 2000 });
    stubLayout(target, { offsetTop: 300, offsetParent: container });
    container.scrollTop = 0;

    harness.api().scrollMessageToTop("m2");
    expect(raf.pending.size).toBe(1);
    const firstPinId = [...raf.pending.keys()][0];

    harness.api().scrollMessageToTop("m2");
    expect(raf.cancelled).toContain(firstPinId);
    expect(raf.pending.size).toBe(1);
    const secondPinId = [...raf.pending.keys()][0];
    expect(secondPinId).not.toBe(firstPinId);

    // 卸载触发清理副作用：取消未完成的 pin 缓动帧。
    await unmount(harness);
    expect(raf.cancelled).toContain(secondPinId);
    expect(raf.pending.size).toBe(0);
  });

  it("容器未挂载时直接返回，不写 store、不排队帧", async () => {
    const harness = await mount(null, { withContainer: false });

    harness.api().scrollMessageToTop("m2", "auto");

    expect(harness.container).toBeNull();
    expect(useSessionScrollStore.getState().sessions).toEqual({});
    expect(raf.pending.size).toBe(0);
  });

  it("目标消息不存在时直接返回，不写 store、不排队帧", async () => {
    const harness = await mount(SESSION_ID);
    // 挂载的会话恢复副作用会写一次 stickyBottom，先清掉再观察本用例的写入。
    useSessionScrollStore.setState({ sessions: {} });

    harness.api().scrollMessageToTop("msg_missing", "auto");

    expect(useSessionScrollStore.getState().sessions).toEqual({});
    expect(raf.pending.size).toBe(0);
  });
});
