/**
 * 整页缩放（Cmd/Ctrl +/-/0）的偏好与换算；只服务快捷键，不再是「字体大小」设置的实现。
 *
 * 「字体大小」见 app/lib/font-size.ts（只缩放字号，不改页面缩放）。
 */
// v2：v1 曾被「字号档位」写进整页缩放系数（0.86 / 1 / 1.29），与快捷键 0.1 步进
// 混在同一个值里。字号改为只缩放字号后，整页缩放仅由快捷键写入，换键避免把旧
// 字号值当缩放松读回。
export const FONT_ZOOM_STORAGE_KEY = "openwork.desktop-font-zoom.v2";
export const FONT_ZOOM_BASE_PX = 16;
export const FONT_ZOOM_STEP = 0.1;
export const FONT_ZOOM_MIN = 0.75;
export const FONT_ZOOM_MAX = 1.6;

export type FontZoomShortcutAction = "in" | "out" | "reset";

export function clampFontZoom(value: number): number {
  return Math.min(FONT_ZOOM_MAX, Math.max(FONT_ZOOM_MIN, value));
}

export function normalizeFontZoom(value: number): number {
  return Math.round(clampFontZoom(value) * 100) / 100;
}

export function parseFontZoomShortcut(event: {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): FontZoomShortcutAction | null {
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey) return null;

  if (
    event.code === "Equal" ||
    event.code === "NumpadAdd" ||
    event.key === "+" ||
    event.key === "="
  ) {
    return "in";
  }
  if (
    event.code === "Minus" ||
    event.code === "NumpadSubtract" ||
    event.key === "-" ||
    event.key === "_"
  ) {
    return "out";
  }
  if (event.code === "Digit0" || event.code === "Numpad0" || event.key === "0") {
    return "reset";
  }

  return null;
}

export function readStoredFontZoom(storage: Pick<Storage, "getItem">): number | null {
  try {
    const raw = storage.getItem(FONT_ZOOM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return null;
    return normalizeFontZoom(parsed);
  } catch {
    return null;
  }
}

export function persistFontZoom(storage: Pick<Storage, "setItem">, value: number) {
  try {
    storage.setItem(FONT_ZOOM_STORAGE_KEY, String(value));
  } catch {
    // ignore storage failures
  }
}

/** 桌面缩放不可用时的兜底：写 html 根字号（只影响 rem 单位，不改字体声明的 px）。 */
export function applyFontZoom(rootStyle: Pick<CSSStyleDeclaration, "setProperty">, value: number): number {
  const normalized = normalizeFontZoom(value);
  const px = FONT_ZOOM_BASE_PX * normalized;
  rootStyle.setProperty("--openwork-font-size", `${px}px`);
  return normalized;
}
