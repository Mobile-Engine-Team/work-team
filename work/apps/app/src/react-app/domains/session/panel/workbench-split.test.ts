import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { installWindowMock } from "../../../../test/helpers/mock-window";

import {
  SESSION_COLUMN_MIN_WIDTH,
  WORKBENCH_DRAG_MAX_WIDTH,
  WORKBENCH_EMPTY_WIDTH,
  WORKBENCH_NARROW_MAX_WIDTH,
  WORKBENCH_NARROW_MIN_WIDTH,
  WORKBENCH_NARROW_WIDTH,
  WORKBENCH_RIGHT_DESIGN_PX,
  useWorkbenchResize,
} from "./use-workbench-resize";

const pageSource = readFileSync(resolve(import.meta.dir, "../chat/session-page.tsx"), "utf8");
const panelSource = readFileSync(resolve(import.meta.dir, "./workbench-panel.tsx"), "utf8");
const resizeSource = readFileSync(resolve(import.meta.dir, "./use-workbench-resize.ts"), "utf8");

type ResizeInput = Parameters<typeof useWorkbenchResize>[0];

async function withResizeHarness(run: (harness: {
  request: (mode: "expand" | "default") => Promise<void>;
  step: (count?: number, frameLag?: number) => Promise<void>;
  update: (input: Partial<ResizeInput>) => Promise<void>;
  drag: (width: number) => void;
  setAvailable: (width: number) => void;
  state: () => ReturnType<typeof useWorkbenchResize>;
  widths: number[];
}) => Promise<void>, browserResizeEnabled = true) {
  const dom = new Window();
  // happy-dom 的 Window 没有字符串索引签名，仅在替身安装边界适配类型。
  const windowMock = installWindowMock(dom as unknown as Record<string, unknown>);
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { at: number; run: () => void }>();
  let clock = 0;
  let nextId = 0;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  const globals = {
    document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.set(++nextId, callback);
      return nextId;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  Object.defineProperties(dom, {
    setTimeout: { value: (callback: () => void, delay: number) => {
      timers.set(++nextId, { at: clock + delay, run: callback });
      return nextId;
    } },
    clearTimeout: { value: (id: number) => timers.delete(id) },
  });
  const { createRoot } = await import("react-dom/client");
  // happy-dom 的 Element 与 lib.dom 的 Element 在类型上互不兼容（运行时兼容），测试边界处显式转换。
  const root = createRoot(dom.document.createElement("div") as unknown as HTMLElement);
  const widths: number[] = [];
  let width = WORKBENCH_NARROW_WIDTH;
  let available = 1260;
  let latest: ReturnType<typeof useWorkbenchResize> | undefined;
  const state = () => {
    if (!latest) throw new Error("尺寸 Hook 未挂载");
    return latest;
  };
  const panel = {
    collapse: () => {}, expand: () => {}, isCollapsed: () => false,
    getSize: () => ({ inPixels: width, asPercentage: width * 100 / available }),
    resize: (size: string | number) => {
      const value = typeof size === "number" ? size : Number.parseFloat(size);
      const pixels = typeof size === "string" && size.endsWith("%") ? value * available / 100 : value;
      const max = state().workbenchLayoutExpanded ? available : Math.min(680, available - 590);
      width = Math.max(340, Math.min(max, pixels));
      widths.push(width);
    },
  };
  let input: ResizeInput = {
    panelRef: { current: panel }, sidePanelOpen: true, activeSidePanel: "workbench",
    hasOutput: true, widthPinKey: "session-a", leftSidebarOpen: false,
    browserResizeEnabled, setBrowserPanelWidth: () => {},
  };
  function Harness() {
    latest = useWorkbenchResize(input);
    useLayoutEffect(() => { panel.resize(width); }, [latest.workbenchLayoutExpanded]);
    return null;
  }
  const step = async (count = 1, frameLag = 0) => {
    for (let index = 0; index < count; index++) {
      clock += 16;
      await act(async () => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach(callback => callback(clock - frameLag));
        for (const [id, timer] of timers) {
          if (timer.at > clock) continue;
          timers.delete(id);
          timer.run();
        }
      });
    }
  };
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await step(35);
    widths.length = 0;
    await run({
      widths, state, step,
      request: async mode => {
        await act(async () => {
          state().workbenchWidthModeRef.current = mode;
          state().setWorkbenchWidthNonce(value => value + 1);
        });
        await step();
      },
      update: async patch => {
        input = { ...input, ...patch };
        await act(async () => { root.render(createElement(Harness)); });
      },
      drag: pixels => { width = pixels; state().commitBrowserPanelWidth(); },
      setAvailable: pixels => { available = pixels; },
    });
  } finally {
    await act(async () => { root.unmount(); });
    now.mockRestore();
    windowMock.restore();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.close();
  }
}

