import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const systemPageSource = readFileSync(new URL("./pages/system.tsx", import.meta.url), "utf8");
const fontSizeSource = readFileSync(new URL("../../../../app/lib/font-size.ts", import.meta.url), "utf8");
const fontScaleCssSource = readFileSync(
  new URL("../../../../app/lib/font-scale-css.ts", import.meta.url),
  "utf8",
);
const entrySource = readFileSync(new URL("../../../../index.react.tsx", import.meta.url), "utf8");
const viteConfigSource = readFileSync(new URL("../../../../../vite.config.ts", import.meta.url), "utf8");

describe("系统设置·字体大小接线", () => {
  test("设置页走只缩放字号的共享入口，不触发整页缩放", () => {
    expect(systemPageSource).toContain("applyFontSizePreference(tier)");
    expect(systemPageSource).toContain("@/react-app/shell/font-size");
    expect(systemPageSource).not.toContain("applyFontZoomPreference");
    expect(systemPageSource).not.toContain("setDesktopZoomFactor");
    expect(systemPageSource).not.toContain("applyFontZoom(");
    expect(systemPageSource).not.toContain("persistFontZoom(");
  });

  test("档位与换算只在 app/lib/font-size.ts 定义一份（设置页不再复制）", () => {
    expect(fontSizeSource).toContain("export const FONT_SIZE_TIERS");
    expect(fontSizeSource).toContain("export const FONT_SIZE_TIER_PX");
    expect(fontSizeSource).toContain("export function fontSizeTierToScale");
    expect(systemPageSource).not.toContain("const FONT_SIZE_SCALES");
    expect(systemPageSource).not.toContain("const FONT_SIZE_TIERS");
  });

  test("滑块标签数值来自档位 px 定义，避免文案与生效值漂移", () => {
    expect(systemPageSource).toContain("FONT_SIZE_TIER_PX.small");
    expect(systemPageSource).toContain("FONT_SIZE_TIER_PX.default");
    expect(systemPageSource).toContain("FONT_SIZE_TIER_PX.large");
  });

  test("字号 CSS 变量由构建期插件接管，并在首屏渲染前读回", () => {
    expect(viteConfigSource).toContain("createFontScalePostcssPlugin");
    expect(viteConfigSource).toContain("css: {");
    expect(fontScaleCssSource).toContain("--mw-font-scale");
    // 逐条 Declaration 访问器修改节点会再次触发自身、无限放大；必须用 OnceExit。
    expect(fontScaleCssSource).toContain("OnceExit");
    expect(fontScaleCssSource).not.toMatch(/^\s+Declaration\s*\(/m);
    // 启动读回必须发生在首屏渲染前，避免先按默认字号画一遍再跳变。
    expect(entrySource).toContain("bootstrapFontSizePreference();");
  });
});
