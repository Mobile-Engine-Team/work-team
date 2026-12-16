/** @jsxImportSource react */
import { useCallback, useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import {
  ASSET_LIST_PAGE_SIZE,
  assetListQueryOptions,
  assetsApiBaseUrl,
  listAssets,
  nextAssetPageNo,
  type AssetQuery,
  type AssetRecord,
} from "./assets-api";

export type AssetInfiniteListResult<T> = {
  entries: T[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  refetch: () => void;
  error: Error | null;
};

type UseAssetInfiniteListOptions<T> = {
  queryKey: readonly unknown[];
  query: Omit<AssetQuery, "pageNo" | "pageSize">;
  enabled?: boolean;
  mapRecord: (record: AssetRecord) => T;
};

/**
 * 资产目录通用无限分页：首屏 pageNo=1，滑到底部自动请求下一页。
 */
export function useAssetInfiniteList<T>({
  queryKey,
  query,
  enabled = true,
  mapRecord,
}: UseAssetInfiniteListOptions<T>): AssetInfiniteListResult<T> {
  const result = useInfiniteQuery({
    queryKey: [...queryKey, assetsApiBaseUrl(), query],
    ...assetListQueryOptions,
    retry: false,
    enabled,
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      listAssets({
        ...query,
        pageNo: pageParam,
        pageSize: ASSET_LIST_PAGE_SIZE,
      }),
    getNextPageParam: (lastPage) => nextAssetPageNo(lastPage),
  });
  const entries = useMemo(() => {
    const records = result.data?.pages.flatMap((page) => page.data?.records ?? []) ?? [];
    return records.map(mapRecord);
  }, [result.data, mapRecord]);

  // 首屏 isLoading；失败后点「重试」走 isFetching 且尚无成功 data，也要回到整页加载态。
  // 排除 fetchNextPage，避免「加载更多」把整页 loader 拉起来。
  const loading =
    !result.isFetchingNextPage &&
    (result.isLoading || (result.isFetching && result.data == null));
  const loadingMore = result.isFetchingNextPage;
  const hasMore = result.hasNextPage === true;
  const error = result.error instanceof Error ? result.error : null;

  const loadMore = useCallback(() => {
    if (!hasMore || loadingMore) return;
    void result.fetchNextPage();
  }, [hasMore, loadingMore, result.fetchNextPage]);

  const refetch = useCallback(() => {
    void result.refetch();
  }, [result.refetch]);

  return { entries, loading, loadingMore, hasMore, loadMore, refetch, error };
}
