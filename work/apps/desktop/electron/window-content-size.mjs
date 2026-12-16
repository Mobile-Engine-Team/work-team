// 窗口内容区下限 860×600。右栏展开时宽度下限 930。
// 左栏宽度不计入下限：否则 860+258=1118 正好卡死 SIDEBAR_MIN_WIDTH，
// 窗口无法再缩到 <1118，渲染层「变窄收起菜单」永远触发不了。
// 展开左栏时改由 ensureSidebarDockedContentWidth 加宽窗口。
export const MINIMUM_RENDERER_CONTENT_SIZE = Object.freeze({
  width: 860,
  height: 600,
});
/** 右侧栏展开时，窗口内容区宽度不能再缩到 860。 */
export const RIGHT_PANEL_OPEN_MINIMUM_CONTENT_WIDTH = 930;
/** 左侧菜单栏宽度。展开时窗口至少再宽出这一段。 */
export const SIDEBAR_WIDTH_PX = 258;
export const SIDEBAR_DOCKED_RENDERER_CONTENT_WIDTH = 1118;

/** @type {number} */
let layoutFloorContentWidth = MINIMUM_RENDERER_CONTENT_SIZE.width;
let guideAddsSidebarWidth = false;
/** @type {number} */
let activeMinimumContentWidth = MINIMUM_RENDERER_CONTENT_SIZE.width;
/** @type {number} */
let activeMinimumContentHeight = MINIMUM_RENDERER_CONTENT_SIZE.height;

function readLayoutFloor(input) {
  const rightPanelOpen = input === true || input?.rightPanelOpen === true;
  return rightPanelOpen
    ? RIGHT_PANEL_OPEN_MINIMUM_CONTENT_WIDTH
    : MINIMUM_RENDERER_CONTENT_SIZE.width;
}

function recomputeActiveMinimumContentWidth() {
  activeMinimumContentWidth =
    layoutFloorContentWidth + (guideAddsSidebarWidth ? SIDEBAR_WIDTH_PX : 0);
  return activeMinimumContentWidth;
}

/** 右栏开关切换内容区宽度下限。布尔值或 `{ rightPanelOpen }`；`sidebarOpen` 忽略（不挡变窄收起）。 */
export function setActiveMinimumContentWidth(input) {
  layoutFloorContentWidth = readLayoutFloor(input);
  return recomputeActiveMinimumContentWidth();
}

/**
 * 新手指引进行中：内容区宽度下限叠加左栏宽度（860+258=1118 / 930+258=1188）。
 * 指引结束后传 false 恢复，不影响右栏下限状态。
 */
export function setGuideAddsSidebarWidth(active) {
  guideAddsSidebarWidth = active === true;
  return recomputeActiveMinimumContentWidth();
}

/**
 * 新手指引步骤卡可见时抬高内容区高度下限，避免缩窗裁切步骤框。
 * 传 null / false / 非正数 → 回到默认 600。
 */
export function setActiveMinimumContentHeight(input) {
  if (input == null || input === false) {
    activeMinimumContentHeight = MINIMUM_RENDERER_CONTENT_SIZE.height;
  } else {
    const next = Math.floor(Number(input));
    activeMinimumContentHeight = Number.isFinite(next) && next > 0
      ? Math.max(MINIMUM_RENDERER_CONTENT_SIZE.height, next)
      : MINIMUM_RENDERER_CONTENT_SIZE.height;
  }
  return activeMinimumContentHeight;
}

export function minimumWindowSizeForContent(windowBounds, contentBounds) {
  const frameWidth = Math.max(0, windowBounds.width - contentBounds.width);
  const frameHeight = Math.max(0, windowBounds.height - contentBounds.height);
  return [
    activeMinimumContentWidth + frameWidth,
    activeMinimumContentHeight + frameHeight,
  ];
}

function stableNormalWindow(window) {
  return !(
    window.isMinimized?.() ||
    window.isMaximized?.() ||
    window.isFullScreen?.()
  );
}

