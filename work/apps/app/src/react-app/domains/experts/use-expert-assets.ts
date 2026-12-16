/** @jsxImportSource react */

import { useCallback } from "react";
import type { PresetExpert, PresetTeam } from "../auth/mobilework-client";
import { type AssetRecord } from "../shared/assets-api";
import { useAssetInfiniteList } from "../shared/use-asset-infinite-list";
import {
  mapAssetMarketDisplay,
  type AssetMarketDisplayFields,
} from "./asset-market-fields";

export type ExpertAssetEntry = {
  assetId: string;
  assetInfoId?: number;
  assetName: string;
  assetType: string;
  description: string;
  tags: string[];
  /** 资产接口 category（详情/preset 回退）；筛选 pills 用 {@link AssetMarketDisplayFields.businessTypeName}。 */
  category: string;
  latestVersion?: string;
  iconDownloadUrl?: string;
  preset: PresetExpert;
} & AssetMarketDisplayFields;

export type TeamAssetEntry = {
  assetId: string;
  assetInfoId?: number;
  assetName: string;
  assetType: string;
  description: string;
  tags: string[];
  /** 资产接口 category（详情/preset 回退）；筛选 pills 用 {@link AssetMarketDisplayFields.businessTypeName}。 */
  category: string;
  latestVersion?: string;
  iconDownloadUrl?: string;
  preset: PresetTeam;
} & AssetMarketDisplayFields;

/** 仅用资产接口字段合成专家 preset（不再合并本地 listPresetExperts）。 */
function synthesizeExpertPreset(record: AssetRecord): PresetExpert {
  const sourceId = record.presetSourceId ?? record.assetId;
  return {
    id: sourceId,
    name: record.assetName,
    description: record.description ?? "",
    defaultPrompt: record.prompt ?? "",
    tags: record.tags ?? [],
    category: record.category || "other",
    ...(record.iconDownloadUrl ? { avatarSrc: record.iconDownloadUrl } : {}),
    primaryAgentId: sourceId,
  };
}

/** 仅用资产接口字段合成专家团 preset（不再合并本地 listPresetTeams）。 */
function synthesizeTeamPreset(record: AssetRecord): PresetTeam {
  const sourceId = record.presetSourceId ?? record.assetId;
  return {
    slug: sourceId,
    name: record.assetName,
    summary: record.description ?? "",
    defaultPrompt: record.prompt ?? "",
    tags: record.tags ?? [],
    primaryAgentId: sourceId,
    subagents: [],
    memberCount: 0,
    ...(record.iconDownloadUrl ? { avatarSrc: record.iconDownloadUrl } : {}),
  };
}

export function mapExpertRecord(record: AssetRecord): ExpertAssetEntry {
  const preset = synthesizeExpertPreset(record);
  return {
    assetId: record.assetId,
    assetInfoId: record.assetInfoId,
    assetName: record.assetName,
    assetType: record.assetType,
    description: record.description ?? "",
    tags: record.tags ?? [],
    category: record.category || preset.category || "other",
    ...(record.latestVersion?.trim() ? { latestVersion: record.latestVersion.trim() } : {}),
    ...(record.iconDownloadUrl ? { iconDownloadUrl: record.iconDownloadUrl } : {}),
    ...mapAssetMarketDisplay(record),
    preset,
  };
}

export function mapTeamRecord(record: AssetRecord): TeamAssetEntry {
  const preset = synthesizeTeamPreset(record);
  return {
    assetId: record.assetId,
    assetInfoId: record.assetInfoId,
    assetName: record.assetName,
    assetType: record.assetType,
    description: record.description ?? "",
    tags: record.tags ?? [],
    category: record.category || preset.classification?.domain || "other",
    ...(record.latestVersion?.trim() ? { latestVersion: record.latestVersion.trim() } : {}),
    ...(record.iconDownloadUrl ? { iconDownloadUrl: record.iconDownloadUrl } : {}),
    ...mapAssetMarketDisplay(record),
    preset,
  };
}

/**
 * 专家 / 专家团目录走资产列表接口（无限分页）：
 * 进入专家页签即同时请求 assetType=expert 与 assetType=group，
 * 两份数据中 isFeatured=true 的条目汇总到「精选专家/专家团」模块。
 *
 * `catalogLoading`：两路首屏任一未完成。精选区依赖两路汇总，列表也需与之同屏出现，
 * 避免「上面已出精选卡、下面仍转圈」的不同步。
 */
export function useExpertAssets(tab: "experts" | "teams" = "experts"): {
  expertEntries: ExpertAssetEntry[];
  teamEntries: TeamAssetEntry[];
  loading: boolean;
  catalogLoading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  refetch: () => void;
  error: Error | null;
} {
  const expertResult = useAssetInfiniteList({
    queryKey: ["assets-expert-list"],
    query: {
      keyword: "",
      assetType: "expert",
      terminalType: "MobileWork",
    },
    mapRecord: mapExpertRecord,
  });

  const teamResult = useAssetInfiniteList({
    queryKey: ["assets-group-list"],
    query: {
      keyword: "",
      assetType: "group",
      terminalType: "MobileWork",
    },
    mapRecord: mapTeamRecord,
  });

  const active = tab === "experts" ? expertResult : teamResult;

  const refetch = useCallback(() => {
    expertResult.refetch();
    teamResult.refetch();
  }, [expertResult.refetch, teamResult.refetch]);

  return {
    expertEntries: expertResult.entries,
    teamEntries: teamResult.entries,
    loading: active.loading,
    catalogLoading: expertResult.loading || teamResult.loading,
    loadingMore: active.loadingMore,
    hasMore: active.hasMore,
    loadMore: active.loadMore,
    // 精选依赖两路：任一路失败都提示，重试时两路一起刷。
    refetch,
    error: expertResult.error ?? teamResult.error,
  };
}
