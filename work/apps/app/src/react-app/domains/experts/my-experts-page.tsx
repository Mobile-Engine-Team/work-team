/** @jsxImportSource react */
import { ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useModuleShellOutlet } from "../../shell/module-shell-context";
import { Eye, FolderOpen, MoreVertical, Plus, Trash2, Undo2, X } from "lucide-react";

import { revealDesktopItemInDir } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";
import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { applyPendingConfigNow } from "@/react-app/domains/shared/apply-pending-config";
import { isExpertPendingConfigItem, useExpertPendingConfigItem } from "./expert-pending-identity";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { MARKET_CARD_MENU_PANEL_SURFACE } from "@/react-app/design-system/composer-dropdown-chrome";
import { selectActiveWorkspace } from "@/react-app/kernel/selectors";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";

import {
  deleteMyExpertPackage,
  ensureExpertManagerSkill,
  inspectExpertManagerSkill,
  listMyExpertPackages,
  type ExpertCatalogEntryView,
  type PresetExpert,
  type PresetTeam,
} from "../auth/mobilework-client";
import { useAccountId } from "../auth/auth-provider";
import { useSessionActivityStore } from "../session/status/session-activity-store";
import { notifySkillRegistryChanged } from "../shared/skill-registry-events";
import { markSkillOriginsAfterReconcile } from "../shared/skill-origin-marking";
import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "./expert-manager-handoff";
import { installSystemSkillCloudUpdateOnUseFromBridge } from "./system-skill-usage-update";
import { resolveActiveWorkspaceRoot, useActiveWorkspaceRoot } from "../shared/use-workspace-root";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkExtensionError,
} from "../shared/errors/mobilework-error";
import {
  clearExpertSelectionEverywhere,
  selectExpertPreset,
} from "./expert-handoff";
import { completeAutomationExpertPick } from "../automation/automation-expert-pick-handoff";
import { stageExpertManagerHandoff } from "./expert-manager-handoff";
import { managerHandoffNavigationState } from "./manager-composer-handoff";
import { listSessionExpertBindings } from "./expert-manager-session";
import {
  beginMyExpertDeletion,
  finishMyExpertDeletion,
  hasRunningMyExpertSession,
  isMyExpertDeleting,
} from "./expert-package-lifecycle";
import {
  createExpertManagerPreparationRunner,
  type ExpertManagerIntent,
} from "./expert-manager-preparation";
import {
  confirmExpertManagerInstall,
  confirmExpertManagerRuntimeEnable,
  enableExpertManagerRuntime,
  isExpertManagerRuntimeEnabled,
} from "./expert-manager-runtime";
import { findInstalledMarketAssets } from "./expert-catalog-view";
import { catalogEntryToPendingExpertWithAvatar } from "./use-expert-avatar";
import { ExpertOnShelfDialog } from "./expert-onshelf-dialog";
import { MarketAssetCardHeader, MarketAssetStatsFooter, resolveInstalledAssetStatusActions } from "./market-asset-card";
import {
  cancelAssetRegister,
  extractEnvelopeRows,
  queryRegisteredAssets,
  type RegisteredAssetRow,
} from "../shared/asset-publish-api";
import {
  useExpertPublishRecord,
  type ExpertPublishRecord,
} from "./asset-publish/expert-publish-record";
import { getExpertContentMd5 } from "./asset-publish/export-expert-package";
import { ExpertOffShelfDialog } from "./expert-off-shelf-dialog";
import { ExpertRejectInfoDialog } from "./expert-reject-info-dialog";
import { ExpertLocalUninstallDialog } from "./expert-local-uninstall-dialog";
import type { ExpertAssetEntry, TeamAssetEntry } from "./use-expert-assets";
import { useExpertAssets } from "./use-expert-assets";
import { useExpertCatalog } from "./use-expert-catalog";
import type { SkillConstructionType } from "./skill-construction-type";
import {
  collectExpertBusinessTypePills,
  entryBusinessTypeName,
  ExpertDetailModal,
  type ExpertDetail,
} from "./tabs-experts";
import { resolveSummonPrompt } from "./expert-summon-prompt";
import { useExpertUninstall } from "./use-expert-uninstall";
import {
  AvatarTile,
  // FilterPills,
  SubTabs,
  WORKSPACE_CATALOG_CARD_HOVER_CLASS,
  WORKSPACE_SUBHEAD_OFFSET_CLASS,
  WorkspaceSearch,
} from "./workspace-ui";
import { EmployeeExpertsList } from "./employee-experts/employee-experts-list";
import { CreateExpertChoiceDialog } from "./create-expert-choice-dialog";
import { UploadExpertDialog } from "./upload-expert-dialog";
import { EmployeeCreateDrawer } from "@/react-app/domains/staff/employee4.0/employeeCreate/employee-create-drawer";
import { CardGrid } from "../shared/card-grid";
import { ModuleSubpageHeader } from "../../shell/module-layout";
import { useUiStateStore } from "../../shell/ui-state-store";

type MyExpertFilter = "expert" | "team";
type MyExpertOrigin = "personal" | "installed";

/** 专家卡状态标签（设计稿 2113:90541：标题下方第二行 22px 胶囊）。产品状态：
 * 草稿/待上架/待上架(本地已更新)/被驳回/已上架/已上架(本地已更新)/已下架
 * （未上架个人专家 = 草稿，本地状态）。配色按设计稿 2347:91788 校准。 */
const EXPERT_STATUS_TAG_CLASS = {
  draft: "text-[#383C40] bg-[#EFF3F8]",
  pending: "text-[#F8B02D] bg-[#FFFAF2]",
  onShelf: "text-[#22CE76] bg-[#ECFCF4]",
  rejected: "text-[#E5616E] bg-[#FAEDEE]",
  offShelf: "text-[var(--mw-gray-3)] bg-[var(--mw-gray-9)]",
} as const;

/** 专家状态键（卡片标签与状态筛选共用的唯一事实来源）。
 * 个人专家按发布记录走（isRegister 但 assetStatus 缺失按「待上架」）；
 * 未上架个人专家（从未上架/撤回后）= 草稿（本地状态，定义表情况1/情况2撤回）；
 * 市场安装专家只认资产列表的市场态（on_shelf/off_shelf → 已上架/已下架），
 * 审核态是发布者视角、市场安装者不可见。 */
type MyExpertStatusKey = "draft" | "pending" | "onShelf" | "rejected" | "offShelf";

function expertStatusKey(
  origin: MyExpertOrigin,
  record: ExpertPublishRecord | undefined,
  marketStatus: string | undefined,
): MyExpertStatusKey | undefined {
  if (record?.isRegister === true ) {
    switch (record.assetStatus) {
      case "reviewing":
        return "pending";
      case "on_shelf":
        return "onShelf";
      case "review_rejected":
        return "rejected";
      case "off_shelf":
        return "offShelf";
      case "user_cancel":
        // 撤回上架申请后回到草稿态（定义表情况2：撤回至草稿态）。
        break;
      default:
        return "pending";
    }
  }
  // 未上架个人专家 = 草稿；市场安装走资产列表市场态。
  if (origin === "personal") return "draft";
  if (marketStatus === "on_shelf") return "onShelf";
  if (marketStatus === "off_shelf") return "offShelf";
  return undefined;
}

/** 状态键 → 标签文案（含「本地已更新」变体）与配色；筛选下拉选项也从本表生成。
 * 键顺序即筛选选项顺序（设计稿 2684:017937：草稿/待上架/待上架(本地已更新)/
 * 被驳回/已上架/已上架(本地已更新)/已下架）。 */
const EXPERT_STATUS_LABELS: Record<
  MyExpertStatusKey,
  { label: string; unsyncedLabel?: string; className: string }
> = {
  draft: { label: "草稿", className: EXPERT_STATUS_TAG_CLASS.draft },
  pending: {
    label: "待上架",
    unsyncedLabel: "待上架（本地已更新）",
    className: EXPERT_STATUS_TAG_CLASS.pending,
  },
  rejected: { label: "已驳回", className: EXPERT_STATUS_TAG_CLASS.rejected },
  onShelf: {
    label: "已上架",
    unsyncedLabel: "已上架（本地已更新）",
    className: EXPERT_STATUS_TAG_CLASS.onShelf,
  },
  offShelf: { label: "已下架", className: EXPERT_STATUS_TAG_CLASS.offShelf },
};

/** 发布记录/市场态 → 状态标签文案/配色；无状态可展示时返回 undefined。 */
function expertStatusTagDisplay(
  origin: MyExpertOrigin,
  record: ExpertPublishRecord | undefined,
  marketStatus: string | undefined,
  unsynced: boolean,
): { label: string; className: string } | undefined {
  const key = expertStatusKey(origin, record, marketStatus);
  if (!key) return undefined;
  const display = EXPERT_STATUS_LABELS[key];
  return {
    label: unsynced && display.unsyncedLabel ? display.unsyncedLabel : display.label,
    className: display.className,
  };
}

/** 状态筛选值：状态键 +「本地已更新」变体（仅待上架/已上架有变体）。 */
function expertStatusFilterValue(key: MyExpertStatusKey, unsynced: boolean): string {
  if (unsynced && (key === "pending" || key === "onShelf")) return `${key}-local-updated`;
  return key;
}

/** 专家状态筛选选项 */
const EXPERT_STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "all", label: "全部" },
  ...(["draft", "pending", "rejected", "onShelf", "offShelf"] as const satisfies readonly MyExpertStatusKey[]).flatMap(
    (key) => {
      const display = EXPERT_STATUS_LABELS[key];
      return display.unsyncedLabel
        ? [
            { value: key, label: display.label },
            { value: `${key}-local-updated`, label: display.unsyncedLabel },
          ]
        : [{ value: key, label: display.label }];
    },
  ),
];

/** 创建方式筛选（：AI创建 = 现有列表
 * （专家管理器生成的个人包 + 市场安装）；「手动创建」预留给后续表单化创建
 * 接口，接入前该选项下为空列表。 */
type MyExpertCreationMethodFilter =  "ai" | "manual";

const CREATION_METHOD_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "ai", label: "AI创建" },
  { value: "manual", label: "手动创建" },
];

type MyExpertMarketCard = {
  createUserName?: string;
  orgName?: string;
  didContent?: string;
  constructionType?: SkillConstructionType;
  businessTypeName?: string;
  sourceChannel?: string;
  /** 市场列表行 createdTime：市场安装（含专家团召唤）卡片「更新时间」展示值。 */
  createdTime?: string;
  iconDownloadUrl?: string;
  /** 资产列表市场态（on_shelf/off_shelf）：市场安装专家卡状态标签用。 */
  assetStatus?: string;
};

type MyExpertItem =
  | {
      kind: "expert";
      origin: MyExpertOrigin;
      catalogEntry?: ExpertCatalogEntryView;
      market?: MyExpertMarketCard;
      id: string;
      /** 资产接口返回的资产 ID；自建包无 assetId → null。 */
      assetId: string | null;
      name: string;
      subtitle: string;
      description: string;
      avatarSrc?: string;
      tags: string[];
      /** 最新版本号（资产接口 latestVersion；自建包无此字段）。 */
      latestVersion?: string;
      /** 上架发布记录（experts/registry.json overlay，上架提交成功后写入）。 */
      publishRecord?: ExpertPublishRecord;
      /** 非草稿态（已注册/市场安装）业务类型：市场列表 businessTypeName 或发布记录注册值。 */
      businessTypeName?: string;
      /** 非草稿态（已注册/市场安装）资产来源：市场列表 constructionType。 */
      constructionType?: SkillConstructionType;
      /**
       * 上架时携带的注册资产原始对象（queryRegisteredAssets 原始 data 中 assetId 与
       * 卡片一致的那个对象，parseRegisteredAssetRows 之前的原样数据；未上架/未注册态无值）：
       * 仅透传到上架流程供核对，不参与状态判定。
       */
      registeredRaw?: unknown;
      /** 注册资产行 createTime / 市场行 createdTime（卡片「更新时间」展示值）；草稿态两者皆无，不展示。 */
      createTime?: string;
      source: PresetExpert;
    }
  | {
      kind: "team";
      origin: MyExpertOrigin;
      catalogEntry?: ExpertCatalogEntryView;
      market?: MyExpertMarketCard;
      id: string;
      /** 资产接口返回的资产 ID；自建包无 assetId → null。 */
      assetId: string | null;
      name: string;
      subtitle: string;
      description: string;
      avatarSrc?: string;
      tags: string[];
      /** 最新版本号（资产接口 latestVersion；自建包无此字段）。 */
      latestVersion?: string;
      /** 上架发布记录（experts/registry.json overlay，上架提交成功后写入）。 */
      publishRecord?: ExpertPublishRecord;
      /** 非草稿态（已注册/市场安装）业务类型：市场列表 businessTypeName 或发布记录注册值。 */
      businessTypeName?: string;
      /** 非草稿态（已注册/市场安装）资产来源：市场列表 constructionType。 */
      constructionType?: SkillConstructionType;
      /**
       * 上架时携带的注册资产原始对象（queryRegisteredAssets 原始 data 中 assetId 与
       * 卡片一致的那个对象，parseRegisteredAssetRows 之前的原样数据；未上架/未注册态无值）：
       * 仅透传到上架流程供核对，不参与状态判定。
       */
      registeredRaw?: unknown;
      /** 注册资产行 createTime / 市场行 createdTime（卡片「更新时间」展示值）；草稿态两者皆无，不展示。 */
      createTime?: string;
      source: PresetTeam;
      memberCount: number;
    };

const WS_ICON_BASE = `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}expert-workspace-icons/`;

/**
 * 专家卡片「更新时间」展示值：LocalDateTime 形态（如 "2026-09-29T17:22:14"）按设计稿
 * 2881:028548 转为 "2026/09/29 17:22:14"，其他形态原样透传；空值返回 undefined。
 */
function formatExpertCreateTime(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})/);
  return match ? `${match[1]}/${match[2]}/${match[3]} ${match[4]}` : trimmed;
}

/**
 * 注册资产原始行（queryRegisteredAssets 原始 data 的单行对象）的 createTime 展示值；
 * 行缺失或字段非字符串时返回 undefined（草稿态即无注册行）。
 */
function registeredRawCreateTime(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = Reflect.get(raw, "createTime");
  if (typeof value !== "string") return undefined;
  return formatExpertCreateTime(value);
}

type FolderNoticeState = {
  item: MyExpertItem;
  title: string;
  message: string;
  tone: "success" | "error";
};

