import { FONT_SCALE_CSS_VAR } from "./font-scale-css";

/**
 * 「字体大小」偏好的唯一权威定义：档位、承诺字号、缩放系数与持久化。
 *
 * 桌面端与 Web 端都是「只缩放字号」：构建期把字号声明包成
 * `calc(... * var(--mw-font-scale))`（见 app/lib/font-scale-css.ts），运行期这里
 * 只负责写 `--mw-font-scale`，不改页面缩放，也不改间距/布局。
 *
 * 与整页缩放（`openwork.desktop-font-zoom.*`，只服务 Cmd/Ctrl +/- 快捷键）是
 * 两份互不相干的偏好。
 */
export const FONT_SIZE_STORAGE_KEY = "openwork.desktop-font-size.v1";

/** 换算基准：界面正文字号（px）。默认档＝该字号，保持当前观感。 */
export const FONT_SIZE_BASE_PX = 14;

/** 设置页字号档位，与界面文案「小 12 / 默认 14 / 大 18」一一对应。 */
export const FONT_SIZE_TIERS = ["small", "default", "large"] as const;
export type FontSizeTier = (typeof FONT_SIZE_TIERS)[number];

export const FONT_SIZE_DEFAULT_TIER: FontSizeTier = "default";

/** 各档位承诺的正文字号（px）；文案与换算共用这一份定义。 */
export const FONT_SIZE_TIER_PX: Record<FontSizeTier, number> = { small: 12, default: 14, large: 18 };

/** 档位对应的缩放系数：默认档＝1，小＝12/14，大＝18/14（不取整，保证换算回精确字号）。 */
export function fontSizeTierToScale(tier: FontSizeTier): number {
  return FONT_SIZE_TIER_PX[tier] / FONT_SIZE_BASE_PX;
}

export function isFontSizeTier(value: unknown): value is FontSizeTier {
  return typeof value === "string" && (FONT_SIZE_TIERS as readonly string[]).includes(value);
}

export function readStoredFontSizeTier(storage: Pick<Storage, "getItem">): FontSizeTier | null {
  try {
    const raw = storage.getItem(FONT_SIZE_STORAGE_KEY);
    return isFontSizeTier(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function persistFontSizeTier(storage: Pick<Storage, "setItem">, tier: FontSizeTier): void {
  try {
    storage.setItem(FONT_SIZE_STORAGE_KEY, tier);
  } catch {
    // 存储失败不影响本次生效。
  }
}

/** 把档位系数写到根元素；字号声明在构建期已接到该变量上。 */
export function applyFontSizeScale(
  rootStyle: Pick<CSSStyleDeclaration, "setProperty">,
  scale: number,
): number {
  rootStyle.setProperty(FONT_SCALE_CSS_VAR, String(scale));
  return scale;
}
