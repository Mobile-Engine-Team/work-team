import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const overlaySource = readFileSync(resolve(import.meta.dir, "./scroll-overlay.tsx"), "utf8");
const surfaceSource = readFileSync(resolve(import.meta.dir, "./session-surface.tsx"), "utf8");

/**
 * 浮层与消息尾部消耗统计行的位置契约。
 *
 * 覆盖式定位（`absolute bottom-2`）在滚到底时占距容器底 8~46px，而统计行占 16~36px，
 * 20px 高的整行被盖住；改成滚动内容里的 sticky 吸底后，滚到底时浮层落回内容流、与统计行
 * 保持 `mt-3`（12px）间隔。布局无法在无渲染引擎的单测里断言，这里按仓库既有做法钉源码里的
 * 定位契约（同 welcome-hero.test.ts 的 sticky/relative 守卫）。
 */
describe("session scroll overlay keeps its own space at the transcript tail", () => {
  test("浮层用流内吸底定位，不用覆盖式绝对定位", () => {
    expect(overlaySource).toContain(
      'className="pointer-events-none sticky bottom-0 z-30 mt-3 flex translate-y-2 justify-center"',
    );
    expect(overlaySource).not.toContain("absolute bottom-2 left-1/2");
  });

  test("浮层由滚动容器内的消息列渲染，且排在消息列表之后", () => {
    // sticky 吸底的前提：自身处于滚动内容内、唯一的滚动祖先是会话滚动容器。
    const contentColumnIndex = surfaceSource.indexOf("ref={contentRef}");
    const overlayIndex = surfaceSource.indexOf("<SessionScrollOverlay");
    expect(contentColumnIndex).toBeGreaterThan(-1);
    expect(overlayIndex).toBeGreaterThan(contentColumnIndex);
  });

  test("「跳转到开头」在贴顶时隐藏，不依赖 topClippedMessageId", () => {
    expect(overlaySource).toContain(
      "const showJumpToStart = canScroll && !isStreaming && hasTranscript && !isAtTop",
    );
    expect(overlaySource).toContain("const showJumpToLatest = canScroll && !isAtBottom");
    expect(overlaySource).toContain("selectSessionIsAtTop");
    expect(overlaySource).toContain("selectSessionCanScroll");
    expect(overlaySource).not.toContain("selectSessionTopClippedMessageId");
    expect(surfaceSource).toContain("hasTranscript={renderedMessages.length > 0}");
  });

  test("底部半透明遮罩仅在可滚动且未吸底时显示", () => {
    expect(surfaceSource).toContain("showBottomFadeMask");
    expect(surfaceSource).toContain("sessionCanScroll && !sessionStickyBottom");
    expect(surfaceSource).toContain("showBottomFadeMask ? (");
  });
});