function workAreaLimitedMinimumWindowSize(
  windowBounds,
  contentBounds,
  workArea,
  workAreaMargin = 0,
) {
  const minimumSize = minimumWindowSizeForContent(windowBounds, contentBounds);
  if (
    !workArea ||
    !Number.isFinite(workArea.width) ||
    !Number.isFinite(workArea.height) ||
    workArea.width <= 0 ||
    workArea.height <= 0
  ) {
    return minimumSize;
  }
  const margin = Number.isFinite(workAreaMargin)
    ? Math.max(0, Math.floor(workAreaMargin))
    : 0;
  return [
    Math.min(minimumSize[0], Math.max(1, Math.floor(workArea.width) - margin * 2)),
    Math.min(minimumSize[1], Math.max(1, Math.floor(workArea.height) - margin * 2)),
  ];
}

export function clampRendererContentSize([width, height]) {
  return [
    Math.max(activeMinimumContentWidth, width),
    Math.max(activeMinimumContentHeight, height),
  ];
}

export function enforceMinimumRendererContentSize(window, workArea, workAreaMargin = 0) {
  if (!window || window.isDestroyed()) return false;
  if (!stableNormalWindow(window)) return false;

  const windowBounds = window.getBounds();
  const contentBounds = window.getContentBounds();
  const frameWidth = Math.max(0, windowBounds.width - contentBounds.width);
  const frameHeight = Math.max(0, windowBounds.height - contentBounds.height);
  const minimumWindowSize = workAreaLimitedMinimumWindowSize(
    windowBounds,
    contentBounds,
    workArea,
    workAreaMargin,
  );
  window.setMinimumSize(...minimumWindowSize);

  const currentContentSize = window.getContentSize();
  const effectiveMinimumContentSize = [
    Math.max(1, minimumWindowSize[0] - frameWidth),
    Math.max(1, minimumWindowSize[1] - frameHeight),
  ];
  const nextContentSize = [
    Math.max(effectiveMinimumContentSize[0], currentContentSize[0]),
    Math.max(effectiveMinimumContentSize[1], currentContentSize[1]),
  ];
  if (
    currentContentSize[0] === nextContentSize[0] &&
    currentContentSize[1] === nextContentSize[1]
  ) {
    return false;
  }

  window.setContentSize(...nextContentSize);
  return true;
}

export function sidebarDockedRendererContentWidth(zoomFactor) {
  const normalizedZoomFactor = Number.isFinite(zoomFactor) && zoomFactor > 0
    ? zoomFactor
    : 1;
  return Math.ceil(SIDEBAR_DOCKED_RENDERER_CONTENT_WIDTH * normalizedZoomFactor);
}

/**
 * 在当前内容宽度上加宽窗口（非最大化），中间区像素不被新开的栏吃掉。
 * @param {number} addWidthLogicalPx 要追加的逻辑像素（会乘 zoom）
 * @param {number} [floorContentWidthPx] 目标内容宽度下限（已是内容像素，不再乘 zoom）
 */
function growContentWidthBy(window, workArea, addWidthLogicalPx, floorContentWidthPx = 0) {
  if (!window || window.isDestroyed()) {
    return { ok: false, changed: false, contentWidth: null, reason: "window-unavailable" };
  }

  if (window.isMinimized?.()) {
    return { ok: false, changed: false, contentWidth: null, reason: "minimized" };
  }

  const contentBounds = window.getContentBounds();
  const zoomFactor = window.webContents?.getZoomFactor?.();
  const normalizedZoomFactor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const addWidth = Math.ceil(Math.max(0, Number(addWidthLogicalPx) || 0) * normalizedZoomFactor);
  const floorWidth = Math.max(0, Math.floor(Number(floorContentWidthPx) || 0));
  const targetContentWidth = Math.max(contentBounds.width + addWidth, floorWidth);
  if (contentBounds.width >= targetContentWidth) {
    return { ok: true, changed: false, contentWidth: contentBounds.width };
  }
  if (window.isMaximized?.()) {
    return { ok: false, changed: false, contentWidth: contentBounds.width, reason: "maximized" };
  }
  if (window.isFullScreen?.()) {
    return { ok: false, changed: false, contentWidth: contentBounds.width, reason: "fullscreen" };
  }

  const windowBounds = window.getBounds();
  const frameWidth = Math.max(0, windowBounds.width - contentBounds.width);
  const targetWindowWidth = targetContentWidth + frameWidth;
  if (
    !workArea ||
    !Number.isFinite(workArea.x) ||
    !Number.isFinite(workArea.width) ||
    workArea.width < targetWindowWidth
  ) {
    return {
      ok: false,
      changed: false,
      contentWidth: contentBounds.width,
      reason: "insufficient-work-area",
    };
  }

  const leftFrameWidth = Math.min(
    frameWidth,
    Math.max(0, contentBounds.x - windowBounds.x),
  );
  const maximumWindowX = workArea.x + workArea.width - targetWindowWidth;
  const nextWindowX = Math.min(Math.max(windowBounds.x, workArea.x), maximumWindowX);

  window.setContentBounds({
    x: nextWindowX + leftFrameWidth,
    y: contentBounds.y,
    width: targetContentWidth,
    height: contentBounds.height,
  });
  return { ok: true, changed: true, contentWidth: targetContentWidth };
}

