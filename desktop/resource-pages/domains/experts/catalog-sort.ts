import { isZhongtaiSkillHubSource } from "./asset-market-fields";

/** 市场列表排序：综合 / 最热。 */
export type CatalogSortMode = "comprehensive" | "hot";

export type CatalogSortable = {
  isFeatured?: boolean;
  sourceChannel?: string;
  usageCount?: number;
  downloadCount?: number;
  createdTime?: string;
};

function createdTimeMs(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareCount(left: number | undefined, right: number | undefined): number {
  return (right ?? 0) - (left ?? 0);
}

/** 综合：精选 → 能力中台 → 使用量 → 下载量 → 创建时间，最后保持接口顺序。最热：使用量倒序。 */
export function compareCatalogSort(
  left: CatalogSortable,
  right: CatalogSortable,
  mode: CatalogSortMode,
  leftIndex: number,
  rightIndex: number,
): number {
  if (mode === "hot") {
    return compareCount(left.usageCount, right.usageCount) || leftIndex - rightIndex;
  }
  const featured = Number(Boolean(right.isFeatured)) - Number(Boolean(left.isFeatured));
  if (featured !== 0) return featured;
  const hub = Number(isZhongtaiSkillHubSource(right.sourceChannel))
    - Number(isZhongtaiSkillHubSource(left.sourceChannel));
  if (hub !== 0) return hub;
  return compareCount(left.usageCount, right.usageCount)
    || compareCount(left.downloadCount, right.downloadCount)
    || (createdTimeMs(right.createdTime) - createdTimeMs(left.createdTime))
    || leftIndex - rightIndex;
}

export function sortCatalogEntries<T extends CatalogSortable>(
  entries: readonly T[],
  mode: CatalogSortMode,
): T[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => compareCatalogSort(left.entry, right.entry, mode, left.index, right.index))
    .map((item) => item.entry);
}

/**
 * 已安装页签·综合：按最近一次用户主动获得该技能的时刻（uploadedAt ?? installedAt）
 * 倒序，最新获得优先；市场重装与上传覆盖导入对称上浮。缺时间戳（历史存量）排最后，
 * 其间保持接口顺序。最热模式沿用 sortCatalogEntries（使用量倒序）。
 */
export function sortInstalledCatalogEntries<T extends CatalogSortable>(
  entries: readonly T[],
  mode: CatalogSortMode,
  getAcquiredAtMs: (entry: T) => number | undefined,
): T[] {
  if (mode === "hot") return sortCatalogEntries(entries, mode);
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) =>
      (getAcquiredAtMs(right.entry) ?? 0) - (getAcquiredAtMs(left.entry) ?? 0)
      || left.index - right.index)
    .map((item) => item.entry);
}
