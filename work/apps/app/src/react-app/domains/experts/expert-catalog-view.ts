/**
 * 统一专家存储 catalog 的纯视图逻辑（不触 IPC / React，便于 bun test 单测）：
 * - catalog 条目 → PendingExpert 召唤映射（packageInstalled 语义：包已在全局池，
 *   发送路径退化为纯选择——不重装、不 reload，见 pending-expert-send.ts）。
 * - 资产市场卡片 ↔ catalog 条目的「已安装」匹配。
 * - Composer 专家选择浮层的最近召唤合并与搜索过滤。
 */

import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import { recentExpertIdentityKeys } from "./expert-handoff";
import type { ExpertPackageSource, PendingExpert } from "./expert-handoff";

/**
 * catalog 条目的候选身份键 —— 可用性匹配台账侧的单一口径（「最近召唤」的已安装
 * 台账与在架台账都从这里取键）。市场召唤的资产专家以平台资产号登记（id/slug/
 * assetId 同号）、agentId 只是运行时主 agent：键集必须覆盖 slug/id/name/
 * primaryAgentId/assetId 全部候选，漏掉 primaryAgentId/assetId 就会把可用条目
 * 误判为不可用剔除。与 MRU 侧 recentExpertIdentityKeys 对称（二者键集必须能对上）。
 */
