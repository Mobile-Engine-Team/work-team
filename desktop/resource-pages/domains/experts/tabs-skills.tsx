/** @jsxImportSource react */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { Check, ChevronLeft, FilePenLine, FolderOpen, Globe2, MessageSquareWarning, MoreVertical, PackageMinus, Play, Plus, Power, Send, Store, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openSkillFolder, readLocalSkill } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";
import { t } from "@/i18n";

import { MARKET_CARD_MENU_PANEL_SURFACE } from "@/react-app/design-system/composer-dropdown-chrome";
import { BUILTIN_SKILLS, type SkillPreset } from "../shared/builtin-presets";
import { WELCOME_BUILTIN_SKILL_IDS } from "../shared/welcome-builtin-skills";
import { useRegistry } from "../shared/use-registry";
import {
  engineInspectSkillPackage,
  engineInspectMobileWorkSkillCreatorMigration,
  engineInstallSkillPackage,
  engineMigrateLegacyMobileWorkSkillCreator,
  engineRemoveSkill,
  ensureExpertManagerSkill,
  inspectExpertManagerSkill,
  listPresetExperts,
  listPresetTeams,
  listStoreExpertSkillRefs,
  listPresets,
  readScoped,
  type PresetSkill,
} from "../auth/mobilework-client";
import {
  resolveActiveWorkspaceRoot,
  useActiveWorkspaceRoot,
} from "../shared/use-workspace-root";
import {
  assetPackageUserFacingMessage,
  getAssetDetail,
  resolveAssetInstallPackageVersion,
  type AssetDetailData,
} from "../shared/assets-api";
import { installSkillFromAssetPackage } from "./install-skill-from-asset-package";
import { skillEntryFromAsset, useSkillAssets } from "./use-skill-assets";
import {
  AssetStatusBadge,
  MARKET_ASSET_CARD_FRAME_CLASS,
  MarketAssetCardHeader,
  MarketAssetStatsFooter,
  resolveInstalledAssetStatusActions,
} from "./market-asset-card";
import { AssetDidBadge } from "../shared/asset-did-badge";
import { AssetListLoadMore } from "../shared/asset-list-load-more";
import { VirtualCardGrid } from "../shared/virtual-card-grid";
import { firstVisibleDid } from "../shared/did";
import { showAssetLoadRetryToast } from "../shared/asset-load-retry-toast";
import { cancelAssetRegister, queryRegisteredAssets } from "../shared/asset-publish-api";
import { selectAssetDownload, useAssetDownloadStore, type AssetDownloadState } from "./asset-download-store";
import { AssetDownloadProgress } from "./asset-download-progress";
import { useAccountId } from "../auth/auth-provider";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { isPendingSkill, useSkillApplicationState } from "@/react-app/domains/shared/skill-application-query";
import { globalSkillApplicationClient } from "@/react-app/domains/shared/skill-application-client";
import {
  installSkillToEngine,
  isSkillEnabled,
  updateSkillMetadataToEngine,
  type SkillInstallEntry,
} from "../shared/sync-workspace-skills";
import {
  changeSkillEnabled,
  notifySkillRegistryChanged,
} from "../shared/skill-registry-events";
import { applyPendingSkillsNow } from "@/react-app/domains/shared/apply-pending-skills";
import { buildSkillTryoutDraft, setPendingSkillTryoutDraft } from "./skill-tryout-handoff";
import {
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
  stageMobileWorkSkillCreatorHandoff,
} from "./mobilework-skill-creator-handoff";
import { installSystemSkillCloudUpdateOnUseFromBridge } from "./system-skill-usage-update";
import {
  createMobileWorkSkillCreatorPreparationRunner,
  resolveMobileWorkSkillCreatorWorkspace,
  type MobileWorkSkillCreatorPreparationStage,
} from "./mobilework-skill-creator-preparation";
import {
  enableMobileWorkSkillCreatorRuntime,
  isMobileWorkSkillCreatorRegistryEntryEnabled,
  isMobileWorkSkillCreatorRuntimeEnabled,
} from "./mobilework-skill-creator-runtime";
import { CreateSkillModal } from "../skills/create-skill-modal";
import { EditSkillModal } from "../skills/edit-skill-modal";
import { AssetPublishDialog } from "./asset-publish/asset-publish-dialog";
import { AssetOffShelfDialog } from "./asset-publish/off-shelf-dialog";
import { AssetRejectInfoDialog } from "./asset-publish/reject-info-dialog";
import { getSkillContentMd5 } from "./asset-publish/export-skill-package";
import { MwConfirmDialog } from "@/react-app/domains/settings/mobilework/components/mw-confirm-dialog";
import {
  ExpertManagerInstallDialog,
  type ExpertManagerDialogStage,
} from "./expert-manager-install-dialog";
import {
  runExpertManagerInstallation,
  type ExpertManagerPreparationStage,
} from "./expert-manager-preparation";
import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "./expert-manager-handoff";
import { type SkillWorkspaceSubTab } from "./tabs-skills-state";
import {
  MarketAssetAvatar,
  CardButton,
  FilterPills,
  SubTabs,
  TagChip,
  WorkspacePanelLoading,
  WSToggle,
  CatalogSortToggle,
  WorkspaceDownloadProgressRing,
  WORKSPACE_CATALOG_CARD_HOVER_CLASS,
  WORKSPACE_SUBHEAD_OFFSET_CLASS,
} from "./workspace-ui";
import { CardGrid } from "../shared/card-grid";
import { sortCatalogEntries, sortInstalledCatalogEntries, type CatalogSortMode } from "./catalog-sort";
import { useOpenworkStore } from "../../kernel/store";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { canonicalSkillId } from "../shared/skill-id-aliases";
import { filterInstalledTabSkills, isOnDemandCoreSkillId } from "../shared/installed-skill-filter";
import { markSkillOrigin, USER_IMPORT_ORIGIN } from "../shared/skill-origin-marking";
import { managerHandoffNavigationState } from "./manager-composer-handoff";
import { workspaceSessionRoute } from "../../shell/workspace-routes";
import {
  resolveMobileWorkExtensionError,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";
import type { SkillConstructionType } from "./skill-construction-type";

export type SkillEntry = SkillInstallEntry & {
  assetId?: string;
  icon?: string;
  iconDownloadUrl?: string;
  tags?: string[];
  internal?: boolean;
  requiredAtStartup?: boolean;
  /** 资产平台配置的基础提示语（列表/详情接口透传；「试一试」已改为只预填技能胶囊，不再使用）。 */
  prompt?: string;
  /** 列表接口返回的最新版本号（详情页 version 字段的回退值）。 */
  latestVersion?: string;
  /** 列表接口 isFeatured=true：市场卡片标签行最前展示「精选」。 */
  isFeatured?: boolean;
  /** 资产安全认证 DID；空则不展示认证图标。 */
  didContent?: string;
  /** 资产上架状态（reviewing/on_shelf/off_shelf）；卡片标题下机构行展示。 */
  assetStatus?: string;
  /** 已提交发布资产中心（发布成功写入 registry custom；仅"我发布过"的技能携带）。 */
  isRegister?: boolean;
  createUserName?: string;
  orgName?: string;
  constructionType?: SkillConstructionType;
  businessTypeName?: string;
  usageCount?: number;
  downloadCount?: number;
  sourceChannel?: string;
  createdTime?: string;
};

/** Overlay catalog display fields onto an installed skill (local entries do not persist them). */
export function overlaySkillCatalogFields(
  skill: SkillEntry,
  catalogByKey: ReadonlyMap<string, SkillEntry>,
): SkillEntry {
  const catalog = (skill.assetId ? catalogByKey.get(skill.assetId) : undefined)
    ?? catalogByKey.get(skill.id);
  if (!catalog) return skill;
  const didContent = firstVisibleDid(skill.didContent, catalog.didContent);
  return {
    ...skill,
    ...(didContent ? { didContent } : {}),
    ...(!skill.createUserName && catalog.createUserName ? { createUserName: catalog.createUserName } : {}),
    ...(!skill.orgName && catalog.orgName ? { orgName: catalog.orgName } : {}),
    ...(!skill.constructionType && catalog.constructionType ? { constructionType: catalog.constructionType } : {}),
    ...(!skill.businessTypeName && catalog.businessTypeName ? { businessTypeName: catalog.businessTypeName } : {}),
    ...(!skill.sourceChannel && catalog.sourceChannel ? { sourceChannel: catalog.sourceChannel } : {}),
    ...(skill.usageCount === undefined && catalog.usageCount !== undefined ? { usageCount: catalog.usageCount } : {}),
    ...(skill.downloadCount === undefined && catalog.downloadCount !== undefined ? { downloadCount: catalog.downloadCount } : {}),
    ...(!skill.createdTime && catalog.createdTime ? { createdTime: catalog.createdTime } : {}),
    // 精选以市场接口为准：接口明确返回 false 时清掉本地快照里残留的 true（安装时写入
    // registry custom）；接口缺该字段（如仅合并的必装技能条目）视为未知，保留本地值。
    ...(catalog.isFeatured === true
      ? { isFeatured: true }
      : catalog.isFeatured === false
        ? { isFeatured: false }
        : {}),
    ...(!skill.assetStatus && catalog.assetStatus ? { assetStatus: catalog.assetStatus } : {}),
    ...(!skill.assetId && catalog.assetId ? { assetId: catalog.assetId } : {}),
  };
}

/**
 * 抹掉市场维度的展示字段（组织/DID 认证/建设类型/业务类型/来源渠道）。
 * overlaySkillCatalogFields 会按 id 反查，把同名市场资产的这些字段补到本地条目上；
 * 本地上传/创建（含自己上架）的技能不展示它们。清洗判据留在调用点（registry custom
 * 无 assetId 即非市场安装），「已安装技能」卡片与已安装详情页共用这一口径。
 */
export function stripMarketDisplayFields(skill: SkillEntry): SkillEntry {
  return {
    ...skill,
    createUserName: undefined,
    orgName: undefined,
    didContent: undefined,
    constructionType: undefined,
    businessTypeName: undefined,
    sourceChannel: undefined,
  };
}

/** 注册资产中心成功后写入 custom 快照的发布记录字段（随快照一起被安装/编辑流程覆盖时保持）。 */
export type SkillPublishRecord = {
  /** 已提交发布资产中心（注册成功后记录）。 */
  isRegister?: boolean;
  /** 注册入参 assetId（= 发布时 assetName），已安装列表批量刷新审核状态按它查询。 */
  registeredAssetId?: string;
  /** 注册资产列表返回的资产状态（注册成功后查询记录；查询失败时缺省）。 */
  assetStatus?: string;
  /** 注册资产列表返回的资产信息 ID（注册成功后查询记录；查询失败时缺省）。 */
  assetInfoId?: string;
  /** 注册资产列表返回的工单 ID（注册成功后查询记录；查询失败时缺省）。 */
  workOrderId?: string;
  /** 发布时刻技能目录内容指纹（整目录 md5，口径与发布 zip 一致），供"内容是否变更"比对。 */
  contentMd5?: string;
};

type SkillOverride = {
  enabled?: boolean;
  installed?: boolean;
  installFailed?: boolean;
  /** 进入本机时间（epoch ms）：商城安装/上传导入为动作完成时刻；agent 落盘/对话式创建为对账首次发现时刻。供首页技能选择器与已安装技能页签综合排序，不参与分类。 */
  installedAt?: number;
  /** 本地上传导入完成时间（epoch ms），供首页技能选择器与已安装技能页签综合排序，不参与分类。 */
  uploadedAt?: number;
  custom?: SkillEntry & SkillPublishRecord;
  /** 条目层 isRegister 为防御性兼容读取（无已知写入方），删除条件见 isLocalOwnedOverride 的 TODO。 */
  isRegister?: boolean;
};
export type SkillOverrides = Record<string, SkillOverride>;
const MARKET_TOAST_MS = 3000;
const MARKET_LOAD_ERROR_TOAST_ID = "skills-market-load-error";
const SKILL_INSTALL_ERROR_TOAST_ID = "skills-install-error";

type SystemSkillDialogState = {
  skill: SkillEntry;
  stage: ExpertManagerDialogStage;
  presentation?: MobileWorkError;
  errorStage?: ExpertManagerPreparationStage;
};

type SkillDetailState = {
  skill: SkillEntry;
  /** 资产详情接口返回；加载失败时为 null，页面回退展示列表字段。 */
  data: AssetDetailData | null;
  loading: boolean;
  /** 已安装技能详情页（内容来自本地 SKILL.md，而非资产接口）。 */
  installedView?: boolean;
  /** 本地 SKILL.md 原文；读取失败时为 null，页面回退展示列表字段。 */
  localContent?: string | null;
};

/** 解析本地 SKILL.md：拆出 `---` 包裹的 frontmatter 键值与正文。 */
export function parseSkillMarkdown(content: string): { meta: Record<string, string>; body: string } {
  const meta: Record<string, string> = {};
  let body = content;
  const fenced = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (fenced) {
    body = content.slice(fenced[0].length);
    for (const line of fenced[1].split("\n")) {
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (key) meta[key] = value;
    }
  }
  return { meta, body: body.trim() };
}

/** Markdown 正文转纯文本展示：去掉标题/加粗/链接/代码/表格等标记，保留换行与列表文字。 */
export function markdownBodyToPlainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*\|(.+)\|\s*$/gm, (_line, cells: string) => cells.split("|").map((cell) => cell.trim()).join("  "))
    .replace(/^\s*[:\- ]{3,}\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 从 Markdown 正文拆出首个标题行（优先 `#` 标题，否则首行非空文本）与剩余正文。
 * 详情页「正文」字段的 label 用 title，value 用 rest 的纯文本。
 * 无 `#` 标题的单行正文整体作为 rest 返回（title 留空），否则正文会只剩标题、没有内容。
 */
export function splitMarkdownBodyTitle(markdown: string): { title: string; rest: string } {
  const trimmed = markdown.trim();
  if (!trimmed) return { title: "", rest: "" };
  const headingMatch = trimmed.match(/^#{1,6}\s+([^\n]+)\r?\n?/);
  if (headingMatch) {
    return {
      title: headingMatch[1].trim().replace(/\s+#+\s*$/, ""),
      rest: trimmed.slice(headingMatch[0].length).trim(),
    };
  }
  const firstNl = trimmed.search(/\r?\n/);
  if (firstNl < 0) return { title: "", rest: trimmed };
  return {
    title: trimmed.slice(0, firstNl).trim(),
    rest: trimmed.slice(firstNl).trim(),
  };
}

export function requiredSystemSkillEntry(skill: PresetSkill): SkillEntry {
  return {
    id: skill.id,
    name: skill.name,
    category: skill.category || t("skills.category_dev_tools"),
    source: t("skills.required_system_source"),
    description: skill.description || t("skills.required_system_desc"),
    trustLevel: skill.trustLevel || "official",
    allowedTools: skill.allowedTools || [],
    defaultEnabled: true,
    packaged: skill.packaged,
    icon: skill.icon,
    internal: skill.internal,
    requiredAtStartup: skill.requiredAtStartup,
    tags: [t("skills.required_system_tag"), skill.category || t("skills.category_dev_tools")],
  };
}

function bundledPresetSkillEntry(skill: PresetSkill): SkillEntry {
  const category = skill.category || t("skills.category_dev_tools");
  return {
    id: skill.id,
    name: skill.name,
    category,
    source: "MobileWork 内置",
    description: skill.description || "由 MobileWork 提供的内置技能。",
    trustLevel: skill.trustLevel || "official",
    allowedTools: skill.allowedTools || [],
    defaultEnabled: skill.defaultEnabled === true,
    packaged: skill.packaged,
    content: skill.content,
    icon: skill.icon,
    internal: skill.internal,
    requiredAtStartup: skill.requiredAtStartup,
    tags: [category],
  };
}

export function onDemandCoreSkillEntries(skills: readonly PresetSkill[]): SkillEntry[] {
  return skills
    .filter((skill) => isOnDemandCoreSkillId(skill.id))
    .map(bundledPresetSkillEntry);
}

export function mergeMarketplaceSkills(
  assetSkills: SkillEntry[],
  requiredSystemSkills: SkillEntry[],
): SkillEntry[] {
  const systemById = new Map(requiredSystemSkills.map((skill) => [skill.id, skill]));
  return dedupeMarketplaceSkills(
    assetSkills.map((skill) => enrichMarketSkillWithSystemPolicy(skill, systemById.get(skill.id))),
  );
}

/** 资产接口可能返回同一逻辑技能的多条记录；市场按逻辑技能 id 只展示一张卡片。 */
export function dedupeMarketplaceSkills(skills: SkillEntry[]): SkillEntry[] {
  const seen = new Set<string>();
  return skills.filter((skill) => {
    const key = skill.id.trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 技能市场条目仅来自资产接口；若命中本地系统必需技能，仅补充安装策略元数据，不注入额外卡片。 */
export function enrichMarketSkillWithSystemPolicy(
  skill: SkillEntry,
  systemSkill?: SkillEntry,
): SkillEntry {
  if (!systemSkill) return skill;
  return {
    ...skill,
    requiredAtStartup: true,
    internal: systemSkill.internal,
    tags: skill.tags && skill.tags.length > 0 ? skill.tags : systemSkill.tags,
  };
}

function skillActionErrorMessage(error: unknown): string {
  return assetPackageUserFacingMessage(error) || "技能操作失败";
}

/** 技能市场相关错误：顶部居中红色错误 toast，展示接口 msg，几秒后自动消失。 */
function showMarketError(message: string): void {
  const text = message.trim();
  if (!text) return;
  toast.error(text, { duration: MARKET_TOAST_MS, position: "top-center" });
}

export function runSkillAction(action: () => Promise<void>, onError: (message: string) => void): void {
  try {
    action().catch((error: unknown) => {
      onError(skillActionErrorMessage(error));
    });
  } catch (error) {
    onError(skillActionErrorMessage(error));
  }
}

export function isSkillInstalledForInstalledTab(
  skill: Pick<SkillPreset, "id" | "defaultEnabled">,
  overrides: SkillOverrides,
): boolean {
  const entry = overrides[skill.id];
  return entry?.installed === true || entry?.installFailed === true;
}

export function isMarketplaceSkillInstalled(skill: SkillEntry, overrides: SkillOverrides): boolean {
  return resolveMarketplaceInstalledOverride(skill, overrides) != null;
}

/** 市场卡片「试一试」是否可跳转：按已安装条目（含 assetId 解析出的引擎 id）的开关。 */
export function isMarketplaceSkillTryEnabled(skill: SkillEntry, overrides: SkillOverrides): boolean {
  const resolved = resolveMarketplaceInstalledOverride(skill, overrides);
  if (!resolved) return isSkillEnabled(skill, overrides);
  return isSkillEnabled({ id: resolved.id, defaultEnabled: skill.defaultEnabled }, overrides);
}

/**
 * registry 条目是否属于「本机自有技能」：custom 存在且不带 assetId（市场安装/市场副本的
 * custom 快照必带 assetId），覆盖本地导入（未上架）与自己上架两类——发布记录住在 custom 内
 * （发布流程是唯一写入方），撤回上架只清 isRegister，条目仍属本机自有。
 * 条目层 isRegister 是兼容分支——无法枚举存量 registry.json 的实际形态，宁可多读一处。
 * 判据只有这一份：市场卡片安装态（resolveMarketplaceInstalledOverride）与安装流程
 * （isLocalOwnedSkillId）都走它，不得再各自展开。
 * TODO(2026-09-18): 确认存量数据里没有条目层 isRegister 后，删除该分支与 SkillOverride.isRegister。
 */
function isLocalOwnedOverride(entry: SkillOverride | undefined): boolean {
  return (entry?.custom != null && entry.custom.assetId == null) || entry?.isRegister === true;
}

function resolveMarketplaceInstalledOverride(
  skill: SkillEntry,
  overrides: SkillOverrides,
): { id: string } | null {
  const direct = overrides[skill.id];
  // 市场卡片 id 可能与「本机自有技能」同键（注册入参 assetId = 发布时 assetName，本地导入
  // 的同名技能同理），该条目只代表本地技能本身，不能当作市场副本：市场副本归属只看下面的
  // custom.assetId。
  if ((direct?.installed || direct?.enabled) && !direct.installFailed
    && !isLocalOwnedOverride(direct)) {
    return { id: skill.id };
  }
  if (!skill.assetId) return null;
  // 循环按 custom.assetId 认副本，依赖「用户上架条目的 custom 不带 assetId」这一不变量：
  // 发布流程只写 registeredAssetId/isRegister/contentMd5/assetStatus/assetInfoId/workOrderId，
  // 本地导入还会由 stripMarketOwnershipFields 清掉 assetId，故这里无需再挡用户条目。
  for (const [id, entry] of Object.entries(overrides)) {
    if (
      entry.installed === true &&
      entry.installFailed !== true &&
      entry.custom?.assetId === skill.assetId
    ) {
      return { id };
    }
  }
  return null;
}

/**
 * 市场卡片在本地对应的「市场副本」条目（同名冲突时即后缀目录副本）；未安装返回 null。
 * 必须走 resolveMarketplaceInstalledOverride 这一口径：市场卡片 id = 注册时的 assetName，
 * 与本地自己上架技能同键，且 overlaySkillCatalogFields 会给本地条目补 assetId——按
 * id/assetId 直接反查会命中本地技能，把「已安装技能」的详情错当市场详情打开。
 */
export function resolveMarketCopyEntry(
  skill: SkillEntry,
  overrides: SkillOverrides,
  installedSkills: readonly SkillEntry[],
): SkillEntry | null {
  const copyId = resolveMarketplaceInstalledOverride(skill, overrides)?.id;
  if (!copyId) return null;
  return installedSkills.find((entry) => entry.id === copyId) ?? null;
}

export function usesExpertManagerInstallFlow(
  skill: SkillEntry,
  requiredSystemSkills: { has(id: string): boolean },
): boolean {
  return (
    skill.id === MOBILEWORK_EXPERT_MANAGER_SKILL_ID
    || skill.requiredAtStartup === true
    || requiredSystemSkills.has(skill.id)
  );
}

export function editableSkillForInstalledTab(
  skill: Pick<SkillInstallEntry, "id" | "packaged" | "content">,
  overrides: SkillOverrides,
): SkillPreset | undefined {
  if (skill.packaged || skill.content) return undefined;
  return overrides[skill.id]?.custom;
}

/** 发布资产中心（上架）入口仅用户创建/上传的技能开放：非预置/打包（custom 存在）
 * 且非市场安装（custom 快照无 assetId），首页内置胶囊技能不开放。列表卡片与详情页共用。 */
export function isUserCreatedSkill(skill: SkillEntry, overrides: SkillOverrides): boolean {
  return editableSkillForInstalledTab(skill, overrides) !== undefined
    && !overrides[skill.id]?.custom?.assetId
    && !WELCOME_BUILTIN_SKILL_IDS.has(skill.id);
}

export function isUserImportedSkillId(id: string, overrides: SkillOverrides): boolean {
  return overrides[id]?.custom?.origin === USER_IMPORT_ORIGIN;
}

/**
 * 本地导入同名技能时清洗残留的市场归属字段。卸载市场技能只在 registry 留「墓碑」
 * （installed:false + 原 custom 快照），对账不会重建 custom；不清洗的话，导入后的本地
 * 技能仍按市场安装渲染（发布人/组织/DID 认证/建设类型等），并连带关闭上架入口
 * （isUserCreatedSkill 见 custom.assetId）。发布记录字段
 * （isRegister/registeredAssetId/assetStatus/assetInfoId/workOrderId/contentMd5）
 * 归发布流程所有，必须保留。
 */
export function stripMarketOwnershipFields(
  custom: SkillEntry & SkillPublishRecord,
): SkillEntry & SkillPublishRecord {
  const next: SkillEntry & SkillPublishRecord = {
    ...custom,
    source: "本地安装",
    category: "本地技能",
  };
  delete next.assetId;
  // 来源标记随市场归属一并清洗（导入后由 markSkillOrigin 重新打 user_import，
  // 旧 origin 残留会让 expert/user_import 打标因「显式标记不覆盖」规则失效）。
  delete next.origin;
  delete next.originRef;
  delete next.icon;
  delete next.iconDownloadUrl;
  delete next.tags;
  delete next.isFeatured;
  delete next.didContent;
  delete next.sourceChannel;
  delete next.createUserName;
  delete next.orgName;
  delete next.businessTypeName;
  delete next.constructionType;
  delete next.usageCount;
  delete next.downloadCount;
  delete next.createdTime;
  return next;
}

/**
 * 已发布技能改名后写入 custom.contentMd5 的哨兵指纹：比对候选集要求 contentMd5
 * 存在（[tabs-skills.tsx] unsyncedCandidates 过滤），清空会把技能移出「未同步」检测；
 * 哨兵值永不可能等于真实目录 md5（md5 为 32 位 hex），必然比对失败 → 状态显示
 * 「审批中（未同步）」，提示重新上架（重新上架成功后发布流程写入真实指纹）。
 */
export const STALE_REPUBLISH_FINGERPRINT = "stale-name-changed";

/**
 * 编辑保存后的发布指纹决策：返回编辑后 custom 应携带的 contentMd5（无则不写字段）。
 *
 * contentMd5 是发布时刻的目录指纹，也是「审批中（未同步）」的比对基准——
 * 名称编辑不落盘（frontmatter 修补不改 name 行），指纹比对不变，但下次上架会以新名
 * 注册 assetName，已发布资产的名称元数据随之过期；故名称变化时改写为哨兵指纹
 * （见 STALE_REPUBLISH_FINGERPRINT），让「未同步」提示重新上架。
 * 描述/工具编辑会写盘、指纹自然变化，不走该决策。
 */
export function resolveRepublishFingerprint(
  previousCustom: (SkillEntry & SkillPublishRecord) | undefined,
  updatedName: string,
): string | undefined {
  if (!previousCustom?.contentMd5) return undefined;
  if (previousCustom.name !== updatedName) return STALE_REPUBLISH_FINGERPRINT;
  return previousCustom.contentMd5;
}

function skillBusinessType(skill: SkillEntry): string {
  return skill.businessTypeName?.trim() ?? "";
}

/**
 * 关键词搜索命中判断（不含分类 pills 筛选）：仅检索技能名/创建人/创建机构。
 *
 * 2026-10 产品决策缩窄检索面：描述、来源、标签、业务类型、建设类型不再参与
 * 关键词匹配，只保留上述三项。业务类型仍可通过 FilterPills 精确筛选。
 * 各字段用 \u0000 分隔，避免跨字段子串误命中（如名称尾部 + 创建人首字）。
 */
function skillMatchesQuery(skill: SkillEntry, q: string): boolean {
  if (!q) return true;
  return [skill.name, skill.createUserName ?? "", skill.orgName ?? ""]
    .join("\u0000")
    .toLowerCase()
    .includes(q);
}

export function filterSkillEntries(
  skills: readonly SkillEntry[],
  query: string,
  businessType: string,
): SkillEntry[] {
  const q = query.trim().toLowerCase();
  return skills.filter((skill) => (
    (businessType === "all" || skillBusinessType(skill) === businessType)
    && skillMatchesQuery(skill, q)
  ));
}

/** Resolved through Vite BASE_URL for packaged Electron (file://) and web. */
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
const WS_ICON_BASE = `${ASSET_BASE}expert-workspace-icons/`;

/** public/skill-icons/<file> for a preset skill, or undefined to fall back to the initial tile. */
function skillIconSrc(icon?: string): string | undefined {
  return icon ? `${ASSET_BASE}skill-icons/${icon}` : undefined;
}

function skillDisplayIcon(skill: SkillEntry): string | undefined {
  return skill.iconDownloadUrl ?? skillIconSrc(skill.icon);
}

/**
 * 技能图标：iconDownloadUrl 需 Authorization，不能直接塞 `<img src>`；
 * 鉴权拉取后转 blob URL；公开/本地地址仍直出。
 * 接口无图或拉取失败时回退圆形浅底首字（MasterGo 902:30882）。
 * 已安装且关闭时，缺省头像改为 Gray6 底、Gray4 字（MasterGo 718:24752）。
 */
function SkillAvatarTile({
  skill,
  size = 48,
  muted = false,
}: {
  skill: SkillEntry;
  size?: number;
  /** 关停态：有图叠灰罩；无图改灰底灰字。 */
  muted?: boolean;
}) {
  return (
    <MarketAssetAvatar
      src={skillDisplayIcon(skill)}
      alt={skill.name}
      label={skill.name.slice(0, 1)}
      size={size}
      muted={muted}
    />
  );
}

export function SkillsTabContent({
  query,
  fixedView,
  marketActions,
  registerCreate,
  openCreate,
  onCreateRequestHandled,
  onDetailOpenChange,
}: {
  query: string;
  fixedView?: SkillWorkspaceSubTab;
  marketActions?: (assetId: string) => ReactNode;
  /** Lets the page header dispatch conversational creation or local upload. */
  registerCreate?: (
    open: (mode?: "create" | "upload") => void,
    state?: { busy: boolean },
  ) => void;
  /** One-shot route request from the homepage skill picker. */
  openCreate?: boolean;
  onCreateRequestHandled?: () => void;
  /** 技能详情页打开/关闭时通知父级（父级据此隐藏顶部 专家/技能/工具 头部行）。 */
  onDetailOpenChange?: (open: boolean) => void;
}) {
  const { data: overrides, setKey, updateKey } = useRegistry<SkillOverrides>("skills/registry.json", {});
  const accountId = useAccountId();
  // 技能未生效标识：全局状态，无需工作区维度；徽标挂在已安装卡片上（判据见 shared/skill-application-query.ts）。
  const { pendingSkillIds } = useSkillApplicationState({ client: globalSkillApplicationClient });
  const navigate = useNavigate();
  const workspaceRoot = useActiveWorkspaceRoot();
  const activeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const [selectedSub, setSub] = useState<SkillWorkspaceSubTab>("market");
  const sub = fixedView ?? selectedSub;
  const [tagFilter, setTagFilter] = useState("all");
  const [sortMode, setSortMode] = useState<CatalogSortMode>("comprehensive");
  const [createOpen, setCreateOpen] = useState(false);
  const [mobileWorkSkillCreatorPreparing, setMobileWorkSkillCreatorPreparing] = useState(false);
  const [editSkill, setEditSkill] = useState<SkillPreset | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<SkillEntry | null>(null);
  // 「发布资产中心」弹窗目标（更多操作菜单触发）。
  const [publishTarget, setPublishTarget] = useState<SkillEntry | null>(null);
  // 「下架」确认弹窗目标（更多操作菜单触发，仅 on_shelf 已发布技能可达）。
  const [offShelfTarget, setOffShelfTarget] = useState<SkillEntry | null>(null);
  // 「查看驳回信息」弹窗目标（更多操作菜单触发，仅 rejected 已发布技能可达）。
  const [rejectInfoTarget, setRejectInfoTarget] = useState<SkillEntry | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [onDemandCoreSkills, setOnDemandCoreSkills] = useState<SkillEntry[]>([]);
  // 「新建技能」准备阶段（检查/安装/注册 mobilework-skill-creator）的进度：
  // 顶部细条内联展示，不遮挡列表；失败或跳转前清除。
  const creatorDownload = useAssetDownloadStore((state) =>
    selectAssetDownload(state.downloads, MOBILEWORK_SKILL_CREATOR_SKILL_ID));
  const [requiredSystemSkills, setRequiredSystemSkills] = useState<SkillEntry[]>([]);
  // manifest 预设技能 id 集合（系统必需 + 预置可选），供已安装列表强制隐藏。
  const [presetSkillIds, setPresetSkillIds] = useState<ReadonlySet<string>>(new Set());
  const [systemSkillDialog, setSystemSkillDialog] = useState<SystemSkillDialogState | null>(null);
  const mobileWorkSkillCreatorPreparingRef = useRef(false);
  // 未安装技能卡片点击后进入的详情页；data 来自资产详情接口（版本号取 latestVersion）。
  const [skillDetail, setSkillDetail] = useState<SkillDetailState | null>(null);
  // 安装成功后的页面居中提示（sonner 只能贴边，这里自绘浮层），5 秒自动消失。
  const [installedNotice, setInstalledNotice] = useState<SkillEntry | null>(null);
  useEffect(() => {
    if (!installedNotice) return;
    const timer = window.setTimeout(() => setInstalledNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [installedNotice]);

  // 内置专家/专家团包声明的技能引用（包内 expert.json 的 skills），供已安装列表隐藏随包安装的技能。
  const [bundledExpertSkillIds, setBundledExpertSkillIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    void Promise.all([listPresetExperts(), listPresetTeams(), listStoreExpertSkillRefs()])
      .then(([experts, teams, storeSkillRefs]) => {
        if (cancelled) return;
        const ids = new Set<string>();
        for (const item of [...experts, ...teams]) {
          for (const id of item.skills ?? []) {
            const canonical = canonicalSkillId(id);
            if (canonical) ids.add(canonical);
          }
        }
        // 云端资产统一存储（experts/installed）召唤的专家包同样携带技能，一并隐藏。
        for (const id of storeSkillRefs) {
          const canonical = canonicalSkillId(id);
          if (canonical) ids.add(canonical);
        }
        setBundledExpertSkillIds(ids);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error("[skills] failed to load bundled expert/team skill refs", error);
          setBundledExpertSkillIds(new Set());
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 详情页开关同步给父级：打开时隐藏顶部 tab/搜索行，让「返回全部技能」贴顶。
  useEffect(() => {
    onDetailOpenChange?.(Boolean(skillDetail));
    return () => onDetailOpenChange?.(false);
  }, [skillDetail, onDetailOpenChange]);
  // 技能市场目录仅来自资产列表接口。
  const {
    entries: skillAssetEntries,
    loading: marketLoading,
    loadingMore: marketLoadingMore,
    hasMore: marketHasMore,
    loadMore: loadMoreMarket,
    refetch: refetchMarket,
    error: marketError,
  } = useSkillAssets({ enabled: fixedView !== "installed", officialOnly: fixedView === "market" });

  useEffect(() => {
    void notifySkillRegistryChanged({ accountId });
  }, [accountId]);

  useEffect(() => {
    let cancelled = false;
    void listPresets()
      .then((manifest) => {
        if (cancelled) return;
        setOnDemandCoreSkills(onDemandCoreSkillEntries(manifest.skills));
        setRequiredSystemSkills(
          manifest.skills
            .filter((skill) => skill.requiredAtStartup === true)
            .map(requiredSystemSkillEntry),
        );
        setPresetSkillIds(
          new Set(manifest.skills.map((skill) => canonicalSkillId(skill.id)).filter(Boolean)),
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error("[skills] failed to load bundled preset metadata", error);
          setOnDemandCoreSkills([]);
          setRequiredSystemSkills([]);
          setPresetSkillIds(new Set());
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 已发布技能的本地内容变更检测：当前目录指纹与发布时写入的 custom.contentMd5 比对，
  // 不一致则状态显示"审批中（未同步）"/"已上架（未同步）"。仅覆盖已发布且处于
  // 审批中/已上架状态的技能；指纹缺失（老数据）或计算失败按未修改处理。
  // registry 变化、切页、导入覆盖、窗口回焦时重算（不做文件 watcher：外部改动
  // 通过 contentEpoch bump 显式触发，见下方 effect）。
  const [unsyncedIds, setUnsyncedIds] = useState<ReadonlySet<string>>(new Set());
  const [contentEpoch, setContentEpoch] = useState(0);
  const unsyncedCandidates = useMemo(
    () =>
      Object.entries(overrides)
        .filter(
          ([, override]) =>
            (override.custom?.assetStatus === "reviewing" || override.custom?.assetStatus === "on_shelf") &&
            override.custom?.contentMd5,
        )
        .map(([id, override]) => ({ id, published: override.custom?.contentMd5 ?? "" })),
    [overrides],
  );
  useEffect(() => {
    if (unsyncedCandidates.length === 0) {
      setUnsyncedIds((previous) => (previous.size === 0 ? previous : new Set()));
      return;
    }
    let cancelled = false;
    void Promise.all(
      unsyncedCandidates.map(async ({ id, published }) => {
        try {
          return [id, (await getSkillContentMd5(workspaceRoot, id)) !== published] as const;
        } catch (error) {
          console.warn("[skills] contentMd5 比对失败，按未修改处理", id, error);
          return [id, false] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setUnsyncedIds(new Set(pairs.filter(([, unsynced]) => unsynced).map(([id]) => id)));
    });
    return () => {
      cancelled = true;
    };
  }, [unsyncedCandidates, workspaceRoot, sub, contentEpoch]);

  // 外部改动（打开文件夹编辑 SKILL.md 等）不产生应用内事件：回到窗口（聚焦/重新
  // 可见）时 bump contentEpoch 触发重算；无比对候选时不挂监听。
  useEffect(() => {
    if (unsyncedCandidates.length === 0) return;
    const bump = () => setContentEpoch((epoch) => (epoch + 1));
    const onVisibility = () => {
      if (document.visibilityState === "visible") bump();
    };
    window.addEventListener("focus", bump);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", bump);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [unsyncedCandidates]);

  // 方案 A：切到已安装列表时批量刷新审核状态——收集 isRegister 技能发布时落库的
  // registeredAssetId，一次 queryRegisteredAssets（assetIds 英文逗号分割）拉回最新
  // assetStatus 写回 custom 快照。触发只依赖 sub（候选经 ref 现取，不依赖 overrides），
  // 且仅在状态变化时写入，避免「写入→reload→再触发」循环；查询/写入失败静默保留
  // 旧值，不破坏离线可用性。
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  useEffect(() => {
    if (sub !== "installed") return;
    const candidates = Object.entries(overridesRef.current)
      // 已卸载（installed=false，条目与发布记录仍保留在 registry）不查询。
      .filter(([, o]) => o?.installed !== false && o?.custom?.isRegister === true && o.custom?.registeredAssetId)
      .map(([id, o]) => ({
        id,
        assetId: o.custom?.registeredAssetId ?? "",
        status: o.custom?.assetStatus ?? "",
      }));
    if (candidates.length === 0) return;
    let cancelled = false;
    void queryRegisteredAssets({
      pageNum: 1,
      pageSize: Math.max(200, candidates.length),
      assetIds: candidates.map((c) => c.assetId),
      assetType: "skill",
    })
      .then(async (rows) => {
        if (cancelled) return;
        const statusByAssetId = new Map(rows.map((row) => [row.assetId, row.assetStatus] as const));
        await Promise.all(candidates.map(async ({ id, assetId, status }) => {
          const next = statusByAssetId.get(assetId);
          // 接口无返回/空状态时保留旧快照；与旧值一致时不写，避免无谓 registry 落盘。
          if (!next || next === status) return;
          await updateKey(id, (current) => {
            const custom = current?.custom;
            if (!custom) return current ?? {};
            return { ...current, custom: { ...custom, assetStatus: next } };
          });
        }));
      })
      .catch((error) => {
        console.warn("[skills] failed to refresh registered asset status", error);
      });
    return () => {
      cancelled = true;
    };
  }, [sub, updateKey]);

  // 能力库首屏失败使用页面内重试。有数据时保留分页或刷新失败的提示。
  const inlineMarketError = fixedView === "market" && skillAssetEntries.length === 0;
  useEffect(() => {
    if (sub !== "market" || !marketError || inlineMarketError) return;
    showAssetLoadRetryToast({
      id: MARKET_LOAD_ERROR_TOAST_ID,
      actionLabel: "技能加载",
      error: marketError,
      onRetry: refetchMarket,
    });
    return () => toast.dismiss(MARKET_LOAD_ERROR_TOAST_ID);
  }, [sub, marketError, inlineMarketError, refetchMarket]);

  const requiredSystemById = useMemo(
    () => new Map(requiredSystemSkills.map((skill) => [skill.id, skill])),
    [requiredSystemSkills],
  );

  const marketSkills = useMemo(
    () => mergeMarketplaceSkills(
      skillAssetEntries.map((entry) => skillEntryFromAsset(entry)),
      requiredSystemSkills,
    ),
    [skillAssetEntries, requiredSystemSkills],
  );
  const marketCatalogByKey = useMemo(() => {
    const map = new Map<string, SkillEntry>();
    for (const skill of marketSkills) {
      map.set(skill.id, skill);
      if (skill.assetId) map.set(skill.assetId, skill);
    }
    return map;
  }, [marketSkills]);

  const customSkills = useMemo(
    () => Object.values(overrides)
      .map((o) => o?.custom)
      .filter((s): s is SkillPreset => (
        s !== undefined && canonicalSkillId(s.id) === s.id
      )),
    [overrides],
  );
  // 已安装池：本地预置 + registry 自建/已安装元数据，不依赖资产接口。
  const localSkills = useMemo(() => {
    const byId = new Map<string, SkillEntry>();
    for (const s of [
      ...BUILTIN_SKILLS,
      ...customSkills,
      ...onDemandCoreSkills,
      ...requiredSystemSkills,
    ]) {
      byId.set(s.id, s);
    }
    return Array.from(byId.values());
  }, [onDemandCoreSkills, customSkills, requiredSystemSkills]);

  // 完整安装池保留按需核心技能，供市场安装状态、详情与「试一试」解析真实技能 id。
  const allInstalledSkills = useMemo(
    () => localSkills.filter((s) => isSkillInstalledForInstalledTab(s, overrides)),
    [localSkills, overrides],
  );

  // 按需核心技能不进入「已安装技能」卡片；这里只影响展示，不改变 registry/runtime。
  const installedTabSkills = useMemo(
    () => filterInstalledTabSkills(allInstalledSkills, overrides, {
      presetSkillIds,
      bundledExpertSkillIds,
    }).map((skill) => (
      overlaySkillCatalogFields(skill, marketCatalogByKey)
    )),
    [allInstalledSkills, overrides, presetSkillIds, bundledExpertSkillIds, marketCatalogByKey],
  );

  // 筛选 pills：按接口 businessTypeName 生成（搜索时只保留命中卡片上出现的类型）。
  const tagOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const set = new Set<string>();
    const visibleSkills = sub === "market" ? marketSkills : installedTabSkills;
    for (const skill of visibleSkills) {
      if (!skillMatchesQuery(skill, q)) continue;
      const businessType = skillBusinessType(skill);
      if (businessType) set.add(businessType);
    }
    return [{ key: "all", label: "全部" }, ...[...set].sort().map((businessType) => ({ key: businessType, label: businessType }))];
  }, [sub, marketSkills, installedTabSkills, query]);

  useEffect(() => {
    if (tagFilter !== "all" && !tagOptions.some((opt) => opt.key === tagFilter)) {
      setTagFilter("all");
    }
  }, [tagFilter, tagOptions]);

  const isEnabled = (s: SkillEntry) => isSkillEnabled(s, overrides);

  const showMobileWorkSkillCreatorError = useCallback((message: string) => {
    useAssetDownloadStore.getState().clearDownload(MOBILEWORK_SKILL_CREATOR_SKILL_ID);
    toast.error(t("create_skill.manager_error_title"), {
      description: message,
    });
  }, []);

  // requireEnabled：技能创建器路径要求「已启用」才可用（默认）；本地上传只要求
  // 「列表可见」（installed）——reconcile 的 tombstone 语义刻意在卸载/禁用后
  // 保留 enabled:false（见 reconcile-user-skills 测试），重传不能据此判失败。
  const reconcileAndVerifySkill = useCallback(async (
    id: string,
    options?: { requireEnabled?: boolean },
  ): Promise<void> => {
    await notifySkillRegistryChanged({ accountId });
    const registry = await readScoped<SkillOverrides>(
      accountId,
      "skills/registry.json",
      {},
    );
    if (
      registry[id]?.installed !== true
      || (options?.requireEnabled !== false
        && !isMobileWorkSkillCreatorRegistryEntryEnabled(registry[id]))
    ) {
      throw new Error(`Skill registry did not discover ${id}`);
    }
  }, [accountId]);

  const mobileWorkSkillCreatorDependencies = useCallback((root: string) => ({
    inspect: () => engineInspectSkillPackage(root, MOBILEWORK_SKILL_CREATOR_SKILL_ID),
    inspectMigration: engineInspectMobileWorkSkillCreatorMigration,
    install: (overwrite: boolean) => engineInstallSkillPackage(
      root,
      MOBILEWORK_SKILL_CREATOR_SKILL_ID,
      { overwrite },
    ),
    migrateLegacy: engineMigrateLegacyMobileWorkSkillCreator,
    reconcile: () => reconcileAndVerifySkill(MOBILEWORK_SKILL_CREATOR_SKILL_ID),
  }), [reconcileAndVerifySkill]);

  const showMobileWorkSkillCreatorStage = useCallback((
    stage: MobileWorkSkillCreatorPreparationStage,
  ) => {
    const label = stage === "checking"
      ? t("create_skill.manager_checking")
      : stage === "installing"
        ? t("create_skill.manager_installing")
        : t("create_skill.manager_registering");
    useAssetDownloadStore.getState().setDownload(MOBILEWORK_SKILL_CREATOR_SKILL_ID, {
      phase: stage === "checking" ? "checking" : "installing",
      label: `${t("create_skill.manager_prepare_title")} · ${label}`,
      loaded: null,
      total: null,
    });
  }, []);

  const beginMobileWorkSkillCreator = useCallback(async (): Promise<void> => {
    if (mobileWorkSkillCreatorPreparingRef.current) return;
    const workspaceId = activeWorkspace?.id?.trim() ?? "";
    if (!workspaceId) {
      showMobileWorkSkillCreatorError(t("create_skill.err_no_workspace"));
      return;
    }
    const workspace = await resolveMobileWorkSkillCreatorWorkspace(
      activeWorkspace?.workspaceType,
      workspaceRoot,
      resolveActiveWorkspaceRoot,
    );
    if (!workspace.ok) {
      showMobileWorkSkillCreatorError(t(
        workspace.reason === "remote"
          ? "create_skill.manager_local_only"
          : "create_skill.err_no_workspace",
      ));
      return;
    }

    mobileWorkSkillCreatorPreparingRef.current = true;
    setMobileWorkSkillCreatorPreparing(true);
    try {
      const result = await createMobileWorkSkillCreatorPreparationRunner({
        ...mobileWorkSkillCreatorDependencies(workspace.root),
        runtimeEnabled: () => isMobileWorkSkillCreatorRuntimeEnabled(accountId),
        enableRuntime: () => enableMobileWorkSkillCreatorRuntime(accountId),
        completeHandoff: () => {
          const handoff = stageMobileWorkSkillCreatorHandoff(workspaceId);
          navigate(workspaceSessionRoute(workspaceId), {
            state: managerHandoffNavigationState(handoff),
          });
        },
      })(showMobileWorkSkillCreatorStage);
      if (result.status === "conflict") {
        showMobileWorkSkillCreatorError(t(
          result.valid
            ? "create_skill.manager_conflict_valid"
            : result.legacy
              ? "create_skill.manager_conflict_invalid"
              : "create_skill.manager_conflict_invalid_canonical",
        ));
        return;
      }
      if (result.status === "error") showMobileWorkSkillCreatorError(result.error);
      if (result.status === "ready") {
        // 组 B 云更新通道：使用入口即时比对云端版本，命中即安装（fail-open，
        // 不阻断交接；assetId 未登记时全程短路）。
        void installSystemSkillCloudUpdateOnUseFromBridge(
          MOBILEWORK_SKILL_CREATOR_SKILL_ID,
          workspace.root,
        );
      }
    } finally {
      useAssetDownloadStore.getState().clearDownload(MOBILEWORK_SKILL_CREATOR_SKILL_ID);
      mobileWorkSkillCreatorPreparingRef.current = false;
      setMobileWorkSkillCreatorPreparing(false);
    }
  }, [
    activeWorkspace?.id,
    activeWorkspace?.workspaceType,
    accountId,
    navigate,
    showMobileWorkSkillCreatorError,
    showMobileWorkSkillCreatorStage,
    mobileWorkSkillCreatorDependencies,
    workspaceRoot,
  ]);

  useEffect(() => {
    registerCreate?.(
      (mode = "create") => {
        if (mode === "create") {
          void beginMobileWorkSkillCreator();
          return;
        }
        setCreateOpen(true);
      },
      { busy: mobileWorkSkillCreatorPreparing },
    );
  }, [beginMobileWorkSkillCreator, mobileWorkSkillCreatorPreparing, registerCreate]);

  useEffect(() => {
    if (!openCreate) return;
    onCreateRequestHandled?.();
    void beginMobileWorkSkillCreator();
  }, [beginMobileWorkSkillCreator, onCreateRequestHandled, openCreate]);

  const toggleSkill = (s: SkillEntry, next: boolean) => {
    runSkillAction(
      () => changeSkillEnabled({
        accountId,
        skillId: s.id,
        enabled: next,
        updateKey,
      }),
      (message) => {
        // 开关错误属于本地 registry，仍可用 toast 短暂提示。
        showMarketError(message);
      },
    );
  };

  /**
   * 该 registry 键是否属于「本机自有技能」。市场卡片 id = 资产 id，而注册入参 assetId 就是
   * 发布时的技能名，所以自己上架技能的市场卡片与本机技能同键；本地导入的同名技能同理。
   * 判据复用 isLocalOwnedOverride（与市场卡片安装态同源），不在此再展开。
   */
  const isLocalOwnedSkillId = (id: string) => isLocalOwnedOverride(overrides[id]);

  const installSkill = async (skill: SkillEntry) => {
    if (installingId) return;
    if (usesExpertManagerInstallFlow(skill, requiredSystemById)) {
      const systemSkill = requiredSystemById.get(skill.id);
      setSystemSkillDialog({
        skill: systemSkill ? enrichMarketSkillWithSystemPolicy(skill, systemSkill) : skill,
        stage: "confirm",
      });
      return;
    }
    setInstallingId(skill.id);
    toast.dismiss(SKILL_INSTALL_ERROR_TOAST_ID);
    let registrySaved = false;
    // 目标键被本机自有技能占用时（自己上架或本地导入，市场资产 id 与技能名同键），该键的
    // 条目与发布记录属于用户资产，安装流程只读不写；市场副本结果一律落到引擎返回的后缀键上。
    const targetKeyOwnedByLocal = isLocalOwnedSkillId(skill.id);
    try {
      // 先保存元数据，让新建技能立即可见；引擎失败时保留为可重试状态。
      // 商城安装是用户显式动作：custom 快照打 market 来源标记（打标体系见 skill-origin-marking）。
      if (!targetKeyOwnedByLocal) {
        await setKey(skill.id, { enabled: false, installed: true, installFailed: false, installedAt: Date.now(), custom: { ...skill, origin: "market" } });
        registrySaved = true;
      }

      const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
      if (!root) throw new Error("未找到可用工作区，无法安装技能");

      let installedId = skill.id;
      if (skill.assetId) {
        // 进度写 store（按技能 id），市场卡片渲染进度条，不再弹全屏遮罩。
        const { setDownload, clearDownload } = useAssetDownloadStore.getState();
        setDownload(skill.id, { phase: "downloading", label: "正在下载安装包…", loaded: null, total: null });
        try {
          // 下载版本取详情接口 installPackage.packageVersion（install-package 按它精确
          // 匹配；列表 latestVersion 格式可能不一致，不能直接回传）。
          const version = await resolveAssetInstallPackageVersion(skill.assetId);
          installedId = await installSkillFromAssetPackage(skill.assetId, root, skill, (progress) => {
            setDownload(skill.id, {
              phase: progress.phase,
              label: progress.label,
              loaded: progress.loaded ?? null,
              total: progress.total ?? null,
            });
          }, {
            ...(version ? { version } : {}),
            // 目标键是本机自有技能时，直接声明「按市场副本安装」：引擎改写包内 SKILL.md
            // name 并落到 `name-<hash8>` 后缀目录。不能等引擎报冲突——同内容安装引擎会判
            // 幂等 skip，冲突分支永不触发；其余同名冲突仍按原 skill_already_exists 拒绝。
            ...(targetKeyOwnedByLocal ? { marketMarker: skill.assetId } : {}),
          });
        } finally {
          clearDownload(skill.id);
        }
      } else {
        installedId = await installSkillToEngine(skill, root);
      }

      const installedSkill = installedId === skill.id ? skill : { ...skill, id: installedId };
      // 目标键被本机自有技能占用时只写后缀副本键，同键的本地条目与发布记录（上架图标、
      // 审核状态、撤回入口）归用户资产流程所有，安装流程不得覆盖。
      if (!targetKeyOwnedByLocal || installedId !== skill.id) {
        await setKey(installedId, {
          enabled: true,
          installed: true,
          installFailed: false,
          installedAt: Date.now(),
          custom: { ...installedSkill, origin: "market" },
        });
      }
      if (installedId !== skill.id && !targetKeyOwnedByLocal) {
        await setKey(skill.id, {
          enabled: false,
          installed: false,
          installFailed: false,
          custom: { ...skill, origin: "market" },
        });
      }
      await notifySkillRegistryChanged({ accountId });
      if (skillDetail?.skill.assetId === skill.assetId) {
        setInstalledNotice(installedSkill);
      }
    } catch (error) {
      if (registrySaved) {
        try {
          await setKey(skill.id, {
            enabled: false,
            installed: false,
            installFailed: true,
            custom: { ...skill, origin: "market" },
          });
          await notifySkillRegistryChanged({ accountId });
        } catch {
          // 保留原始安装错误，registry 写入错误由下一次重试再次暴露。
        }
      }
      // 对齐专家召唤：Message「技能安装失败（错误码：XXX），您可以重试。」
      showAssetLoadRetryToast({
        id: SKILL_INSTALL_ERROR_TOAST_ID,
        actionLabel: "技能安装",
        error,
        errorCode: resolveMobileWorkExtensionError(error, "extensionIoFailed").code,
        onRetry: () => {
          void installSkill(skill);
        },
      });
    } finally {
      setInstallingId(null);
    }
  };

  const installRequiredSystemSkill = async (skill: SkillEntry) => {
    setSystemSkillDialog({ skill, stage: "checking" });
    const result = await runExpertManagerInstallation(
      {
        inspect: inspectExpertManagerSkill,
        ensure: ensureExpertManagerSkill,
        reconcileRegistry: async () => {
          await setKey(skill.id, { enabled: true, installed: true });
          await notifySkillRegistryChanged({ accountId });
        },
      },
      (stage) => setSystemSkillDialog({ skill, stage }),
    );
    if (!result.ok) {
      console.error("[expert-manager-install] installation failed", result);
      setSystemSkillDialog({
        skill,
        stage: "error",
        presentation: resolveMobileWorkExtensionError(result),
        errorStage: result.stage,
      });
    }
  };

  // 卸载:从引擎移除 SKILL.md 并在注册表标记 installed:false,使其从「已安装技能」中消失。
  const uninstallSkill = (s: SkillEntry) => {
    runSkillAction(async () => {
      const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
      if (root) await engineRemoveSkill(root, s.id);
      await updateKey(s.id, (current) => ({ ...current, installed: false, enabled: false, installFailed: false }));
      await notifySkillRegistryChanged({ accountId });
      // 从详情页卸载后技能已不存在，返回列表。
      setSkillDetail((current) => (current?.skill.id === s.id ? null : current));
      toast.success("成功卸载1个技能", { duration: MARKET_TOAST_MS, position: "top-center" });
    }, showMarketError);
  };

  // 撤回上架申请：仅审批中（reviewing）状态展示入口；按发布时落盘的 workOrderId 提交取消。
  // 成功 toast 展示服务端 data 文案（如「已取消上架审核」，缺失时兜底 i18n），并整体清理发布
  // 记录（assetStatus 置 user_cancel 作本地痕迹，workOrderId/isRegister/assetInfoId/contentMd5
  // 删除）——撤回即回到未发布态（无胶囊、仅上架动作），重新上架走完整发布管线重建记录。
  // 缺工单（如旧版本发布的历史记录）只提示不发请求；失败经 runSkillAction/showMarketError 提示。
  const withdrawSkill = (s: SkillEntry) => {
    const workOrderId = overrides[s.id]?.custom?.workOrderId?.trim();
    if (!workOrderId) {
      toast.error(t("skills.publish_withdraw_no_workorder"), {
        duration: MARKET_TOAST_MS,
        position: "top-center",
      });
      return;
    }
    runSkillAction(async () => {
      const message = await cancelAssetRegister({ workOrderId });
      await updateKey(s.id, (current) => {
        const custom = current?.custom;
        if (!custom) return current ?? {};
        const next: typeof custom = { ...custom, assetStatus: "user_cancel" };
        delete next.workOrderId;
        delete next.isRegister;
        delete next.assetInfoId;
        delete next.contentMd5;
        return { ...current, custom: next };
      });
      await notifySkillRegistryChanged({ accountId });
      toast.success(message || t("skills.publish_withdraw_success"), {
        duration: MARKET_TOAST_MS,
        position: "top-center",
      });
    }, showMarketError);
  };

  // 试一试：跳转到新建任务，输入框预填 `[skill <id>]` 胶囊（与任务内技能面板勾选一致）。
  // 必须用已安装条目的 id，否则市场卡片的资产 id 匹配不上技能面板，数量角标不会亮。
  // 禁用态不可跳转——开关关闭后入口置灰，这里再挡一层避免残留点击。
  const tryOutSkill = (skill: SkillEntry) => {
    if (!isEnabled(skill)) return;
    setPendingSkillTryoutDraft(buildSkillTryoutDraft(skill));
    navigate("/session");
  };

  // 市场卡片的「试一试」：同存场景只认市场副本键（与卡片安装态、详情入口同口径），
  // 副本未装时用卡片自身。解析只放在这条入口上——已安装条目本身也带 assetId
  // （overlaySkillCatalogFields 反查补的），再解析会误指同名的市场副本。
  const tryOutMarketSkill = (skill: SkillEntry) => {
    tryOutSkill(resolveMarketCopyEntry(skill, overrides, installedTabSkills) ?? skill);
  };

  // 点击市场技能卡片：已安装的市场副本与「已安装技能」入口一致（市场副本自己的 SKILL.md
  // 详情页）；未安装（含仅本地自己上架、未装市场副本）的调资产详情接口并进入详情页
  // （接口失败则回退列表字段展示）。
  const openSkillDetail = (skill: SkillEntry) => {
    const copy = resolveMarketCopyEntry(skill, overrides, installedTabSkills);
    if (copy) {
      openInstalledSkillDetail(copy);
      return;
    }
    if (!skill.assetId) return;
    setSkillDetail({ skill, data: null, loading: true });
    void getAssetDetail(skill.assetId, skill.latestVersion ? { version: skill.latestVersion } : undefined)
      .then((response) => {
        // 调试：核对详情接口返回里是否带版本号（latestVersion）。
        console.log("[skill-detail] 资产详情接口返回", skill.assetId, response.data);
        setSkillDetail((current) =>
          current?.skill.id === skill.id ? { ...current, data: response.data, loading: false } : current,
        );
      })
      .catch((error: unknown) => {
        setSkillDetail((current) =>
          current?.skill.id === skill.id ? { ...current, loading: false } : current,
        );
        showMarketError(skillActionErrorMessage(error));
      });
  };

  // 点击已安装技能卡片：进入详情页，底部内容读取本地 SKILL.md（转纯文本展示）。
  const openInstalledSkillDetail = (skill: SkillEntry) => {
    setSkillDetail({
      skill,
      data: null,
      loading: true,
      installedView: true,
    });
    void (async () => {
      const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
      if (!root) throw new Error("未找到当前工作空间");
      const result = (await readLocalSkill(root, skill.id)) as { path: string; content: string };
      setSkillDetail((current) =>
        current?.skill.id === skill.id && current.installedView
          ? { ...current, localContent: result.content, loading: false }
          : current,
      );
    })().catch((error: unknown) => {
      setSkillDetail((current) =>
        current?.skill.id === skill.id && current.installedView
          ? { ...current, localContent: null, loading: false }
          : current,
      );
      showMarketError(skillActionErrorMessage(error));
    });
  };

  // 打开文件夹：路径由主进程按技能安装解析（账号根 skills，未登录为共享池），仅桌面端可用。
  const revealSkillFolder = (s: SkillEntry) => {
    runSkillAction(async () => {
      if (!isDesktopRuntime()) {
        throw new Error("打开文件夹需要在 MobileWork 桌面端使用。");
      }
      await openSkillFolder(s.id);
    }, showMarketError);
  };

  // 已安装：useRegistry 中 installed=true 的本地技能。
  const installedFiltered = useMemo(() => {
    // 综合：最近一次用户主动获得该技能的时刻倒序（uploadedAt ?? installedAt，覆盖导入
    // 与市场重装对称上浮）；最热：使用量倒序。口径见 sortInstalledCatalogEntries。
    return sortInstalledCatalogEntries(
      filterSkillEntries(installedTabSkills, query, tagFilter),
      sortMode,
      (skill) => overrides[skill.id]?.uploadedAt ?? overrides[skill.id]?.installedAt,
    );
  }, [installedTabSkills, tagFilter, query, sub, sortMode, overrides]);

  // 技能市场：资产目录加显式可安装 preset；系统必需技能只补充安装元数据。
  const marketFiltered = useMemo(() => {
    return sortCatalogEntries(filterSkillEntries(marketSkills, query, tagFilter), sortMode);
  }, [marketSkills, tagFilter, query, sub, sortMode]);

  // TODO(2026-09-22): 技能商城加载实测埋点（[assets-perf]），实测完成后移除。
  // 量化「请求 → loading 消失且列表渲染」：与整页 loading 判定
  // (marketLoading && marketFiltered.length === 0) 同源，面板出现即起点、列表渲染即终点。
  const marketLoadingShownAtRef = useRef<number | null>(null);
  const marketShowingLoadingRef = useRef(false);
  useEffect(() => {
    if (sub !== "market") return;
    const showingLoading = marketLoading && marketFiltered.length === 0;
    if (showingLoading) {
      if (!marketShowingLoadingRef.current) {
        marketShowingLoadingRef.current = true;
        marketLoadingShownAtRef.current = performance.now();
        console.log("[assets-perf] market loading panel shown");
      }
      return;
    }
    if (marketShowingLoadingRef.current) {
      marketShowingLoadingRef.current = false;
      const shownAt = marketLoadingShownAtRef.current;
      marketLoadingShownAtRef.current = null;
      if (shownAt != null && marketFiltered.length > 0) {
        console.log(
          `[assets-perf] market list displayed ${marketFiltered.length} items, loading->list ${Math.round(performance.now() - shownAt)}ms`,
        );
      }
    }
  }, [marketLoading, marketFiltered, sub]);

  // 安装进度浮层 / 必装技能安装对话框 / 安装成功提示 / 卸载确认 / 发布弹窗：
  // 列表页与详情页两个分支都要渲染。
  const sharedOverlays = (
    <>
      {installedNotice ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center pt-[30vh]">
          {/* 对齐高保真：白底胶囊，绿色对勾 + 文案 + 竖线 + 蓝色「去试试」文字链接。 */}
          <div className="pointer-events-auto flex w-max items-center gap-3 rounded-[8px] border border-[var(--mw-gray-8)] bg-[var(--mw-surface)] px-4 py-2.5 shadow-[0_8px_24px_rgba(20,36,58,0.16)]">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#52C41A]">
              <Check className="size-3 text-white" strokeWidth={3} />
            </span>
            <span className="whitespace-nowrap text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
              「{installedNotice.name}」技能已安装
            </span>
            <span className="h-4 w-px shrink-0 bg-[var(--mw-gray-7)]" aria-hidden />
            <button
              type="button"
              className="shrink-0 whitespace-nowrap text-[14px] leading-[22px] text-[var(--mw-brand)] transition-colors hover:text-[var(--mw-brand-dark)]"
              onClick={() => {
                const target = installedNotice;
                setInstalledNotice(null);
                setPendingSkillTryoutDraft(buildSkillTryoutDraft(target));
                navigate("/session");
              }}
            >
              去试试
            </button>
          </div>
        </div>
      ) : null}
      <MwConfirmDialog
        nested={false}
        open={Boolean(uninstallTarget)}
        onOpenChange={(open) => {
          if (!open) setUninstallTarget(null);
        }}
        title={t("skills.uninstall_confirm_title")}
        description={t(
          uninstallTarget?.packaged
            ? "skills.uninstall_confirm_market"
            : "skills.uninstall_confirm_local",
          { name: uninstallTarget?.name ?? "" },
        )}
        confirmLabel={t("skills.uninstall")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        showClose
        onConfirm={() => {
          const target = uninstallTarget;
          setUninstallTarget(null);
          if (target) uninstallSkill(target);
        }}
      />
      {systemSkillDialog ? (
        <ExpertManagerInstallDialog
          open
          stage={systemSkillDialog.stage}
          presentation={systemSkillDialog.presentation}
          errorStage={systemSkillDialog.errorStage}
          showMarketAction={false}
          onInstall={() => void installRequiredSystemSkill(systemSkillDialog.skill)}
          onRetry={() => void installRequiredSystemSkill(systemSkillDialog.skill)}
          onOpenMarket={() => setSystemSkillDialog(null)}
          onClose={() => setSystemSkillDialog(null)}
        />
      ) : null}
      {publishTarget ? (
        <AssetPublishDialog
          skill={publishTarget}
          workspaceRoot={workspaceRoot}
          onClose={() => setPublishTarget(null)}
          onPublished={() => setPublishTarget(null)}
        />
      ) : null}
      {offShelfTarget ? (
        <AssetOffShelfDialog
          skill={offShelfTarget}
          onClose={() => setOffShelfTarget(null)}
          onOffShelved={() => setOffShelfTarget(null)}
        />
      ) : null}
      {rejectInfoTarget ? (
        <AssetRejectInfoDialog skill={rejectInfoTarget} onClose={() => setRejectInfoTarget(null)} />
      ) : null}
    </>
  );

  if (skillDetail) {
    return (
      <>
        <SkillDetailPage
          state={skillDetail}
          installed={skillDetail.installedView ? true : isMarketplaceSkillInstalled(skillDetail.skill, overrides)}
          installing={installingId === skillDetail.skill.id}
          assetStatusUnsynced={unsyncedIds.has(skillDetail.skill.id)}
          onBack={() => setSkillDetail(null)}
          onInstall={() => {
            runSkillAction(() => installSkill(skillDetail.skill), showMarketError);
          }}
          enabled={isEnabled(skillDetail.skill)}
          pending={isPendingSkill(skillDetail.skill, pendingSkillIds)}
          onApplyPending={() => applyPendingSkillsNow()}
          onToggle={(v) => void toggleSkill(skillDetail.skill, v)}
          onTry={() => tryOutSkill(skillDetail.skill)}
          onOpenFolder={() => revealSkillFolder(skillDetail.skill)}
          onUninstall={() => setUninstallTarget(skillDetail.skill)}
          // 上架入口按产品要求暂时隐藏（2026-10-28）：不传 onPublish 即不渲染「上架」菜单项，
          // 发布向导与状态动作（撤回/下架/驳回信息）管线保留，恢复入口时重新按
          // isUserCreatedSkill 判定传入 onPublish 即可。
          onWithdraw={() => void withdrawSkill(skillDetail.skill)}
          onOffShelf={() => setOffShelfTarget(skillDetail.skill)}
          onViewRejectReason={() => setRejectInfoTarget(skillDetail.skill)}
        />
        {sharedOverlays}
      </>
    );
  }

  // 右侧内容区铺满白底（稿 容器 119023），筛选 pills 在「技能市场 / 已安装技能」Tab 标题下面。
  return (
    <div className="flex min-h-full flex-1 flex-col">
      {creatorDownload ? (
        <div className="mw-module-px shrink-0 pt-6">
          <div className="rounded-[10px] bg-[var(--mw-surface)] px-6 py-3">
            <AssetDownloadProgress download={creatorDownload} />
          </div>
        </div>
      ) : null}
      {/* 稿：顶栏胶囊底到「技能市场」40px（顶栏已 pb-0）。 */}
      <div className={`mw-module-px flex flex-1 flex-col ${fixedView ? "" : `pb-8 ${WORKSPACE_SUBHEAD_OFFSET_CLASS}`}`}>
        {!fixedView && <SubTabs
            tabs={[
              {
                key: "market",
                label: "技能市场",
                icon: Store,
                iconSrc: `${WS_ICON_BASE}market.svg`,
                iconSrcInactive: `${WS_ICON_BASE}market-1.svg`,
              },
              {
                key: "installed",
                // 搜索时展示匹配数量，未搜索展示全部已安装数量。
                label: `已安装技能(${query.trim() ? installedFiltered.length : installedTabSkills.length})`,
                iconSrc: `${WS_ICON_BASE}installed-1.svg`,
                iconSrcInactive: `${WS_ICON_BASE}installed.svg`,
              },
            ]}
            value={sub}
            onChange={setSub}
            trailing={<CatalogSortToggle value={sortMode} onChange={setSortMode} />}
          />}
        {!fixedView && <div className="shrink-0 pt-6">
          <FilterPills collapsible options={tagOptions} value={tagFilter} onChange={setTagFilter} />
        </div>}

        <div className={`flex flex-1 flex-col ${fixedView ? "" : "mt-8"}`}>
            {sub === "installed" ? (
              <div className="flex flex-1 flex-col gap-4">
                {query.trim() && installedFiltered.length > 0 ? (
                  <p className="text-[14px] leading-6 text-[var(--mw-gray-3)]">
                    搜索 &quot;{query.trim()}&quot; 找到 {installedFiltered.length} 个技能
                  </p>
                ) : null}
                <CardGrid>
                  {installedFiltered.map((s) => {
                    const custom = editableSkillForInstalledTab(s, overrides);
                    // 仅市场安装的技能展示市场维度信息（custom.assetId 是安装时快照，发布流程只写
                    // registeredAssetId）；本地上传/创建（含已发布）不展示组织/DID 认证/
                    // 建设类型/业务类型/中台标等市场字段。卡片与详情页共用同一份展示条目，
                    // 避免详情页从原始条目读回被 overlay 补上的市场字段（如同名市场资产的 DID）。
                    const marketInstalled = overrides[s.id]?.custom?.assetId != null;
                    const displaySkill = marketInstalled ? s : stripMarketDisplayFields(s);
                    return (
                      <InstalledSkillCard
                        key={s.id}
                        skill={displaySkill}
                        enabled={isEnabled(s)}
                        installFailed={overrides[s.id]?.installFailed === true}
                        assetStatusUnsynced={unsyncedIds.has(s.id)}
                        pending={isPendingSkill(s, pendingSkillIds)}
                        onApplyPending={() => applyPendingSkillsNow()}
                        onToggle={(v) => void toggleSkill(s, v)}
                        onUninstall={() => setUninstallTarget(s)}
                        onEdit={custom ? () => setEditSkill(custom) : undefined}
                        onOpenDetail={() => openInstalledSkillDetail(displaySkill)}
                        onOpenFolder={() => revealSkillFolder(s)}
                        // 上架入口按产品要求暂时隐藏（2026-10-28）：不传 onPublish 即不渲染
                        // 「上架/重新上架」菜单项；恢复时按 isUserCreatedSkill(s, overrides) 传入。
                        onWithdraw={() => void withdrawSkill(s)}
                        onOffShelf={() => setOffShelfTarget(s)}
                        onViewRejectReason={() => setRejectInfoTarget(s)}
                        requiredSystem={s.requiredAtStartup === true}
                        onReinstall={() => setSystemSkillDialog({ skill: s, stage: "confirm" })}
                        onRetry={() => void installSkill(s)}
                        onDelete={() => { uninstallSkill(s); }}
                      />
                    );
                  })}
                </CardGrid>
                {installedFiltered.length === 0 ? <SkillsEmptyState text="当下分类没有匹配的技能" /> : null}
              </div>
            ) : marketLoading && marketFiltered.length === 0 ? (
              <WorkspacePanelLoading />
            ) : inlineMarketError && marketError ? (
              <div className="lib-empty" role="alert">
                <strong>技能市场加载失败</strong>
                <button className="lib-primary" onClick={refetchMarket}>重新加载</button>
              </div>
            ) : (
              <div className="flex flex-1 flex-col gap-4">
                {query.trim() && marketFiltered.length > 0 ? (
                  <p className="text-[14px] leading-6 text-[var(--mw-gray-3)]">
                    搜索 &quot;{query.trim()}&quot; 找到 {marketFiltered.length} 个技能
                  </p>
                ) : null}
                <MarketGrid
                  library={fixedView === "market"}
                  skills={marketFiltered}
                  installedIds={overrides}
                  installingId={installingId}
                  pendingSkillIds={pendingSkillIds}
                  onApplyPending={() => applyPendingSkillsNow()}
                  onInstall={installSkill}
                  marketActions={marketActions}
                  onTry={tryOutMarketSkill}
                  onOpenDetail={openSkillDetail}
                  onError={showMarketError}
                />
                <AssetListLoadMore
                  hasMore={marketHasMore}
                  loadingMore={marketLoadingMore}
                  loadMore={loadMoreMarket}
                  entryCount={skillAssetEntries.length}
                />
              </div>
            )}
        </div>
      </div>

      {sharedOverlays}
      {createOpen ? (
        <CreateSkillModal
          workspaceRoot={workspaceRoot}
          onClose={() => setCreateOpen(false)}
          onImported={async (id) => {
            // 同名市场技能已卸载时，其 custom 快照（市场归属字段）会作为「墓碑」留在
            // registry，对账不会重建（见 stripMarketOwnershipFields），导入成功后必须先清洗。
            await updateKey(id, (current) => {
              const custom = current?.custom;
              if (!custom?.assetId) return current ?? {};
              return { ...current, custom: stripMarketOwnershipFields(custom) };
            });
            await reconcileAndVerifySkill(id, { requireEnabled: false });
            // 上传导入是用户动作：reconcile 回填（或墓碑清洗保留）的 custom 快照打上
            // user_import 标记，与任务运行中 agent 落盘的技能区分（统一打标函数见 skill-origin-marking）。
            await updateKey(id, (current) => ({
              ...markSkillOrigin(current, USER_IMPORT_ORIGIN),
              // 上传导入完成时间，供首页技能选择器与已安装技能页签综合排序（不参与分类）。
              uploadedAt: Date.now(),
            }));
            // 导入覆盖同 id 时 reconcile 保留原 registry（custom 不变），不会触发
            // 未同步重算，需显式 bump。
            setContentEpoch((epoch) => (epoch + 1));
            setSub("installed");
          }}
        />
      ) : null}

      {editSkill ? (
        <EditSkillModal
          skill={editSkill}
          onClose={() => setEditSkill(null)}
          onSave={async (updated) => {
            // id 稳定：编辑走 frontmatter 修补（保留正文与其余键），磁盘文件缺失时
            // 才回退模板安装（updateSkillMetadataToEngine 内部处理）。
            const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
            if (root) {
              await updateSkillMetadataToEngine(updated, root);
            }
            // 编辑覆盖 custom 快照时保留发布记录（isRegister/registeredAssetId/assetStatus/assetInfoId/workOrderId）。
            // contentMd5 是发布时刻的目录指纹（「审批中（未同步）」的比对基准）：描述/工具编辑会
            // 写盘、指纹自然变化；名称编辑不落盘（frontmatter 修补不改 name 行），但下次上架会以
            // 新名注册 assetName——已发布资产的名称元数据随之过期，故名称变化时清除指纹，
            // 让「未同步」提示重新上架（重新上架成功后发布流程会写入新指纹）。
            const previousCustom = overrides[updated.id]?.custom;
            const republishContentMd5 = resolveRepublishFingerprint(previousCustom, updated.name);
            await setKey(updated.id, {
              ...overrides[updated.id],
              custom: {
              ...updated,
              ...(previousCustom?.origin ? { origin: previousCustom.origin } : {}),
              ...(previousCustom?.originRef ? { originRef: previousCustom.originRef } : {}),
              ...(previousCustom?.isRegister !== undefined ? { isRegister: previousCustom.isRegister } : {}),
                ...(previousCustom?.registeredAssetId ? { registeredAssetId: previousCustom.registeredAssetId } : {}),
                ...(previousCustom?.assetStatus ? { assetStatus: previousCustom.assetStatus } : {}),
                ...(previousCustom?.assetInfoId ? { assetInfoId: previousCustom.assetInfoId } : {}),
                ...(previousCustom?.workOrderId ? { workOrderId: previousCustom.workOrderId } : {}),
                ...(republishContentMd5 ? { contentMd5: republishContentMd5 } : {}),
              },
            });
            await notifySkillRegistryChanged({ accountId });
            setEditSkill(null);
          }}
        />
      ) : null}

    </div>
  );
}

function SkillsEmptyState({ text }: { text: string }) {
  return (
    <div className="flex min-h-[320px] w-full flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
      <img
        src={`${WS_ICON_BASE}empty.png`}
        alt=""
        className="h-[140px] w-[140px] object-contain"
      />
      <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{text}</p>
    </div>
  );
}

/** 市场卡右上角圆环：安装阶段画满；下载有总长时按字节比例；未知总量返回 null（不确定弧）。 */
function skillCardInstallProgress(download: AssetDownloadState | null | undefined): number | null {
  if (!download || download.phase === "installing") return 1;
  if (download.loaded != null && download.total != null && download.total > 0) {
    return Math.min(1, download.loaded / download.total);
  }
  return null;
}

function SkillInstallButton({
  installed,
  installing,
  requiredSystem,
  disabled,
  onClick,
  onTry,
  tryEnabled = true,
  tryDisabledReason,
  installProgress = null,
  library = false,
}: {
  installed: boolean;
  installing: boolean;
  requiredSystem: boolean;
  disabled?: boolean;
  onClick: () => void;
  library?: boolean;
  /** 安装中的圆环进度，0–1；null 为未知总量。 */
  installProgress?: number | null;
  /** 已安装技能的「试一试」：跳转新建任务并预填技能胶囊。 */
  onTry?: () => void;
  /** 禁用技能置灰，启用后才可跳转。 */
  tryEnabled?: boolean;
  /** 禁用原因（未生效 / 未启用），作为 hover 提示。 */
  tryDisabledReason?: string;
}) {
  const showInstalled = installed && !requiredSystem && !installing;
  // 「试一试」气泡仅在点击「✓」后显示，与图标水平居中对齐、悬于图标上方。卡片外框
  // overflow-hidden 会裁掉向上伸出的气泡，故 portal 到 body 用 fixed 定位（z-50），
  // 滚动/缩放时按锚点 rect 重算，行为对齐原先 absolute 气泡随卡滚动。容器 pb 把图标
  // 与气泡之间的间隙纳入 hover 范围；鼠标移出图标/气泡区域即收起（两者互为目标时不收）。
  const [tryOpen, setTryOpen] = useState(false);
  const [tryPos, setTryPos] = useState<{ left: number; bottom: number } | null>(null);
  const tryAnchorRef = useRef<HTMLDivElement | null>(null);
  const tryBubbleRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!tryOpen) return;
    const reposition = () => {
      const rect = tryAnchorRef.current?.getBoundingClientRect();
      if (rect) setTryPos({ left: rect.left + rect.width / 2, bottom: window.innerHeight - rect.top });
    };
    reposition();
    // capture：卡片处于内层滚动容器（虚拟网格等）时也能跟随。
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [tryOpen]);
  useEffect(() => {
    if (!tryOpen) return;
    // 兜底：触屏等无 mouseleave 的场景，点击气泡/图标以外任意处收起。
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      if (tryAnchorRef.current?.contains(event.target) || tryBubbleRef.current?.contains(event.target)) return;
      setTryOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [tryOpen]);

  if (showInstalled && onTry) {
    return (
      <div
        ref={tryAnchorRef}
        className="relative shrink-0"
        onMouseLeave={(event) => {
          if (event.relatedTarget instanceof Node && tryBubbleRef.current?.contains(event.relatedTarget)) return;
          setTryOpen(false);
        }}
      >
        <button
          type="button"
          onClick={() => setTryOpen((open) => !open)}
          aria-label={library ? "个人库已安装" : t("skills.installed_status")}
          className={library ? "res-outline v4-library-personal-install is-installed" : "flex size-8 items-center justify-center text-[var(--mw-gray-3)]"}
        >
          <Check className={library ? "size-3" : "size-4"} strokeWidth={2.5} />
          {library && "个人库已安装"}
        </button>
        {tryOpen && tryPos
          ? createPortal(
              <div
                ref={tryBubbleRef}
                className="fixed z-50 -translate-x-1/2 pb-1.5"
                style={{ left: tryPos.left, bottom: tryPos.bottom }}
                onMouseLeave={(event) => {
                  if (event.relatedTarget instanceof Node && tryAnchorRef.current?.contains(event.relatedTarget)) return;
                  setTryOpen(false);
                }}
              >
                <button
                  type="button"
                  disabled={!tryEnabled}
                  title={tryEnabled ? undefined : tryDisabledReason ?? "请先启用技能"}
                  onClick={() => {
                    if (!tryEnabled) return;
                    setTryOpen(false);
                    onTry();
                  }}
                  className="flex items-center whitespace-nowrap rounded-[6px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-2.5 py-1 text-[12px] leading-5 text-[var(--mw-gray-1)] shadow-[0_6px_16px_rgba(20,36,58,0.14)] transition-colors hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-[var(--mw-gray-1)]"
                >
                  试一试
                </button>
              </div>,
              document.body,
            )
          : null}
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled || showInstalled}
      onClick={onClick}
      aria-label={library ? (installing ? "正在安装" : "安装到个人库") : installing ? t("skills.downloading") : installed ? t("skills.installed_status") : t("skills.install")}
      className={
        library ? "res-outline v4-library-personal-install" : "flex size-8 shrink-0 items-center justify-center transition-colors disabled:cursor-default " +
        (showInstalled
          ? "text-[var(--mw-gray-3)] disabled:opacity-100"
          : "text-[var(--mw-gray-3)] disabled:opacity-60 hover:text-[var(--mw-brand)]")
      }
    >
      {installing ? (
        <WorkspaceDownloadProgressRing progress={installProgress} />
      ) : showInstalled ? (
        <Check className="size-4" strokeWidth={2.5} />
      ) : (
        <Plus className={library ? "size-3" : "size-4"} strokeWidth={2.5} />
      )}
      {library && (installing ? "正在安装" : "安装到个人库")}
    </button>
  );
}

// 组件库 DropdownMenuContent 对子项 hover 背景/文字带 important 覆盖，这里同样用 `!` 才能生效。
const INSTALLED_MENU_ITEM_CLASS =
  "gap-2 rounded-[6px] px-3 py-2 text-[13px] text-[var(--mw-gray-2)] focus:bg-[var(--mw-brand-bg)]! focus:text-[var(--mw-brand)]! focus:**:text-[var(--mw-brand)]! data-highlighted:bg-[var(--mw-dropdown-bg)]! data-highlighted:text-[var(--mw-dropdown-text)]! data-highlighted:**:text-[var(--mw-dropdown-text)]!";

const INSTALLED_MENU_DANGER_CLASS =
  "gap-2 rounded-[6px] px-3 py-2 text-[13px] text-[#E5616E]! **:text-[#E5616E]! focus:bg-[var(--mw-error-surface)]! data-highlighted:bg-[var(--mw-dropdown-bg)]! focus:text-[#F5483B]! data-highlighted:text-[#F5483B]! focus:**:text-[#F5483B]! data-highlighted:**:text-[#F5483B]!";

/** ⋮ 触发器/菜单面板样式（已安装卡片与已安装详情页共用，防两处漂移）。 */
const INSTALLED_MENU_TRIGGER_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] transition hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]";
const INSTALLED_MENU_CONTENT_CLASS =
  `min-w-[148px] rounded-[8px] p-1 ${MARKET_CARD_MENU_PANEL_SURFACE}`;

function SkillCardHeader({
  skill,
  actions,
  showAssetStatus = false,
  assetStatusUnsynced = false,
  muted = false,
}: {
  skill: SkillEntry;
  actions: ReactNode;
  /** 资产上架状态仅已安装卡片展示（市场卡片不展示）。 */
  showAssetStatus?: boolean;
  /** 审批中技能本地内容与发布时指纹不一致时置真（状态显示"审批中（未同步）"）。 */
  assetStatusUnsynced?: boolean;
  /** 关停态：标题/描述/标签/头像统一灰阶（对齐 MasterGo 关闭卡）。 */
  muted?: boolean;
}) {
  return (
    <MarketAssetCardHeader
      info={{
        name: skill.name,
        description: skill.description,
        // 机构名（orgName）与建设类型（constructionType）按产品要求暂时隐藏（2026-10-28）：
        // 技能卡不展示二级机构行与 ConstructionTypeChip；恢复时把 skill.orgName /
        // skill.constructionType 传回对应字段即可。DID 徽标与上架状态胶囊不受影响。
        didContent: skill.didContent,
        assetStatus: showAssetStatus ? skill.assetStatus : undefined,
        assetStatusUnsynced: showAssetStatus && assetStatusUnsynced ? true : undefined,
        isFeatured: skill.isFeatured,
      }}
      avatar={<SkillAvatarTile skill={skill} size={48} muted={muted} />}
      actions={actions}
      muted={muted}
    />
  );
}

function InstalledSkillCard({
  skill,
  enabled,
  installFailed,
  pending = false,
  onApplyPending,
  onToggle,
  onUninstall,
  onEdit,
  onOpenDetail,
  onOpenFolder,
  onPublish,
  onWithdraw,
  onOffShelf,
  onViewRejectReason,
  requiredSystem,
  onReinstall,
  onRetry,
  onDelete,
  assetStatusUnsynced,
}: {
  skill: SkillEntry;
  enabled: boolean;
  installFailed: boolean;
  /** 该技能已保存但尚未生效（判据：服务端 pendingSkillIds）。 */
  pending?: boolean;
  onApplyPending?: () => void | Promise<void>;
  onToggle: (v: boolean) => void;
  onUninstall: () => void;
  /** Omitted for read-only (preset / built-in / packaged) skills; 菜单项置灰。 */
  onEdit?: () => void;
  /** 点击卡片进入已安装技能详情页（内容读取本地 SKILL.md）。 */
  onOpenDetail?: () => void;
  onOpenFolder: () => void;
  /** 上架（更多操作菜单）；仅用户创建/上传的技能提供，市场安装/预置技能不展示。
   * 已驳回/已下架状态的已发布技能按状态映射重新上架。 */
  onPublish?: () => void;
  /** 撤回上架申请（审批中状态）；调用点传入 withdrawSkill（cancelRegister），未传时菜单项置灰。 */
  onWithdraw?: () => void;
  /** 下架（已上架状态）；接口契约就绪后由调用点传入，未传时菜单项置灰。 */
  onOffShelf?: () => void;
  /** 查看驳回信息（已驳回状态）；数据来源契约就绪后由调用点传入，未传时菜单项置灰。 */
  onViewRejectReason?: () => void;
  requiredSystem?: boolean;
  onReinstall?: () => void;
  onRetry: () => void;
  onDelete?: () => void;
  /** 审批中技能本地内容与发布时指纹不一致（状态显示"审批中（未同步）"）。 */
  assetStatusUnsynced?: boolean;
}) {
  // MasterGo 806:40235 关闭态：底 Gray10（非去色滤镜）；操作仍可用。
  const dimmed = !enabled && !requiredSystem && !installFailed;
  // 状态动作解析见 resolveInstalledAssetStatusActions（列表/详情共用单一事实来源）。
  const statusActions = resolveInstalledAssetStatusActions(skill, Boolean(onPublish));
  const clickable = Boolean(onOpenDetail && !installFailed);
  return (
    <div
      {...(clickable
        ? {
            role: "button",
            tabIndex: 0,
            onClick: () => onOpenDetail?.(),
            onKeyDown: (event: ReactKeyboardEvent) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onOpenDetail?.();
              }
            },
          }
        : {})}
      className={
        // content-visibility：视口外卡片跳过布局/绘制，已安装列表大时渲染不卡顿
        // （市场列表已虚拟化，此优化仅留给未虚拟化的卡片网格）。
        `${MARKET_ASSET_CARD_FRAME_CLASS} [content-visibility:auto] [contain-intrinsic-size:auto_188px] ${dimmed ? "bg-[var(--mw-gray-10)]" : "bg-[var(--mw-workspace-card)]"}` +
        (clickable ? ` cursor-pointer ${WORKSPACE_CATALOG_CARD_HOVER_CLASS}` : "")
      }
    >
      <SkillCardHeader
        skill={skill}
        muted={dimmed}
        // 上架状态仅"我发布过"的技能展示（isRegister 由发布成功写入 custom，
        // 市场安装/预置/首页技能均无此字段；不能用 !assetId——overlay 会给
        // 自己发布的技能按 id 匹配补 assetId，导致状态被误隐藏）。
        showAssetStatus={skill.isRegister === true}
        assetStatusUnsynced={assetStatusUnsynced}
        actions={
          requiredSystem ? (
            <TagChip>{t("skills.required_system_tag")}</TagChip>
          ) : installFailed ? (
            <TagChip>安装失败</TagChip>
          ) : (
            <div className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
              {pending ? <PendingConfigBadge kind="skill" onApplyNow={onApplyPending} /> : null}
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={
                    dimmed
                      ? `${INSTALLED_MENU_TRIGGER_CLASS} text-[var(--mw-gray-4)]`
                      : INSTALLED_MENU_TRIGGER_CLASS
                  }
                  aria-label={`打开${skill.name}更多操作`}
                >
                  <MoreVertical className="size-4" strokeWidth={2} />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  sideOffset={8}
                  className={INSTALLED_MENU_CONTENT_CLASS}
                >
                  <DropdownMenuItem
                    onClick={() => onToggle(!enabled)}
                    className={INSTALLED_MENU_ITEM_CLASS}
                  >
                    <Power className="size-4" />
                    {enabled ? "关停" : "启用"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!onEdit}
                    onClick={onEdit}
                    className={INSTALLED_MENU_ITEM_CLASS}
                  >
                    <FilePenLine className="size-4" />
                    编辑
                  </DropdownMenuItem>
                  {/* 状态→菜单动作映射见 resolveInstalledAssetStatusActions：仅自己发布过（isRegister）
                      的技能按状态渲染；"上架"沿用 userCreated 判定（onPublish 由调用点
                      按用户自建过滤）。撤回已接 cancelRegister；下架/驳回信息接口契约就绪后接 handler。 */}
                  {onPublish && statusActions.includes("publish") ? (
                    <DropdownMenuItem onClick={onPublish} className={INSTALLED_MENU_ITEM_CLASS}>
                      <Send className="size-4" />
                      {t("skills.publish_action")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("withdraw") ? (
                    <DropdownMenuItem
                      disabled={!onWithdraw}
                      onClick={onWithdraw}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <Undo2 className="size-4" />
                      {t("skills.publish_withdraw")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("offShelf") ? (
                    <DropdownMenuItem
                      disabled={!onOffShelf}
                      onClick={onOffShelf}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <PackageMinus className="size-4" />
                      {t("skills.publish_off_shelf")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("viewRejectReason") ? (
                    <DropdownMenuItem
                      disabled={!onViewRejectReason}
                      onClick={onViewRejectReason}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <MessageSquareWarning className="size-4" />
                      {t("skills.publish_view_reject_reason")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={onOpenFolder} className={INSTALLED_MENU_ITEM_CLASS}>
                    <FolderOpen className="size-4" />
                    打开文件夹
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onUninstall}
                    className={INSTALLED_MENU_DANGER_CLASS}
                  >
                    <Trash2 className="size-4" />
                    卸载
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        }
      />
      <MarketAssetStatsFooter
        businessTypeName={skill.businessTypeName}
        showCounts={false}
        sourceChannel={skill.sourceChannel}
        // MasterGo 806:40235：重新安装在底栏右侧（84×26 次要按钮）；启停开关同槽。
        trailing={
          requiredSystem ? (
            <CardButton
              tone="muted"
              className="h-[26px] px-2 text-[14px] leading-[22px]"
              onClick={() => onReinstall?.()}
            >
              {t("skills.reinstall")}
            </CardButton>
          ) : installFailed ? (
            <>
              <CardButton compact onClick={onRetry}>重试安装</CardButton>
              <CardButton compact tone="danger" onClick={onDelete}>删除</CardButton>
            </>
          ) : (
            <WSToggle checked={enabled} onChange={onToggle} />
          )
        }
      />
    </div>
  );
}

function MarketSkillCard({
  library,
  skill,
  installed,
  installing,
  busy,
  requiredSystem,
  pending = false,
  onApplyPending,
  tryEnabled,
  onInstall,
  marketActions,
  onTry,
  onOpenDetail,
  onError,
}: {
  library: boolean;
  skill: SkillEntry;
  installed: boolean;
  installing: boolean;
  busy: boolean;
  requiredSystem: boolean;
  /** 该技能已保存但尚未生效（判据：服务端 pendingSkillIds）——市场卡片同样要显示。 */
  pending?: boolean;
  onApplyPending?: () => void | Promise<void>;
  tryEnabled?: boolean;
  onInstall: (skill: SkillEntry) => void | Promise<void>;
  marketActions?: (assetId: string) => ReactNode;
  onTry: (skill: SkillEntry) => void;
  /** 市场卡片点击进入详情页（仅资产平台条目有 assetId 时可用，已安装/未安装均可）。 */
  onOpenDetail?: (skill: SkillEntry) => void;
  onError: (message: string) => void;
}) {
  // 已安装/未安装的市场卡片都可以点开详情页（数据来自资产详情接口）。
  const clickable = Boolean(onOpenDetail && skill.assetId);
  const download = useAssetDownloadStore((state) => selectAssetDownload(state.downloads, skill.id));
  const personalInstall = <SkillInstallButton
    installed={installed}
    installing={installing}
    requiredSystem={requiredSystem}
    disabled={busy && (!installed || requiredSystem)}
    onClick={() => {
      if (busy || (installed && !requiredSystem)) return;
      runSkillAction(() => Promise.resolve(onInstall(skill)), onError);
    }}
    onTry={() => onTry(skill)}
    tryEnabled={tryEnabled && !pending}
    tryDisabledReason={pending ? t("skill.pending_hint") : undefined}
    installProgress={installing ? skillCardInstallProgress(download ?? undefined) : null}
    library={library}
  />;
  return (
    <div
      {...(clickable
        ? {
            role: "button",
            tabIndex: 0,
            onClick: () => onOpenDetail?.(skill),
            onKeyDown: (event: ReactKeyboardEvent) => {
              if (event.currentTarget === event.target && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                onOpenDetail?.(skill);
              }
            },
          }
        : {})}
      className={
        (library ? "v4-library-market-skill" : `${MARKET_ASSET_CARD_FRAME_CLASS} bg-[var(--mw-workspace-card)]`) +
        (clickable ? ` cursor-pointer ${WORKSPACE_CATALOG_CARD_HOVER_CLASS}` : "")
      }
    >
      <SkillCardHeader
        skill={skill}
        actions={
          <div className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
            {pending ? <PendingConfigBadge kind="skill" onApplyNow={onApplyPending} /> : null}
            {!library && personalInstall}
          </div>
        }
      />
      {library ? <div className="v4-library-market-destinations">
        <p><Globe2 size={13} aria-hidden/>标准技能模板 · 不包含任何账号密钥或团队私有数据</p>
        <div onClick={event => event.stopPropagation()}>
          {skill.assetId && marketActions && <div className="v4-library-market-destination">
            <span>安装到当前团队</span>{marketActions(skill.assetId)}
          </div>}
          <div className="v4-library-market-destination"><span>安装到个人办公</span>{personalInstall}</div>
        </div>
      </div> : <MarketAssetStatsFooter
        businessTypeName={skill.businessTypeName}
        usageCount={skill.usageCount}
        downloadCount={skill.downloadCount}
        sourceChannel={skill.sourceChannel}
      />}
      {!library && skill.assetId && marketActions && <div className="v4-library-market-actions" onClick={event => event.stopPropagation()}>
        {marketActions(skill.assetId)}
      </div>}
    </div>
  );
}

function MarketGrid({
  library,
  skills,
  installedIds,
  installingId,
  pendingSkillIds,
  onApplyPending,
  onInstall,
  marketActions,
  onTry,
  onOpenDetail,
  onError,
}: {
  library: boolean;
  skills: SkillEntry[];
  installedIds: SkillOverrides;
  installingId: string | null;
  /** 服务端「已保存但未生效」的技能 id —— 市场卡片据此显示徽标并禁用「试一试」。 */
  pendingSkillIds: ReadonlySet<string>;
  onApplyPending: () => void | Promise<void>;
  onInstall: (skill: SkillEntry) => void | Promise<void>;
  marketActions?: (assetId: string) => ReactNode;
  onTry: (skill: SkillEntry) => void;
  onOpenDetail?: (skill: SkillEntry) => void;
  onError: (message: string) => void;
}) {
  if (skills.length === 0) {
    return <SkillsEmptyState text="当下分类没有匹配的技能" />;
  }
  const renderItem = (s: SkillEntry) => {
    const installed = isMarketplaceSkillInstalled(s, installedIds);
    const installing = installingId === s.id;
    const busy = installingId !== null;
    const requiredSystem = s.requiredAtStartup === true;
    const pending = isPendingSkill(s, pendingSkillIds);
    return (
      <MarketSkillCard
        key={s.id}
        library={library}
        skill={s}
        installed={installed}
        installing={installing}
        busy={busy}
        requiredSystem={requiredSystem}
        pending={pending}
        onApplyPending={onApplyPending}
        tryEnabled={isMarketplaceSkillTryEnabled(s, installedIds)}
        onInstall={onInstall}
        marketActions={marketActions}
        onTry={onTry}
        onOpenDetail={onOpenDetail}
        onError={onError}
      />
    );
  };
  // 能力库卡片包含双安装入口，随内容和窗口宽度自然增高。
  if (library) return <CardGrid>{skills.map(renderItem)}</CardGrid>;
  return <VirtualCardGrid items={skills} renderItem={renderItem} />;
}

/** 详情页字段行：5px 品牌点 + 字段名，值换行展示（高保真 161:12572：label/value 14px，行距 8/16）。 */
function SkillDetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <span className="size-[5px] shrink-0 rounded-full bg-[var(--mw-brand-300)]" aria-hidden />
        <span className="text-[14px] font-semibold leading-[22px] [font-family:var(--mw-font-family-cn)] text-[var(--mw-gray-2)]">{label}</span>
      </div>
      <p className="whitespace-pre-wrap text-[14px] leading-6 text-[var(--mw-gray-2)]">{value}</p>
    </div>
  );
}

/**
 * 技能详情页。两种入口：
 *  - 技能市场未安装卡片：数据来自资产详情接口（版本号取 latestVersion；接口失败回退列表字段），
 *    顶部「安装」复用市场安装链路。
 *  - 已安装技能卡片（installedView）：顶部标题优先 skill.name（与卡片一致）；底部正文标题取
 *    Markdown 正文首行/首个标题，正文去掉 Markdown 标记后按纯文本展示；标题行右侧提供
 *    开关/去试试/上架等状态操作/打开文件夹/卸载。
 */
function SkillDetailPage({
  state,
  installed,
  installing,
  onBack,
  onInstall,
  enabled,
  pending = false,
  onApplyPending,
  onToggle,
  onTry,
  onOpenFolder,
  onUninstall,
  onPublish,
  onWithdraw,
  onOffShelf,
  onViewRejectReason,
  assetStatusUnsynced = false,
}: {
  state: SkillDetailState;
  installed: boolean;
  installing: boolean;
  onBack: () => void;
  onInstall: () => void;
  enabled: boolean;
  /** 该技能已保存但尚未生效（服务端 pendingSkillIds）——详情页同样显示并禁用「去试试」。 */
  pending?: boolean;
  onApplyPending?: () => void | Promise<void>;
  onToggle: (v: boolean) => void;
  onTry: () => void;
  onOpenFolder: () => void;
  onUninstall: () => void;
  /** 上架（重新上架）；仅用户创建/上传技能由调用点传入（与列表卡片同判据）。 */
  onPublish?: () => void;
  /** 撤回上架申请（审批中状态）；调用点传入 withdrawSkill（cancelRegister），未传时按钮置灰。 */
  onWithdraw?: () => void;
  /** 下架（已上架状态）；接口契约就绪后传入，未传时按钮置灰。 */
  onOffShelf?: () => void;
  /** 查看驳回信息（已驳回状态）；数据来源契约就绪后传入，未传时按钮置灰。 */
  onViewRejectReason?: () => void;
  /** 审批中技能本地内容与发布时指纹不一致（状态显示"审批中（未同步）"）。 */
  assetStatusUnsynced?: boolean;
}) {
  const { data, loading, installedView } = state;
  const skill = state.skill;
  const local = useMemo(
    () => (state.localContent ? parseSkillMarkdown(state.localContent) : null),
    [state.localContent],
  );
  // 与列表卡片一致：优先 skill.name（资产 assetName / registry），再回退详情接口与 frontmatter。
  const name = skill.name.trim() || data?.assetName?.trim() || local?.meta.name?.trim() || "";
  const didContent = firstVisibleDid(skill.didContent, data?.didContent);
  // 状态操作按钮与列表卡片同映射（resolveInstalledAssetStatusActions）：
  // 仅已安装详情视图渲染，市场详情（installedView=false）无上架入口故为空。
  const statusActions = installedView
    ? resolveInstalledAssetStatusActions(skill, Boolean(onPublish))
    : [];
  const description = local?.meta.description?.trim() || data?.description?.trim() || skill.description;
  const version =
    local?.meta.version?.trim() || data?.latestVersion?.trim() || skill.latestVersion?.trim() || "";
  const bodySplit = local ? splitMarkdownBodyTitle(local.body) : null;
  const bodySectionTitle = bodySplit?.title
    ? markdownBodyToPlainText(bodySplit.title).split("\n")[0]?.trim() || name
    : name;
  const bodyText = bodySplit ? markdownBodyToPlainText(bodySplit.rest) : "";
  return (
    <div className="flex min-h-full flex-1 flex-col bg-[var(--mw-home-pane)] px-10 pb-10 [font-family:var(--mw-font-family-cn)]">
      {/*
        高保真 161:10513：白底内容区左右 40px；顶栏描边「返回」+「技能 / 技能详情」；
        标题操作行固定，描述与 SKILL.md 正文在下方滚动。
      */}
      <div className="sticky top-0 z-20 shrink-0 bg-[var(--mw-home-pane)] pt-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <button
              type="button"
              onClick={onBack}
              className="flex h-8 w-[72px] shrink-0 items-center justify-center gap-0.5 rounded-[4px] border border-solid border-[1px] border-[var(--mw-gray-6)] bg-white text-[16px] leading-6 font-normal text-[var(--mw-gray-2)] whitespace-nowrap transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] dark:bg-transparent"
            >
              <ChevronLeft className="size-[18px] text-current" strokeWidth={2} aria-hidden />
              返回
            </button>
            <p className="truncate text-[20px] leading-7 [font-family:var(--mw-font-family-cn)]">
              <span className="text-[var(--mw-gray-3)]">技能 / </span>
              <span className="font-medium text-[var(--mw-gray-1)]">技能详情</span>
            </p>
          </div>
          {!installed ? (
            <button
              type="button"
              disabled={installing}
              onClick={onInstall}
              className="flex h-10 min-w-[110px] shrink-0 items-center justify-center rounded-[4px] bg-[var(--mw-brand)] px-6 text-[16px] leading-6 text-white transition-colors hover:bg-[var(--mw-brand-dark)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {installing ? "安装中…" : "安装"}
            </button>
          ) : null}
        </div>

        <div className="mt-9 flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <img src={`${WS_ICON_BASE}cricle.png`} alt="" className="h-[18px] w-[21px] shrink-0 object-contain" aria-hidden />
              <h2 className="min-w-0 truncate text-[20px] font-semibold leading-[26px] [font-family:var(--mw-font-family-cn)] text-[var(--mw-gray-1)]">{name}</h2>
              <AssetDidBadge did={didContent} />
              {installedView && skill.isRegister === true ? (
                // 上架状态仅"我发布过"（custom.isRegister）的技能已安装详情页展示；
                // 市场安装/预置/市场详情页不展示。文案/配色/未同步后缀见 AssetStatusBadge。
                <AssetStatusBadge status={skill.assetStatus} unsynced={assetStatusUnsynced} className="ml-1" />
              ) : null}
            </div>
            {/* 发布人/机构联系信息（AssetContactLine）按产品要求暂时隐藏（2026-10-28）：
                恢复时重新渲染 <AssetContactLine createUserName={skill.createUserName} orgName={skill.orgName} />。 */}
          </div>
          {installedView ? (
            // 对齐已安装卡片交互：开关保留在场，其余动作全部收进 ⋮ 菜单
            // （触发器/面板/菜单项样式共用 INSTALLED_MENU_* 常量）。
            // 菜单项与原内联按钮同 handler/同置灰规则：关停走开关不设菜单项；
            // 状态操作（上架/撤回/下架/驳回信息）与列表卡片菜单同映射，契约未就绪项置灰。
            <div className="flex shrink-0 items-center gap-3">
              <WSToggle checked={enabled} onChange={onToggle} />
              {pending ? <PendingConfigBadge kind="skill" onApplyNow={onApplyPending} /> : null}
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={INSTALLED_MENU_TRIGGER_CLASS}
                  aria-label={`打开${name}更多操作`}
                >
                  <MoreVertical className="size-4" strokeWidth={2} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={8} className={INSTALLED_MENU_CONTENT_CLASS}>
                  <DropdownMenuItem
                    disabled={!enabled || pending}
                    title={
                      !enabled
                        ? "请先启用技能"
                        : pending
                          ? t("skill.pending_hint")
                          : undefined
                    }
                    onClick={() => {
                      if (!enabled || pending) return;
                      onTry();
                    }}
                    className={INSTALLED_MENU_ITEM_CLASS}
                  >
                    <Play className="size-4" />
                    去试试
                  </DropdownMenuItem>
                  {statusActions.includes("publish") && onPublish ? (
                    <DropdownMenuItem onClick={onPublish} className={INSTALLED_MENU_ITEM_CLASS}>
                      <Send className="size-4" />
                      {t("skills.publish_action")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("withdraw") ? (
                    <DropdownMenuItem
                      disabled={!onWithdraw}
                      onClick={onWithdraw}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <Undo2 className="size-4" />
                      {t("skills.publish_withdraw")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("offShelf") ? (
                    <DropdownMenuItem
                      disabled={!onOffShelf}
                      onClick={onOffShelf}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <PackageMinus className="size-4" />
                      {t("skills.publish_off_shelf")}
                    </DropdownMenuItem>
                  ) : null}
                  {statusActions.includes("viewRejectReason") ? (
                    <DropdownMenuItem
                      disabled={!onViewRejectReason}
                      onClick={onViewRejectReason}
                      className={INSTALLED_MENU_ITEM_CLASS}
                    >
                      <MessageSquareWarning className="size-4" />
                      {t("skills.publish_view_reject_reason")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={onOpenFolder} className={INSTALLED_MENU_ITEM_CLASS}>
                    <FolderOpen className="size-4" />
                    打开文件夹
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onUninstall} className={INSTALLED_MENU_DANGER_CLASS}>
                    <Trash2 className="size-4" />
                    卸载
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null}
        </div>
      </div>

      {description ? (
        <p className="mt-4 text-[14px] leading-[22px] text-[var(--mw-gray-2)]">{description}</p>
      ) : null}

      <div className="mt-6 min-h-[420px] flex-1 rounded-xl bg-[var(--mw-gray-10)] p-6">
        {loading ? (
          <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">正在加载详情…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <SkillDetailField label="name" value={name} />
            <SkillDetailField label="version" value={version || "—"} />
            {/* 已安装态优先展示本地 SKILL.md 正文；正文缺失（读取失败/正文为空）时回退描述。 */}
            <SkillDetailField
              label={bodySectionTitle}
              value={(installedView ? bodyText : "") || description || "—"}
            />
          </div>
        )}
      </div>
    </div>
  );
}
