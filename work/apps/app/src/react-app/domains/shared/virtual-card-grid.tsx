/** @jsxImportSource react */
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import { cn } from "@/lib/utils";

/** 行高估算初值：卡片 h-[195px] + 行距 24px（由行内 pb-6 承载，offsetHeight 计入 padding）。 */
const ROW_ESTIMATE = 195 + 24;

/**
 * 虚拟化卡片网格（大列表专用：技能市场等），列数/卡宽/间距与 CardGrid 完全一致——
 * 每行就是同一个 `.mw-card-grid`（auto-fill 随容器宽自适应列数，420 上限居中），
 * CSS 是列规则的单一事实源；JS 只经隐藏探针读取解析后的列数用于按行分片。
 * 滚动容器取最近的 [data-mw-module-scroll] 祖先（expert-workspace-page 的滚动 div），
 * 接入新调用方前确认祖先带该标记，否则取不到滚动容器、列表不渲染。
 */
export function VirtualCardGrid<T>({
  items,
  renderItem,
  // 6 行（约 1400px）缓冲：太小会被快速滚动追上，露出面板底色（视觉上的"卡白"）。
  overscan = 6,
  className,
}: {
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
  overscan?: number;
  className?: string;
}) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const sizerRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [columnCount, setColumnCount] = useState(2);

  useLayoutEffect(() => {
    setScrollEl(gridRef.current?.closest<HTMLElement>("[data-mw-module-scroll]") ?? null);
    const grid = gridRef.current;
    const sizer = sizerRef.current;
    if (!grid || !sizer) return;
    // auto-fill 的轨道列表在 computed style 里是解析后的像素值，逐空格计数即列数；
    // 容器宽度变化（含视口跨 1440/2112/2304 档位导致 --mw-card-base 变化）时重读。
    const readColumns = () => {
      const count = getComputedStyle(sizer).gridTemplateColumns.split(" ").filter(Boolean).length;
      if (count > 0) setColumnCount(count);
    };
    readColumns();
    const observer = new ResizeObserver(readColumns);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  const rowCount = Math.ceil(items.length / columnCount);
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_ESTIMATE,
    overscan,
  });

  return (
    <div ref={gridRef} className={cn("relative", className)}>
      {/* 列数探针：与行同宽同 class，hidden 后零布局影响；轨道数即当前自适应列数。 */}
      <div
        ref={sizerRef}
        aria-hidden
        className="mw-card-grid pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      />
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="mw-card-grid absolute inset-x-0 top-0 pb-6"
            style={{ transform: `translateY(${row.start}px)` }}
          >
            {items
              .slice(row.index * columnCount, (row.index + 1) * columnCount)
              .map((item, i) => (
                <Fragment key={row.index * columnCount + i}>{renderItem(item)}</Fragment>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}
