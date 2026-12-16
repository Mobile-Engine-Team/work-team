import { useEffect, useRef } from "react";

type InfiniteScrollSentinelOptions = {
  onLoadMore: () => void;
  enabled: boolean;
  root?: Element | null;
};

/** 监听底部 sentinel 进入视口时触发 loadMore。 */
export function useInfiniteScrollSentinel({
  onLoadMore,
  enabled,
  root = null,
}: InfiniteScrollSentinelOptions) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !enabled) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMoreRef.current();
        }
      },
      { root, rootMargin: "120px", threshold: 0 },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, root]);

  return sentinelRef;
}