function tagsFromClassification(
  classification: PresetExpert["classification"] | PresetTeam["classification"],
  fallback: string[],
  explicitTags: string[] = [],
): string[] {
  const preferred = explicitTags.map((tag) => tag.trim()).filter(Boolean);
  if (preferred.length > 0) return preferred.slice(0, 4);
  if (!classification) return fallback;
  const raw = [
    classification.scene.replace(/场景$/, ""),
    classification.subdomain.replace(/领域$/, ""),
    classification.domain.replace(/领域$/, ""),
  ];
  const tags: string[] = [];
  for (const tag of raw) {
    const trimmed = tag.trim();
    if (trimmed && !tags.includes(trimmed)) tags.push(trimmed);
  }
  return tags.slice(0, 4);
}

/** 与专家/专家团市场一致：pills 与过滤只认卡片底栏 `businessTypeName`
 * （顶层回填值优先，market 值兜底——personal 专家无 market）。 */
function itemBusinessTypeName(item: MyExpertItem): string {
  return entryBusinessTypeName({
    businessTypeName: item.businessTypeName ?? item.market?.businessTypeName,
  });
}

/** 卡片是否含技能：source.skillCount 与目录条目 skillIds 任一 > 0 即判定含技能，不再依赖 assetId 区分来源。
 *  已注册待重上架的自建专家 assetId 已存在但 catalogEntry 缺失，仍按 skillCount 正确判定。 */
function itemHasSkill(item: MyExpertItem): boolean {
  const byCount = (item.source.skillCount ?? 0) > 0;
  const byIds = (item.catalogEntry?.skillIds?.length ?? 0) > 0;
  return byCount || byIds;
}

function expertToItem(expert: PresetExpert): MyExpertItem {
  return {
    kind: "expert",
    origin: "personal",
    id: expert.id,
    assetId: null,
    name: expert.name,
    subtitle: expert.subtitle || expert.category || "个人专家",
    description: expert.description || "可结合知识中心资料、连接器与已安装技能，输出可评审的方案与文档。",
    avatarSrc: expert.avatarSrc,
    tags: tagsFromClassification(expert.classification, ["个人专家", "知识处理", "方案输出"], expert.tags),
    source: expert,
  };
}

function teamMemberCount(team: PresetTeam): number {
  return Math.max(team.memberCount, team.agentCount ?? 0, 1 + team.subagents.length);
}

/** 专家团成员扩展字段：遍历团长（primaryMember）与全部成员（subagents），
 *  取每个对象的 name 与 profession，按 `名称 · 角色` 用 `；` 连接，
 *  包装成上架接口所需的 JSON 对象字符串（extra）。 */
function teamMembersExtra(team: PresetTeam): string {
  const members = [
    team.primaryMember,
    ...(team.subagents ?? []),
  ]
    .filter((member): member is NonNullable<typeof member> => Boolean(member))
    .map((member) => {
      const name = (member.name || member.title || member.id || "").trim();
      const profession = (member.profession || member.title || "").trim();
      return name && profession ? `${name} · ${profession}` : name || profession;
    })
    .filter(Boolean);
  return JSON.stringify({ members: members.join("；") });
}

function teamToItem(team: PresetTeam): MyExpertItem {
  const members = team.subagents.map((agent) => agent.profession || agent.title || agent.id);
  return {
    kind: "team",
    origin: "personal",
    id: team.slug,
    assetId: null,
    name: team.name,
    subtitle: team.primaryMember?.profession || team.primaryTitle || "专家团",
    description: team.summary || (members.length > 0 ? members.join("、") : "多专家协作流程"),
    avatarSrc: team.avatarSrc,
    tags: tagsFromClassification(team.classification, ["专家团", "多角色协作", "流程编排"], team.tags),
    source: team,
    memberCount: teamMemberCount(team),
  };
}

/** 与 summonExpert / summonTeam 的 agentId 推导同源，供删除后的选中态清理复用。 */
function myExpertPrimaryAgentId(item: MyExpertItem): string {
  return item.kind === "team" ? item.source.primaryAgentId : item.source.primaryAgentId || item.source.id;
}

function marketCardFromAsset(entry: ExpertAssetEntry | TeamAssetEntry): MyExpertMarketCard {
  return {
    ...(entry.createUserName ? { createUserName: entry.createUserName } : {}),
    ...(entry.orgName ? { orgName: entry.orgName } : {}),
    ...(entry.didContent ? { didContent: entry.didContent } : {}),
    ...(entry.constructionType ? { constructionType: entry.constructionType } : {}),
    ...(entry.businessTypeName ? { businessTypeName: entry.businessTypeName } : {}),
    ...(entry.createdTime ? { createdTime: entry.createdTime } : {}),
    ...(entry.sourceChannel ? { sourceChannel: entry.sourceChannel } : {}),
    ...(entry.iconDownloadUrl ? { iconDownloadUrl: entry.iconDownloadUrl } : {}),
    ...(entry.assetStatus ? { assetStatus: entry.assetStatus } : {}),
  };
}

function expertAssetToMyExpertItem(
  entry: ExpertAssetEntry,
  catalogEntry: ExpertCatalogEntryView,
): MyExpertItem {
  return {
    kind: "expert",
    origin: "installed",
    catalogEntry,
    market: marketCardFromAsset(entry),
    id: entry.preset.id,
    assetId: entry.assetId,
    name: entry.assetName,
    subtitle: entry.createUserName || entry.orgName || entry.preset.subtitle || "",
    description: entry.description,
    avatarSrc: entry.iconDownloadUrl ?? entry.preset.avatarSrc,
    tags: entry.tags.slice(0, 4),
    latestVersion: entry.latestVersion,
    source: entry.preset,
  };
}

function teamAssetToMyExpertItem(
  entry: TeamAssetEntry,
  catalogEntry: ExpertCatalogEntryView,
): MyExpertItem {
  return {
    kind: "team",
    origin: "installed",
    catalogEntry,
    market: marketCardFromAsset(entry),
    id: entry.preset.slug,
    assetId: entry.assetId,
    name: entry.assetName,
    subtitle: entry.createUserName || entry.orgName || "",
    description: entry.description,
    avatarSrc: entry.iconDownloadUrl ?? entry.preset.avatarSrc,
    tags: entry.tags.slice(0, 4),
    latestVersion: entry.latestVersion,
    source: entry.preset,
    memberCount: Math.max(entry.preset.memberCount, catalogEntry.memberCount),
  };
}

function isAlreadyListedAsPersonal(item: MyExpertItem, personalKeys: Set<string>): boolean {
  if (personalKeys.has(`${item.kind}:${item.id}`)) return true;
  const slug = item.catalogEntry?.slug?.trim();
  return Boolean(slug && personalKeys.has(`${item.kind}:${slug}`));
}

/** 自建包 + 市场页能对上 catalog 的「已安装」资产（与专家页绿标同一套匹配，不dump未上架的 installed 包）。 */
export function collectMyExpertList(input: {
  personalExperts: readonly PresetExpert[];
  personalTeams: readonly PresetTeam[];
  catalog: readonly ExpertCatalogEntryView[];
  expertAssets: readonly ExpertAssetEntry[];
  teamAssets: readonly TeamAssetEntry[];
}): MyExpertItem[] {
  const catalog = [...input.catalog];
  const personal = [...input.personalExperts.map(expertToItem), ...input.personalTeams.map(teamToItem)];
  const personalKeys = new Set(personal.map((item) => `${item.kind}:${item.id}`));
  const installedExperts = findInstalledMarketAssets(catalog, [...input.expertAssets], (asset) => asset.preset.id)
    .map(({ asset, catalogEntry }) => expertAssetToMyExpertItem(asset, catalogEntry))
    .filter((item) => !isAlreadyListedAsPersonal(item, personalKeys));
  const installedTeams = findInstalledMarketAssets(catalog, [...input.teamAssets], (asset) => asset.preset.slug)
    .map(({ asset, catalogEntry }) => teamAssetToMyExpertItem(asset, catalogEntry))
    .filter((item) => !isAlreadyListedAsPersonal(item, personalKeys));
  return mergeMyExpertItems(personal, [...installedExperts, ...installedTeams]);
}

function mergeMyExpertItems(
  personal: readonly MyExpertItem[],
  installed: readonly MyExpertItem[],
): MyExpertItem[] {
  return [...personal, ...installed].sort((left, right) => left.name.localeCompare(right.name, "zh-Hans-CN"));
}

