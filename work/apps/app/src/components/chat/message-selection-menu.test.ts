import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import type { SelectionMenuItem } from "./message-selection-menu";

/**
 * useMessageSelectionMenu 的单元测试。
 *
 * 被测模块是 React hook 且依赖 DOM（window.getSelection / 事件监听 / createPortal）。
 * 测试环境用 happy-dom 提供 DOM（模块加载前挂到 globalThis），用 react-dom/client
 * + react 的 act 真实渲染。window.getSelection 替换为可控桩：选中文本由用例指定。
 *
 * 关键回归点：菜单通过 createPortal 渲染到 document.body —— MessageList 根节点带
 * `@container/message-list`（container-type → 隐含 contain: layout），会成为固定
 * 定位后代的包含块；若内联渲染，菜单相对容器定位并被外层 overflow 裁剪而不可见。
 * 断言菜单落在 body 而非容器内，正是这个回归点的守护。
 *
 * happy-dom 的 DOM 类型与 DOM lib 不兼容（运行时节点是真实 DOM，类型无法统一），
 * 边界处按 scroll-controller.test.ts 的惯例用 `as unknown as` 收窄一次。
 */

type MenuModule = typeof import("./message-selection-menu");

let useMessageSelectionMenu: MenuModule["useMessageSelectionMenu"];
let createRoot: (typeof import("react-dom/client"))["createRoot"];
let happyWindow: Window;

/** 当前「选中文本」：由用例指定，驱动 getSelection 桩。 */
let selectedText = "";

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
  // getSelection 由用例控制：返回桩对象，toString 反映 selectedText。
  Object.defineProperty(happyWindow, "getSelection", {
    configurable: true,
    value: () => ({ toString: () => selectedText }),
  });
  // react-dom 与被测模块都在 DOM 全局就绪后动态加载。
  ({ createRoot } = await import("react-dom/client"));
  ({ useMessageSelectionMenu } = await import("./message-selection-menu"));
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
    "IS_REACT_ACT_ENVIRONMENT",
  ]) {
    Reflect.deleteProperty(globalThis, key);
  }
});

const mountedRoots: Root[] = [];

afterEach(async () => {
  selectedText = "";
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
  container: HTMLElement;
};

const COPY_LABEL = "复制";

function copyItem(onSelect: () => void = () => undefined): SelectionMenuItem {
  return { key: "copy", label: COPY_LABEL, onSelect };
}

async function mount(items: SelectionMenuItem[]): Promise<Harness> {
  function Probe(): ReactElement {
    const { contextMenuProps, renderMenu } = useMessageSelectionMenu();
    return createElement(
      "div",
      { ...contextMenuProps, "data-probe": "true" },
      createElement("span", null, "message content"),
      renderMenu({ items }),
    );
  }

  const host = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  mountedRoots.push(root);
  await act(async () => {
    root.render(createElement(Probe));
  });

  const container = (host as unknown as HTMLElement).querySelector<HTMLElement>("[data-probe]");
  if (!container) throw new Error("probe 未挂载");
  return { root, container };
}

/** 在 probe 容器上触发右键，返回事件以断言 defaultPrevented。 */
async function rightClick(container: HTMLElement, x = 120, y = 80): Promise<MouseEvent> {
  const event = new happyWindow.MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  await act(async () => {
    // happy-dom 事件运行时是真实 Event，类型与 DOM lib 不兼容——边界收窄一次。
    container.dispatchEvent(event as unknown as Event);
  });
  return event as unknown as MouseEvent;
}

/** 菜单项渲染在 document.body 上（portal 回归点）。 */
function copyButtons(): HTMLButtonElement[] {
  const buttons = [...happyWindow.document.body.querySelectorAll("button")];
  return buttons.filter(
    (button) => button.textContent === COPY_LABEL,
  ) as unknown as HTMLButtonElement[];
}

function menuVisible(): boolean {
  return copyButtons().length > 0;
}

/** 触发菜单项点击（happy-dom 事件边界收窄）。 */
async function clickCopyButton(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new happyWindow.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
}

describe("useMessageSelectionMenu —— 选中文本右键菜单", () => {
  it("右键且有非空选区：阻止默认、在 body 弹出菜单，按鼠标坐标定位", async () => {
    selectedText = "选中的文本";
    const harness = await mount([copyItem()]);

    const event = await rightClick(harness.container, 320, 180);

    expect(event.defaultPrevented).toBe(true);
    expect(menuVisible()).toBe(true);
    const [button] = copyButtons();
    if (!button) throw new Error("复制按钮未找到");
    // 回归点：菜单经 portal 渲染在 document.body，而不是消息列表容器内。
    const menuRoot = button.closest("div");
    expect(menuRoot?.parentElement?.tagName).toBe("BODY");
    // 定位跟随鼠标坐标。
    expect(menuRoot?.style.left).toBe("320px");
    expect(menuRoot?.style.top).toBe("180px");
  });

  it("右键但无选区：不阻止默认、不弹出菜单", async () => {
    selectedText = "";
    const harness = await mount([copyItem()]);

    const event = await rightClick(harness.container);

    expect(event.defaultPrevented).toBe(false);
    expect(menuVisible()).toBe(false);
  });

  it("点击菜单项：触发 onSelect 并关闭菜单", async () => {
    selectedText = "hi";
    let selected = false;
    const harness = await mount([copyItem(() => { selected = true; })]);
    await rightClick(harness.container);
    expect(menuVisible()).toBe(true);

    const [button] = copyButtons();
    if (!button) throw new Error("复制按钮未找到");
    await clickCopyButton(button);

    expect(selected).toBe(true);
    expect(menuVisible()).toBe(false);
  });

  it("disabled 菜单项：渲染为禁用态（置灰约定，输入框右键菜单复用）", async () => {
    selectedText = "hi";
    const harness = await mount([{ ...copyItem(), disabled: true }]);
    await rightClick(harness.container);
    expect(menuVisible()).toBe(true);

    const [button] = copyButtons();
    if (!button) throw new Error("复制按钮未找到");
    expect(button.disabled).toBe(true);
  });

  it("点击菜单外部（pointerdown 落在菜单外）：关闭菜单", async () => {
    selectedText = "hi";
    const harness = await mount([copyItem()]);
    await rightClick(harness.container);
    expect(menuVisible()).toBe(true);

    await act(async () => {
      happyWindow.document.body.dispatchEvent(
        new happyWindow.PointerEvent("pointerdown", { bubbles: true }),
      );
    });

    expect(menuVisible()).toBe(false);
  });

  it("按 ESC：关闭菜单", async () => {
    selectedText = "hi";
    const harness = await mount([copyItem()]);
    await rightClick(harness.container);
    expect(menuVisible()).toBe(true);

    await act(async () => {
      happyWindow.document.body.dispatchEvent(
        new happyWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(menuVisible()).toBe(false);
  });
});