describe("浏览器专用放大与恢复", () => {
  test("双向逐帧变化，恢复保留拖动宽度，结束后才收紧约束", async () => {
    await withResizeHarness(async ({ request, step, drag, widths, state }) => {
      drag(620);
      await request("expand");
      expect(widths.at(-1)).toBe(620);
      await step(1, 60);
      expect(widths.at(-1)).toBe(620);
      await step();
      expect(widths.at(-1)).toBeGreaterThan(620);
      expect(widths.at(-1)).toBeLessThan(1260);
      await step(30);
      expect(widths.at(-1)).toBe(1260);
      widths.length = 0;
      await request("default");
      expect(state().workbenchExpanded).toBe(false);
      expect(state().workbenchLayoutExpanded).toBe(true);
      expect(widths.at(-1)).toBe(1260);
      await step();
      expect(widths.at(-1)).toBeGreaterThan(680);
      await step(35);
      expect(widths.at(-1)).toBe(620);
      expect(state().workbenchLayoutExpanded).toBe(false);
    });
  });

  test("快速反向不覆盖原宽度，恢复终点适应窗口缩窄", async () => {
    await withResizeHarness(async ({ request, step, drag, widths, setAvailable }) => {
      drag(620);
      await request("expand");
      await step(5);
      await request("default");
      await step(4);
      await request("expand");
      await step(30);
      await request("default");
      await step(35);
      expect(widths.at(-1)).toBe(620);
      await request("expand");
      await step(30);
      await request("default");
      setAvailable(1100);
      await step(35);
      expect(widths.at(-1)).toBe(510);
    });
  });

  const exits: Partial<ResizeInput>[] = [{ browserResizeEnabled: false }, { widthPinKey: "session-b" }, { sidePanelOpen: false }, { activeSidePanel: "voice" }];
  for (const patch of exits) {
    test(`中途离开取消浏览器动画：${JSON.stringify(patch)}`, async () => {
      await withResizeHarness(async ({ request, step, update, state }) => {
        await request("expand");
        await step(30);
        await request("default");
        await step(4);
        await update(patch);
        expect(state().workbenchLayoutExpanded).toBe(false);
        await step(35);
        expect(state().workbenchLayoutExpanded).toBe(false);
      });
    });
  }

  test("其他工作台仍直接放大，不启用浏览器动画", async () => {
    await withResizeHarness(async ({ request, step, widths }) => {
      await request("expand");
      widths.length = 0;
      await step();
      expect(widths.length).toBeGreaterThan(0);
      expect(widths.every(width => width === 1260)).toBe(true);
    }, false);
  });
});

