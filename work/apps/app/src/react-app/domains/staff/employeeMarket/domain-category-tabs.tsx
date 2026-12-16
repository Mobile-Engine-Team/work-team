/** @jsxImportSource react */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { MyExpandIcon } from "./my-icon";

export interface CategoryOption {
  id: number | string;
  name: string;
}

/** 兜底间距与「更多」按钮宽度（用于测量前的首帧，测量后会被真实值覆盖）。 */
const FALLBACK_GAP = 16;
const FALLBACK_TOGGLE = 36;

interface Measured {
  widths: number[];
  gap: number;
  toggle: number;
}

/** 根据每项宽度、容器可用宽度与水平间距，计算能完整放下的分类数量（不出现半个 item）。 */
function computeVisibleCount(
  widths: number[],
  availableWidth: number,
  gap: number,
): number {
  let used = 0;
  let count = 0;
  for (const width of widths) {
    const next = used === 0 ? width : used + gap + width;
    if (next > availableWidth) break;
    used = next;
    count++;
  }
  return count;
}

/**
 * 领域分类 Tab 栏（对齐原型：圆角标签，选中=蓝色描边+蓝色文字，末尾「更多∨」展开）。
 * 收起状态按容器实际宽度计算可完整显示的项，超出折叠到「更多」，不换行、不显示半个项；
 * 点击展开后换行显示全部。
 */
export function DomainCategoryTabs({
  areas,
  activeId,
  loading,
  onSelect,
}: {
  areas: CategoryOption[];
  activeId: number | string;
  loading?: boolean;
  onSelect: (id: number | string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [measure, setMeasure] = useState<Measured | null>(null);

  const renderTab = useCallback(
    (area: CategoryOption) => (
      <button
        key={area.id}
        type="button"
        onClick={() => onSelect(area.id)}
        className={cn(
          "flex h-8.5 shrink-0 items-center rounded-full border px-3 text-[13px] whitespace-nowrap transition-colors",
          activeId === area.id
            ? "border-[var(--mw-brand)] bg-[var(--mw-surface)] text-[var(--mw-brand)] dark:bg-[var(--staff-card-task-bg-hover)]"
            : "border-[var(--staff-card-divider)] bg-[var(--mw-surface)] text-[var(--staff-card-select-text)] hover:border-[var(--mw-brand)]! dark:bg-[var(--staff-card-bg)] hover:text-[var(--mw-brand)]!",
        )}
      >
        {area.name}
      </button>
    ),
    [activeId, onSelect],
  );

  useLayoutEffect(() => {
    const measureEl = measureRef.current;
    const containerEl = containerRef.current;
    if (!measureEl || !containerEl) return;
    const children = measureEl.children;
    const pillCount = areas.length;
    const widths: number[] = [];
    for (let i = 0; i < pillCount; i++) {
      widths.push((children[i] as HTMLElement).getBoundingClientRect().width);
    }
    // 测量行始终渲染「更多」按钮作为最后一个子元素，保证其宽度可被读
    const toggle = (children[pillCount] as HTMLElement).getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(measureEl).columnGap);
    // 每次 setMeasure 都产生新对象引用，确保即使数值相同也重渲染
    setMeasure({
      widths,
      toggle,
      gap: Number.isFinite(gap) ? gap : FALLBACK_GAP,
    });
    setContainerWidth(containerEl.clientWidth);
  }, [areas]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      setContainerWidth(el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { hasMore, visibleCount } = useMemo(() => {
    if (!measure) return { hasMore: false, visibleCount: areas.length };
    const { widths, gap, toggle } = measure;
    // 先看不预留「更多」时能否全放下
    const allFit = computeVisibleCount(widths, containerWidth, gap) >= areas.length;
    if (allFit) return { hasMore: false, visibleCount: areas.length };
    // 放不下：预留「更多」占位后计算可完整显示的项数
    const available = containerWidth - gap - toggle;
    const count = available > 0 ? computeVisibleCount(widths, available, gap) : 0;
    return { hasMore: true, visibleCount: count };
  }, [areas, containerWidth, measure]);

  const list = hasMore && !expanded ? areas.slice(0, visibleCount) : areas;

  if (loading && areas.length === 0) {
    return (
      <div className="shrink-0 pb-4 text-[13px] leading-[20px] text-[var(--mw-gray-4)]">
        分类加载中...
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative shrink-0 pb-4">
      <div
        className={cn(
          "flex min-w-0 items-center gap-4",
          expanded ? "flex-wrap" : "overflow-hidden",
        )}
      >
        {list.map(renderTab)}
        {hasMore && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--staff-card-divider)] bg-[var(--mw-surface)] text-[var(--staff-card-task-text-1)] transition-colors hover:border-[var(--mw-brand)]! hover:text-[var(--mw-brand)]! dark:bg-[var(--staff-card-bg)]"
          >
            {expanded ? (
              <MyExpandIcon className="size-3.5 rotate-180" />
            ) : (
              <MyExpandIcon className="size-3.5" />
            )}
          </button>
        )}
      </div>
      {/* 隐藏的测量行：始终渲染全部 pill + 「更多」按钮，用于测量真实宽度与间距 */}
      <div
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-4 whitespace-nowrap"
      >
        {areas.map(renderTab)}
        <span className="inline-block h-9 w-9 shrink-0" />
      </div>
    </div>
  );
}
