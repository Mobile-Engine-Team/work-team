/** @jsxImportSource react */
import {
  type AssetRecord,
} from "../shared/assets-api";
import { useAssetInfiniteList, type AssetInfiniteListResult } from "../shared/use-asset-infinite-list";
import { didContentField } from "../shared/did";
import type { SkillInstallEntry } from "../shared/sync-workspace-skills";
import {
  mapAssetMarketDisplay,
} from "./asset-market-fields";
import {
  type SkillConstructionType,
} from "./skill-construction-type";

export type SkillAssetEntry = {
  assetId: string;
  assetName: string;
  description: string;
  category: string;
  tags: string[];
  iconDownloadUrl?: string;
  /** 资产平台配置的基础提示语（接口透传；「试一试」已改为只预填技能胶囊，不再使用）。 */
  prompt?: string;
  /** 列表接口返回的最新版本号（详情接口缺失时详情页回退用）。 */
  latestVersion?: string;
  /** 列表接口 isFeatured=true 时，市场卡片标签行最前展示「精选」。 */
  isFeatured: boolean;
  /** 资产安全认证 DID；空则不展示认证图标。 */
  didContent?: string;
  /** 资产上架状态（reviewing/on_shelf/off_shelf/review_rejected/user_cancel）；卡片标题下机构行展示。 */
  assetStatus?: string;
  createUserName?: string;
  orgName?: string;
  constructionType?: SkillConstructionType;
  businessTypeName?: string;
  usageCount?: number;
  downloadCount?: number;
  sourceChannel?: string;
  createdTime?: string;
  preset: SkillInstallEntry;
};

export {
  formatAssetContactLine,
  formatAssetPublisherLine as formatSkillPublisherLine,
} from "./asset-market-fields";

/** 仅用资产接口字段合成安装条目（技能市场目录用；已安装不依赖本合成）。 */
function synthesizeSkillPreset(record: AssetRecord): SkillInstallEntry {
  const sourceId = record.presetSourceId ?? record.assetId;
  return {
    id: sourceId,
    name: record.assetName,
    category: record.category || "办公协同",
    source: "资产平台",
    description: record.description ?? "",
    trustLevel: record.ownershipType === "official" ? "official" : "third_party",
    allowedTools: [],
    defaultEnabled: false,
    packaged: true,
  };
}

export function mapSkillRecord(record: AssetRecord): SkillAssetEntry {
  const preset = synthesizeSkillPreset(record);
  const tags = (record.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  const display = mapAssetMarketDisplay(record);
  return {
    assetId: record.assetId,
    assetName: record.assetName,
    description: record.description ?? "",
    category: record.category || preset.category,
    tags,
    ...(record.assetStatus ? { assetStatus: record.assetStatus } : {}),
    ...(record.iconDownloadUrl ? { iconDownloadUrl: record.iconDownloadUrl } : {}),
    ...(record.prompt?.trim() ? { prompt: record.prompt.trim() } : {}),
    ...(record.latestVersion?.trim() ? { latestVersion: record.latestVersion.trim() } : {}),
    ...display,
    preset,
  };
}

/** 将接口条目转为技能 Tab 使用的 SkillEntry（展示走接口，安装走 assetId + install-package）。 */
export function skillEntryFromAsset(
  entry: SkillAssetEntry,
): SkillInstallEntry & {
  assetId: string;
  tags: string[];
  iconDownloadUrl?: string;
  prompt?: string;
  latestVersion?: string;
  isFeatured?: boolean;
  didContent?: string;
  assetStatus?: string;
  createUserName?: string;
  orgName?: string;
  constructionType?: SkillConstructionType;
  businessTypeName?: string;
  usageCount?: number;
  downloadCount?: number;
  sourceChannel?: string;
  createdTime?: string;
} {
  return {
    ...entry.preset,
    assetId: entry.assetId,
    name: entry.assetName,
    description: entry.description,
    category: entry.category,
    tags: entry.tags,
    isFeatured: entry.isFeatured,
    ...(entry.iconDownloadUrl ? { iconDownloadUrl: entry.iconDownloadUrl } : {}),
    ...(entry.prompt ? { prompt: entry.prompt } : {}),
    ...(entry.latestVersion ? { latestVersion: entry.latestVersion } : {}),
    ...didContentField(entry.didContent),
    ...(entry.assetStatus ? { assetStatus: entry.assetStatus } : {}),
    ...(entry.createUserName ? { createUserName: entry.createUserName } : {}),
    ...(entry.orgName ? { orgName: entry.orgName } : {}),
    ...(entry.constructionType ? { constructionType: entry.constructionType } : {}),
    ...(entry.businessTypeName ? { businessTypeName: entry.businessTypeName } : {}),
    ...(entry.usageCount !== undefined ? { usageCount: entry.usageCount } : {}),
    ...(entry.downloadCount !== undefined ? { downloadCount: entry.downloadCount } : {}),
    ...(entry.sourceChannel ? { sourceChannel: entry.sourceChannel } : {}),
    ...(entry.createdTime ? { createdTime: entry.createdTime } : {}),
  };
}

/**
 * 技能市场目录走资产列表接口（无限分页；已安装技能不走此接口）。
 */
export function useSkillAssets(options?: { enabled?: boolean; officialOnly?: boolean }): AssetInfiniteListResult<SkillAssetEntry> {
  return useAssetInfiniteList({
    queryKey: ["assets-skill-list"],
    query: {
      keyword: "",
      assetType: "skill",
      ...(options?.officialOnly && { ownershipType: "official", assetStatus: "on_shelf" }),
      terminalType: "MobileWork",
    },
    enabled: options?.enabled ?? true,
    mapRecord: mapSkillRecord,
  });
}