describe("workbench widths are 340 / 580 / 680 / fullscreen", () => {
  test("empty, regular, and drag bounds", () => {
    expect(WORKBENCH_EMPTY_WIDTH).toBe(340);
    expect(WORKBENCH_RIGHT_DESIGN_PX).toBe(580);
    expect(WORKBENCH_NARROW_WIDTH).toBe(580);
    expect(WORKBENCH_DRAG_MAX_WIDTH).toBe(680);
    expect(WORKBENCH_NARROW_MIN_WIDTH).toBe(340);
    expect(WORKBENCH_NARROW_MAX_WIDTH).toBe(680);
  });

  test("non-fullscreen open uses 580 with docs / 340 without; does not uncollapse left rail", () => {
    expect(resizeSource).toContain("stableHasOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_EMPTY_WIDTH");
    expect(pageSource).toContain("hasOutput: hasWorkbenchOutput");
    expect(pageSource).toContain("props.todos.length > 0");
    expect(pageSource).toContain("hasWorkbenchOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_NARROW_MIN_WIDTH");
    expect(pageSource).toContain('maxSize={workbenchLayoutExpanded ? "100%" : `${WORKBENCH_NARROW_MAX_WIDTH}px`}');
    expect(SESSION_COLUMN_MIN_WIDTH).toBe(590);
    expect(pageSource).toContain('minSize={workbenchLayoutExpanded ? "0px" : `${SESSION_COLUMN_MIN_WIDTH}px`}');
    expect(pageSource).toContain('const browserResizeEnabled = activeSidePanel === "workbench" && workbenchSession?.mode === "inner-browser"');
    // 非全屏且左栏已展开才加宽窗口；全屏不走加宽（仍铺满 + 收起左栏）。
    expect(pageSource).toContain("__ensureRightPanelOpenContentWidth");
    expect(pageSource).toContain("window.innerWidth < SIDEBAR_MIN_WIDTH");
    expect(pageSource).toContain("if (workbenchExpanded) return");
    // 关闭右栏时回缩同样的加宽量，避免反复开关把窗口越撑越宽。
    expect(pageSource).toContain("__restoreRightPanelClosedContentWidth");
    expect(pageSource).toContain("const closed = !rightPanelOpen && wasRightPanelOpenRef.current");
    // 打开 / 切会话 / hasOutput 变化时钉档；pendingResizeEpoch 避免 default 宽度请求卡死。
    expect(resizeSource).toContain("pinPreferredOpenWidth");
    expect(resizeSource).toContain("latePinTimer = window.setTimeout(pinPreferredOpenWidth, 50)");
    expect(resizeSource).toContain("widthBeforeExpandRef.current = preferredOpenWidthRef.current");
    expect(resizeSource).toContain("pendingResizeEpoch");
    expect(resizeSource).toContain("widthPinKey");
    expect(pageSource).toContain("widthPinKey: props.selectedSessionId ?? \"\"");
    expect(resizeSource).toContain(
      "[stableHasOutput, widthPinKey, sidePanelOpen, workbenchExpanded, activeSidePanel, pinPreferredOpenWidth, browserResizeEnabled]",
    );
    expect(resizeSource).toContain("HAS_OUTPUT_FALSE_SETTLE_MS");
    expect(resizeSource).toContain("setStableHasOutput");
  });

  test("fullscreen closes the left sidebar and exit opens it again", () => {
    expect(pageSource).toContain("useUiStateStore.getState().setSidebarOpen(false)");
    expect(pageSource).toContain("useUiStateStore.getState().setSidebarOpen(true)");
    expect(pageSource).toContain("wasWorkbenchExpandedRef.current");
    expect(pageSource).not.toContain("sidebarBeforeWorkbenchExpandRef");
    expect(pageSource).toContain('workbenchExpanded ? "preserve-relative-size" : "preserve-pixel-size"');
    expect(resizeSource).toContain('panel.resize("100%")');
    expect(resizeSource).toContain("leftSidebarOpen");
  });

  test("fullscreen content inset is 16px and the top base stays on the window", () => {
    const brandSource = readFileSync(resolve(import.meta.dir, "../../../shell/sidebar-brand-bar.tsx"), "utf8");
    expect(panelSource).toContain('expanded ? "px-[16px]" : "px-4"');
    expect(panelSource).toContain('expanded ? cn(horizontalInset, "pb-[16px]") : "pb-4"');
    expect(pageSource).toContain("setWorkbenchFullscreen(workbenchExpanded)");
    expect(pageSource).toContain('workbenchExpanded && "bg-[var(--mw-home-pane)] dark:bg-[var(--mw-home-pane)]"');
    expect(brandSource).toContain("const pinTopBase = windowsDocked || workbenchFullscreen");
    expect(brandSource).toContain('open ? undefined : "-scale-x-100"');
  });

  test("selecting 产物 opens the first file in the dropdown", () => {
    expect(panelSource).toContain("const firstFile = fileTargets[0]");
    expect(panelSource).toContain('if (next === "files")');
    expect(panelSource).toContain("openFile(firstFile)");
  });

  test("open workbench moves the close glyph into the right header", () => {
    expect(pageSource).toContain('const railCloseInSidebar = sidePanelOpen && activeSidePanel === "workbench"');
    expect(pageSource).toContain("{railCloseInSidebar ? null : (");
    expect(panelSource).toContain("<WorkbenchRailCloseButton onClose={onClose} />");
    const menuAt = panelSource.indexOf("<WorkbenchModeMenu");
    const closeAt = panelSource.indexOf("<WorkbenchRailCloseButton onClose={onClose} />", menuAt);
    expect(menuAt).toBeGreaterThan(0);
    expect(closeAt).toBeGreaterThan(menuAt);
  });

  test("right-rail close button shows a bottom tip with arrow like session search", () => {
    expect(panelSource).toContain('TooltipContent side="bottom" sideOffset={6} showArrow');
    expect(panelSource).toContain('{t("session.hide_right_rail")}');
  });
});
