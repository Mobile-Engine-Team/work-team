/**
 * 「字体大小」偏好的 CSS 侧契约（构建期与运行期共用）。
 *
 * 界面字号大量写成固定 px / rem（Tailwind `text-[14px]`、`leading-[22px]`），
 * 直接改 `html` 根字号只会放大 rem 排版、连带改变间距与布局。因此这里在构建期
 * 把字号/行高声明统一包成 `calc(<原值> * var(--mw-font-scale, 1))`：
 *
 * - 运行期只改 `--mw-font-scale` 一个变量，字号按比例变化，布局尺寸不动；
 * - `em` / `%` / `calc()` / `var()` 这类相对值会随父级字号自动缩放，不重复包装；
 * - 被 `font-size` / `line-height` 引用的自定义属性（Tailwind `--text-sm`、
 *   `--mw-sidebar-action-font-size` 等）一并缩放，避免漏掉命名档位。
 *
 * 插件在 Vite（`css.postcss`）里跑，覆盖开发与构建两条链路。
 */

/** 字号偏好 CSS 变量；默认 1 表示不改动，见 app/lib/font-size.ts。 */
export const FONT_SCALE_CSS_VAR = "--mw-font-scale";

/** 与字号默认档一致（默认档系数为 1）。 */
const FONT_SCALE_DEFAULT = 1;

/** 只处理单个长度值；复合值无法简单按比例缩放。 */
const LENGTH_VALUE = /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem)$/i;
const VAR_REFERENCE = /var\(\s*(--[A-Za-z0-9_-]+)/g;

export type FontScaleDeclaration = { prop: string; value: string };

type FontScaleRoot = {
  walkDecls: (visit: (decl: FontScaleDeclaration) => void) => void;
};

function isFontScaleProperty(prop: string): boolean {
  return prop === "font-size" || prop === "line-height";
}

function scaledLength(value: string): string | null {
  const trimmed = value.trim();
  if (!LENGTH_VALUE.test(trimmed)) return null;
  // 已包过一层时保持不变，重复处理（开发态重建/多次编译）不会叠乘。
  if (trimmed.includes(`var(${FONT_SCALE_CSS_VAR}`)) return null;
  return `calc(${trimmed} * var(${FONT_SCALE_CSS_VAR}, ${FONT_SCALE_DEFAULT}))`;
}

/** 收集被字号/行高引用的自定义属性名，供第二遍缩放它们的声明。 */
export function collectFontScaleVariables(
  declarations: Iterable<FontScaleDeclaration>,
): Set<string> {
  const names = new Set<string>();
  for (const decl of declarations) {
    if (!isFontScaleProperty(decl.prop)) continue;
    for (const match of decl.value.matchAll(VAR_REFERENCE)) names.add(match[1]);
  }
  return names;
}

/** 给一条声明算出缩放后的值；不需要缩放的声明返回 null。 */
export function scaleFontDeclaration(
  decl: FontScaleDeclaration,
  fontVariables: ReadonlySet<string>,
): string | null {
  if (!isFontScaleProperty(decl.prop) && !fontVariables.has(decl.prop)) return null;
  return scaledLength(decl.value);
}

/**
 * PostCSS 插件：在样式表完成后遍历声明。放在 `OnceExit` 而不是逐条声明访问器里，
 * 因为访问器修改节点会再次触发自身，形成无限放大。
 */
export function createFontScalePostcssPlugin() {
  return {
    postcssPlugin: "mobilework-font-scale",
    OnceExit(root: FontScaleRoot) {
      const declarations: FontScaleDeclaration[] = [];
      root.walkDecls((decl) => declarations.push(decl));
      const fontVariables = collectFontScaleVariables(declarations);
      for (const decl of declarations) {
        const next = scaleFontDeclaration(decl, fontVariables);
        if (next !== null) decl.value = next;
      }
    },
  };
}