export function ensureSidebarDockedContentWidth(window, workArea) {
  // 在当前内容宽度上加上左栏，已有的中间区和右栏像素不被吃掉。
  const zoomFactor = window?.webContents?.getZoomFactor?.();
  return growContentWidthBy(
    window,
    workArea,
    SIDEBAR_WIDTH_PX,
    sidebarDockedRendererContentWidth(zoomFactor),
  );
}

/**
 * 新手指引从折叠左栏打开：只在当前内容宽度上加左栏宽，
 * 不抬到 SIDEBAR_DOCKED（1118）下限，避免宽窗折叠态被额外拉大。
 */
export function ensureGuideSidebarOpenContentWidth(window, workArea) {
  return growContentWidthBy(window, workArea, SIDEBAR_WIDTH_PX);
}

/**
 * 右栏展开时窗口被加宽的内容像素，按窗口记账。
 * 收起右栏时按同一数值回缩，避免「展开→收起」循环把窗口越撑越宽。
 */
const pendingRightPanelGrowth = new WeakMap();

/** 展开右栏时按面板宽度加宽窗口，左侧会话列保持原像素宽；加宽量记入 `pendingRightPanelGrowth`。 */
export function ensureRightPanelOpenContentWidth(window, workArea, panelWidthPx) {
  const contentWidthBefore = window && !window.isDestroyed?.()
    ? window.getContentBounds().width
    : Number.NaN;
  const result = growContentWidthBy(window, workArea, panelWidthPx);
  if (
    result.ok &&
    result.changed &&
    Number.isFinite(result.contentWidth) &&
    Number.isFinite(contentWidthBefore)
  ) {
    pendingRightPanelGrowth.set(
      window,
      (pendingRightPanelGrowth.get(window) ?? 0) + (result.contentWidth - contentWidthBefore),
    );
  }
  return result;
}

/**
 * 收起右栏时回缩此前为开栏加宽的宽度。无记录、已最大化/全屏/最小化时不动，
 * 且不会把内容区缩到常规下限 860 以下。
 */
export function restoreRightPanelClosedContentWidth(window) {
  if (!window || window.isDestroyed?.()) {
    return { ok: false, changed: false, contentWidth: null, reason: "window-unavailable" };
  }

  const grownWidth = pendingRightPanelGrowth.get(window) ?? 0;
  pendingRightPanelGrowth.delete(window);

  if (window.isMinimized?.()) {
    return { ok: false, changed: false, contentWidth: null, reason: "minimized" };
  }
  if (window.isMaximized?.()) {
    return { ok: false, changed: false, contentWidth: null, reason: "maximized" };
  }
  if (window.isFullScreen?.()) {
    return { ok: false, changed: false, contentWidth: null, reason: "fullscreen" };
  }

  const contentBounds = window.getContentBounds();
  const targetContentWidth = Math.max(
    MINIMUM_RENDERER_CONTENT_SIZE.width,
    contentBounds.width - Math.max(0, grownWidth),
  );
  if (grownWidth <= 0 || contentBounds.width <= targetContentWidth) {
    return { ok: true, changed: false, contentWidth: contentBounds.width };
  }

  window.setContentBounds({
    x: contentBounds.x,
    y: contentBounds.y,
    width: targetContentWidth,
    height: contentBounds.height,
  });
  return { ok: true, changed: true, contentWidth: targetContentWidth };
}