export function MyExpertsPage() {
  const navigate = useNavigate();
  const { onStartNewTask } = useModuleShellOutlet();
  // 召唤带着 MW 侧的预填意图：回 MW 新建任务草稿。
  const openNewTask = () => {
    if (onStartNewTask) onStartNewTask();
    else navigate("/session");
  };

  /** 自动化弹窗来选专家时回 /automation 恢复草稿；否则走新建任务。 */
  const finishSummonOrReturnToAutomation = (preset: Parameters<typeof selectExpertPreset>[0]) => {
    if (completeAutomationExpertPick(preset)) {
      navigate("/automation");
      return;
    }
    selectExpertPreset(preset);
    openNewTask();
  };
  const setHomeSurfaceActive = useUiStateStore((state) => state.setHomeSurfaceActive);
  useEffect(() => {
    setHomeSurfaceActive(true);
    return () => setHomeSurfaceActive(false);
  }, [setHomeSurfaceActive]);
  const accountId = useAccountId();
  const activeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const workspaceRoot = useActiveWorkspaceRoot();
  const [filter, setFilter] = useState<MyExpertFilter>("expert");
  const [categoryFilter, setCategoryFilter] = useState("all");
  // 专家名称搜索（页面级，切 Tab 保留）；筛选为 Tab 级，切 Tab 重置。
  const [searchQuery, setSearchQuery] = useState("");
  const [creationMethodFilter, setCreationMethodFilter] = useState<MyExpertCreationMethodFilter>("ai");
  const [statusFilter, setStatusFilter] = useState("all");
  // 手动创建列表（数智员工）句柄：搜索框经 ref 驱动其服务端搜索（组件原生暴露）。
  const employeeListRef = useRef<ComponentRef<typeof EmployeeExpertsList> | null>(null);
  // 创建方式选择弹窗（稿 2881:007336）与手动创建抽屉（EmployeeCreateDrawer）开关。
  const [createChoiceOpen, setCreateChoiceOpen] = useState(false);
  const [manualCreateDrawerOpen, setManualCreateDrawerOpen] = useState(false);
  const [uploadExpertOpen, setUploadExpertOpen] = useState(false);
  const [personalExperts, setPersonalExperts] = useState<PresetExpert[]>([]);
  const [personalTeams, setPersonalTeams] = useState<PresetTeam[]>([]);
  const [personalLoaded, setPersonalLoaded] = useState(false);
  const [preview, setPreview] = useState<ExpertDetail | null>(null);
  const [folderNotice, setFolderNotice] = useState<FolderNoticeState | null>(null);
  const [preparingIntent, setPreparingIntent] = useState<ExpertManagerIntent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MyExpertItem | null>(null);
  const [deletingSlugs, setDeletingSlugs] = useState<Set<string>>(() => new Set());
  const [onShelfItem, setOnShelfItem] = useState<MyExpertItem | null>(null);
  // 「下架」确认弹窗目标（菜单触发，仅 on_shelf 已注册专家可达）。
  const [offShelfTarget, setOffShelfTarget] = useState<MyExpertItem | null>(null);
  // 「查看驳回信息」弹窗目标（菜单触发，仅 review_rejected 已注册专家可达）。
  const [rejectInfoTarget, setRejectInfoTarget] = useState<MyExpertItem | null>(null);
  /** queryRegisteredAssets 原始 data 里与卡片 assetId 匹配的对象按 assetId 索引：从列表刷新写入，卡片「上架」时透传。 */
  const [registeredRawById, setRegisteredRawById] = useState<ReadonlyMap<string, unknown>>(
    () => new Map(),
  );
  const preparationInFlightRef = useRef(false);

  // 上架发布记录（experts/registry.json overlay）：上架弹窗回写、下架/撤回状态流转、
  // 卡片徽章与状态动作共用同一 store 实例，写后全页实时可见。
  const {
    data: publishOverrides,
    updateKey: updatePublishRecord,
  } = useExpertPublishRecord();

  const { entries: catalog, loaded: catalogLoaded, refresh: refreshCatalog } = useExpertCatalog();
  const {
    expertEntries,
    teamEntries,
    catalogLoading,
    refetch: refetchAssets,
  } = useExpertAssets();

  const refreshPersonal = useCallback(async () => {
    try {
      const result = await listMyExpertPackages();
      console.log("自建包列表数据=========", result);
      setPersonalExperts(result.experts);
      setPersonalTeams(result.teams);
    } catch {
      setPersonalExperts([]);
      setPersonalTeams([]);
    } finally {
      setPersonalLoaded(true);
    }
  }, []);

  const refreshItems = useCallback(async () => {
    await Promise.all([refreshPersonal(), refreshCatalog()]);
    refetchAssets();
  }, [refreshCatalog, refreshPersonal, refetchAssets]);
  const expertUninstall = useExpertUninstall(refreshItems);
  const { requestUninstall } = expertUninstall;

  const preparationRunner = useMemo(
    () => createExpertManagerPreparationRunner({
      inspect: inspectExpertManagerSkill,
      ensure: ensureExpertManagerSkill,
      reconcileRegistry: () => notifySkillRegistryChanged({ accountId }),
      runtimeEnabled: () => isExpertManagerRuntimeEnabled(accountId),
      confirmInstall: confirmExpertManagerInstall,
      confirmRuntimeEnable: confirmExpertManagerRuntimeEnable,
      enableRuntime: () => enableExpertManagerRuntime(accountId),
      completeHandoff: (intent) => {
        const workspaceId = activeWorkspace?.id?.trim() ?? "";
        if (!workspaceId) throw new Error("未找到可用工作空间。");
        const handoff = intent.action === "edit"
          ? stageExpertManagerHandoff(
              workspaceId,
              intent.kind,
              { action: "edit", id: intent.id },
            )
          : stageExpertManagerHandoff(workspaceId, intent.kind);
        navigate(workspaceSessionRoute(workspaceId), {
          state: managerHandoffNavigationState(handoff),
        });
      },
    }),
    [accountId, activeWorkspace?.id, navigate],
  );

  const runPreparation = async (intent: ExpertManagerIntent) => {
    if (preparationInFlightRef.current) return;
    if (!activeWorkspace?.id?.trim()) {
      const error = resolveMobileWorkExtensionError("expertWorkspaceInvalid");
      toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
      return;
    }
    preparationInFlightRef.current = true;
    setPreparingIntent(intent);
    try {
      const result = await preparationRunner(intent);
      if (!result.ok && !result.busy && !result.cancelled) {
        console.error("[my-experts] Expert Manager preparation failed", result);
        const error = resolveMobileWorkExtensionError(result);
        toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
      }
      if (result.ok) {
        // 组 B 云更新通道：使用入口即时比对云端版本，命中即安装（fail-open，
        // 不阻断交接；assetId 未登记时全程短路）。
        void (async () => {
          const root = workspaceRoot || (await resolveActiveWorkspaceRoot().catch(() => ""));
          if (root) {
            await installSystemSkillCloudUpdateOnUseFromBridge(
              MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
              root,
            );
          }
        })();
      }
    } catch (error) {
      console.error("[my-experts] Expert Manager preparation exception", error);
      const presentation = resolveMobileWorkExtensionError("expertManagerFailed");
      toast.error(formatMobileWorkErrorTitle(presentation), { description: presentation.description });
    } finally {
      preparationInFlightRef.current = false;
      setPreparingIntent(null);
    }
  };

  const prepareExpertManager = async (intent: ExpertManagerIntent) => {
    await runPreparation(intent);
  };

  useEffect(() => {
    void refreshPersonal();
  }, [refreshPersonal]);

  const items = useMemo(
    () =>
      collectMyExpertList({
        personalExperts,
        personalTeams,
        catalog,
        expertAssets: expertEntries,
        teamAssets: teamEntries,
      }).map((item) => {
        const publishRecord = publishOverrides[item.id]?.custom;
        const enriched: MyExpertItem = { ...item, publishRecord };
        // 非草稿态（已注册 isRegister / 市场安装）补齐 assetId 与 businessTypeName：
        // 自建包注册前 assetId 恒 null，注册后取发布记录 registeredAssetId；
        // businessTypeName 市场安装取资产列表值，自建包取发布记录注册值。
        const registered = publishRecord?.isRegister === true;
        const nonDraft = registered || item.origin === "installed";
        if (!nonDraft) return enriched;
        // 旧发布记录（businessTypeName 落库字段引入前注册）缺该字段：按
        // registeredAssetId 回查资产列表兜底（已上架资产必在列表内）。
        const registeredAssetId = publishRecord?.registeredAssetId;
        const marketRow = registeredAssetId
          ? expertEntries.find((entry) => entry.assetId === registeredAssetId)
            ?? teamEntries.find((entry) => entry.assetId === registeredAssetId)
          : undefined;
        const finalAssetId = enriched.assetId ?? registeredAssetId ?? null;
        const registeredRaw = finalAssetId ? registeredRawById.get(finalAssetId) : undefined;
        // 「更新时间」：自建已注册取注册行 createTime，市场安装（含专家团召唤）取
        // 市场行 createdTime；两者同为 LocalDateTime 形态，共用同一格式转换。
        const createTime =
          registeredRawCreateTime(registeredRaw)
          ?? (enriched.market?.createdTime
            ? formatExpertCreateTime(enriched.market.createdTime)
            : undefined);
        return {
          ...enriched,
          assetId: finalAssetId,
          ...(finalAssetId && registeredRaw !== undefined ? { registeredRaw } : {}),
          ...(createTime ? { createTime } : {}),
          businessTypeName:
            enriched.market?.businessTypeName
              ?? publishRecord?.businessTypeName
              ?? marketRow?.businessTypeName,
          constructionType:
            enriched.market?.constructionType ?? marketRow?.constructionType,
        };
      }),
    [catalog, expertEntries, personalExperts, personalTeams, publishOverrides, registeredRawById, teamEntries],
  );
  const listReady = personalLoaded && catalogLoaded && !catalogLoading;

  // 进入页面（自建列表就绪）及切换 我的专家/我的专家团 子 Tab 时批量刷新已注册专家的
  // 审核状态——收集发布记录里 isRegister 且带 registeredAssetId 的专家，按
  // registeredAssetType 分组一次 queryRegisteredAssets 拉回最新 assetStatus 写回 overlay。
  // 候选经 ref 现取、仅状态变化时写入，避免「写入→reload→再触发」循环；查询/写入失败
  // 静默保留旧值，不破坏离线可用性（与技能域已安装列表同方案）。
  const publishOverridesRef = useRef(publishOverrides);
  publishOverridesRef.current = publishOverrides;
  useEffect(() => {
    if (!personalLoaded) return;
    const candidates = Object.entries(publishOverridesRef.current)
      .filter(([, o]) => o?.custom?.isRegister === true && o.custom.registeredAssetId)
      .map(([id, o]) => ({
        id,
        assetId: o.custom?.registeredAssetId ?? "",
        assetType: o.custom?.registeredAssetType ?? "expert",
        status: o.custom?.assetStatus ?? "",
      }));
    if (candidates.length === 0) return;
    let cancelled = false;
    const groups = new Map<"expert" | "group", typeof candidates>();
    for (const candidate of candidates) {
      const group = groups.get(candidate.assetType) ?? [];
      group.push(candidate);
      groups.set(candidate.assetType, group);
    }
    void Promise.all(
      [...groups].map(async ([assetType, group]) => {
        const result = await queryRegisteredAssets({
          pageNum: 1,
          pageSize: Math.max(200, group.length),
          assetIds: group.map((candidate) => candidate.assetId),
          assetType,
        });
        return { assetType, result };
      }),
    )
      .then(async (pairs) => {
        if (cancelled) return;
        // 原始 data 里与卡片 assetId 匹配的单个对象按 assetId 留存，供「上架」透传（registeredRaw）。
        const rawById = new Map<string, unknown>();
        const rows: RegisteredAssetRow[] = [];
        for (const pair of pairs) {
          for (const row of extractEnvelopeRows(pair.result.data)) {
            if (typeof row !== "object" || row === null) continue;
            const rawId = Reflect.get(row, "assetId");
            if (typeof rawId === "string" && rawId.trim()) rawById.set(rawId.trim(), row);
          }
          rows.push(...pair.result);
        }
        setRegisteredRawById(rawById);
        const statusByAssetId = new Map(rows.map((row) => [row.assetId, row.assetStatus] as const));
        await Promise.all(candidates.map(async ({ id, assetId, status }) => {
          const next = statusByAssetId.get(assetId);
          // 接口无返回/空状态时保留旧快照；与旧值一致时不写，避免无谓 registry 落盘。
          if (!next || next === status) return;
          await updatePublishRecord(id, (current) => ({
            ...current,
            custom: { ...current?.custom, assetStatus: next },
          }));
        }));
      })
      .catch((error) => {
        console.warn("[my-experts] failed to refresh registered asset status", error);
      });
    return () => {
      cancelled = true;
    };
  }, [personalLoaded, updatePublishRecord, filter]);

  // 已发布专家的本地内容变更检测（与技能域 tabs-skills 同方案）：当前目录指纹与发布时
  // 写入的 contentMd5 比对，不一致 → 状态标签显示「待上架/已上架（本地已更新）」。
  // 仅覆盖待上架/已上架且带指纹的专家；指纹缺失（老数据）或计算失败按未修改处理。
  // 切换 我的专家/我的专家团 子 Tab、窗口回焦/重新可见时重算（专家经 Expert Manager
  // 或打开文件夹改动后回到本页生效）。
  const [unsyncedIds, setUnsyncedIds] = useState<ReadonlySet<string>>(new Set());
  const [contentEpoch, setContentEpoch] = useState(0);
  // 候选收敛为「id|kind|published」拼接签名：批量刷新每写一个 assetStatus 都会重建
  // items（新数组身份），若直接依赖 items 会触发整轮指纹重算——签名不变则 memo 命中，
  // 指纹 effect 不重跑（重算只由回焦 bump contentEpoch 驱动）。
  const unsyncedCandidates = useMemo(
    () =>
      items
        .filter(
          (item) =>
            (item.publishRecord?.assetStatus === "reviewing" || item.publishRecord?.assetStatus === "on_shelf")
            && item.publishRecord.contentMd5,
        )
        .map((item) => ({
          id: item.id,
          kind: item.origin === "personal" ? "personal" : "installed",
          published: item.publishRecord?.contentMd5 ?? "",
        })),
    [items],
  );
  const unsyncedSignature = unsyncedCandidates
    .map((candidate) => `${candidate.id}|${candidate.kind}|${candidate.published}`)
    .join(";");
  useEffect(() => {
    const candidates = unsyncedSignature
      .split(";")
      .filter(Boolean)
      .map((entry) => {
        const [id, kind, published] = entry.split("|");
        return { id, kind, published };
      });
    if (candidates.length === 0) {
      setUnsyncedIds((previous) => (previous.size === 0 ? previous : new Set()));
      return;
    }
    let cancelled = false;
    void Promise.all(
      candidates.map(async ({ id, kind, published }) => {
        try {
          return [id, (await getExpertContentMd5(kind, id)) !== published] as const;
        } catch (error) {
          console.warn("[my-experts] contentMd5 比对失败，按未修改处理", id, error);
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
  }, [unsyncedSignature, contentEpoch, filter]);

  // 外部改动（Expert Manager 编辑、打开文件夹改 expert.json 等）不产生应用内事件：
  // 回到窗口（聚焦/重新可见）时 bump contentEpoch 触发重算；无比对候选时不挂监听。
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

  const kindItems = useMemo(
    () => items.filter((item) => item.kind === filter),
    [filter, items],
  );
  // 专家名称搜索。
  const searchedItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return kindItems;
    return kindItems.filter((item) => item.name.toLowerCase().includes(query));
  }, [kindItems, searchQuery]);
  // 创建方式筛选：AI创建 = 现有列表全部条目（本地筛选）；「手动创建」渲染独立的
  // EmployeeExpertsList（服务端分页列表），不走本地 items，此处返回空即可。
  const creationFilteredItems = useMemo(
    () => (creationMethodFilter === "manual" ? [] : searchedItems),
    [creationMethodFilter, searchedItems],
  );
  // 专家状态筛选：与卡片状态标签同一事实来源（expertStatusKey + 本地已更新变体）。
  const statusFilteredItems = useMemo(() => {
    if (statusFilter === "all") return creationFilteredItems;
    return creationFilteredItems.filter((item) => {
      const key = expertStatusKey(item.origin, item.publishRecord, item.market?.assetStatus);
      return key ? expertStatusFilterValue(key, unsyncedIds.has(item.id)) === statusFilter : false;
    });
  }, [creationFilteredItems, statusFilter, unsyncedIds]);

  // 进入手动创建模式时，把搜索框已有词应用到其服务端列表（组件挂载在子级 effect
  // 之后执行，此处的 search 请求后发后至、覆盖挂载拉取）。仅随模式切换触发一次，
  // 手动模式下的输入由搜索框 onChange 直接驱动，不放 searchQuery 依赖以免重复请求。
  useEffect(() => {
    if (creationMethodFilter === "manual" && searchQuery.trim()) {
      employeeListRef.current?.search(searchQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationMethodFilter]);
  const categoryOptions = useMemo(
    // 顶层 businessTypeName（发布记录/资产列表回填）优先，market 值兜底——
    // personal 专家无 market，只读 market 会漏掉其业务类型。搜索/筛选命中后
    // 只保留当前可见卡片的业务类型（与专家市场页行为一致）。
    () =>
      collectExpertBusinessTypePills(
        statusFilteredItems.map((item) => ({
          businessTypeName: item.businessTypeName ?? item.market?.businessTypeName,
        })),
      ),
    [statusFilteredItems],
  );
  const filteredItems = useMemo(
    () =>
      statusFilteredItems.filter((item) => categoryFilter === "all" || itemBusinessTypeName(item) === categoryFilter),
    [categoryFilter, statusFilteredItems],
  );

  useEffect(() => {
    if (categoryFilter !== "all" && !categoryOptions.some((option) => option.key === categoryFilter)) {
      setCategoryFilter("all");
    }
  }, [categoryFilter, categoryOptions]);

  // _assetId 不再只是占位：resolveSummonPrompt 在需要示例兜底时用它拉资产详情。
  // 召唤是用户动作：包携带的技能按清单打 expert 来源标记（打标体系见 skill-origin-marking；
  // 幂等——已有 user_import/market 标记的条目不会被覆盖）。
  const markSummonedPackageSkills = useCallback(async (skills: readonly string[], originRef: string) => {
    const ids = skills.map((id) => id.trim()).filter(Boolean).map((id) => ({ id, originRef }));
    if (!accountId || ids.length === 0) return;
    try {
      await markSkillOriginsAfterReconcile({ accountId, origin: "expert", skills: ids });
    } catch (error) {
      // 打标失败不阻断召唤：下一次对账按三源清单补标。
      console.warn("[experts] 召唤技能来源打标失败", originRef, error);
    }
  }, [accountId]);

  const summonExpert = async (expert: PresetExpert, _assetId?: string, prompt?: string) => {
    void markSummonedPackageSkills(expert.skills ?? [], expert.id);
    const agentId = expert.primaryAgentId || expert.id;
    const resolvedPrompt = await resolveSummonPrompt({
      source: expert,
      isTeam: false,
      title: expert.name,
      assetId: _assetId,
      prompt,
    });
    finishSummonOrReturnToAutomation({
      kind: "expert",
      id: expert.id,
      name: expert.name,
      avatarSrc: expert.avatarSrc,
      prompt: resolvedPrompt,
      ...(expert.description ? { description: expert.description } : {}),
      agentId,
      expertSlug: expert.id,
      packageSource: expert.source,
      packageRevision: expert.packageRevision,
    });
  };

  const summonTeam = async (team: PresetTeam, _assetId?: string, prompt?: string) => {
    void markSummonedPackageSkills(team.skills ?? [], team.slug);
    const resolvedPrompt = await resolveSummonPrompt({
      source: team,
      isTeam: true,
      title: team.name,
      assetId: _assetId,
      prompt,
    });
    finishSummonOrReturnToAutomation({
      kind: "team",
      id: team.slug,
      name: team.name,
      avatarSrc: team.avatarSrc,
      prompt: resolvedPrompt,
      ...(team.summary ? { description: team.summary } : {}),
      agentId: team.primaryAgentId,
      teamSlug: team.slug,
      packageSource: team.source,
      packageRevision: team.packageRevision,
      ...(team.subagents?.length ? { memberIds: team.subagents.map((member) => member.id) } : {}),
    });
  };

  const handleUseItem = (item: MyExpertItem, prompt?: string) => {
    const assetId = item.assetId ?? item.catalogEntry?.assetId ?? undefined;
    if (item.origin === "installed" && item.catalogEntry) {
      // installed 条目来自 catalog 索引（不带头像字段）；选中前先取一次包目录头像，
      // 使工具栏与「最近召唤」能显示真实头像，获取失败则回退到默认图标。
      // 预填走 resolveSummonPrompt 统一口径（显式 prompt > defaultPrompt > 详情示例），
      // 与 personal 卡片、详情弹窗同源，专家/专家团都不落空。
      const entry = item.catalogEntry;
      void (async () => {
        const pending = await catalogEntryToPendingExpertWithAvatar(entry);
        const resolvedPrompt = await resolveSummonPrompt({
          source: item.source,
          isTeam: item.kind === "team",
          title: item.name,
          assetId,
          prompt,
        });
        finishSummonOrReturnToAutomation({
          ...pending,
          prompt: resolvedPrompt,
          ...(item.description ? { description: item.description } : {}),
        });
      })();
      return;
    }
    if (item.kind === "expert") {
      void summonExpert(item.source, assetId, prompt);
      return;
    }
    void summonTeam(item.source, assetId, prompt);
  };

  const previewItem = (item: MyExpertItem) => {
    /* 
      详情接口身份与专家页对齐：优先顶层 assetId（市场资产；自建已上架为发布记录
      registeredAssetId），团队成员等详情字段两页走同一数据源；草稿自建无 assetId
      时回退 catalogEntry（personal 条目无值 → 不拉详情，弹窗回退 preset 成员）。
    */
    const assetId = item.assetId ?? item.catalogEntry?.assetId;
    const constructionType = item.constructionType ?? item.market?.constructionType;
    const businessTypeName = item.businessTypeName;
    // 非草稿态（已注册 isRegister / 市场安装）：详情弹窗不展示「擅长领域」。
    const hideExpertise = item.publishRecord?.isRegister === true || item.origin === "installed";
    if (item.kind === "expert") {
      setPreview({
        kind: "expert",
        expert: item.source,
        ...(assetId ? { assetId } : {}),
        ...(constructionType ? { constructionType } : {}),
        ...(businessTypeName ? { businessTypeName } : {}),
        ...(hideExpertise ? { hideExpertise } : {}),
      });
      return;
    }
    setPreview({
      kind: "team",
      team: item.source,
      ...(assetId ? { assetId } : {}),
      ...(constructionType ? { constructionType } : {}),
      ...(businessTypeName ? { businessTypeName } : {}),
      ...(hideExpertise ? { hideExpertise } : {}),
    });
  };

  const editItem = (item: MyExpertItem) => {
    if (item.origin !== "personal") return;
    void prepareExpertManager({ kind: item.kind, action: "edit", id: item.id });
  };

  const createItem = () => {
    void prepareExpertManager({ kind: filter, action: "create" });
  };

  /** 创建入口统一分发（稿 2881:007336）：专家走「创建新专家」选择弹框，专家团直接 AI 创建。
   * 顶部按钮、空状态、网格「+」卡三处 CTA 行为一致。 */
  const handleCreateClick = () => {
    if (filter === "team") {
      createItem();
      return;
    }
    setCreateChoiceOpen(true);
  };

  // 撤回上架申请（审批中状态）：读发布记录 workOrderId → cancelRegister → 整体清理
  // 发布记录（assetStatus 置 user_cancel 作本地痕迹，workOrderId/isRegister/assetInfoId
  // 删除）——撤回即回到未发布态（无徽章、仅上架动作），重新上架走完整管线重建记录
  // （与技能域 withdrawSkill 同构）。缺工单只提示不发请求。
  const withdrawExpert = (item: MyExpertItem) => {
    const workOrderId = publishOverrides[item.id]?.custom?.workOrderId?.trim();
    if (!workOrderId) {
      toast.error(t("skills.publish_withdraw_no_workorder"), {
        duration: 3000,
        position: "top-center",
      });
      return;
    }
    void (async () => {
      try {
        const message = await cancelAssetRegister({ workOrderId });
        await updatePublishRecord(item.id, (current) => {
          const custom = current?.custom;
          if (!custom) return current ?? {};
          const next: ExpertPublishRecord = { ...custom, assetStatus: "user_cancel" };
          delete next.workOrderId;
          delete next.isRegister;
          delete next.assetInfoId;
          delete next.contentMd5;
          return { ...current, custom: next };
        });
        toast.success(message || t("skills.publish_withdraw_success"), {
          duration: 3000,
          position: "top-center",
        });
      } catch (error) {
        toast.error(error instanceof Error && error.message.trim() ? error.message.trim() : '撤回失败', {
          duration: 3000,
          position: "top-center",
        });
      }
    })();
  };

  const deleteItem = (item: MyExpertItem) => {
    if (item.origin === "installed") {
      if (item.catalogEntry) requestUninstall(item.catalogEntry);
      return;
    }
    if (isMyExpertDeleting(item.id)) return;
    const running = hasRunningMyExpertSession(
      item.id,
      listSessionExpertBindings(),
      useSessionActivityStore.getState().statusesByWorkspaceId,
    );
    if (running) {
      const error = resolveMobileWorkExtensionError("expertRunning");
      toast.warning(formatMobileWorkErrorTitle(error), { description: error.description });
      return;
    }
    setDeleteTarget(item);
  };

  const confirmDelete = async () => {
    const item = deleteTarget;
    if (!item) return;
    setDeleteTarget(null);

    const running = hasRunningMyExpertSession(
      item.id,
      listSessionExpertBindings(),
      useSessionActivityStore.getState().statusesByWorkspaceId,
    );
    const gate = beginMyExpertDeletion(item.id, running);
    if (!gate.ok) {
      if (gate.errorCode === "expert-running") {
        const error = resolveMobileWorkExtensionError(gate);
        toast.warning(formatMobileWorkErrorTitle(error), { description: error.description });
      }
      return;
    }

    setDeletingSlugs((current) => new Set(current).add(item.id));
    try {
      const expectedRevision = item.source.packageRevision?.trim();
      if (!expectedRevision) {
        const error = resolveMobileWorkExtensionError("expertRevisionRequired");
        toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
        await refreshItems();
        return;
      }
      const result = await deleteMyExpertPackage({
        slug: item.id,
        expectedKind: item.kind,
        expectedRevision,
      });
      if (result.ok) {
        // 源包已删 = 全局 agent 池里的 agent 也已回收，残留选中态必然撞「未就绪」。
        // 限定 packageSource 避免误伤 slug 撞名的预置条目。
        clearExpertSelectionEverywhere({
          slug: item.id,
          catalogId: item.id,
          primaryAgentId: myExpertPrimaryAgentId(item),
          packageSource: "my-experts",
        });
        try {
          await refreshItems();
          // 成功提示 「专家、专家团下架/卸载成功」）：按卡片
          // 类型区分「专家/专家团」，文案直接写在调用处
          toast.success(`${item.kind === "team" ? "专家团" : "专家"}卸载成功`);
        } catch {
          toast.warning("卸载已完成，但清单刷新失败，请重新进入页面确认");
        }
        return;
      }

      if (result.errorCode === "revision-conflict" || result.errorCode === "package-type-conflict") {
        await refreshItems().catch(() => undefined);
        const error = resolveMobileWorkExtensionError(result);
        toast.warning(formatMobileWorkErrorTitle(error), { description: error.description });
        return;
      }
      if (result.errorCode === "delete-failed") {
        const error = resolveMobileWorkExtensionError(result);
        console.error("[my-experts] delete failed", result);
        toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
        return;
      }
      if (result.errorCode === "recovery-failed") {
        const error = resolveMobileWorkExtensionError(result);
        console.error("[my-experts] recovery failed", result);
        toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
        return;
      }
      const error = resolveMobileWorkExtensionError(result, "expertDeleteFailed");
      console.error("[my-experts] unexpected delete failure", result);
      toast.error(formatMobileWorkErrorTitle(error), { description: error.description });
    } catch (error) {
      console.error("[my-experts] delete exception", error);
      const presentation = resolveMobileWorkExtensionError("extensionIoFailed");
      toast.error(formatMobileWorkErrorTitle(presentation), { description: presentation.description });
    } finally {
      finishMyExpertDeletion(item.id);
      setDeletingSlugs((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  const openFolder = async (item: MyExpertItem) => {
    const packageDir = item.source.packageDir?.trim();
    if (!packageDir) {
      setFolderNotice({
        item,
        title: "未找到文件夹",
        message: `${item.name} 没有可打开的本地包路径。`,
        tone: "error",
      });
      return;
    }
    if (!isDesktopRuntime()) {
      setFolderNotice({
        item,
        title: "需要桌面端",
        message: "打开文件夹需要在 MobileWork 桌面端使用。",
        tone: "error",
      });
      return;
    }

    try {
      await revealDesktopItemInDir(packageDir);
      setFolderNotice({
        item,
        title: "已打开文件夹",
        message: `${item.name} 的本地文件夹已在文件管理器中打开。`,
        tone: "success",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFolderNotice({
        item,
        title: "打开失败",
        message: message || `无法打开 ${item.name} 的本地文件夹。`,
        tone: "error",
      });
    }
  };

  const goBack = () => navigate("/experts/experts");

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--mw-home-page)]">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[20px] bg-[var(--mw-home-pane)]">
    {/* 固定头部面包屑 + 子 Tab 不随列表滚动，列表在下方滚动容器内。 */}
    <div className="mw-module-px shrink-0 pt-7">
      {/* 面包屑左侧 + 右侧「专家名称搜索 + 创建专家/创建专家团」操作区。 */}
        <div className="flex items-center justify-between gap-4">
        <ModuleSubpageHeader parentLabel="专家" currentLabel="我的专家" onBack={goBack} />
          <div className="flex shrink-0 items-center gap-4">
            <WorkspaceSearch
              value={searchQuery}
              onChange={(next) => {
                setSearchQuery(next);
                // 手动创建列表为服务端搜索：关键词变化直接驱动其 ref.search；
                // AI 列表走本地筛选（searchedItems）。
                if (creationMethodFilter === "manual") employeeListRef.current?.search(next);
              }}
              placeholder="支持专家名称搜索"
              className="h-10 w-[240px]"
            />
            {/* 创建按钮：统一走 handleCreateClick 分发（稿 2881:007336）。 */}
            <button
              type="button"
              onClick={handleCreateClick}
              disabled={preparingIntent !== null}
              className="flex h-10 shrink-0 items-center rounded-[4px] border border-[var(--mw-brand)] bg-[var(--mw-surface)] px-4 text-[14px] leading-[22px] text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand)] hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              {filter === "team" ? "创建专家团" : "创建专家"}
            </button>
          </div>
        </div>

        <div className={WORKSPACE_SUBHEAD_OFFSET_CLASS}>
          <SubTabs
            tabs={[
              {
                key: "expert",
                label: "我的专家",
                iconSrc: `${WS_ICON_BASE}expert-tab.svg`,
                iconSrcInactive: `${WS_ICON_BASE}expert-tab1.svg`,
              },
              // {
              //   key: "team",
              //   label: "我的专家团",
              //   iconSrc: `${WS_ICON_BASE}group-1.svg`,
              //   iconSrcInactive: `${WS_ICON_BASE}group.svg`,
              // },
            ]}
            value={filter}
            onChange={(next) => {
              // 切换 我的专家/我的专家团 时刷新列表数据（个人包/catalog/市场资产）；
              // 审核状态与本地指纹比对由各自 effect 依赖 filter 联动刷新。
              if (next !== filter) void refreshItems();
              setFilter(next);
              setCategoryFilter("all");
              // 筛选为 Tab 级状态，切换时重置；名称搜索是页面级输入，保留。
              setCreationMethodFilter("ai");
              setStatusFilter("all");
            }}
          />
        </div>
    </div>
    {/* 列表区：头部/创建方式筛选固定，仅列表区域滚动（隐藏滚动条与原版一致）。 */}
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 稿 容器 119023：子 Tab 下为岗位 pills。市场已安装卡与专家页同套 header/footer（不展示已安装绿标）。 */}
      <div className="mw-module-px flex min-h-0 flex-1 flex-col pb-8">
          {/* 创建方式筛选仅专家 Tab 有（专家团无手动创建，切 Tab 时筛选已重置为 ai）。
              手动创建列表为独立接口的数智员工（服务端分页 + 自带领域筛选），
              专家状态/业务类型筛选不适用。 */}
          {/* {filter === "expert" ? (
            <div className="flex flex-wrap items-center gap-6 pt-6 shrink-0">
              <MyExpertFilterSelect
                label="创建方式"
                value={creationMethodFilter}
                options={CREATION_METHOD_FILTER_OPTIONS}
                onChange={(next) =>
                  setCreationMethodFilter(next === "ai" || next === "manual" ? next : "ai")
                }
              />
              {creationMethodFilter !== "manual" && (
                <MyExpertFilterSelect
                  label="专家状态"
                  value={statusFilter}
                  options={EXPERT_STATUS_FILTER_OPTIONS}
                  onChange={setStatusFilter}
                />
              )}
            </div>
          ) : null} */}
          {/* 仅列表区域滚动：创建方式下拉固定，上滑时不再跟随。 */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden pt-4">
          {creationMethodFilter === "manual" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <EmployeeExpertsList ref={employeeListRef} searchKey={searchQuery} onCreate={() => {setCreateChoiceOpen(true);}} />
            </div>
          ) : !listReady ? (
            <div className="flex min-h-[520px] flex-1" aria-busy="true" />
          ) : filteredItems.length === 0 ? (
            // 空态判断用含搜索/岗位过滤后的 filteredItems：有搜索词 → 搜索无结果空态
            // 无搜索词 → 创建空态（2881:043241，带创建按钮）。
            searchQuery.trim() ? (
              <MyExpertsSearchEmptyState filter={filter} />
            ) : (
              <MyExpertsEmptyState filter={filter} preparing={preparingIntent !== null} onCreate={handleCreateClick} />
            )
          ) : (
            <>
              {/* 岗位 pills 仅专家团 Tab 展示；专家 Tab（AI 创建）下隐藏。 */}
              {/* {filter === "team" ? (
                <div className="pt-4">
                <FilterPills options={categoryOptions} value={categoryFilter} onChange={setCategoryFilter} />
              </div>
              ) : null} */}
              {/* 稿 2881:042768 / 2881:042090：固定 3 列、列/行间距 16px、铺满容器——
                  卡宽随容器伸缩（稿 1133 内容宽时卡 367）。[&>*]:max-w-none 解除
                  .mw-card-grid 的 420 全局卡宽上限（那会在宽屏把卡片限宽居中，
                  空隙摊进卡片之间或两侧）。 */}
              <div className="mt-4">
                <CardGrid className="grid-cols-3 gap-4 [&>*]:max-w-none">
                  {filteredItems.map((item) => (
                    <MyExpertCard
                      key={`${item.origin}:${item.kind}:${item.id}`}
                      item={item}
                      onUse={() => handleUseItem(item)}
                      onPreview={() => {previewItem(item); console.log('previewItem', item)}}
                      onEdit={() => editItem(item)}
                      onOpenFolder={() => {
                        void openFolder(item);
                      }}
                      onDelete={() => deleteItem(item)}
                      onShelf={() => {
                        // 点击上架：打印触发上架的整张卡片数据，便于核对 extra 等提交字段的组装来源。
                        console.log("[上架] 卡片数据=========", item);
                        setOnShelfItem(item);
                      }}
                      onWithdraw={() => withdrawExpert(item)}
                      onOffShelf={() => setOffShelfTarget(item)}
                      onViewRejectReason={() => setRejectInfoTarget(item)}
                      preparing={preparingIntent !== null}
                      deleting={deletingSlugs.has(item.id) || (item.origin === "installed" && expertUninstall.uninstalling)}
                      statusUnsynced={unsyncedIds.has(item.id)}
                    />
                  ))}
                  {/* <CreateExpertAssetCard filter={filter} onCreate={handleCreateClick} preparing={preparingIntent !== null} /> */}
                </CardGrid>
              </div>
            </>
          )}
        </div>
      </div>

      {preview ? (
        <ExpertDetailModal
          detail={preview}
          onClose={() => setPreview(null)}
          onSummonExpert={(expert, assetId, prompt) => {
            const installed = items.find((item) =>
              item.origin === "installed"
              && item.kind === "expert"
              && (item.catalogEntry?.assetId === assetId || item.id === expert.id),
            );
            if (installed) {
              // 详情弹窗是另一个召唤入口：未生效时同样拦下（判据与卡片徽标同源）。
              if (isExpertPendingConfigItem({
                primaryAgentId: myExpertPrimaryAgentId(installed),
                assetId: installed.catalogEntry?.assetId ?? null,
                assetName: installed.name,
              })) return;
              setPreview(null);
              handleUseItem(installed, prompt);
              return;
            }
            void summonExpert(expert, assetId, prompt);
          }}
          onSummonTeam={(team, assetId, prompt) => {
            const installed = items.find((item) =>
              item.origin === "installed"
              && item.kind === "team"
              && (item.catalogEntry?.assetId === assetId || item.id === team.slug),
            );
            if (installed) {
              if (isExpertPendingConfigItem({
                primaryAgentId: myExpertPrimaryAgentId(installed),
                assetId: installed.catalogEntry?.assetId ?? null,
                assetName: installed.name,
              })) return;
              setPreview(null);
              handleUseItem(installed, prompt);
              return;
            }
            void summonTeam(team, assetId, prompt);
          }}
        />
      ) : null}
      {folderNotice ? <FolderNotice notice={folderNotice} onClose={() => setFolderNotice(null)} /> : null}
      {/* 卸载确认弹窗个人包与市场安装共用同一弹窗——个人包
          走 confirmDelete（deleteMyExpertPackage 删 personal 源包），市场安装走
          expertUninstall 管线（busy 门禁在 requestUninstall，执行 runExpertUninstall
          删 installed 包）。 */}
      {deleteTarget ? (
        <ExpertLocalUninstallDialog
          kind={deleteTarget.kind}
          onClose={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : expertUninstall.target ? (
        <ExpertLocalUninstallDialog
          kind={expertUninstall.target.entry.packageType === "team" ? "team" : "expert"}
          onClose={expertUninstall.cancelUninstall}
        onConfirm={() => void expertUninstall.confirmUninstall()}
        />
      ) : null}
      <ExpertOnShelfDialog
        open={onShelfItem !== null}
        entry={onShelfItem?.catalogEntry ?? null}
        expertKind={onShelfItem?.origin === "personal" ? "personal" : onShelfItem?.origin === "installed" ? "installed" : undefined}
        expertSlug={onShelfItem?.id}
        assetType={filter === "team" ? "group" : "expert"}
        extra={onShelfItem?.kind === "team" ? teamMembersExtra(onShelfItem.source) : undefined}
        registeredRaw={onShelfItem?.registeredRaw}
        card={onShelfItem ? { assetId: onShelfItem.assetId, name: onShelfItem.name, description: onShelfItem.description, latestVersion: onShelfItem.latestVersion, hasSkill: itemHasSkill(onShelfItem), tags: onShelfItem.tags, avatarSrc: onShelfItem.avatarSrc } : undefined}
        onOpenChange={(open) => { if (!open) setOnShelfItem(null); }}
      />
      {offShelfTarget ? (
        <ExpertOffShelfDialog
          item={{ id: offShelfTarget.id, name: offShelfTarget.name, kind: offShelfTarget.kind }}
          onClose={() => setOffShelfTarget(null)}
          onOffShelved={() => setOffShelfTarget(null)}
        />
      ) : null}
      {rejectInfoTarget ? (
        <ExpertRejectInfoDialog
          item={{ id: rejectInfoTarget.id }}
          // 查询类型与注册时实际落库的 registeredAssetType 对齐（上架弹窗当前对
          // 专家团也按 expert 注册——按 item.kind 推导 group 会查不到行）。
          assetType={rejectInfoTarget.publishRecord?.registeredAssetType ?? (rejectInfoTarget.kind === "team" ? "group" : "expert")}
          onClose={() => setRejectInfoTarget(null)}
        />
      ) : null}
      {/* 创建新专家选择弹框AI 创建走现有专家管理器流程；手动创建打开数智员工创建抽屉。 */}
      {createChoiceOpen ? (
        <CreateExpertChoiceDialog
          onClose={() => setCreateChoiceOpen(false)}
          onConfirm={(method) => {
            setCreateChoiceOpen(false);
            if (method === "ai") {
              createItem();
              return;
            }
            if (method === "upload") {
              setUploadExpertOpen(true);
              return;
            }
            setManualCreateDrawerOpen(true);
          }}
        />
      ) : null}
      {uploadExpertOpen ? (
        <UploadExpertDialog
          onClose={() => setUploadExpertOpen(false)}
          onImported={() => {
            void refreshItems();
          }}
          onBack={() => {
            setUploadExpertOpen(false);
            setCreateChoiceOpen(true);
          }}
        />
      ) : null}
      {/* 手动创建抽屉：与手动创建列表（EmployeeExpertsList）内部的创建入口同一组件；
          editAgentId 为 null 表示新建。创建成功后手动模式下刷新子组件列表。 */}
      <EmployeeCreateDrawer
        open={manualCreateDrawerOpen}
        onOpenChange={setManualCreateDrawerOpen}
        editAgentId={null}
        onCreated={() => {
          if (creationMethodFilter === "manual") {
            employeeListRef.current?.search(searchQuery);
          }
        }}
      />
    </div>
      </div>
    </div>
  );
}

/** 「创建方式/专家状态」筛选下拉面板配色（稿 2684:018121 下拉菜单：选中项
 * 品牌蓝底浅 + 品牌蓝字）。 */
const EXPERT_FILTER_SELECT_CONTENT_CLASSES =
  "min-w-max! flex flex-col rounded-[4px] border-none p-2 bg-[var(--mw-surface)]! shadow-[0_12px_32px_rgba(20,36,58,0.12)]";
/** Base UI 选中项打开面板时获得 DOM 焦点，默认项类的 focus:**:text-accent-foreground
 *  是 `*`（后代）+ !important，直接命中 ItemText 文字 span——文字颜色挂在 Item 根上
 *  只能靠继承、必然被压。故 bg 走根级 !important，文字色走 group 变体让 span 自身
 *  带规则（specificity 高于默认的 `*` 规则）。 */
const EXPERT_FILTER_SELECT_ITEM_CLASSES =
  "group/expertsel rounded-[4px] px-2! py-[5px] text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)] data-highlighted:bg-[var(--mw-brand-bg)]! focus:bg-[var(--mw-brand-bg)]! data-selected:bg-[var(--mw-brand-bg)]! aria-[selected=true]:bg-[var(--mw-brand-bg)]! [&_.lucide-check]:hidden";
const EXPERT_FILTER_SELECT_ITEM_TEXT_CLASSES =
  "group-focus/expertsel:text-[var(--mw-brand)]! group-data-highlighted/expertsel:text-[var(--mw-brand)]! group-data-selected/expertsel:text-[var(--mw-brand)]! group-aria-[selected=true]/expertsel:text-[var(--mw-brand)]!";

/** 稿 容器 120344 筛选行单项：左标签 + Select 下拉（32px 高、白底、灰6 描边）。 */
function MyExpertFilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <div className="flex items-center gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
      <span className="shrink-0">{label}</span>
      <Select value={value} onValueChange={(next) => onChange(next ?? "all")}>
        <SelectTrigger
          size="sm"
          className="!h-8 min-w-[102px] rounded-[3px] border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)] shadow-none hover:border-[var(--mw-brand)] [&_svg]:size-4 [&_svg]:text-[var(--mw-gray-4)]"
          showIndicator
        >
          {/* 稿 2881:042177：文字 flex-1 撑开、chevron 16x16 Gray4 贴右。 */}
          <span className="flex-1 truncate text-left">{selected?.label ?? "全部"}</span>
        </SelectTrigger>
        <SelectContent align="start" className={EXPERT_FILTER_SELECT_CONTENT_CLASSES}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} className={EXPERT_FILTER_SELECT_ITEM_CLASSES}>
              <span className={EXPERT_FILTER_SELECT_ITEM_TEXT_CLASSES}>{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** 搜索无结果空状态（稿 2885:030416）：与创建空状态共用同一插画（empty-create.svg，
 * 180x154）+ 单行 14px Gray3 文案「暂无专家/暂无专家团」，间距 16px，无操作按钮。 */
function MyExpertsSearchEmptyState({ filter }: { filter: MyExpertFilter }) {
  return (
    <div className="flex min-h-[520px] flex-1 flex-col items-center justify-center py-20 text-center">
      <img
        src={`${WS_ICON_BASE}empty-create.svg`}
        alt=""
        className="h-[154px] w-[180px]"
      />
      <p className="mt-4 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
        {filter === "team" ? "暂无专家团" : "暂无专家"}
      </p>
    </div>
  );
}

function MyExpertsEmptyState({
  filter,
  preparing,
  onCreate,
}: {
  filter: MyExpertFilter;
  preparing: boolean;
  onCreate: () => void;
}) {
  const isTeam = filter === "team";
  return (
    <div className="flex min-h-[520px] flex-1 flex-col items-center justify-center py-20 text-center">
      {/* 稿 2881:043241 空状态：180x154 插画（empty-create.svg，由设计稿矢量拼装）
          + 标题 Gray2 + 14px 副文案 + 112x40 品牌蓝按钮；间距 16/8/16。 */}
      <img
        src={`${WS_ICON_BASE}empty-create.svg`}
        alt=""
        className="h-[154px] w-[180px]"
      />
      <p className="mt-4 text-[16px] leading-6 font-medium text-[var(--mw-gray-2)]">
        {isTeam ? "还没有创建专家团" : "还没有创建专家"}
      </p>
      <p className="mt-2 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
        {isTeam ? "创建你的专家团，汇聚多方专业智慧" : "创建你的专家，沉淀专属专业知识"}
      </p>
      <button
        type="button"
        onClick={onCreate}
        disabled={preparing}
        className="mt-4 h-10 min-w-[112px] rounded-[4px] bg-[var(--mw-brand)] px-6 text-[16px] leading-6 text-white transition hover:bg-[var(--mw-brand-dark)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {preparing ? "正在准备..." : isTeam ? "创建专家团" : "创建专家"}
      </button>
    </div>
  );
}

/** 稿 2881:069385/2910:016965 菜单项规格：14px/22px、高 26（px-2 py-0.5）、圆角 3px；
 * 默认 Gray1（#121314），hover 浅品牌蓝底 + 品牌蓝字（#E5F3FF/#1890FF）。hover 用 `:hover`
 * 伪类 + important（与 employee-experts-list.tsx 菜单同款组合，Base UI 悬停即移焦，基类的
 * focus 后代着色会盖掉继承色，故后代 svg 需 `hover:**:text-…!` 直接命中）；focus/data-highlighted
 * 兜底键盘导航。 */
const MY_EXPERT_MENU_ITEM_CLASS =
  "gap-2 rounded-[3px] px-2 py-0.5 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)] hover:bg-[var(--mw-brand-bg)]! hover:text-[var(--mw-brand)]! hover:**:text-[var(--mw-brand)]! focus:bg-[var(--mw-brand-bg)]! focus:text-[var(--mw-brand)] data-highlighted:bg-[var(--mw-brand-bg)] data-highlighted:text-[var(--mw-brand)]";
/** 「卸载」红：#E5616E（color/error/normal，稿 2881:069385，与手动创建列表菜单一致）。
 *  组件库 destructive 会被 accent 盖成灰，必须 important。几何规格与普通项同步，
 *  hover 红浅底（设计稿未画 danger hover，沿用域内惯例）。 */
const MY_EXPERT_MENU_DANGER_CLASS =
  "gap-2 rounded-[3px] px-2 py-0.5 text-[14px] font-normal leading-[22px] text-[#E5616E]! **:text-[#E5616E]! hover:bg-[var(--mw-error-surface)]! focus:bg-[var(--mw-error-surface)] data-highlighted:bg-[var(--mw-error-surface)] focus:text-[#E5616E]! data-highlighted:text-[#E5616E]! hover:**:text-[#E5616E]!";

/** 编辑菜单图标
 *  右下两道横线；fill 用 currentColor 跟随菜单文字色（悬停变品牌蓝）。 */
function EDIT_ICON() {
  return (
    <svg
      className="size-4"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      viewBox="0 0 16 16"
    >
      <path
        d="M14.132145,4.9504852L10.8887663,1.7071068299999999L11.5958738,1L14.839252,4.2433786L14.132145,4.9504852Z M2.35900185,13.833391L5.9719634,13.110799L13.269566,5.8131971L10.0261869,2.5698181L2.72858489,9.8674202L2.0059926677,13.480382C1.964009009,13.690299,2.14908578,13.875374,2.35900185,13.833391Z M10.0261869,3.9840314L11.8553524,5.8131971L5.4789512,12.189597L3.1924949,12.646889L3.6497862000000003,10.3604326L10.0261869,3.9840314Z M14.999999,11L11,11L11,12L14.999999,12L14.999999,11Z M14.999999,13L8.5,13L8.5,14L14.999999,14L14.999999,13Z"
        fill="currentColor"
        fillOpacity="1"
      />
    </svg>
  );
}

function ON_SHELF_ICON() {
  return (
    <svg
      className="size-4"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      viewBox="0 0 16 16"
    >
      <defs>
        <clipPath id="master_svg0_2124_96034">
          <rect x="-0.05000000074505806" y="-0.05000000074505806" width="16.100000001490116" height="16.100000001490116" rx="0" />
        </clipPath>
      </defs>
      <g clipPath="url(#master_svg0_2124_96034)">
        <path
          d="M12.668995140625,0.9990234375L3.362119240625,0.9990234375C2.394306660625,0.9990234375,1.609619140625,1.7835547375,1.609619140625,2.7515235375L1.609619140625,12.0465234375C1.609619140625,13.0143354375,2.394150260625,13.7990234375,3.362119240625,13.7990234375L12.669151140625,13.7990234375C13.636963140625,13.7990234375,14.421650140625,13.0144924375,14.421650140625,12.0465234375L14.421650140625,2.7513673375C14.421493140625,1.7835547375,13.636963140625,0.999023497104645,12.668995140625,0.9990234375ZM13.593368140625,12.0465234375C13.593368140625,12.5562104375,13.178682140625,12.9708974375,12.668995140625,12.9708974375L3.362119240625,12.9708974375C2.8524317406249997,12.9708974375,2.437744140625,12.5562104375,2.437744140625,12.0465234375L2.437744140625,2.7513673375C2.437744140625,2.2416799375,2.8524317406249997,1.8269922175,3.362119240625,1.8269922175L12.669151140625,1.8269922175C13.178839140625,1.8269922175,13.593525140625,2.2416799375,13.593525140625,2.7513673375L13.593525140625,12.0465234375L13.593368140625,12.0465234375Z"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M14.471651140625,12.0465244375L14.471651140625,2.7513674375Q14.471530140625,2.0047673374999997,13.943606140625,1.4769081775Q13.415657140625,0.9490233695,12.668996140625,0.9490233065L3.362119340625,0.9490234335Q2.615523240625,0.9490234335,2.087585360625,1.4769287675Q1.559619296625,2.0048623375,1.559619266625,2.7515236375L1.559619136625,12.0465244375Q1.559619136625,12.7931204375,2.087524410625,13.3210574375Q2.615458040625,13.8490234375,3.362119340625,13.8490234375L12.669151140625,13.8490234375Q13.415748140625,13.8490234375,13.943685140625,13.3211184375Q14.471651140625,12.7931864375,14.471651140625,12.0465244375ZM13.872899140625,1.5476231575Q14.371537140625,2.0461998374999997,14.371651140625,2.7513755375L14.371651140625,12.0465244375Q14.371651140625,12.7517614375,13.872976140625,13.2504054375Q13.374328140625,13.7490244375,12.669151140625,13.7490244375L3.362119340625,13.7490244375Q2.656881940625,13.7490244375,2.158237280625,13.2503484375Q1.659619144625,12.7516994375,1.659619144625,12.0465244375L1.659619271625,2.7515236375Q1.659619271625,2.0462854375,2.158293840625,1.5476416375Q2.6569428406249997,1.0490234415,3.362119340625,1.0490234415L12.668996140625,1.0490233115Q13.374239140625,1.0490233745,13.872899140625,1.5476231575ZM13.543526140625,2.7513674375L13.543526140625,12.0465244375L13.543369140625,12.0465244375Q13.543369140625,12.4080784375,13.286960140625,12.6644884375Q13.030550140625,12.9208984375,12.668996140625,12.9208984375L3.362119340625,12.9208984375Q3.0005642406249997,12.9208984375,2.744154340625,12.6644884375Q2.487744210625,12.4080784375,2.487744210625,12.0465244375L2.487744210625,2.7513674375Q2.487744210625,2.3898126375,2.744154340625,2.1334024375Q3.000564340625,1.8769922875,3.362119340625,1.8769922875L12.669151140625,1.8769925875Q13.030706140625,1.8769924075,13.287116140625,2.1334025375000003Q13.543526140625,2.3898127375,13.543526140625,2.7513674375ZM13.357671140625,12.7351994375Q13.643369140625,12.4495014375,13.643369140625,12.0465244375L13.643526140625,12.0465244375L13.643526140625,2.7513674375Q13.643526140625,2.3483908375,13.357827140625,2.0626919375Q13.072128140625,1.7769924375000001,12.669151140625,1.7769925574999998L3.362119340625,1.7769922575Q2.9591430406250003,1.7769922575,2.6734435406249997,2.0626917375Q2.387744190625,2.3483911375,2.387744190625,2.7513674375L2.387744190625,12.0465244375Q2.387744190625,12.4495004375,2.6734435406249997,12.7351994375Q2.959142240625,13.0208974375,3.362119340625,13.0208974375L12.668996140625,13.0208974375Q13.071972140625,13.0208974375,13.357671140625,12.7351994375Z"
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M10.857059996875,6.2761335625L9.436278796875001,4.8553523625L9.436278796875001,10.0272269625C9.436278796875001,10.7244143625,8.871122796875,11.289570362500001,8.173935396875,11.289570362500001L4.881591796875,11.289570362500001C4.652841566875,11.289570362500001,4.467529296875,11.1042580625,4.467529296875,10.875507862500001C4.467529296875,10.6467575625,4.652841566875,10.461445362500001,4.881591796875,10.461445362500001L8.173935396875,10.461445362500001C8.413778796875,10.461445362500001,8.608153796875001,10.267070262499999,8.608153796875001,10.0272269625L8.608153796875001,4.8553519625L7.187372696875,6.2761330625C7.025653796875,6.4378518625000005,6.763466396875,6.4378518625000005,6.601747496874999,6.2761330625C6.440028696875,6.1144142625,6.440028696875,5.8522267625,6.601747496874999,5.6905078625000005L8.614716096875,3.6775391125C8.839716396875,3.4525392055,9.204559796875,3.4525392055,9.429715596874999,3.6775391125L11.442685596875,5.6906647625C11.604403996875,5.852383662499999,11.604403996875,6.1145710625,11.442685596875,6.2762899625C11.280967196875,6.4380087625,11.018779296875,6.4378523625,10.857059996875,6.2761335625Z"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M11.149855596875,6.4475009624999995Q11.342115396875,6.4475719625,11.478041696875,6.3116454625Q11.613975096875,6.1757113624999995,11.613975096875,5.9834773625Q11.613975096875,5.7912435625,11.478042596875,5.6553108625L9.465058796874999,3.6421715425Q9.281549496875,3.4587891695,9.022158096875,3.4587891695Q8.762755896875,3.4587891695,8.579360996875,3.6421837825L6.566392396875,5.6551527625Q6.430458396875,5.7910866625,6.430458396875,5.9833207625Q6.430458396875,6.1755545625,6.566392396875,6.3114883625000004Q6.702326096875,6.4474224625000005,6.8945602968749995,6.4474224625000005Q7.086794396875,6.4474224625000005,7.222727996874999,6.3114883625000004L8.558154096875,4.9760626625L8.558154096875,10.0272269625Q8.558154096875,10.1863989625,8.445630596875,10.2989225625Q8.333107696875,10.4114456625,8.173935696875,10.4114456625L4.881591826875,10.4114456625Q4.689318646875,10.4114456625,4.553423866875,10.5473403625Q4.417529292875,10.6832351625,4.417529292875,10.875507862500001Q4.417529292875,11.067781462500001,4.553423866875,11.2036757625Q4.689318756875,11.3395705625,4.881591826875,11.3395705625L8.173935696875,11.3395705625Q8.717536496874999,11.3395705625,9.101907696875,10.955199762500001Q9.486278996875,10.570827962500001,9.486278996875,10.0272269625L9.486278996875,4.9760631625L10.821704896875,6.3114890625Q10.957646396874999,6.4474301625,11.149855596875,6.4475009624999995ZM11.513974696875,5.9834773625Q11.513974696875,6.1342904625,11.407330496875,6.2409345625Q11.300708796875,6.347556562499999,11.149891896875001,6.3475010625Q10.999082596874999,6.3474452625,10.892414996875,6.2407781625L9.386279096875,4.7346417625L9.386279096875,10.0272269625Q9.386279096875,10.5294074625,9.031197596875,10.8844895625Q8.676115996875,11.2395706625,8.173935696875,11.2395706625L4.881591826875,11.2395706625Q4.730739626875,11.2395706625,4.624134526875,11.1329655625Q4.517529289875,11.0263604625,4.517529300875,10.875507862500001Q4.517529300875,10.7246556625,4.624134566875,10.618050562499999Q4.730739566875,10.5114455625,4.881591826875,10.5114455625L8.173935696875,10.5114455625Q8.374528596874999,10.5114455625,8.516341196875,10.3696327625Q8.658153996875,10.227820362500001,8.658153996875,10.0272269625L8.658153996875,4.7346413625L7.152017396874999,6.2407777625000005Q7.045372996875,6.3474223625,6.8945602968749995,6.3474223625Q6.743747496875001,6.3474223625,6.637103096875,6.2407777625000005Q6.530458496875,6.1341333625,6.530458496875,5.9833207625Q6.530458496875,5.8325078625,6.637103096875,5.7258634625L8.650071596875,3.7128944525Q8.804177796874999,3.5587891755,9.022158096875,3.5587891755Q9.240148496875001,3.5587891755,9.394372896875,3.7129066925L11.407329096875,5.7260186625Q11.513974696875,5.8326647625,11.513974696875,5.9834773625Z"
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity="1"
        />
      </g>
    </svg>
  );
}

/** 下架菜单图标（设计稿 2124:93846「容器 363」）：与 ON_SHELF_ICON（2124:96034）同族——
 *  同一盒子图形，箭头朝下+顶横杠，与上架的上箭头+底横杠成对；fill 用 currentColor 跟随
 *  菜单文字色（悬停变品牌蓝）。 */
function OFF_SHELF_ICON() {
  return (
    <svg
      className="size-4"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      viewBox="0 0 16 16"
    >
      <defs>
        <clipPath id="master_svg0_2124_93846">
          <rect x="-0.05000000074505806" y="-0.05000000074505806" width="16.100000001490116" height="16.100000001490116" rx="0" />
        </clipPath>
      </defs>
      <g clipPath="url(#master_svg0_2124_93846)">
        <path
          d="M12.668995140625,0.9990234375L3.362119240625,0.9990234375C2.394306660625,0.9990234375,1.609619140625,1.7835547375,1.609619140625,2.7515235375L1.609619140625,12.0465234375C1.609619140625,13.0143354375,2.394150260625,13.7990234375,3.362119240625,13.7990234375L12.669151140625,13.7990234375C13.636963140625,13.7990234375,14.421650140625,13.0144924375,14.421650140625,12.0465234375L14.421650140625,2.7513673375C14.421493140625,1.7835547375,13.636963140625,0.999023497104645,12.668995140625,0.9990234375ZM13.593368140625,12.0465234375C13.593368140625,12.5562104375,13.178682140625,12.9708974375,12.668995140625,12.9708974375L3.362119240625,12.9708974375C2.8524317406249997,12.9708974375,2.437744140625,12.5562104375,2.437744140625,12.0465234375L2.437744140625,2.7513673375C2.437744140625,2.2416799375,2.8524317406249997,1.8269922175,3.362119240625,1.8269922175L12.669151140625,1.8269922175C13.178839140625,1.8269922175,13.593525140625,2.2416799375,13.593525140625,2.7513673375L13.593525140625,12.0465234375L13.593368140625,12.0465234375Z"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M14.471651140625,12.0465244375L14.471651140625,2.7513674375Q14.471530140625,2.0047673374999997,13.943606140625,1.4769081775Q13.415657140625,0.9490233695,12.668996140625,0.9490233065L3.362119340625,0.9490234335Q2.615523240625,0.9490234335,2.087585360625,1.4769287675Q1.559619296625,2.0048623375,1.559619266625,2.7515236375L1.559619136625,12.0465244375Q1.559619136625,12.7931204375,2.087524410625,13.3210574375Q2.615458040625,13.8490234375,3.362119340625,13.8490234375L12.669151140625,13.8490234375Q13.415748140625,13.8490234375,13.943685140625,13.3211184375Q14.471651140625,12.7931864375,14.471651140625,12.0465244375ZM13.872899140625,1.5476231575Q14.371537140625,2.0461998374999997,14.371651140625,2.7513755375L14.371651140625,12.0465244375Q14.371651140625,12.7517614375,13.872976140625,13.2504054375Q13.374328140625,13.7490244375,12.669151140625,13.7490244375L3.362119340625,13.7490244375Q2.656881940625,13.7490244375,2.158237280625,13.2503484375Q1.659619144625,12.7516994375,1.659619144625,12.0465244375L1.659619271625,2.7515236375Q1.659619271625,2.0462854375,2.158293840625,1.5476416375Q2.6569421406249997,1.0490234415,3.362119340625,1.0490234415L12.668996140625,1.0490233115Q13.374239140625,1.0490233745,13.872899140625,1.5476231575ZM13.543526140625,2.7513674375L13.543526140625,12.0465244375L13.543369140625,12.0465244375Q13.543369140625,12.4080784375,13.286960140625,12.6644884375Q13.030550140625,12.9208984375,12.668996140625,12.9208984375L3.362119340625,12.9208984375Q3.0005641406250003,12.9208984375,2.744154340625,12.6644884375Q2.487744210625,12.4080784375,2.487744210625,12.0465244375L2.487744210625,2.7513674375Q2.487744210625,2.3898126375,2.744154340625,2.1334024375Q3.000564340625,1.8769922875,3.362119340625,1.8769925875L12.669151140625,1.8769922875Q13.030706140625,1.8769922875,13.287116140625,2.1334023374999997Q13.543526140625,2.3898127375,13.543526140625,2.7513674375ZM13.357671140625,12.7351994375Q13.643369140625,12.4495014375,13.643369140625,12.0465244375L13.643526140625,12.0465244375L13.643526140625,2.7513674375Q13.643526140625,2.3483908375,13.357827140625,2.0626917375Q13.072128140625,1.7769924375000001,12.669151140625,1.7769925574999998L3.362119340625,1.7769922574999998Q2.9591430406249998,1.7769922574999998,2.6734435406249997,2.0626917375Q2.387744190625,2.3483911375,2.387744190625,2.7513674375L2.387744190625,12.0465244375Q2.387744190625,12.4495004375,2.6734435406249997,12.7351994375Q2.959142240625,13.0208974375,3.362119340625,13.0208974375L12.668996140625,13.0208974375Q13.071972140625,13.0208974375,13.357671140625,12.7351994375Z"
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M17.953739684375,14.0573835625L16.532958484375,12.6366023625L16.532958484375,17.808476962500002C16.532958484375,18.5056643625,15.967802484375,19.0708203625,15.270615084375,19.0708203625L11.978271484375,19.0708203625C11.749521254375,19.0708203625,11.564208984375,18.8855080625,11.564208984375,18.6567578625C11.564208984375,18.4280075625,11.749521254375,18.2426953625,11.978271484375,18.2426953625L15.270615084375,18.2426953625C15.510458484375,18.2426953625,15.704833484375001,18.0483202625,15.704833484375001,17.808476962500002L15.704833484375001,12.6366019625L14.284052384375,14.0573830625C14.122333484375,14.2191018625,13.860146084375,14.2191018625,13.698427184375,14.0573830625C13.536708384375,13.8956642625,13.536708384375,13.633476762499999,13.698427184375,13.4717578625L15.711395784375,11.4587891125C15.936396084375,11.2337892055,16.301239484375,11.2337892055,16.526395284375,11.4587891125L18.539365284375002,13.4719147625C18.701083684375,13.6336336625,18.701083684375,13.8958210625,18.539365284375002,14.0575399625C18.377646884375,14.2192587625,18.115458984375,14.2191023625,17.953739684375,14.0573835625Z"
          fill="currentColor"
          fillOpacity="1"
          transform="matrix(-1,0,0,-1,23.12841796875,22.580078125)"
        />
        <path
          d="M15.676040684375,11.4234337825L13.663072084374999,13.4364027625Q13.527138084375,13.5723366625,13.527138084375,13.7645707625Q13.527138084375,13.9568045625,13.663072084374999,14.0927383625Q13.799005784375,14.2286724625,13.991239984375,14.2286724625Q14.183474084375,14.2286724625,14.319407684375,14.0927383625L15.654833784375,12.7573126625L15.654833784375,17.808476962500002Q15.654833784375,17.9676489625,15.542310284375,18.0801725625Q15.429787384375,18.1926956625,15.270615384375,18.1926956625L11.978271514375,18.1926956625Q11.785998334375,18.1926956625,11.650103554375,18.3285903625Q11.514208980375,18.4644851625,11.514208980375,18.6567578625Q11.514208980375,18.8490314625,11.650103554375,18.984925762499998Q11.785998444375,19.1208205625,11.978271514375,19.1208205625L15.270615384375,19.1208205625Q15.814216184999,19.1208205625,16.198587384375,18.7364497625Q16.582958684375,18.3520779625,16.582958684375,17.808476962500002L16.582958684375,12.757313162500001L17.918384584374998,14.0927390625Q18.054326084375,14.2286801625,18.246535284375,14.2287509625Q18.438795284375002,14.2288219625,18.574720884375,14.0928954625Q18.710654784375002,13.9569613625,18.710654784375002,13.7647273625Q18.710654784375002,13.5724938625,18.574722284375,13.4365608625L16.561738484375,11.4234215425Q16.378229184375,11.2400391695,16.118837484375,11.2400391695Q15.859435584375,11.2400391695,15.676040684375,11.4234337825ZM13.627138184375,13.7645707625Q13.627138184375,13.6137578625,13.733782784375,13.5071134625L15.746751284375,11.4941444525Q15.900857484374999,11.3400391755,16.118837484375,11.3400391755Q16.336828184375,11.3400391755,16.491052584374998,11.4941566925L18.504008784375,13.5072686625Q18.610654384375,13.6139147625,18.610654384375,13.7647273625Q18.610654384375,13.915540462500001,18.504010184374998,14.0221845625Q18.397388484375,14.1288065625,18.246571584375,14.128751062500001Q18.095762284375,14.128695262499999,17.989094684375,14.0220281625L16.482958784375,12.5158917625L16.482958784375,17.808476962500002Q16.482958784375,18.3106574625,16.127877284375,18.6657395625Q15.772795684375,19.0208206625,15.270615384375,19.0208205625L11.978271514375,19.0208205625Q11.827419314375,19.0208205625,11.720814214375,18.9142155625Q11.614208977375,18.8076104625,11.614208988375,18.6567578625Q11.614208988375,18.5059058625,11.720814254375,18.3993005625Q11.827419254375,18.2926955625,11.978271514375,18.2926955625L15.270615384375,18.2926955625Q15.471208284374999,18.2926955625,15.613020884375,18.1508827625Q15.754833684375,18.0090703625,15.754833684375,18.0090703625L15.754833684375,12.5158913625L14.248697084375,14.0220277625Q14.142052684374999,14.1286723625,13.991239984375,14.1286723625Q13.840427184375,14.1286723625,13.733782784375,14.0220277625Q13.627138184375,13.9153833625,13.627138184375,13.7645707625Z"
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity="1"
          transform="matrix(-1,0,0,-1,23.12841796875,22.580078125)"
        />
      </g>
    </svg>
  );
}

/** 查看驳回原因菜单图标（设计稿 2113:92542 菜单内的「容器」2124:95744）：文档面板 +
 *  叉号（驳回）+ 放大镜（查看）；fill 用 currentColor 跟随菜单文字色（悬停变品牌蓝）。 */
function REJECT_REASON_ICON() {
  return (
    <svg
      className="size-4"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      viewBox="0 0 16 16"
    >
      <defs>
        <clipPath id="master_svg0_2124_95744">
          <rect x="-0.05000000074505806" y="-0.05000000074505806" width="16.100000001490116" height="16.100000001490116" rx="0" />
        </clipPath>
      </defs>
      <g clipPath="url(#master_svg0_2124_95744)">
        <path
          d="M2.794773335625,12.91949225L2.794773335625,3.08124705C2.794773335625,2.68761879,3.0571921456249997,2.42538917,3.450631115625,2.42538917L11.321303415625,2.42538917C11.714742615625,2.42538917,11.977161415625,2.68780798,11.977161415625,3.08124705L11.977161415625,7.34451155C11.977161415625,7.52562185,12.123980515625,7.67244105,12.305091015625,7.67244105C12.486201015625,7.67244105,12.633020015625,7.52562185,12.633020015625,7.34451155L12.633020015625,3.08124705C12.633020015625,2.35978442,12.042767515625,1.76953125,11.321303415625,1.76953125L3.450631815625,1.76953125C2.729169185625,1.76953125,2.138916015625,2.35978442,2.138916015625,3.08124705L2.138916015625,12.91949225C2.138916015625,13.64095525,2.729169185625,14.23120925,3.450631815625,14.23120925L9.025612815625,14.23120925C9.206723215625,14.23120925,9.353541815625,14.08439025,9.353541815625,13.90328025C9.353541815625,13.72217025,9.206723215625,13.57535125,9.025612815625,13.57535125L3.450631115625,13.57535125C3.0571921456249997,13.57535125,2.794773335625,13.31293225,2.794773335625,12.91949225ZM14.788917015625,13.57519525L13.460376015625,12.24638625C13.682336015625,11.90456225,13.811645015625,11.49737265,13.811645015625,11.06044965C13.811645015625,9.85593225,12.831738015625,8.87656255,11.627222015625,8.87656255C10.422513915625,8.87656255,9.442529715625,9.85593315,9.442529715625,11.06044965C9.442529715625,12.26515625,10.422515915625,13.24541025,11.627222015625,13.24541025C12.128804215625,13.24541025,12.591276015625,13.07523825,12.960327015625,12.78994225L14.267383015625,14.09726625C14.411449015625,14.24133125,14.644849015625,14.24133125,14.788917015625,14.09726625C14.932793015625,13.95320025,14.932794015625,13.71907125,14.788917015625,13.57519525ZM11.627222015625,12.57724625C10.790809615625,12.57724625,10.110693415625,11.89667225,10.110693415625,11.06044965C10.110693415625,10.22422595,10.790809615625,9.543652550000001,11.627222015625,9.543652550000001C12.463445015625,9.543652550000001,13.143750015625,10.22422505,13.143750015625,11.06044965C13.143750015625,11.89667425,12.463445015625,12.57724625,11.627222015625,12.57724625ZM9.329718615625,8.353822749999999C9.451664415625,8.47576805,9.451664415625,8.67371555,9.329718615625,8.79547215L9.183195115625,8.941995649999999C9.061250215625,9.06394105,8.863302215625,9.06394105,8.741356415624999,8.941995649999999L8.087200115625,8.28783945L7.433043915625,7.63368275L6.124730815625,8.941995649999999C6.002785215625,9.06394105,5.804836715625,9.06394105,5.683081115625,8.941995649999999L5.5365574156249995,8.79547215C5.414612015625,8.67371555,5.414612015625,8.47595595,5.5365574156249995,8.353822749999999L6.844870115625,7.04550935L5.5365574156249995,5.7371969499999995C5.414612015625,5.615251349999999,5.414612015625,5.4173028500000004,5.5365574156249995,5.29535775L5.683081115625,5.14883445C5.804837215625,5.026888850000001,6.002596615625,5.026888850000001,6.124730815625,5.14883445L7.433043915625,6.45714715L8.741356415624999,5.14883445C8.863302215625,5.026888850000001,9.061250215625,5.026888850000001,9.183195115625,5.14883445L9.329718615625,5.29535775C9.451664415625,5.41730335,9.451664415625,5.6152517500000005,9.329718615625,5.7371969499999995L8.021406215625,7.04550935L9.329718615625,8.353822749999999Z"
          fill="currentColor"
          fillOpacity="1"
        />
        <path
          d="M9.025613315625,13.45035125L3.450631115625,13.45035125Q2.919773335625,13.45035125,2.919773335625,12.91949225L2.919773335625,3.08124705Q2.919773335625,2.55038917,3.450631115625,2.55038905L11.321303415625,2.55038917Q11.852161415625,2.55038917,11.852161415625,3.08124705L11.852161415625,7.34451195Q11.852161415625,7.53212115,11.984821315625,7.66478105Q12.117481215625,7.79744105,12.305091015625,7.79744105Q12.492701015625,7.79744105,12.625360015625,7.66478105Q12.758020015625,7.53212165,12.758020015625,7.34451195L12.758020015625,3.08124705Q12.758020015625,2.48837298,12.336100015625,2.06645226Q11.914178815625,1.64453116,11.321304315625,1.64453116L3.450631815625,1.64453125Q2.857758165625,1.64453125,2.435837055625,2.06645232Q2.013915955625,2.48837346,2.013915925625,3.08124705L2.013916015625,12.91949225Q2.013916015625,13.51236625,2.435837085625,13.93428725Q2.857758875625,14.35620925,3.450631815625,14.35620925L9.025613315625,14.35620925Q9.213222515624999,14.35620925,9.345882415624999,14.22354925Q9.478541815625,14.09088925,9.478541815625,13.90328025Q9.478541815625,13.71567125,9.345882415624999,13.58301125Q9.213222015625,13.45035125,9.025613315625,13.45035125ZM2.886774305625,13.48334925Q3.103775975625,13.70035125,3.450631115625,13.70035125L9.025613315625,13.70035125Q9.228541815625,13.70035125,9.228541815625,13.90328025Q9.228541815625,14.10620925,9.025613315625,14.10620925L3.450631815625,14.10620925Q2.961311285625,14.10620925,2.612613795625,13.75751125Q2.263916015625,13.40881325,2.263916015625,12.91949225L2.263915945625,3.08124705Q2.263915945625,2.59192681,2.612613765625,2.243229Q2.961311515625,1.89453125,3.450631815625,1.89453125L11.321304315625,1.89453118Q11.810625115625,1.89453118,12.159323015625,2.243229Q12.508020015625,2.59192657,12.508020015625,3.08124705L12.508020015625,7.34451195Q12.508020015625,7.54744105,12.305091015625,7.54744105Q12.102161415625,7.54744105,12.102161415625,7.34451195L12.102161415625,3.08124705Q12.102161415625,2.73439091,11.885160415625,2.51739013Q11.668159515625,2.30038917,11.321303415625,2.30038917L3.450631115625,2.30038905Q3.103749035625,2.30038917,2.886783485625,2.51731008Q2.669773335625,2.7342755199999997,2.669773335625,3.08124705L2.669773335625,12.91949225Q2.669773335625,13.26634925,2.886774305625,13.48334925ZM9.546177815625,8.57471795Q9.546177815625,8.39350465,9.418106515625,8.26543375L8.198183015625,7.04550935L9.418107015625,5.82558535Q9.546177815625,5.69751505,9.546177815625,5.51627755Q9.546177815625,5.33504005,9.418106515625,5.20696925L9.271582615625,5.0604460499999995Q9.143513215625,4.93237515,8.962276015625001,4.93237515Q8.781039715624999,4.93237515,8.652968415625,5.0604460499999995L7.433043515625,6.28037075L6.213119015625,5.0604460499999995Q6.0848501156250006,4.93237515,5.903764015625001,4.93237515Q5.722564215625,4.93237515,5.594623615625,5.06051465L5.448169215625001,5.20696925Q5.320098115625,5.335039849999999,5.320098115625,5.516277049999999Q5.320098115625,5.6975140500000006,5.448169015625,5.82558535L6.668093215625,7.04550935L5.448169015625,8.26543425Q5.320098115625,8.39370205,5.320098115625,8.574788550000001Q5.320098115625,8.75598765,5.4482376156250005,8.883928749999999L5.594692915625,9.03038405Q5.722564215625,9.15845445,5.903834615625,9.15845445Q6.085048415625,9.15845445,6.213119015625,9.03038405L7.433043915625,7.81045965L7.998811715625,8.37622735L8.652967915625,9.03038405Q8.781039215625,9.15845445,8.962276015625001,9.15845445Q9.143513215625,9.15845445,9.271583115624999,9.03038355L9.418107015625,8.88386055Q9.546177815625,8.75598815,9.546177815625,8.57471795ZM7.844629315625,7.04550885L9.241329715625,8.44221065Q9.296177815625,8.49705835,9.296177815625,8.57471795Q9.296177815625,8.652320849999999,9.241329715625,8.70708325L9.094806215624999,8.85360715Q9.039959415624999,8.90845445,8.962276015625001,8.90845445Q8.884592015625,8.90845445,8.829744815625,8.85360675L8.175588615625,8.19945095L7.433043915625,7.45690585L6.0363424156250005,8.85360675Q5.9814949156249995,8.90845445,5.903834615625,8.90845445Q5.826231515625,8.90845445,5.771469615625,8.85360675L5.624877215625,8.707015049999999Q5.570098115625,8.652320849999999,5.570098115625,8.574788550000001Q5.570098115625,8.49714275,5.624945615625,8.44221065L7.021646515625,7.04550885L5.624945615625,5.648808450000001Q5.570098115625,5.59396105,5.570098115625,5.516277049999999Q5.570098115625,5.43859335,5.624945415625,5.38374635L5.771537315625,5.23715425Q5.826231515625,5.18237515,5.903764015625001,5.18237515Q5.981410815625,5.18237515,6.0363424156250005,5.23722265L7.433043915625,6.63392355L8.829744315625,5.23722265Q8.884592015625,5.18237515,8.962276015625001,5.18237515Q9.039959415624999,5.18237515,9.094806715625001,5.23722265L9.241330115625,5.38374635Q9.296177815625,5.43839365,9.296177815625,5.51627755Q9.296177815625,5.59396105,9.241329715625,5.648808450000001L7.844629315625,7.04550885ZM14.528151015625,14.33031425Q14.732642015625,14.33031425,14.877304015625,14.18565525L14.877363015625,14.18559625Q15.021824015625,14.04094625,15.021824015625,13.83616025Q15.021824015625,13.63132525,14.877304015625,13.48680725L13.618821015625,12.22806925Q13.936645015625,11.69131375,13.936645015625,11.06044965Q13.936645015625,10.10532375,13.259501015625,9.428409049999999Q12.582425015625,8.75156305,11.627222015625,8.75156305Q10.671887415625,8.75156305,9.994741415625,9.42840485Q9.317529715625,10.10531235,9.317529715625,11.06044965Q9.317529715625,12.01577725,9.994714715625001,12.69307725Q10.671933215625,13.37041025,11.627222015625,13.37041025Q12.358305015625,13.37041025,12.948017015625,12.95442625L14.178985015625,14.18564525Q14.323657015625,14.33031425,14.528151015625,14.33031425ZM14.700529015625,14.00887725L14.700470015625,14.00893625Q14.528121015625,14.18122425,14.355781015625,14.00888725L12.970928015625,12.62375125L12.883876015625,12.69104725Q12.328465015625,13.12041025,11.627222015625,13.12041025Q10.775501215625,13.12041025,10.171506915625,12.51631425Q9.567529715625,11.91223525,9.567529715625,11.06044965Q9.567529715625,10.20889945,10.171479215625,9.60522075Q10.775407015625,9.00156305,11.627222015625,9.00156305Q12.478896015625,9.00156305,13.082754015625,9.60521505Q13.686645015625,10.20890235,13.686645015625,11.06044965Q13.686645015625,11.66839985,13.355539015625,12.17831125L13.300421015625,12.26319425L14.700529015625,13.66358425Q14.873033015625,13.83608725,14.700529015625,14.00887725ZM12.787469015625,12.22081025Q13.268751015625,11.73941135,13.268751015625,11.06044965Q13.268751015625,10.38148885,12.787469015625,9.90009025Q12.306149015625,9.41865305,11.627222015625,9.41865305Q10.948183015625,9.41865305,10.466900815625,9.90009405Q9.985693415625,10.38146015,9.985693415625,11.06044965Q9.985693415625,11.73943995,10.466900815625,12.22080625Q10.948183015625,12.70224725,11.627222015625,12.70224725Q12.306149015625,12.70224725,12.787469015625,12.22081025ZM12.610671015625,10.07684515Q13.018750015625,10.48502445,13.018750015625,11.06044965Q13.018750015625,11.63587575,12.610671015625,12.04405525Q12.202579015625,12.45224725,11.627222015625,12.45224725Q11.051760715625,12.45224725,10.643706315625,12.04405825Q10.235693915625,11.63591005,10.235693915625,11.06044965Q10.235693915625,10.48498915,10.643706315625,10.07684135Q11.051760715625,9.66865305,11.627222015625,9.66865305Q12.202579015625,9.66865305,12.610671015625,10.07684515Z"
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity="1"
        />
      </g>
    </svg>
  );
}

function MyExpertCard({
  item,
  onUse,
  onPreview,
  onEdit,
  onOpenFolder,
  onDelete,
  onShelf,
  onWithdraw,
  onOffShelf,
  onViewRejectReason,
  preparing,
  deleting,
  statusUnsynced,
}: {
  item: MyExpertItem;
  onUse: () => void;
  onPreview: () => void;
  onEdit: () => void;
  onOpenFolder: () => void;
  onDelete: () => void;
  onShelf: () => void;
  onWithdraw: () => void;
  onOffShelf: () => void;
  onViewRejectReason: () => void;
  preparing: boolean;
  deleting: boolean;
  /** 待上架/已上架且本地目录指纹与发布时不一致（本地已更新）。 */
  statusUnsynced: boolean;
}) {
  // 未生效 = 不可选：「立即使用」会把该专家召唤进新任务，投影还没被引擎拾取时选它只会得到
  // 发不出去的引用（见 shared/pending-config-selectable.ts）。身份清单与召唤/标记侧同源。
  const pendingAgent = useExpertPendingConfigItem({
    primaryAgentId: myExpertPrimaryAgentId(item),
    assetId: item.catalogEntry?.assetId ?? null,
    assetName: item.name,
  });
  const viewLabel = item.kind === "team" ? "查看专家团" : "查看专家";
  const editLabel = item.kind === "team" ? "编辑" : "编辑";
  const isPersonal = item.origin === "personal";
  // 与技能一致：只有「卸载」没有「删除」——个人专家与市场安装共用同一文案。
  const removeLabel = t("experts.uninstall_action");
  const market = item.market;
  const publishRecord = item.publishRecord;
  const statusTagDisplay = expertStatusTagDisplay(item.origin, publishRecord, market?.assetStatus, statusUnsynced);
  // 状态→菜单动作映射见 resolveInstalledAssetStatusActions（与技能卡片同一事实来源）：
  // 已注册（isRegister）按状态渲染撤回/下架/查看驳回信息；未注册个人专家固定只有
  // 「上架」；市场安装无发布记录，无状态动作。
  const statusActions = resolveInstalledAssetStatusActions(
    { isRegister: publishRecord?.isRegister, assetStatus: publishRecord?.assetStatus },
    isPersonal,
  );
  return (
    <article
      role="button"
      tabIndex={0}
      onClick={onPreview}
      onKeyDown={(event) => {
        if (event.currentTarget !== event.target) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPreview();
        }
      }}
      className={`group flex h-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-workspace-card)] pt-4 pb-3 px-4 text-left ${WORKSPACE_CATALOG_CARD_HOVER_CLASS}`}
    >
      <MarketAssetCardHeader
        layout="fluid"
        info={{
          name: item.name,
          description: item.description,
          // createUserName: market?.createUserName,
          // orgName: market?.orgName,
          didContent: market?.didContent,
          // constructionType: market?.constructionType,
        }}
        // statusTag={
        //   statusTagDisplay && isPersonal ? (
        //     <span
        //       className={
        //         "inline-flex h-[22px] w-fit shrink-0 items-center rounded-[4px] px-1 text-[12px] leading-5 "
        //         + statusTagDisplay.className
        //       }
        //     >
        //       {statusTagDisplay.label}
        //     </span>
        //   ) : null
        // }
        avatar={
          <AvatarTile
            src={item.avatarSrc}
            alt={item.name}
            fallback="default"
            fallbackSeed={item.id}
            shape="circle"
            size={55}
          />
        }
        actions={
          // 更多操作入口（设计稿 2347:91788）：标题行右侧无边框 ⋯ 图标，点击不冒泡到卡片预览。
          <div className="flex shrink-0 self-start" onClick={(event) => event.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger
                className="flex size-6 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
                aria-label={`打开${item.name}更多操作`}
              >
                <MoreVertical className="size-4" strokeWidth={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={8}
                className={`flex min-w-[168px] flex-col gap-3 rounded-[4px] px-2 py-3 ${MARKET_CARD_MENU_PANEL_SURFACE} shadow-[0_2px_8px_rgba(0,0,0,0.15)]`}
              >
                <DropdownMenuItem
                  onClick={onPreview}
                  className={MY_EXPERT_MENU_ITEM_CLASS}
                >
                  <Eye className="size-4" />
                  {viewLabel}
                </DropdownMenuItem>
                {isPersonal ? (
                  <DropdownMenuItem
                    disabled={preparing}
                    onClick={onEdit}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <EDIT_ICON />
                    {editLabel}
                  </DropdownMenuItem>
                ) : null}
                {/* 状态→菜单动作映射见 resolveInstalledAssetStatusActions：未注册个人
                    专家→上架；审批中→撤回；已上架→下架；已驳回→重新上架+查看驳回信息。 */}
                {/* {statusActions.includes("publish") ? (
                  <DropdownMenuItem
                    onClick={onShelf}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <ON_SHELF_ICON />
                    {t("skills.publish_action")}
                  </DropdownMenuItem>
                ) : null} */}
                {/* {statusActions.includes("withdraw") ? (
                  <DropdownMenuItem
                    onClick={onWithdraw}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <Undo2 className="size-4" />
                    {t("skills.publish_withdraw")}
                  </DropdownMenuItem>
                ) : null} */}
                {/* {statusActions.includes("offShelf") ? (
                  <DropdownMenuItem
                    onClick={onOffShelf}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <OFF_SHELF_ICON />
                    {t("skills.publish_off_shelf")}
                  </DropdownMenuItem>
                ) : null} */}
                {/* {statusActions.includes("viewRejectReason") ? (
                  <DropdownMenuItem
                    onClick={onViewRejectReason}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <REJECT_REASON_ICON />
                    {t("skills.publish_view_reject_reason")}
                  </DropdownMenuItem>
                ) : null} */}
                {isPersonal ? (
                  <DropdownMenuItem
                    onClick={onOpenFolder}
                    className={MY_EXPERT_MENU_ITEM_CLASS}
                  >
                    <FolderOpen className="size-4" />
                    打开文件夹
                  </DropdownMenuItem>
                ) : null}
                {/* 卸载入口按状态隐藏（7 态定义表）：待上架(审批中，含本地已更新)/
                    已上架(含本地已更新)状态不可卸载——需先撤回/下架；草稿/已驳回/
                    已下架及市场安装可卸载。statusActions 含 withdraw/offShelf 即对应
                    待上架/已上架。 */}
                 {/* !statusActions.includes("withdraw") && !statusActions.includes("offShelf") */}
                <DropdownMenuItem
                  disabled={deleting}
                  onClick={onDelete}
                  className={MY_EXPERT_MENU_DANGER_CLASS}
                >
                  <Trash2 className="size-4" />
                  {removeLabel}
                </DropdownMenuItem>
                
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
      {/* 更新时间「我创建的专家」：自建取注册行 createTime、
          市场安装（含专家团召唤）取市场行 createdTime，12px/18px Gray4、与描述间距
          6px、单行截断；草稿态两者皆无，不渲染。 */}
      {item.createTime ? (
        <p
          className="mt-[6px] line-clamp-1 text-[12px] leading-[18px] text-[#AAAEB2] dark:text-[#CAD0D6]"
          title={item.createTime}
        >
          更新时间: {item.createTime}
        </p>
      ) : null}
      <MarketAssetStatsFooter
        layout="fluid"
        // 领域：仅市场安装卡展示；自建卡（AI创建/上传，origin=personal）不展示领域。
        businessTypeName={isPersonal ? undefined : item.businessTypeName ?? market?.businessTypeName}
        showCounts={false}
        // opt-in 无领域不画分割线（仅「我的专家」卡；「我的技能」卡不传，恒有线）。
        hideDividerWithoutDomain
        sourceChannel={market?.sourceChannel}
        trailing={
          // 立即使用（设计稿 2347:91788）：80×24 品牌蓝实心小按钮（圆角 4px，白字 14px）。
          // 未生效 = 不可选：召唤进新任务只会得到发不出去的引用（见 shared/pending-config-selectable.ts）。
          <>
            {pendingAgent ? <PendingConfigBadge onApplyNow={() => applyPendingConfigNow()} /> : null}
    <button
      type="button"
              // 卡片本身是 role=button（点开预览）——不拦住冒泡时点「立即使用」会顺带打开预览弹窗，
              // 用户再从弹窗里召唤，就绕过了「未生效不可选」。
              onClick={(event) => {
                event.stopPropagation();
                if (pendingAgent) return;
                onUse();
              }}
              disabled={deleting || pendingAgent}
              title={pendingAgent ? t("skill.pending_hint") : undefined}
              className="invisible h-6 shrink-0 rounded-[4px] bg-[var(--mw-brand)] px-3 text-[14px] leading-[22px] text-white transition hover:bg-[var(--mw-brand-dark)] disabled:cursor-not-allowed disabled:opacity-50 group-hover:visible focus-visible:visible group-focus-within:visible"
            >
              召唤
    </button>
          </>
        }
      />
    </article>
  );
}

// function CreateExpertAssetCard({
//   filter,
//   onCreate,
//   preparing,
// }: {
//   filter: MyExpertFilter;
//   onCreate: () => void;
//   preparing: boolean;
// }) {
//   const label = filter === "team" ? "创建专家团" : "创建专家";
//   return (
//     <button
//       type="button"
//       onClick={onCreate}
//       disabled={preparing}
//       className="flex h-full min-w-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-lg border border-dashed border-[var(--mw-gray-6)] bg-[var(--mw-workspace-card)] text-[var(--mw-gray-3)] transition hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-60"
//     >
//       <span className="flex size-12 items-center justify-center rounded-full border border-[var(--mw-gray-7)]">
//         <Plus className="size-5" strokeWidth={2} />
//       </span>
//       <span className="text-[14px] leading-5 font-medium">{preparing ? "正在准备..." : label}</span>
//     </button>
//   );
// }

function FolderNotice({ notice, onClose }: { notice: FolderNoticeState; onClose: () => void }) {
  return (
    <div
      className={cn(
        "fixed bottom-6 right-8 z-50 w-[360px] rounded-[12px] border bg-[var(--mw-surface)] p-4 shadow-[0_18px_48px_rgba(20,36,58,0.16)]",
        notice.tone === "error" ? "border-red-200" : "border-[var(--mw-gray-7)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">{notice.title}</div>
          <p className="mt-1 text-[13px] leading-5 text-[var(--mw-gray-3)]">{notice.message}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-full text-[var(--mw-gray-3)] transition hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
          aria-label="关闭文件夹入口提示"
        >
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}
