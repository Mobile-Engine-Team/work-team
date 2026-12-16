import { isElectronRuntime } from "@/app/utils";

export function getElectronBrowser() {
  if (!isElectronRuntime()) {
    return null;
  }

  return window.__MOBILEWORK_ELECTRON__?.browser ?? null;
}

// The renderer uses Electron's webContents.setZoomFactor, which scales the page
// so getBoundingClientRect() / innerWidth report CSS pixels DIVIDED by the zoom
// factor (e.g. at zoom 1.5 a 1180 DIP window measures ~786). WebContentsView
// bounds, however, are in window device-independent pixels. So renderer rects
// must be multiplied back by the zoom factor to land in the native coordinate
// space. At zoom = 1 this is the identity.
function getZoomFactor() {
  const zoom = window.__MOBILEWORK_ZOOM_FACTOR__;
  return typeof zoom === "number" && zoom > 0 ? zoom : 1;
}

export function getNativeMenuBounds(
  el: HTMLElement,
  size: { width: number; height: number },
  offset: { x?: number; y?: number } = {},
) {
  const zoom = getZoomFactor();
  const rect = el.getBoundingClientRect();
  const offsetX = offset.x ?? 0;
  const offsetY = offset.y ?? 8;
  return {
    x: Math.round((rect.left + offsetX) * zoom),
    y: Math.round((rect.bottom + offsetY) * zoom),
    width: Math.round(size.width * zoom),
    height: Math.round(size.height * zoom),
  };
}

export function getNativeMenuPoint(
  el: HTMLElement | null,
  point?: { clientX: number; clientY: number },
) {
  const zoom = getZoomFactor();

  if (point) {
    return {
      x: Math.round(point.clientX * zoom),
      y: Math.round(point.clientY * zoom),
    };
  }

  if (!el) {
    return undefined;
  }

  const rect = el.getBoundingClientRect();

  return {
    x: Math.round((rect.left + 8) * zoom),
    y: Math.round((rect.bottom + 4) * zoom),
  };
}

export function computeBounds(el: HTMLElement) {
  // Scale each edge to native DIP, then derive width/height from the rounded
  // edges so the far edge has no sub-pixel seam at any zoom level.
  const rect = el.getBoundingClientRect();
  const zoom = getZoomFactor();
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);

  return {
    x,
    y,
    width: Math.round(rect.right * zoom) - x,
    height: Math.round(rect.bottom * zoom) - y,
  };
}

export function sameBounds(
  left: { x: number; y: number; width: number; height: number } | null,
  right: { x: number; y: number; width: number; height: number },
) {
  return Boolean(
    left &&
      left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height,
  );
}

export function hasNativeBrowserOccluder() {
  const overlays = document.querySelectorAll(
    [
      '[role="dialog"]',
      '[role="alertdialog"]',
      // Base UI / shadcn 下拉：原生 WebContentsView 会盖住 React 层，打开时需暂时隐藏浏览器。
      '[data-slot="dropdown-menu-content"][data-open]',
      '[role="menu"]',
    ].join(", "),
  );
  for (const overlay of overlays) {
    if (!(overlay instanceof HTMLElement)) {
      continue;
    }

    if (overlay.offsetParent !== null || overlay.getClientRects().length > 0) {
      return true;
    }
  }
  return false;
}