export function expertCatalogIdentityKeys(entry: {
  id: string;
  slug?: string;
  name: string;
  primaryAgentId?: string;
  assetId?: string;
}): string[] {
  const keys = [entry.id, entry.slug, entry.name, entry.primaryAgentId, entry.assetId];
  const seen = new Set<string>();
  for (const key of keys) {
    const trimmed = key?.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** catalog 召唤走 packageInstalled 语义：包已在全局 agents 池，本地存储 schema 不变。
 * personal 条目来自「我的专家」，packageSource 保持 my-experts（会话绑定口径一致）。 */
export function catalogEntryToPendingExpert(entry: ExpertCatalogEntryView): PendingExpert {
  const packageSource: ExpertPackageSource = entry.kind === "personal" ? "my-experts" : "preset";
  const base = {
    kind: entry.packageType,
    id: entry.id,
    name: entry.name,
    agentId: entry.primaryAgentId,
    packageSource,
    packageInstalled: true,
    ...(entry.assetId ? { assetId: entry.assetId } : {}),
  };
  return entry.packageType === "team"
    ? {
        ...base,
        teamSlug: entry.slug,
        ...(entry.subagentIds?.length ? { memberIds: entry.subagentIds } : {}),
      }
    : { ...base, expertSlug: entry.slug };
}

/**
 * 资产市场卡片匹配 catalog 条目：资产条目按 assetId 精确匹配；内置 preset
 * （无 assetId 的记录）按 slug 回退匹配。
 */
export function findCatalogEntryForAsset(
  entries: ExpertCatalogEntryView[],
  assetId: string,
  slug: string,
): ExpertCatalogEntryView | null {
  const normalizedAssetId = assetId.trim();
  if (normalizedAssetId) {
    const byAssetId = entries.find(
      (entry) => entry.assetId?.trim() === normalizedAssetId,
    );
    if (byAssetId) return byAssetId;
  }
  const normalizedSlug = slug.trim();
  if (!normalizedSlug) return null;
  return entries.find((entry) => entry.slug === normalizedSlug) ?? null;
}

/** 与市场卡片「已安装」同一套匹配：只收当前市场列表里能对上 catalog 的资产。 */
export function findInstalledMarketAssets<T extends { assetId: string }>(
  catalog: ExpertCatalogEntryView[],
  assets: T[],
  slugOf: (asset: T) => string,
): Array<{ asset: T; catalogEntry: ExpertCatalogEntryView }> {
  const matched: Array<{ asset: T; catalogEntry: ExpertCatalogEntryView }> = [];
  for (const asset of assets) {
    const catalogEntry = findCatalogEntryForAsset(catalog, asset.assetId, slugOf(asset));
    if (catalogEntry) matched.push({ asset, catalogEntry });
  }
  return matched;
}

/** 浮层只呈现「最近召唤」：专家与数智员工共用一份列表，最多 3 条。 */
export const EXPERT_PICKER_RECENT_LIMIT = 3;

function matchesName(name: string, query: string): boolean {
  if (!query) return true;
  return name.toLowerCase().includes(query);
}

/**
 * 「最近召唤」记录 → 它在本机 catalog 里的条目（渲染侧按需取头像的定位来源）。
 *
 * 同一条记录会从多个召唤入口写入，各入口的 id/slug 口径不同（例如市场召唤把资产号写进了
 * expertSlug），所以不能只比 slug；改用与可用性台账同一套身份键求交集：两边任意一个字段
 * 相同即算同一专家。name 不参与比较（名字会重名，两个同名专家会互相取错头像）。
 *
 * 只服务头像取图。MRU 的 memberIds 回填（会上报平台）另走 slug 精确匹配，口径更严：
 * 头像错了只是视觉问题，成员清单错了会沉淀进 localStorage 并上报。
 *
 * 找不到返回 undefined（例如本机未安装、catalog 还没加载），调用方按「无条目」降级。
 */
export function findCatalogEntryForPreset(
  preset: PendingExpert,
  entries: ExpertCatalogEntryView[],
): ExpertCatalogEntryView | undefined {
  const recentKeys = new Set(recentExpertIdentityKeys(preset));
  return entries.find(
    (entry) =>
      entry.packageType === preset.kind
      && expertCatalogIdentityKeys(entry).some((key) => key !== entry.name && recentKeys.has(key)),
  );
}

/** 合并浮层需要的最小员工字段（避免 experts 域依赖 staff 域类型）。 */
export type ExpertPickerStaff = {
  agentId: string;
  agentSlug: string;
  name: string;
  avatarSrc?: string;
  prompt?: string;
  description?: string;
  installedAt: number;
  lastSummonedAt?: number;
};

/** 数智员工登记项 → 与专家同构的最近召唤记录。 */
function staffToPendingExpert(item: ExpertPickerStaff): PendingExpert {
  return {
    kind: "staff",
    id: `digital-employee:${item.agentId}`,
    name: item.name,
    ...(item.avatarSrc ? { avatarSrc: item.avatarSrc } : {}),
    ...(item.prompt ? { prompt: item.prompt } : {}),
    ...(item.description ? { description: item.description } : {}),
    agentId: item.agentSlug,
    assetId: item.agentId,
    packageSource: "digital-employee",
    packageInstalled: true,
  };
}

/**
 * 专家选择浮层数据：把专家 MRU 与数智员工合并成一份「最近召唤」，
 * 升级前已组装、尚未写入 MRU 的员工按最近召唤时间补在后面。
 * 搜索只过滤这份最近召唤列表；成员清单回填仍查全量 entries。
 */
export function buildExpertPickerRecent(input: {
  entries: ExpertCatalogEntryView[];
  recentSummons: PendingExpert[];
  installedStaff: readonly ExpertPickerStaff[];
  search: string;
}): PendingExpert[] {
  const query = input.search.trim().toLowerCase();
  const staffByAgentId = new Map(input.installedStaff.map((item) => [item.agentId, item]));
  const recentStaffKeys = new Set(
    input.recentSummons
      .filter((preset) => preset.kind === "staff")
      .flatMap((preset) => recentExpertIdentityKeys(preset)),
  );
  const legacyStaff = [...input.installedStaff]
    .filter((item) => !recentStaffKeys.has(item.agentId) && !recentStaffKeys.has(item.agentSlug))
    .sort((a, b) => (b.lastSummonedAt ?? b.installedAt) - (a.lastSummonedAt ?? a.installedAt))
    .map(staffToPendingExpert);

  return [...input.recentSummons, ...legacyStaff]
    .map((preset) => {
      if (preset.kind !== "staff") return preset;
      const item = staffByAgentId.get(preset.assetId ?? "");
      if (!item) return preset;
      // MRU 落盘会剥离头像；数智员工头像/简介/人设按云端 agentId 从登记表补回
      // （自动化保存 expertSummon.prompt、新建任务预填都依赖这份补全）。
      return {
        ...preset,
        ...(preset.avatarSrc || !item.avatarSrc ? {} : { avatarSrc: item.avatarSrc }),
        ...(preset.description || !item.description ? {} : { description: item.description }),
        ...(preset.prompt || !item.prompt ? {} : { prompt: item.prompt }),
      };
    })
    .filter((preset) => matchesName(preset.name, query))
    .map((preset) => {
      if (preset.kind !== "team" || preset.memberIds?.length || !preset.teamSlug) return preset;
      const entry = input.entries.find((item) => item.packageType === "team" && item.slug === preset.teamSlug);
      return entry?.subagentIds?.length ? { ...preset, memberIds: entry.subagentIds } : preset;
    })
    .slice(0, EXPERT_PICKER_RECENT_LIMIT);
}
