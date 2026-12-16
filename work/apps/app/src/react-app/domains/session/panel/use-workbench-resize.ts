import * as React from "react";
import type { RefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

import type { SidePanelItem } from "../../../shell/ui-state-store";

/**
 * 右栏四档：无待办且无文档打开 340、有待办步骤或有文档打开 580、拖动上限 680、全屏（收起左菜单后铺满）。
 * 非全屏打开用固定像素，不按窗口比例放大；全屏仍铺满。
 */
export const WORKBENCH_MIDDLE_DESIGN_PX = 601;
/** 非全屏时会话列下限。右栏向左拖到此宽度即停，避免中间内容被挤扁。 */
export const SESSION_COLUMN_MIN_WIDTH = 590;
export const WORKBENCH_EMPTY_WIDTH = 340;
export const WORKBENCH_RIGHT_DESIGN_PX = 580;
export const WORKBENCH_DRAG_MAX_WIDTH = 680;
export const WORKBENCH_NARROW_WIDTH = WORKBENCH_RIGHT_DESIGN_PX;
/** 右栏占（中间+右栏）的设计参照，打开宽度不再按此比例缩放。 */
export const WORKBENCH_RIGHT_SHARE =
  WORKBENCH_RIGHT_DESIGN_PX / (WORKBENCH_MIDDLE_DESIGN_PX + WORKBENCH_RIGHT_DESIGN_PX);
/** 向右拖动的下限：空内容展开尺寸。 */
export const WORKBENCH_NARROW_MIN_WIDTH = WORKBENCH_EMPTY_WIDTH;
/** 向左拖动的上限。再宽只能走全屏。 */
export const WORKBENCH_NARROW_MAX_WIDTH = WORKBENCH_DRAG_MAX_WIDTH;
const WORKBENCH_RESIZE_MS = 300;
/** hasOutput 变 false 后延迟再钉 340，吞掉交付目录 reload 的空闪。 */
const HAS_OUTPUT_FALSE_SETTLE_MS = 400;

type WorkbenchWidthMode = "expand" | "default";

type UseWorkbenchResizeInput = {
  panelRef: RefObject<PanelImperativeHandle | null>;
  sidePanelOpen: boolean;
  activeSidePanel: SidePanelItem | null;
  /** 非全屏打开：有待办步骤或文档/输出物用 580，否则 340。全屏不走此档。 */
  hasOutput: boolean;
  /**
   * 切会话时即使 hasOutput 未变也重钉开档（各会话 sidePanel 可同时为开，
   * 仅靠 hasOutput 不够）。通常传 selectedSessionId。
   */
  widthPinKey?: string;
  /** 全屏时左栏开合会改变面板组宽度，需要把右栏重新铺满。 */
  leftSidebarOpen: boolean;

  browserResizeEnabled?: boolean;

  setBrowserPanelWidth: (width: number) => void;
};

function clampDragWidth(width: number): number {
  return Math.min(Math.max(Math.round(width), WORKBENCH_NARROW_MIN_WIDTH), WORKBENCH_NARROW_MAX_WIDTH);
}

/**
 * 工作台宽度状态机：设计比例窄栏 ⇄ 近全屏的像素插值动画、拖动结束后的宽度
 * 持久化（提交给 shell layout），以及「预览/打开」请求驱动的展开/收起。
 * SessionPage 只负责接线（panelRef、侧栏派生态、宽度 setter）。
 */
export function useWorkbenchResize({
  panelRef,
  sidePanelOpen,
  activeSidePanel,
  hasOutput,
  widthPinKey = "",
  leftSidebarOpen,
  browserResizeEnabled = false,
  setBrowserPanelWidth,
}: UseWorkbenchResizeInput) {
  // 程序化拉宽（预览）期间临时关闭宽度持久化，避免把 3/4 写成新的默认宽度。
  const suppressWidthCommitRef = React.useRef(false);
  // 每次「预览/打开」请求自增，驱动下方 effect 在面板挂载后调整宽度。
  const [workbenchWidthNonce, setWorkbenchWidthNonce] = React.useState(0);
  const workbenchWidthModeRef = React.useRef<WorkbenchWidthMode>("default");
  // 放大态时放宽主栏 minSize，否则会话列下限会挡住右栏铺满。
  const [workbenchExpanded, setWorkbenchExpanded] = React.useState(false);
  const [browserRestoring, setBrowserRestoring] = React.useState(false);
  const browserResizeContextRef = React.useRef({ enabled: browserResizeEnabled, key: widthPinKey });
  browserResizeContextRef.current = { enabled: browserResizeEnabled, key: widthPinKey };
  const browserResizeRef = React.useRef<{
    startPx: number;
    mode: WorkbenchWidthMode;
    key: string;
  } | null>(null);
  const widthBeforeExpandRef = React.useRef(WORKBENCH_NARROW_WIDTH);
  // hasOutput 短暂变 false（交付目录 reload）时不要立刻钉回 340，否则右栏会
  // 缩小再弹回 580。true 立即生效；false 延迟确认后再收窄。
  const [stableHasOutput, setStableHasOutput] = React.useState(hasOutput);
  React.useEffect(() => {
    if (hasOutput) {
      setStableHasOutput(true);
      return;
    }
    const timer = window.setTimeout(() => setStableHasOutput(false), HAS_OUTPUT_FALSE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [hasOutput]);
  React.useEffect(() => {
    setStableHasOutput(hasOutput);
  }, [widthPinKey]);

  // 非全屏从关到开：无内容 340 / 有待办或文档 580。全屏走 expand → 100%。
  const preferredOpenWidthRef = React.useRef(stableHasOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_EMPTY_WIDTH);
  preferredOpenWidthRef.current = stableHasOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_EMPTY_WIDTH;
  const resizeAnimRef = React.useRef<number | null>(null);
  // 用 nonce 驱动「已非全屏时仍要消费 pending」——setWorkbenchExpanded(false) 在已是 false 时
  // 不会触发 effect，pending 会卡住并挡住后续 340/580 钉档（无产物右栏停在 580）。
  const [pendingResizeEpoch, setPendingResizeEpoch] = React.useState(0);

  const cancelWorkbenchResizeAnim = React.useCallback(() => {
    if (resizeAnimRef.current !== null) {
      cancelAnimationFrame(resizeAnimRef.current);
      resizeAnimRef.current = null;
    }
  }, []);

  /** 常规像素插值；浏览器放大用百分比，恢复终点随可用宽度变化。 */
  const animateWorkbenchResize = React.useCallback((target: number | "100%" | (() => number), onComplete?: () => void) => {
    const panel = panelRef.current;
    if (!panel) return;
    cancelWorkbenchResizeAnim();
    const size = panel.getSize();
    const start = target === "100%" ? size.asPercentage : size.inPixels;
    const t0 = performance.now();
    const tick = (now: number) => {
      const progress = (now - t0) / WORKBENCH_RESIZE_MS;
      // 同帧 RAF 的时间戳可能早于布局提交后的起点，浏览器动画不能向反方向插值。
      const t = Math.min(1, browserResizeRef.current ? Math.max(0, progress) : progress);
      const eased = 1 - (1 - t) ** 3;
      const end = typeof target === "function" ? target() : target === "100%" ? 100 : target;
      const value = start + (end - start) * eased;
      panel.resize(target === "100%" ? `${value}%` : `${Math.round(value)}px`);
      if (t < 1) {
        resizeAnimRef.current = requestAnimationFrame(tick);
      } else {
        resizeAnimRef.current = null;
        onComplete?.();
      }
    };
    if (typeof target === "number" && Math.abs(target - start) < 2) {
      panel.resize(`${Math.round(target)}px`);
      onComplete?.();
      return;
    }
    resizeAnimRef.current = requestAnimationFrame(tick);
  }, [panelRef, cancelWorkbenchResizeAnim]);

  React.useEffect(() => {
    if (sidePanelOpen || workbenchExpanded) return;
    // 关闭时记住「下一开」档位（有文档 580 / 无文档 340），勿写死 580，
    // 否则空任务退出全屏会落回常规宽。
    widthBeforeExpandRef.current = preferredOpenWidthRef.current;
  }, [sidePanelOpen, workbenchExpanded, stableHasOutput]);

  // 放大态只对挂载中的工作台面板有意义：面板关闭（切会话/新建任务清空
  // sessionId → sidePanelOpen=false）时必须复位，否则 SessionPage 左栏残留
  // opacity-0 + pointer-events-none，主界面（如新建任务草稿）渲染了也不可见。
  React.useEffect(() => {
    if (sidePanelOpen && activeSidePanel === "workbench") return;
    workbenchWidthModeRef.current = "default";
    setWorkbenchExpanded(false);
  }, [sidePanelOpen, activeSidePanel]);

  const commitBrowserPanelWidth = React.useCallback(() => {
    if (suppressWidthCommitRef.current || workbenchExpanded || browserResizeRef.current) return;
    const size = panelRef.current?.getSize();
    if (!size?.inPixels) return;
    // 缩小态只允许落在设计比例附近的可拖区间，避免全屏残留被持久化。
    const next = clampDragWidth(size.inPixels);
    setBrowserPanelWidth(next);
    widthBeforeExpandRef.current = next;
  }, [panelRef, setBrowserPanelWidth, workbenchExpanded]);

  // 放大 → 铺满并收起左菜单；退出全屏 → 回到拖动宽度。非全屏打开用 340/580。
  const pendingWorkbenchResizeRef = React.useRef<WorkbenchWidthMode | null>(null);
  const returnFromExpandRef = React.useRef(false);
  const setWorkbenchWidth = React.useCallback((widthMode: WorkbenchWidthMode) => {
    suppressWidthCommitRef.current = true;
    const { enabled, key } = browserResizeContextRef.current;
    const size = panelRef.current?.getSize();
    if (widthMode === "expand") {
      const rememberWidth = !enabled || !returnFromExpandRef.current;
      returnFromExpandRef.current = true;
      if (rememberWidth && size?.inPixels) {
        widthBeforeExpandRef.current = clampDragWidth(size.inPixels);
      }
    }
    if (enabled && size && (widthMode === "expand" || returnFromExpandRef.current)) {
      cancelWorkbenchResizeAnim();
      browserResizeRef.current = { startPx: size.inPixels, mode: widthMode, key };
      setBrowserRestoring(widthMode === "default");
    }
    pendingWorkbenchResizeRef.current = widthMode;
    setWorkbenchExpanded(widthMode === "expand");
    // expanded 未变时也要推进 epoch，否则 pending 永不消费。
    setPendingResizeEpoch((value) => value + 1);
  }, [panelRef, cancelWorkbenchResizeAnim]);

  React.useLayoutEffect(() => {
    const request = browserResizeRef.current;
    if (!request) return;
    if (!browserResizeEnabled || !sidePanelOpen || activeSidePanel !== "workbench" || request.key !== widthPinKey) {
      cancelWorkbenchResizeAnim();
      browserResizeRef.current = null;
      pendingWorkbenchResizeRef.current = null;
      returnFromExpandRef.current = false;
      suppressWidthCommitRef.current = false;
      setBrowserRestoring(false);
      return;
    }
    if (!pendingWorkbenchResizeRef.current) return;
    pendingWorkbenchResizeRef.current = null;
    const panel = panelRef.current;
    if (!panel) return;
    const restoreTarget = () => {
      // 恢复时左菜单也在展开，终点不能超过当前窗口留给右栏的空间。
      const current = panel.getSize();
      const available = current.inPixels * 100 / current.asPercentage;
      return Math.min(clampDragWidth(widthBeforeExpandRef.current), Math.max(WORKBENCH_NARROW_MIN_WIDTH, available - SESSION_COLUMN_MIN_WIDTH));
    };
    // 约束提交后、绘制前保持起始宽度。
    panel.resize(`${request.startPx}px`);
    animateWorkbenchResize(request.mode === "expand" ? "100%" : restoreTarget, () => {
      browserResizeRef.current = null;
      if (request.mode === "default") returnFromExpandRef.current = false;
      setBrowserRestoring(false);
      suppressWidthCommitRef.current = false;
    });
  }, [browserResizeEnabled, sidePanelOpen, activeSidePanel, widthPinKey, pendingResizeEpoch, panelRef, animateWorkbenchResize, cancelWorkbenchResizeAnim]);

  React.useEffect(() => {
    const widthMode = pendingWorkbenchResizeRef.current;
    if (!widthMode) return;
    pendingWorkbenchResizeRef.current = null;
    const panel = panelRef.current;
    if (!panel) return;

    // 等 minSize 等布局约束提交后再量像素并插值。
    const fromExpand = widthMode === "default" && returnFromExpandRef.current;
    if (widthMode === "default") returnFromExpandRef.current = false;
    const handle = requestAnimationFrame(() => {
      let targetPx = fromExpand
        ? clampDragWidth(widthBeforeExpandRef.current)
        : preferredOpenWidthRef.current;
      if (widthMode === "expand") {
        // 百分比铺满。左栏随后收起时由 preserve-relative-size 跟着变宽，不把收起前的像素宽冻住。
        panel.resize("100%");
        return;
      }
      animateWorkbenchResize(targetPx);
    });
    const timer = window.setTimeout(() => {
      suppressWidthCommitRef.current = false;
    }, WORKBENCH_RESIZE_MS + 80);
    return () => {
      cancelAnimationFrame(handle);
      window.clearTimeout(timer);
    };
  }, [workbenchExpanded, pendingResizeEpoch, panelRef, animateWorkbenchResize]);

  // 左栏开合有 200ms 宽度过渡。过渡结束后再铺一次，避免内容停在菜单原来的位置。
  React.useEffect(() => {
    if (!workbenchExpanded || browserResizeEnabled) return;
    const fit = () => panelRef.current?.resize("100%");
    const frame = requestAnimationFrame(fit);
    const timer = window.setTimeout(fit, 240);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [workbenchExpanded, leftSidebarOpen, panelRef, browserResizeEnabled]);

  /** 把非全屏右栏钉到当前 hasOutput 对应档（340/580）；已接近则跳过。 */
  const pinPreferredOpenWidth = React.useCallback(() => {
    if (browserResizeRef.current) return;
    const panel = panelRef.current;
    if (!panel) return;
    const targetPx = preferredOpenWidthRef.current;
    widthBeforeExpandRef.current = targetPx;
    if (Math.abs(panel.getSize().inPixels - targetPx) <= 8) return;
    suppressWidthCommitRef.current = true;
    animateWorkbenchResize(targetPx);
    window.setTimeout(() => {
      suppressWidthCommitRef.current = false;
    }, WORKBENCH_RESIZE_MS + 80);
  }, [panelRef, animateWorkbenchResize]);

  // 从关闭变为打开且非全屏时定宽：有文档 580，无文档 340。全屏/拖动不走这里。
  // PanelGroup 按固定 id 缓存像素宽：上一任务开过 580 后，无文档任务再开时
  // defaultSize=340 常被缓存盖回 580；首帧若已是 340 会误跳过纠正。打开后强制钉档，并在下一帧再钉一次。
  const wasWorkbenchOpenRef = React.useRef(false);
  React.useEffect(() => {
    const opened = sidePanelOpen && (browserResizeEnabled || !workbenchExpanded) && activeSidePanel === "workbench";
    if (!opened) {
      wasWorkbenchOpenRef.current = false;
      return;
    }
    if (wasWorkbenchOpenRef.current) return;
    wasWorkbenchOpenRef.current = true;
    if (browserResizeRef.current) return;
    // 丢弃卡住的 pending，避免永远挡住钉档。
    pendingWorkbenchResizeRef.current = null;
    let latePinTimer: number | undefined;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      pinPreferredOpenWidth();
      secondFrame = requestAnimationFrame(() => {
        pinPreferredOpenWidth();
        // 部分环境下 PanelGroup 在双 rAF 之后才灌入上一任务缓存宽。
        latePinTimer = window.setTimeout(pinPreferredOpenWidth, 50);
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      if (latePinTimer !== undefined) window.clearTimeout(latePinTimer);
    };
  }, [sidePanelOpen, workbenchExpanded, activeSidePanel, panelRef, pinPreferredOpenWidth, browserResizeEnabled]);

  // 切会话 / hasOutput 变化：右栏可能一直 open，关→开 effect 不跑；按当前档重钉。
  // 不检查 pending——卡住的 pending 曾导致无产物任务一直停在 580。
  React.useEffect(() => {
    if (browserResizeRef.current) return;
    if (!sidePanelOpen || workbenchExpanded || activeSidePanel !== "workbench") return;
    if (!wasWorkbenchOpenRef.current) return;
    let latePinTimer: number | undefined;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      pinPreferredOpenWidth();
      secondFrame = requestAnimationFrame(() => {
        pinPreferredOpenWidth();
        latePinTimer = window.setTimeout(pinPreferredOpenWidth, 50);
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      if (latePinTimer !== undefined) window.clearTimeout(latePinTimer);
    };
  }, [stableHasOutput, widthPinKey, sidePanelOpen, workbenchExpanded, activeSidePanel, pinPreferredOpenWidth, browserResizeEnabled]);

  React.useEffect(() => () => cancelWorkbenchResizeAnim(), [cancelWorkbenchResizeAnim]);
  React.useEffect(() => {
    if (workbenchWidthNonce === 0) return;
    const handle = requestAnimationFrame(() => setWorkbenchWidth(workbenchWidthModeRef.current));
    return () => cancelAnimationFrame(handle);
  }, [workbenchWidthNonce, setWorkbenchWidth]);

  return {
    workbenchExpanded,
    workbenchLayoutExpanded: workbenchExpanded || (browserResizeEnabled && browserRestoring),
    setWorkbenchExpanded,
    workbenchWidthModeRef,
    setWorkbenchWidthNonce,
    commitBrowserPanelWidth,
  };
}
