import type { AssetRecord } from "../shared/assets-api";
import { didContentField } from "../shared/did";
import {
  resolveSkillConstructionType,
  type SkillConstructionType,
} from "./skill-construction-type";

/** 资产平台 `sourceChannel`：技能中台来源，卡片底栏右侧展示中台标。 */
export const ZHONGTAI_SKILL_HUB_CHANNEL = "zhongtai_skill_hub";

export function isZhongtaiSkillHubSource(value: string | undefined): boolean {
  return value?.trim() === ZHONGTAI_SKILL_HUB_CHANNEL;
}

export type AssetMarketDisplayFields = {
  isFeatured: boolean;
  didContent?: string;
  createUserName?: string;
  orgName?: string;
  constructionType?: SkillConstructionType;
  businessTypeName?: string;
  usageCount?: number;
  downloadCount?: number;
  sourceChannel?: string;
  createdTime?: string;
  /** 资产市场态（on_shelf/off_shelf）：市场安装专家卡展示「已上架/已下架」用；
   * 审核态（reviewing 等）走 queryRegisteredAssets，不在此列。 */
  assetStatus?: string;
};

export function optionalAssetText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** 去掉首尾空白和斜杠，避免接口占位 `/` 拼出 `migration//`。 */
export function optionalAssetSegment(value: string | undefined): string | undefined {
  const trimmed = optionalAssetText(value);
  if (!trimmed) return undefined;
  const stripped = trimmed.replace(/^\/+|\/+$/g, "").trim();
  return stripped ? stripped : undefined;
}

export function optionalAssetCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.max(0, Math.trunc(n));
  }
  return undefined;
}

function orgPathSegments(orgName?: string): string[] {
  const org = optionalAssetSegment(orgName);
  if (!org) return [];
  return org.split(/[/／]/).map((part) => part.trim()).filter((part) => part.length > 0);
}

/** 卡片标题下一行只展示二级机构：取 orgName 路径的第二段，不展示作者人名。仅一段时回退该段。 */
export function formatAssetPublisherLine(orgName?: string): string | undefined {
  const parts = orgPathSegments(orgName);
  if (parts.length === 0) return undefined;
  return parts[1] ?? parts[0];
}

/** 详情页完整联系信息：人名/完整机构路径；缺一则只展示另一项。 */
export function formatAssetContactLine(createUserName?: string, orgName?: string): string | undefined {
  const user = optionalAssetSegment(createUserName);
  const org = optionalAssetSegment(orgName);
  if (user && org) return `${user}/${org}`;
  return user ?? org;
}

/** 资产列表里技能/工具市场卡片共用的展示字段。 */
export function mapAssetMarketDisplay(record: AssetRecord): AssetMarketDisplayFields {
  const createUserName = optionalAssetSegment(record.createUserName);
  const orgName = optionalAssetSegment(record.orgName);
  const constructionType = resolveSkillConstructionType(record.constructionType);
  const businessTypeName = optionalAssetText(record.businessTypeName);
  const usageCount = optionalAssetCount(record.usageCount);
  const downloadCount = optionalAssetCount(record.downloadCount);
  const sourceChannel = optionalAssetText(record.sourceChannel);
  const createdTime = optionalAssetText(record.createdTime) ?? optionalAssetText(record.shelfPublishedAt);
  const assetStatus = optionalAssetText(record.assetStatus);
  return {
    isFeatured: record.isFeatured === true,
    ...didContentField(record.didContent),
    ...(createUserName ? { createUserName } : {}),
    ...(orgName ? { orgName } : {}),
    ...(constructionType ? { constructionType } : {}),
    ...(businessTypeName ? { businessTypeName } : {}),
    ...(usageCount !== undefined ? { usageCount } : {}),
    ...(downloadCount !== undefined ? { downloadCount } : {}),
    ...(sourceChannel ? { sourceChannel } : {}),
    ...(createdTime ? { createdTime } : {}),
    ...(assetStatus ? { assetStatus } : {}),
  };
}
