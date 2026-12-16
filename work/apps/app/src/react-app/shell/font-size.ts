import {
  FONT_SIZE_DEFAULT_TIER,
  applyFontSizeScale,
  fontSizeTierToScale,
  persistFontSizeTier,
  readStoredFontSizeTier,
  type FontSizeTier,
} from "../../app/lib/font-size";

type FontSizeApplyDeps = {
  storage: Pick<Storage, "setItem"> | null;
  rootStyle: Pick<CSSStyleDeclaration, "setProperty"> | null;
};

function defaultDeps(): FontSizeApplyDeps {
  return {
    storage: typeof window !== "undefined" ? window.localStorage : null,
    rootStyle: typeof document !== "undefined" ? document.documentElement.style : null,
  };
}

/**
 * 「字体大小」的唯一应用入口：设置页与启动读回共用。
 *
 * 只写 `--mw-font-scale`（字号声明在构建期已接到该变量上），不触发整页缩放，
 * 因此间距、图标与布局尺寸保持不变。
 */
export function applyFontSizePreference(
  tier: FontSizeTier,
  overrides: Partial<FontSizeApplyDeps> = {},
): void {
  const deps = { ...defaultDeps(), ...overrides };
  if (deps.storage) persistFontSizeTier(deps.storage, tier);
  if (deps.rootStyle) applyFontSizeScale(deps.rootStyle, fontSizeTierToScale(tier));
}

/**
 * 启动时读回字号偏好，并在首屏渲染前生效（与 bootstrapTheme 同位置调用，避免
 * 先按默认字号绘制再跳变）。返回实际生效的档位（无存储时回到默认档）。
 */
export function bootstrapFontSizePreference(
  storage: Pick<Storage, "getItem"> | null = typeof window !== "undefined"
    ? window.localStorage
    : null,
  rootStyle: Pick<CSSStyleDeclaration, "setProperty"> | null = typeof document !== "undefined"
    ? document.documentElement.style
    : null,
): FontSizeTier {
  const tier = (storage && readStoredFontSizeTier(storage)) ?? FONT_SIZE_DEFAULT_TIER;
  if (rootStyle) applyFontSizeScale(rootStyle, fontSizeTierToScale(tier));
  return tier;
}
