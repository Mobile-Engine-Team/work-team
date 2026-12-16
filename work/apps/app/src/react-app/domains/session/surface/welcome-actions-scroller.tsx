/** @jsxImportSource react */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import rightArrowSrc from "@/assets/session/right-arrow.svg";
import rightArrowDarkSrc from "@/assets/session/right-arrow-dark.svg";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const SCROLL_DIRECTIONS: readonly (-1 | 1)[] = [-1, 1];

/** 快捷按钮在可用宽度内滚动，边缘提示仅在该方向还有隐藏内容时出现。 */
export function WelcomeActionsScroller({ children, maxWidth }: { children: ReactNode; maxWidth?: string }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;

    const measure = () => {
      const maxScroll = scroller.scrollWidth - scroller.clientWidth;
      const left = maxScroll > 1 && scroller.scrollLeft > 1;
      const right = maxScroll > 1 && scroller.scrollLeft < maxScroll - 1;
      setEdges((previous) => previous.left === left && previous.right === right ? previous : { left, right });
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(content);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  const scroll = (direction: -1 | 1) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollBy({
      left: direction * Math.max(1, scroller.clientWidth - 64),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };

  return (
    <div className="relative mt-[58px] w-full min-w-0" style={{ maxWidth }}>
      <div
        ref={scrollerRef}
        data-welcome-actions-scroll=""
        className="overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div ref={contentRef} className="flex w-max items-center gap-3">
          {children}
        </div>
      </div>
      {SCROLL_DIRECTIONS.map((direction) => {
        const left = direction === -1;
        if (!(left ? edges.left : edges.right)) return null;
        return (
          <div
            key={direction}
            className={cn(
              "pointer-events-none absolute inset-y-0 w-16 from-[var(--mw-home-pane)] from-35% to-transparent",
              left ? "left-0 bg-gradient-to-r" : "right-0 bg-gradient-to-l",
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tabIndex={-1}
              aria-label={t(left ? "welcome.actions_scroll_left" : "welcome.actions_scroll_right")}
              onClick={() => scroll(direction)}
              className={cn(
                "pointer-events-auto absolute top-1/2 size-6 -translate-y-1/2 rounded-full border-0 p-0 hover:bg-transparent",
                left ? "left-0 rotate-180" : "right-0",
              )}
            >
              {/* 浅色资产包含阴影留白；深色资产为 24px，均对齐同一点击区域。 */}
              <img src={rightArrowSrc} alt="" draggable={false} className="pointer-events-none absolute -left-[15px] -top-[11px] size-[54px] max-w-none dark:hidden" />
              <img src={rightArrowDarkSrc} alt="" draggable={false} className="pointer-events-none absolute inset-0 hidden size-6 max-w-none dark:block" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
