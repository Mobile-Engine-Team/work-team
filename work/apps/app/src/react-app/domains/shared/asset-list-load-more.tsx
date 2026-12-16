/** @jsxImportSource react */
import { Loader2 } from "lucide-react";

import { useInfiniteScrollSentinel } from "./use-infinite-scroll-sentinel";

type AssetListLoadMoreProps = {
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  /** Kept for call-site compatibility; spacing no longer depends on list size. */
  entryCount: number;
};

export function AssetListLoadMore({
  hasMore,
  loadingMore,
  loadMore,
}: AssetListLoadMoreProps) {
  const sentinelRef = useInfiniteScrollSentinel({
    enabled: hasMore && !loadingMore,
    onLoadMore: loadMore,
  });

  if (!hasMore && !loadingMore) {
    return <div ref={sentinelRef} className="h-px w-full" aria-hidden />;
  }

  if (loadingMore) {
    return (
      <div className="flex flex-col items-center gap-2 py-4">
        <div className="flex items-center gap-2 text-sm text-[var(--mw-gray-3)]">
          <Loader2 className="size-4 animate-spin" />
          加载更多…
        </div>
        <div ref={sentinelRef} className="h-px w-full" aria-hidden />
      </div>
    );
  }

  // hasMore && !loadingMore：仅保留滚动哨兵，不额外占位
  return <div ref={sentinelRef} className="h-px w-full" aria-hidden />;
}
