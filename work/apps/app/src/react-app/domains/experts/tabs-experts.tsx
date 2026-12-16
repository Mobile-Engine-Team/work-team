/** @jsxImportSource react */
import { Children, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { applyPendingConfigNow } from "@/react-app/domains/shared/apply-pending-config";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { showAssetLoadRetryToast } from "../shared/asset-load-retry-toast";
import {
  createDeferredAwareExpertVerifyRuntime,
  expertCatalogPendingIdentity,
  useExpertPendingConfigItem,
} from "./expert-pending-identity";
import {
  expertsFinalizeAssetInstallation,
  expertsInspectAssetInstallation,
  type ExpertCatalogEntryView,
  type PresetExpert,
  type PresetTeam,
  type PresetTeamSubagent,
} from "../auth/mobilework-client";
import {
  assetsApiBaseUrl,
  getAssetContact,
  getAssetDetail,
  resolveAssetInstallPackageVersion,
  type AssetDetailData,
  type AssetGroupMemberDetail,
} from "../shared/assets-api";
import { isEngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import { useAccountId } from "../auth/auth-provider";
import { markStoreExpertSkillOrigins } from "../shared/skill-origin-marking";
import { selectExpertPreset, type PendingExpert } from "./expert-handoff";
import { completeAutomationExpertPick } from "../automation/automation-expert-pick-handoff";
import { useModuleShellOutlet } from "../../shell/module-shell-context";
import { prepareAssetExpertSummon } from "./asset-expert-summon";
import { reloadAndVerifyAssetPrimaryAgentForActiveWorkspace } from "./expert-summon-runtime-defaults";
import { deferExpertPoolReloadExceptActiveWorkspace } from "./expert-reload-fanout-runtime";
import { installExpertOrTeamFromAssetPackage } from "./install-from-asset-package";
import {
  useExpertAssets,
  type ExpertAssetEntry,
  type TeamAssetEntry,
} from "./use-expert-assets";
import { AssetDidBadge } from "../shared/asset-did-badge";
import { AssetListLoadMore } from "../shared/asset-list-load-more";
import { didContentField, firstVisibleDid } from "../shared/did";
import { resolveActiveWorkspaceRoot } from "../shared/use-workspace-root";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkExtensionError,
} from "../shared/errors/mobilework-error";
import { findCatalogEntryForAsset } from "./expert-catalog-view";
import {
  expertPromptsFromAssetDetail,
  expertSummonExamples,
  resolveSummonPrompt,
} from "./expert-summon-prompt";
import { MarketAssetCardHeader, MarketAssetStatsFooter } from "./market-asset-card";
import { useExpertCatalog } from "./use-expert-catalog";
import {
  AvatarTile,
  CardSectionDivider,
  FilterPills,
  SubTabs,
  TagChip,
  WorkspacePanelLoading,
  CatalogSortToggle,
  WorkspaceDownloadProgressRing,
  WORKSPACE_CATALOG_CARD_HOVER_CLASS,
  WORKSPACE_SUBHEAD_OFFSET_CLASS,
} from "./workspace-ui";
import { CardGrid } from "../shared/card-grid";
import { sortCatalogEntries, type CatalogSortMode } from "./catalog-sort";
import {
  SKILL_CONSTRUCTION_TYPE_I18N,
  type SkillConstructionType,
} from "./skill-construction-type";

const WS_ICON_BASE = `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}expert-workspace-icons/`;

/** 门禁弹窗点「取消」后的提示：安装包已下载但引擎未加载，随时可重新召唤。 */
const SUMMON_CANCELLED_DESC = "引擎未重新加载，当前对话不受影响。你可以稍后重新召唤。";

type TeamMemberView = {
  name: string;
  title?: string;
  profession?: string;
  avatarSrc?: string;
  isPrimary?: boolean;
};

/**
 * 召唤失败一律经错误注册表展示：结构化失败解析出精确身份（如
 * `expertWorkspaceInvalid`），其余回落 `expertManagerFailed`。原始 message 只经
 * `withDiagnosticMetadata` 进入已脱敏的 `diagnosticMessage`，不进 toast 正文——
 * 展示层不得把 Provider 原始字符串直接给用户（development-guidelines §3）。
 */
function showAssetSummonFailure(
  failure: unknown,
  retry?: { actionLabel: string; onRetry: () => void },
): void {
  const presentation = resolveMobileWorkExtensionError(failure, "expertManagerFailed");
  console.warn(
    `[expert-summon] 召唤失败 action=${retry?.actionLabel ?? "-"} code=${presentation.code}` +
      ` message=${presentation.diagnosticMessage ?? "-"}`,
  );
  if (retry) {
    showAssetLoadRetryToast({
      id: SUMMON_ERROR_TOAST_ID,
      actionLabel: retry.actionLabel,
      error: failure,
      errorCode: presentation.code,
      onRetry: retry.onRetry,
    });
    return;
  }
  toast.error(formatMobileWorkErrorTitle(presentation), {
    description: presentation.description,
  });
}

function teamMemberViewFromDetail(member: AssetGroupMemberDetail): TeamMemberView | null {
  const name = (member.name || member.title || member.profession || "").trim();
  if (!name) return null;
  const title = member.title?.trim();
  const profession = member.profession?.trim();
  return {
    name,
    ...(title ? { title } : {}),
    ...(profession ? { profession } : {}),
    ...(member.avatarDownloadUrl ? { avatarSrc: member.avatarDownloadUrl } : {}),
    ...(member.isPrimary ? { isPrimary: true } : {}),
  };
}

/** 解析专家团成员：接口 `groupDetail.members` 使用逗号或分号分隔。 */
function parseGroupMemberDetails(data: AssetDetailData): TeamMemberView[] | undefined {
  if (Array.isArray(data.groupDetail)) {
    const members = data.groupDetail.map(teamMemberViewFromDetail).filter((member): member is TeamMemberView => member !== null);
    return members.length > 0 ? members : undefined;
  }
  if (!data.groupDetail || typeof data.groupDetail !== "object") return undefined;
  const members = data.groupDetail.members;
  if (typeof members === "string") {
    if (!members.trim()) return undefined;
    const memberTexts = members
      .split(/[,，;；]/)
      .map((part) => part.trim())
      .filter(Boolean);
    return memberTexts.length > 0
      ? memberTexts.map((memberText, index) => {
        const [name, ...titleParts] = memberText.split("·").map((part) => part.trim()).filter(Boolean);
        const title = titleParts.join(" · ");
        return {
          name: name || memberText,
          ...(title ? { title } : {}),
          ...(index === 0 ? { isPrimary: true } : {}),
        };
      })
      : undefined;
  }
  if (Array.isArray(members)) {
    const details = members.map(teamMemberViewFromDetail).filter((member): member is TeamMemberView => member !== null);
    return details.length > 0 ? details : undefined;
  }
  return undefined;
}

const ASSETS_LOAD_ERROR_TOAST_ID = "experts-catalog-load-error";
const SUMMON_ERROR_TOAST_ID = "experts-summon-error";
/** 精选卡片间距（与 MasterGo 容器 118746 的 16px gap 对齐）。 */
const FEATURED_CARD_GAP_PX = 16;
/** 精选卡片每行可见张数。 */
const FEATURED_VISIBLE_COUNT = 3;
/** Filename-prefix category → Chinese label (ported from the prior 专家中心). */
const CATEGORY_LABELS: Record<string, string> = {
  academic: "学术研究", design: "设计创意", engineering: "工程技术", finance: "金融财务",
  marketing: "市场营销", sales: "销售业务", product: "产品管理", project: "项目管理",
  hr: "人力资源", recruitment: "人力资源", legal: "法律法务", compliance: "法律法务",
  testing: "测试质量", support: "技术支持", technical: "技术支持", specialized: "专业垂直",
  supply: "供应链", retail: "零售消费", healthcare: "医疗健康", government: "政务公共",
  data: "数据智能", automation: "自动化", agents: "智能体编排", report: "报告生成",
  other: "通用",
};

function categoryLabel(category: string): string {
  const trimmed = category.trim();
  if (!trimmed) return "通用";
  const key = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, key)) {
    return CATEGORY_LABELS[key] ?? trimmed;
  }
  // 资产接口可能直接返回中文分类名，原样展示。
  return trimmed;
}

/** 筛选 pills 与卡片过滤只认接口 `businessTypeName`，缺省不编造「通用」。 */
export function entryBusinessTypeName(entry: { businessTypeName?: string }): string {
  return entry.businessTypeName?.trim() ?? "";
}

export function collectExpertBusinessTypePills(
  entries: readonly { businessTypeName?: string }[],
): Array<{ key: string; label: string }> {
  const set = new Set<string>();
  for (const entry of entries) {
    const businessType = entryBusinessTypeName(entry);
    if (businessType) set.add(businessType);
  }
  return [{ key: "all", label: "全部" }, ...[...set].sort().map((tag) => ({ key: tag, label: tag }))];
}

function catalogEntryMemberTitles(entry: ExpertAssetEntry | TeamAssetEntry): string {
  if ("subagents" in entry.preset) {
    return entry.preset.subagents.map((agent) => agent.title).join("");
  }
  return "";
}

function catalogEntryMatchesQuery(
  entry: ExpertAssetEntry | TeamAssetEntry,
  q: string,
  includeMemberTitles: boolean,
): boolean {
  if (!q) return true;
  const memberTitles = includeMemberTitles ? catalogEntryMemberTitles(entry) : "";
  return `${entry.assetName}${entry.assetType}${entry.description}${(entry.tags ?? []).join("")}${memberTitles}${entryBusinessTypeName(entry)}`
    .toLowerCase()
    .includes(q);
}

/** Per-item brand gradients for avatar tiles (中移信息设计规范 hi-fi palette). */
const GRADIENTS = [
  "linear-gradient(0deg, #168EFB 0%, #6DBFFF 100%)",
  "linear-gradient(0deg, #876CFD 0%, #AD94FE 100%)",
  "linear-gradient(180deg, #FF625E 0%, #FFA19F 100%)",
  "linear-gradient(180deg, #FBC71F 0%, #FEE368 100%)",
  "linear-gradient(0deg, #13CAEA 0%, #6CEEFF 100%)",
  "linear-gradient(0deg, #2BD7A1 0%, #6EFDD1 100%)",
];

function gradientFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length];
}

const DEFAULT_CAPABILITIES = ["需求拆解", "深度研究", "文档生成", "方案输出"];

const ALL_SCENES = "all";
const DOMAIN_ORDER = ["研发设计领域", "网络运营领域", "营销服务领域", "经营管理领域", "其他"];

/** 目录卡片详情可带 assetId / assetInfoId，弹窗展示字段走详情接口；「我的专家」等场景可不传，回退 preset。
 * hideExpertise：非草稿态（已注册/市场安装）由调用方置位，弹窗不展示「擅长领域」。 */
export type ExpertDetail =
  | { kind: "expert"; expert: PresetExpert; assetId?: string; assetInfoId?: number; didContent?: string; constructionType?: SkillConstructionType; businessTypeName?: string; hideExpertise?: boolean }
  | { kind: "team"; team: PresetTeam; assetId?: string; assetInfoId?: number; didContent?: string; constructionType?: SkillConstructionType; businessTypeName?: string; hideExpertise?: boolean };

type SceneFilterState = {
  domain: string;
  subdomain: string;
  scene: string;
};

type SceneOptions = {
  domains: string[];
  subdomains: string[];
  scenes: string[];
};

type SceneFilterPreset = {
  key: string;
  label: string;
  filter: SceneFilterState;
};

function makeSceneFilter(domain: string, subdomain = ALL_SCENES, scene = ALL_SCENES): SceneFilterState {
  return { domain, subdomain, scene };
}

const EMPTY_SCENE_FILTER = makeSceneFilter(ALL_SCENES);


export function ExpertsTabContent({ query }: { query: string }) {
  const navigate = useNavigate();
  const { onStartNewTask } = useModuleShellOutlet();
  // 召唤带着 MW 侧的预填意图（专家/团队状态已写入）：回 MW 新建任务草稿
  // （见 ModuleShellOutletContext.onStartNewTask）。
  const openNewTask = () => {
    if (onStartNewTask) onStartNewTask();
    else navigate("/session");
  };

  /** 自动化弹窗来选专家时回 /automation 恢复草稿；否则走新建任务。 */
  const finishSummonOrReturnToAutomation = (preset: PendingExpert) => {
    if (completeAutomationExpertPick(preset)) {
      navigate("/automation");
      return;
    }
    selectExpertPreset(preset);
    openNewTask();
  };
  const accountId = useAccountId();
  const [sub, setSub] = useState<"experts" | "teams">("experts");
  const {
    expertEntries,
    teamEntries,
    catalogLoading,
    loadingMore,
    hasMore,
    loadMore,
    refetch,
    error,
  } = useExpertAssets(sub);
  const [sceneFilter] = useState<SceneFilterState>(EMPTY_SCENE_FILTER);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sortMode, setSortMode] = useState<CatalogSortMode>("comprehensive");
  const [detail, setDetail] = useState<ExpertDetail | null>(null);
  // 已安装召唤：按钮内转圈后跳转；未安装：底栏圆环进度条，装完 toast 后还原「召唤」，不跳转。
  const [summoningId, setSummoningId] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installProgress, setInstallProgress] = useState<number | null>(null);
  const busyAssetId = summoningId ?? installingId;

  // 统一专家存储 catalog：驱动卡片「已安装」标记（与 Composer 浮层共用 hook）。
  // 市场卡片 hover 不再提供卸载；卸载入口在 Composer /「我的专家」。
  const expertCatalog = useExpertCatalog();

  const catalogEntryFor = useCallback(
    (assetId: string, slug: string) => findCatalogEntryForAsset(expertCatalog.entries, assetId, slug),
    [expertCatalog.entries],
  );

  // 列表接口错误：Message 提示 + 蓝色「重试」（关闭后重新拉专家/专家团）；错误码走统一错误码体系。
  useEffect(() => {
    if (!error) {
      toast.dismiss(ASSETS_LOAD_ERROR_TOAST_ID);
      return;
    }
    showAssetLoadRetryToast({
      id: ASSETS_LOAD_ERROR_TOAST_ID,
      actionLabel: "专家加载",
      error,
      errorCode: resolveMobileWorkExtensionError(error, "expertManagerUnavailable").code,
      onRetry: refetch,
    });
  }, [error, refetch]);

  // 岗位分类 pills：按接口 businessTypeName 生成；搜索时只保留命中卡片上出现的类型。
  const categoryOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const source = sub === "experts" ? expertEntries : teamEntries;
    const matched = source.filter((entry) => catalogEntryMatchesQuery(entry, q, sub === "teams"));
    return collectExpertBusinessTypePills(matched);
  }, [sub, expertEntries, teamEntries, query]);

  useEffect(() => {
    if (categoryFilter !== "all" && !categoryOptions.some((opt) => opt.key === categoryFilter)) {
      setCategoryFilter("all");
    }
  }, [categoryFilter, categoryOptions]);

  // 精选专家/专家团：两个接口 records[].isFeatured=true 的条目汇总展示。
  const featuredEntries = useMemo(
    () => [
      ...expertEntries.filter((entry) => entry.isFeatured).map((entry) => ({ kind: "expert" as const, entry })),
      // ...teamEntries.filter((entry) => entry.isFeatured).map((entry) => ({ kind: "team" as const, entry })),
    ],
    [expertEntries],
  );

  const q = query.trim().toLowerCase();
  // 精选区同样纳入搜索范围：无匹配时整块隐藏。
  const filteredFeatured = useMemo(
    () =>
      featuredEntries.filter((item) => catalogEntryMatchesQuery(item.entry, q, false)),
    [featuredEntries, q],
  );
  const filteredExperts = useMemo(
    () =>
      sortCatalogEntries(
        expertEntries.filter((entry) => {
          if (!matchesSceneFilter(entry.preset.classification, sceneFilter)) return false;
          if (categoryFilter !== "all" && entryBusinessTypeName(entry) !== categoryFilter) return false;
          return catalogEntryMatchesQuery(entry, q, false);
        }),
        sortMode,
      ),
    [expertEntries, q, sceneFilter, categoryFilter, sortMode],
  );
  const filteredTeams = useMemo(
    () =>
      sortCatalogEntries(
        teamEntries.filter((entry) => {
          if (!matchesSceneFilter(entry.preset.classification, sceneFilter)) return false;
          if (categoryFilter !== "all" && entryBusinessTypeName(entry) !== categoryFilter) return false;
          return catalogEntryMatchesQuery(entry, q, true);
        }),
        sortMode,
      ),
    [teamEntries, q, sceneFilter, categoryFilter, sortMode],
  );

  // 预填走 resolveSummonPrompt 统一口径（显式 prompt > defaultPrompt > 详情示例），
  // 与「我的专家」卡片/详情弹窗同源——专家/专家团、带不带资产都保证输入框有内容。
  const finishSummonExpert = async (
    e: PresetExpert,
    options?: { assetId?: string; packageInstalled?: boolean; agentId?: string; prompt?: string },
  ) => {
    const agentId = options?.agentId?.trim() || e.primaryAgentId || e.id;
    const prompt = await resolveSummonPrompt({
      source: e,
      isTeam: false,
      title: e.name,
      assetId: options?.assetId,
      prompt: options?.prompt,
    });
    finishSummonOrReturnToAutomation({
      kind: "expert",
      id: e.id,
      name: e.name,
      avatarSrc: e.avatarSrc,
      prompt,
      ...(e.description ? { description: e.description } : {}),
      agentId,
      expertSlug: e.id,
      packageSource: e.source ?? "preset",
      ...(options?.assetId ? { assetId: options.assetId } : {}),
      ...(options?.packageInstalled ? { packageInstalled: true } : {}),
      ...(e.videoMode ? { videoMode: e.videoMode, seedanceParams: e.seedanceParams } : {}),
    });
  };

  const finishSummonTeam = async (
    t: PresetTeam,
    options?: { assetId?: string; packageInstalled?: boolean; agentId?: string; prompt?: string; memberIds?: string[] },
  ) => {
    const agentId = options?.agentId?.trim() || t.primaryAgentId;
    const prompt = await resolveSummonPrompt({
      source: t,
      isTeam: true,
      title: t.name,
      assetId: options?.assetId,
      prompt: options?.prompt,
    });
    // 资产卡片路径的 preset 由资产列表接口合成（subagents 恒空），成员清单
    // 需由调用方从专家目录条目（catalogEntryFor）传入；预置/我的专家路径用
    // t.subagents 兜底。
    const memberIds = options?.memberIds?.length
      ? options.memberIds
      : t.subagents?.map((member) => member.id);
    finishSummonOrReturnToAutomation({
      kind: "team",
      id: t.slug,
      name: t.name,
      avatarSrc: t.avatarSrc,
      prompt,
      ...(t.summary ? { description: t.summary } : {}),
      agentId,
      teamSlug: t.slug,
      packageSource: t.source ?? "preset",
      ...(options?.assetId ? { assetId: options.assetId } : {}),
      ...(options?.packageInstalled ? { packageInstalled: true } : {}),
      ...(t.requiredConnectors?.length ? { requiredConnectors: t.requiredConnectors } : {}),
      ...(memberIds?.length ? { memberIds } : {}),
    });
  };

  const summonExpertFromAsset = async (entry: ExpertAssetEntry, prompt?: string) => {
    if (busyAssetId) return;
    const expert = entry.preset;
    // Seedance 等外部流不走 zip 安装包。
    if (expert.videoMode === "seedance") {
      await finishSummonExpert(expert, { assetId: entry.assetId, prompt });
      return;
    }

    // 「是否已安装」以 catalog 标记驱动 UI 分流；prepare 的 inspect 仍是安装身份 SSOT。
    // 未安装：只下载/安装 → toast「下载完成」→ 还原「召唤」；已安装：转圈后跳转会话。
    const alreadyInstalled = Boolean(catalogEntryFor(entry.assetId, entry.preset.id));
    if (alreadyInstalled) {
      setSummoningId(entry.assetId);
    } else {
      setInstallingId(entry.assetId);
      setInstallProgress(0);
    }
    toast.dismiss(SUMMON_ERROR_TOAST_ID);
    try {
      const root = await resolveActiveWorkspaceRoot();
      if (!root) {
        throw new Error("当前工作空间没有本地路径，无法安装专家。");
      }
      const packageVersion = await resolveAssetInstallPackageVersion(entry.assetId);
      const result = await prepareAssetExpertSummon({
        assetId: entry.assetId,
        packageVersion,
        workspaceRoot: root,
        assetName: entry.assetName,
        onProgress: alreadyInstalled
          ? undefined
          : (progress) => {
              if (progress.phase === "downloading") {
                const total = progress.total;
                const loaded = progress.loaded;
                if (typeof total === "number" && total > 0 && typeof loaded === "number") {
                  setInstallProgress(Math.min(1, loaded / total));
                } else {
                  setInstallProgress(null);
                }
                return;
              }
              if (progress.phase === "installing") setInstallProgress(1);
            },
      }, {
        // 统一存储是全局目录，inspect/finalize 不再需要 workspaceRoot（deps 签名保留兼容）。
        inspect: (_workspaceRoot, assetId, packageVersion) =>
          expertsInspectAssetInstallation({ assetId, packageVersion }),
        install: installExpertOrTeamFromAssetPackage,
        // 门禁只能延后重载时标记「未生效」；身份与卡片徽标同源（expertCatalogPendingIdentity）。
        verifyRuntime: createDeferredAwareExpertVerifyRuntime(
          expertCatalogPendingIdentity(entry),
          reloadAndVerifyAssetPrimaryAgentForActiveWorkspace,
        ),
        finalize: (_workspaceRoot, installation, runtimePrimaryAgentId) =>
          expertsFinalizeAssetInstallation({ ...installation, runtimePrimaryAgentId }),
      });
      // verifyRuntime 已走 prompt 门禁（软校验 / 弹窗 / 即时 reload），禁止二次 force。
      if (!alreadyInstalled) {
        if (!result.reused) {
          toast.success(t("experts.download_complete"), { position: "top-center", duration: 3000 });
          // 全新安装：包携带的技能打 expert 来源标记（打标体系见 skill-origin-marking），
          // 不阻断召唤完成提示；失败时下一次对账按三源清单补标。
          void markStoreExpertSkillOrigins({ accountId, slug: entry.preset.id });
          deferExpertPoolReloadExceptActiveWorkspace();
        }
        void expertCatalog.refresh();
        return;
      }
      await finishSummonExpert(expert, {
        assetId: entry.assetId,
        packageInstalled: true,
        agentId: result.primaryAgentId,
        prompt,
      });
    } catch (err) {
      // 用户在门禁弹窗点了「取消」：中止召唤本身——不跳转、不选中，也不是失败。
      if (isEngineReloadCancelledError(err)) {
        toast.info(`已取消召唤「${entry.assetName}」`, { description: SUMMON_CANCELLED_DESC });
        void expertCatalog.refresh();
        return;
      }
      showAssetSummonFailure(err, {
        actionLabel: "专家召唤",
        onRetry: () => {
          void summonExpertFromAsset(entry);
        },
      });
    } finally {
      setSummoningId(null);
      setInstallingId(null);
      setInstallProgress(null);
    }
  };

  const summonTeamFromAsset = async (entry: TeamAssetEntry, prompt?: string) => {
    if (busyAssetId) return;
    const team = entry.preset;

    // 与 summonExpertFromAsset 同一套：未安装只装包；已安装转圈后跳转。
    const alreadyInstalled = Boolean(catalogEntryFor(entry.assetId, entry.preset.slug));
    if (alreadyInstalled) {
      setSummoningId(entry.assetId);
    } else {
      setInstallingId(entry.assetId);
      setInstallProgress(0);
    }
    toast.dismiss(SUMMON_ERROR_TOAST_ID);
    try {
      const root = await resolveActiveWorkspaceRoot();
      if (!root) {
        throw new Error("当前工作空间没有本地路径，无法安装专家团。");
      }
      const packageVersion = await resolveAssetInstallPackageVersion(entry.assetId);
      const result = await prepareAssetExpertSummon({
        assetId: entry.assetId,
        packageVersion,
        workspaceRoot: root,
        assetName: entry.assetName,
        onProgress: alreadyInstalled
          ? undefined
          : (progress) => {
              if (progress.phase === "downloading") {
                const total = progress.total;
                const loaded = progress.loaded;
                if (typeof total === "number" && total > 0 && typeof loaded === "number") {
                  setInstallProgress(Math.min(1, loaded / total));
                } else {
                  setInstallProgress(null);
                }
                return;
              }
              if (progress.phase === "installing") setInstallProgress(1);
            },
      }, {
        // 统一存储是全局目录，inspect/finalize 不再需要 workspaceRoot（deps 签名保留兼容）。
        inspect: (_workspaceRoot, assetId, packageVersion) =>
          expertsInspectAssetInstallation({ assetId, packageVersion }),
        install: installExpertOrTeamFromAssetPackage,
        // 门禁只能延后重载时标记「未生效」；身份与卡片徽标同源（expertCatalogPendingIdentity）。
        verifyRuntime: createDeferredAwareExpertVerifyRuntime(
          expertCatalogPendingIdentity(entry),
          reloadAndVerifyAssetPrimaryAgentForActiveWorkspace,
        ),
        finalize: (_workspaceRoot, installation, runtimePrimaryAgentId) =>
          expertsFinalizeAssetInstallation({ ...installation, runtimePrimaryAgentId }),
      });
      // verifyRuntime 已走 prompt 门禁（软校验 / 弹窗 / 即时 reload），禁止二次 force。
      if (!alreadyInstalled) {
        if (!result.reused) {
          toast.success(t("experts.download_complete"), { position: "top-center", duration: 3000 });
          // 全新安装：包携带的技能打 expert 来源标记（打标体系见 skill-origin-marking）。
          void markStoreExpertSkillOrigins({ accountId, slug: entry.preset.slug });
          deferExpertPoolReloadExceptActiveWorkspace();
        }
        void expertCatalog.refresh();
        return;
      }
      await finishSummonTeam(team, {
        assetId: entry.assetId,
        packageInstalled: true,
        agentId: result.primaryAgentId,
        prompt,
        // 资产接口合成的 preset 没有 subagents，成员清单从专家目录条目取。
        memberIds: catalogEntryFor(entry.assetId, entry.preset.slug)?.subagentIds,
      });
    } catch (err) {
      if (isEngineReloadCancelledError(err)) {
        toast.info(`已取消召唤「${entry.assetName}」`, { description: SUMMON_CANCELLED_DESC });
        void expertCatalog.refresh();
        return;
      }
      showAssetSummonFailure(err, {
        actionLabel: "专家团召唤",
        onRetry: () => {
          void summonTeamFromAsset(entry);
        },
      });
    } finally {
      setSummoningId(null);
      setInstallingId(null);
      setInstallProgress(null);
    }
  };

  // 与技能/工具一致：右侧铺白；筛选 pills 在「专家 / 专家团」标题下面。
  // 精选依赖专家+专家团两路数据：catalogLoading 期间整页只出加载态，就绪后精选与列表同屏出现。
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <div className={`mw-module-px flex flex-1 flex-col pb-8 ${WORKSPACE_SUBHEAD_OFFSET_CLASS}`}>
      {catalogLoading ? (
            <WorkspacePanelLoading />
      ) : (
        <>
          {!q && filteredFeatured.length > 0 ? (
            <div className="shrink-0 pb-10">
                <CardSectionDivider>
                  <div className="flex items-center gap-2">
                    <img
                      src={`${WS_ICON_BASE}featured.svg`}
                      alt=""
                      className="size-5 shrink-0 object-contain"
                      aria-hidden
                    />
                    <h3 className="text-[18px] leading-[26px] font-semibold text-[var(--mw-gray-1)]">精选专家</h3>
                  </div>
                </CardSectionDivider>
                {query.trim() ? (
                  <p className="mb-5 text-[14px] leading-6 text-[var(--mw-gray-3)]">
                    搜索 &quot;{query.trim()}&quot; 找到 {filteredFeatured.length} 个精选专家
                  </p>
                ) : null}
                <FeaturedCarousel>
                  {filteredFeatured.map((item) =>
                    // item.kind === "expert" ? (
                      <ExpertCard
                        key={`featured-${item.entry.assetId}`}
                        entry={item.entry}
                        installedEntry={catalogEntryFor(item.entry.assetId, item.entry.preset.id)}
                        summonDisabled={busyAssetId !== null}
                        summoning={summoningId === item.entry.assetId}

                        installing={installingId === item.entry.assetId}

                        installProgress={installingId === item.entry.assetId ? installProgress : null}
                        onOpenDetail={() => setDetail({ kind: "expert", expert: item.entry.preset, assetId: item.entry.assetId, assetInfoId: item.entry.assetInfoId, ...didContentField(item.entry.didContent), constructionType: item.entry.constructionType, ...(item.entry.businessTypeName ? { businessTypeName: item.entry.businessTypeName } : {}) })}
                        onSummon={() => void summonExpertFromAsset(item.entry)}
                      />
                    // ) : (
                    //   <TeamCard
                    //     key={`featured-${item.entry.assetId}`}
                    //     entry={item.entry}
                    //     installedEntry={catalogEntryFor(item.entry.assetId, item.entry.preset.slug)}
                    //     summonDisabled={busyAssetId !== null}
                    //     summoning={summoningId === item.entry.assetId}

                    //     installing={installingId === item.entry.assetId}

                    //     installProgress={installingId === item.entry.assetId ? installProgress : null}
                    //     onOpenDetail={() => setDetail({ kind: "team", team: item.entry.preset, assetId: item.entry.assetId, assetInfoId: item.entry.assetInfoId, ...didContentField(item.entry.didContent), constructionType: item.entry.constructionType, ...(item.entry.businessTypeName ? { businessTypeName: item.entry.businessTypeName } : {}) })}
                    //     onSummon={() => void summonTeamFromAsset(item.entry)}
                    //   />
                    // ),
                  )}
                </FeaturedCarousel>
            </div>
          ) : null}

              <SubTabs
                tabs={[
                  {
                    key: "experts",
                    label: "专家",
                    iconSrc: `${WS_ICON_BASE}expert-tab.svg`,
                    iconSrcInactive: `${WS_ICON_BASE}expert-tab1.svg`,
                  },
                  // {
                  //   key: "teams",
                  //   label: "专家团",
                  //   iconSrc: `${WS_ICON_BASE}group-1.svg`,
                  //   iconSrcInactive: `${WS_ICON_BASE}group.svg`,
                  // },
                ]}
                value={sub}
                onChange={setSub}
                trailing={<CatalogSortToggle value={sortMode} onChange={setSortMode} />}
              />
              <div className="shrink-0 pt-6">
                <FilterPills options={categoryOptions} value={categoryFilter} onChange={setCategoryFilter} />
              </div>

              <div className="mt-6 flex flex-1 flex-col">
                {sub === "experts" ? (
                  <div className="flex flex-1 flex-col gap-4">
                    {query.trim() && filteredExperts.length > 0 ? (
                      <p className="text-[14px] leading-6 text-[var(--mw-gray-3)]">
                        搜索 &quot;{query.trim()}&quot; 找到 {filteredExperts.length} 位专家
                      </p>
                    ) : null}
                    {/* 与技能市场同一套 .mw-card-grid 自适应规则：auto-fill 列数，
                        容器变窄自动退列，最窄保持 2 列。 */}
                    <CardGrid>
                      {filteredExperts.map((entry) => (
                        <ExpertCard
                          key={entry.assetId}
                          entry={entry}
                          installedEntry={catalogEntryFor(entry.assetId, entry.preset.id)}
                          summonDisabled={busyAssetId !== null}
                          summoning={summoningId === entry.assetId}

                          installing={installingId === entry.assetId}

                          installProgress={installingId === entry.assetId ? installProgress : null}
                          onOpenDetail={() => setDetail({ kind: "expert", expert: entry.preset, assetId: entry.assetId, assetInfoId: entry.assetInfoId, ...didContentField(entry.didContent), constructionType: entry.constructionType, ...(entry.businessTypeName ? { businessTypeName: entry.businessTypeName } : {}) })}
                          onSummon={() => void summonExpertFromAsset(entry)}
                        />
                      ))}
                    </CardGrid>
                    {filteredExperts.length === 0 ? (
                      <Empty
                        text={
                          query.trim()
                            ? `没有找到与「${query.trim()}」匹配的专家，试试其他关键词`
                            : categoryFilter !== "all"
                              ? "当下分类没有匹配的专家"
                              : "暂无专家"
                        }
                      />
                    ) : null}
                    <AssetListLoadMore
                      hasMore={hasMore}
                      loadingMore={loadingMore}
                      loadMore={loadMore}
                      entryCount={expertEntries.length}
                    />
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col gap-4">
                    {query.trim() && filteredTeams.length > 0 ? (
                      <p className="text-[14px] leading-6 text-[var(--mw-gray-3)]">
                        搜索 &quot;{query.trim()}&quot; 找到 {filteredTeams.length} 个专家团
                      </p>
                    ) : null}
                    {/* 与技能市场同一套 .mw-card-grid 自适应规则：auto-fill 列数，
                        容器变窄自动退列，最窄保持 2 列。 */}
                    <CardGrid>
                      {filteredTeams.map((entry) => (
                        <TeamCard
                          key={entry.assetId}
                          entry={entry}
                          installedEntry={catalogEntryFor(entry.assetId, entry.preset.slug)}
                          summonDisabled={busyAssetId !== null}
                          summoning={summoningId === entry.assetId}

                          installing={installingId === entry.assetId}

                          installProgress={installingId === entry.assetId ? installProgress : null}
                          onOpenDetail={() => setDetail({ kind: "team", team: entry.preset, assetId: entry.assetId, assetInfoId: entry.assetInfoId, ...didContentField(entry.didContent), constructionType: entry.constructionType, ...(entry.businessTypeName ? { businessTypeName: entry.businessTypeName } : {}) })}
                          onSummon={() => void summonTeamFromAsset(entry)}
                        />
                      ))}
                    </CardGrid>
                    {filteredTeams.length === 0 ? (
                      <Empty text={q || categoryFilter !== "all" ? "当下分类没有匹配的专家团" : "暂无专家团"} />
                    ) : null}
                    <AssetListLoadMore
                      hasMore={hasMore}
                      loadingMore={loadingMore}
                      loadMore={loadMore}
                      entryCount={teamEntries.length}
                    />
                  </div>
                )}
              </div>
        </>
      )}
      </div>

      {detail ? (
        <ExpertDetailModal
          detail={detail}
          summonDisabled={busyAssetId !== null}
          onClose={() => setDetail(null)}
          onSummonExpert={async (expert, assetId, prompt) => {
            if (assetId) {
              const entry = expertEntries.find((item) => item.assetId === assetId);
              if (entry) {
                const installed = Boolean(catalogEntryFor(entry.assetId, entry.preset.id));
                if (installed || entry.preset.videoMode === "seedance") setDetail(null);
                await summonExpertFromAsset(entry, prompt);
                return;
              }
            }
            await finishSummonExpert(expert, { assetId, prompt });
          }}
          onSummonTeam={async (team, assetId, prompt) => {
            if (assetId) {
              const entry = teamEntries.find((item) => item.assetId === assetId);
              if (entry) {
                const installed = Boolean(catalogEntryFor(entry.assetId, entry.preset.slug));
                if (installed) setDetail(null);
                await summonTeamFromAsset(entry, prompt);
                return;
              }
            }
            await finishSummonTeam(team, { assetId, prompt });
          }}
        />
      ) : null}
    </div>
  );
}

function buildSceneOptions(items: Array<PresetExpert | PresetTeam>, filter: SceneFilterState): SceneOptions {
  const domains = new Set<string>();
  const subdomains = new Set<string>();
  const scenes = new Set<string>();

  for (const item of items) {
    const classification = item.classification;
    if (!classification) continue;
    domains.add(classification.domain);
    if (filter.domain !== ALL_SCENES && classification.domain === filter.domain) {
      subdomains.add(classification.subdomain);
      if (filter.subdomain !== ALL_SCENES && classification.subdomain === filter.subdomain) {
        scenes.add(classification.scene);
      }
    }
  }

  return {
    domains: sortDomains(Array.from(domains)),
    subdomains: Array.from(subdomains),
    scenes: Array.from(scenes),
  };
}

function sortDomains(domains: string[]): string[] {
  return domains.sort((a, b) => {
    const ai = DOMAIN_ORDER.indexOf(a);
    const bi = DOMAIN_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b, "zh-Hans-CN");
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
}

function matchesSceneFilter(classification: PresetExpert["classification"], filter: SceneFilterState): boolean {
  if (filter.domain === ALL_SCENES) return true;
  if (!classification || classification.domain !== filter.domain) return false;
  if (filter.subdomain === ALL_SCENES) return true;
  if (classification.subdomain !== filter.subdomain) return false;
  return filter.scene === ALL_SCENES || classification.scene === filter.scene;
}

function cardTagsFor(
  classification: PresetExpert["classification"],
  fallbackCategory?: string,
  explicitTags?: string[],
): string[] {
  const preferredTags = (explicitTags ?? []).map((tag) => tag.trim()).filter(Boolean);
  const rawTags = preferredTags.length > 0
    ? preferredTags
    : classification
      ? [
          classification.scene.replace(/场景$/, ""),
          classification.subdomain.replace(/领域$/, ""),
          classification.domain.replace(/领域$/, ""),
        ]
      : [fallbackCategory ? categoryLabel(fallbackCategory) : "", ...DEFAULT_CAPABILITIES];
  const tags: string[] = [];
  for (const tag of rawTags) {
    const trimmed = tag.trim();
    if (trimmed && !tags.includes(trimmed)) tags.push(trimmed);
  }
  return tags.slice(0, 3);
}


function selectedSceneLabel(filter: SceneFilterState): string {
  if (filter.domain === ALL_SCENES) return "全部场景";
  if (filter.subdomain === ALL_SCENES) return filter.domain;
  if (filter.scene === ALL_SCENES) return `${filter.domain} / ${filter.subdomain}`;
  return `${filter.domain} / ${filter.subdomain} / ${filter.scene}`;
}

function AdvancedSceneFilter({
  open,
  filter,
  options,
  onClose,
  onDraftChange,
  onReset,
  onApply,
}: {
  open: boolean;
  filter: SceneFilterState;
  options: SceneOptions;
  onClose: () => void;
  onDraftChange: (filter: SceneFilterState) => void;
  onReset: () => void;
  onApply: () => void;
}) {
  if (!open) return null;
  const chooseDomain = (domain: string) => onDraftChange(makeSceneFilter(domain));
  const chooseSubdomain = (subdomain: string) => onDraftChange(makeSceneFilter(filter.domain, subdomain));
  const chooseScene = (scene: string) => onDraftChange(makeSceneFilter(filter.domain, filter.subdomain, scene));

  return (
    <div
      className="fixed right-8 z-50 max-h-[calc(100vh-9rem)] w-[372px] overflow-y-auto rounded-[14px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-5 text-left shadow-[0_18px_48px_rgba(20,36,58,0.16)]"
      style={{ top: "max(8rem, calc(100vh - 33rem))" }}
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <div className="text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">场景筛选</div>
          <div className="mt-2 text-[12px] leading-5 text-[var(--mw-gray-3)]">已选：{selectedSceneLabel(filter)}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-full text-[var(--mw-gray-3)] transition hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
          aria-label="关闭场景筛选"
        >
          <X className="size-4" />
        </button>
      </div>

      <AdvancedFilterGroup
        title="领域"
        options={[ALL_SCENES, ...options.domains]}
        value={filter.domain}
        labelFor={(value) => (value === ALL_SCENES ? "全部" : value)}
        onChange={chooseDomain}
      />
      <AdvancedFilterGroup
        title="子领域"
        options={filter.domain === ALL_SCENES ? [ALL_SCENES] : [ALL_SCENES, ...options.subdomains]}
        value={filter.subdomain}
        labelFor={(value) => (value === ALL_SCENES ? "全部" : value)}
        onChange={chooseSubdomain}
      />
      <AdvancedFilterGroup
        title="典型场景"
        options={filter.subdomain === ALL_SCENES ? [ALL_SCENES] : [ALL_SCENES, ...options.scenes]}
        value={filter.scene}
        labelFor={(value) => (value === ALL_SCENES ? "全部" : value)}
        onChange={chooseScene}
      />

      <div className="mt-5 grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onReset}
          className="h-10 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] text-[14px] leading-[22px] font-medium text-[var(--mw-gray-2)] transition hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
        >
          重置
        </button>
        <button
          type="button"
          onClick={onApply}
          className="h-10 rounded-[8px] bg-[var(--mw-brand)] text-[14px] leading-[22px] font-medium text-white transition hover:bg-[var(--mw-brand-dark)]"
        >
          应用筛选
        </button>
      </div>
    </div>
  );
}

function AdvancedFilterGroup({
  title,
  options,
  value,
  labelFor,
  onChange,
}: {
  title: string;
  options: string[];
  value: string;
  labelFor: (value: string) => string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="mb-4">
      <div className="mb-2 text-[13px] leading-5 font-medium text-[var(--mw-gray-1)]">{title}</div>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const active = value === option;
          return (
            <button
              key={option}
              type="button"
              onClick={() => onChange(option)}
              className={cn(
                "h-8 rounded-full border px-3 text-[12px] leading-5 transition-colors",
                active
                  ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]"
                  : "border-[var(--mw-gray-7)] bg-[var(--mw-surface)] text-[var(--mw-gray-3)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]",
              )}
            >
              {labelFor(option)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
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

/**
 * 精选专家/专家团横向一行轮播（MasterGo 容器 118746）。
 * 每行固定 3 张、宽度自适应（扣除间距后均分）；
 * 超出 3 张的部分由横向滚动自然承接（末张部分露出）。
 * 可见数以外的卡片才出现左右滑动；到头/到尾时对应方向按钮隐藏。
 * 每次按「整页可见数」对齐到卡片起点，避免滚动漂移造成左边留白、右边裁切。
 * scroller 右侧保留 1px，避免亚像素舍入把末张卡右边框裁掉。
 */
function FeaturedCarousel({ children }: { children: ReactNode }) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const items = Children.toArray(children);
  const visibleCount = FEATURED_VISIBLE_COUNT;
  const needsControls = items.length > visibleCount;

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    const update = () => {
      const maxScroll = el.scrollWidth - el.clientWidth;
      if (maxScroll <= 1) {
        setCanScrollLeft(false);
        setCanScrollRight(false);
        return;
      }
      setCanScrollLeft(el.scrollLeft > 1);
      setCanScrollRight(el.scrollLeft < maxScroll - 1);
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    const resizeObserver = new ResizeObserver(update);
    resizeObserver.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      resizeObserver.disconnect();
    };
  }, [items.length, visibleCount]);

  const scrollByPage = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const slides = Array.from(el.children) as HTMLElement[];
    if (slides.length === 0) return;
    const first = slides[0];
    if (!first) return;
    const step = first.offsetWidth + FEATURED_CARD_GAP_PX;
    if (step <= 0) return;
    const currentIndex = Math.round(el.scrollLeft / step);
    const maxStartIndex = Math.max(0, slides.length - visibleCount);
    const nextIndex = Math.max(0, Math.min(maxStartIndex, currentIndex + direction * visibleCount));
    el.scrollTo({ left: nextIndex * step, behavior: "smooth" });
  };

  return (
    <div className="relative">
      {needsControls && canScrollLeft ? (
        <button
          type="button"
          className="absolute left-0 top-1/2 z-10 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[var(--mw-gray-1)] shadow-[0_2px_8px_rgba(18,19,20,0.12)] transition hover:text-[var(--mw-brand)]"
          onClick={() => scrollByPage(-1)}
          aria-label="上一组精选专家/专家团"
        >
          <ChevronLeft className="size-5" strokeWidth={2.5} />
        </button>
      ) : null}
      {needsControls && canScrollRight ? (
        <button
          type="button"
          className="absolute right-0 top-1/2 z-10 flex size-8 translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[var(--mw-gray-1)] shadow-[0_2px_8px_rgba(18,19,20,0.12)] transition hover:text-[var(--mw-brand)]"
          onClick={() => scrollByPage(1)}
          aria-label="下一组精选专家/专家团"
        >
          <ChevronRight className="size-5" strokeWidth={2.5} />
        </button>
      ) : null}
      <div
        ref={scrollerRef}
        className="flex items-stretch snap-x snap-mandatory overflow-x-auto scroll-smooth pe-px [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
        style={{ gap: FEATURED_CARD_GAP_PX }}
      >
        {Children.map(children, (child) => (
          <div
            className="box-border flex min-w-0 shrink-0 snap-start flex-col"
            style={{
              // 相对 content box（已含 pe-px）均分，保证末张右边框落在裁切线内侧。
              width: `calc((100% - ${(visibleCount - 1) * FEATURED_CARD_GAP_PX}px) / ${visibleCount})`,
            }}
          >
            {child}
          </div>
        ))}
      </div>
    </div>
  );
}

function CatalogAssetCard({
  entry,
  avatarSrc,
  fallbackSeed,
  installedEntry,
  onOpenDetail,
  onSummon,
  summonDisabled,
  summoning,
  installing,
  installProgress,
}: {
  entry: ExpertAssetEntry | TeamAssetEntry;
  avatarSrc?: string;
  fallbackSeed: string;
  installedEntry: ExpertCatalogEntryView | null;
  onOpenDetail: () => void;
  onSummon: () => void;
  summonDisabled?: boolean;
  summoning?: boolean;
  installing?: boolean;
  installProgress?: number | null;
}) {
  // MasterGo 1055:47581：hover「召唤」文字钮；1055:47514：下载中换圆环进度条（非转圈）。
  // 已安装召唤：按钮内白圈转圈后跳转；下载完成只 toast + 还原按钮，不自动跳转。
  const showInstallRing = Boolean(installing);
  const showSummonSpin = Boolean(summoning && !installing);
  // 专家/专家团的「未生效」：身份清单与标记侧共用（见 expert-pending-identity）。
  const pendingAgent = useExpertPendingConfigItem(expertCatalogPendingIdentity(entry));
  // 「已安装」对勾 hover 气泡：移入卡片后浮于对勾上方。卡片处于轮播/滚动容器内会被
  // 裁剪，气泡 portal 到 body 用 fixed 定位，滚动/缩放时按锚点 rect 重算。
  // hover 态与位置分离：mouseenter 只记 hovered，位置由 effect 在「hover 且已安装」
  // 两个条件都成立时计算。若移入瞬间对勾尚未渲染（installedEntry 还没回填，如安装
  // 完成的瞬间鼠标仍在卡片上），一次性读 ref 会静默失败且再无补算机会——依赖驱动
  // 的 effect 会在对勾挂载后自动补上。
  const [installedTipPos, setInstalledTipPos] = useState<{ left: number; bottom: number } | null>(null);
  const [installedHovered, setInstalledHovered] = useState(false);
  const installedTipAnchorRef = useRef<HTMLSpanElement | null>(null);
  const hasInstalledEntry = Boolean(installedEntry);
  const showInstalledTip = hasInstalledEntry && installedHovered && installedTipPos !== null;
  useLayoutEffect(() => {
    if (!hasInstalledEntry || !installedHovered) return;
    const reposition = () => {
      const rect = installedTipAnchorRef.current?.getBoundingClientRect();
      if (rect) setInstalledTipPos({ left: rect.left + rect.width / 2, bottom: window.innerHeight - rect.top });
    };
    reposition();
    // capture：卡片处于轮播/内层滚动容器时也能跟随。
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [hasInstalledEntry, installedHovered]);
  const hoverSummonClass = showInstallRing || showSummonSpin
    ? "flex"
    : "invisible flex group-hover:visible focus-visible:visible group-focus-within:visible";
  return (
    <>
    <div
      role="button"
      tabIndex={0}
      onClick={onOpenDetail}
      onKeyDown={(event) => {
        if (event.currentTarget !== event.target) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpenDetail();
        }
      }}
      onMouseEnter={() => setInstalledHovered(true)}
      onMouseLeave={() => setInstalledHovered(false)}
      className={`group relative flex h-full flex-1 cursor-pointer flex-col rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-workspace-card)] p-4 text-left ${WORKSPACE_CATALOG_CARD_HOVER_CLASS}`}
    >
      <MarketAssetCardHeader
        layout="fluid"
        info={{
          name: entry.assetName,
          description: entry.description,
          didContent: entry.didContent,
          // 一级单位（orgName）展示按设计稿下线（2026-10）；如需恢复解开下行注释。
          // orgName: entry.orgName,
          // 专家/专家团精选只进顶部轮播，卡片不展示「精选」芯片（技能/工具才展示）。
          // constructionType: entry.constructionType,
        }}
        avatar={
          <AvatarTile
            src={avatarSrc}
            alt={entry.assetName}
            gradient={gradientFor(fallbackSeed)}
            fallback="default"
            fallbackSeed={fallbackSeed}
            shape="circle"
            size={55}
          />
        }
        titleAddon={
          installedEntry || pendingAgent ? (
            // 「已安装」与「未生效」**并列**：未生效只是「装好了但引擎还没拾取」，不该把已安装顶掉，
            // 否则同一个专家在两个状态之间来回切，用户读不出到底是哪一种（用户反馈）。
            // 已安装展示与技能市场卡同款灰对勾（绿徽章已废弃），文案走 hover 气泡。
            // ml-auto：对勾固定在标题行末（卡片右上角，稿 3099:013276 对勾 x:260/行宽 271），
            // 不随名称长短漂移；标题行内 DID/状态徽章仍紧跟名称。
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {installedEntry ? (
                <span
                  ref={installedTipAnchorRef}
                  role="img"
                  aria-label={t("experts.installed_badge")}
                  className="flex shrink-0 items-center text-[var(--mw-gray-3)]"
                >
                  <Check className="size-4" strokeWidth={2.5} />
                </span>
              ) : null}
              {pendingAgent ? <PendingConfigBadge onApplyNow={() => applyPendingConfigNow()} /> : null}
            </span>
          ) : undefined
        }
      />
      <MarketAssetStatsFooter
        layout="fluid"
        businessTypeName={entry.businessTypeName}
        usageCount={entry.usageCount}
        downloadCount={entry.downloadCount}
        sourceChannel={entry.sourceChannel}
        trailing={
          showInstallRing ? (
            <span
              className={`shrink-0 items-center justify-center ${hoverSummonClass}`}
              role="status"
              aria-label={t("experts.summon_action")}
            >
              <WorkspaceDownloadProgressRing progress={installProgress ?? null} />
            </span>
          ) : (
            <button
              type="button"
              // 已安装召唤中：只把文案换成转圈，按钮外框/底色不变（勿 disabled 变淡）。
              // 「未生效」的专家不可召唤：投影还没被引擎拾取，召过去只会得到一个
              // 发不出去的引用（见 shared/pending-config-selectable.ts）；徽标里的
              // 「立即生效」仍可点。
              disabled={(summonDisabled || pendingAgent) && !showSummonSpin}
              aria-busy={showSummonSpin || undefined}
              aria-label={t("experts.summon_action")}
              title={pendingAgent ? t("skill.pending_hint") : undefined}
              onClick={() => {
                if (summonDisabled || pendingAgent || showSummonSpin) return;
                onSummon();
              }}
              className={cn(
                "h-6 w-[50px] shrink-0 items-center justify-center rounded-[4px] bg-[var(--mw-brand)] px-2 text-[14px] leading-[22px] font-normal text-white transition hover:bg-[var(--mw-brand-dark)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand-200)] disabled:cursor-not-allowed disabled:opacity-70",
                hoverSummonClass,
              )}
            >
              {showSummonSpin ? (
                <span className="size-3 animate-spin rounded-full border-2 border-white/60 border-t-white" />
              ) : (
                t("experts.summon_action")
              )}
            </button>
          )
        }
      />
    </div>
    {/* hover「已安装」气泡（稿 3099:013238「气泡提示」）：白底无边框、圆角 4、
        padding 6x12、文字 12px/20px Gray2、阴影 0 0 12px rgba(0,0,0,0.12)，
        底部居中 8.7px 旋转小方块箭头指向对勾；pb-1.5 是箭头尖与对勾的间隙。
        portal 到 body 避开轮播/滚动容器裁剪。
        pointer-events-none 必须保留：气泡底边与对勾顶边相接，其 hitbox 覆盖卡片
        顶部内边距区。可交互的气泡会在鼠标移向对勾时抢走命中测试 → 卡片
        mouseleave → 气泡卸载 → 卡片 mouseenter → 气泡重挂，形成高频循环，
        表现为悬浮「已安装」时窗口/卡片抖动。气泡纯展示，不应参与命中测试。 */}
    {showInstalledTip ? (
      createPortal(
        <div
          className="pointer-events-none fixed z-50 -translate-x-1/2 pb-1.5"
          style={installedTipPos ?? undefined}
          aria-hidden
        >
          <div className="relative flex items-center whitespace-nowrap rounded-[4px] bg-[var(--mw-surface)] px-3 py-1.5 text-[12px] leading-5 text-[var(--mw-gray-2)] shadow-[0_0_12px_rgba(0,0,0,0.12)]">
            {t("experts.installed_badge")}
            <span className="absolute bottom-0 left-1/2 size-[8.7px] -translate-x-1/2 translate-y-1/2 rotate-45 rounded-[2px] bg-[var(--mw-surface)]" />
          </div>
        </div>,
        document.body,
      )
    ) : null}
    </>
  );
}
function ExpertCard({
  entry,
  installedEntry,
  onOpenDetail,
  onSummon,
  summonDisabled,
  summoning,
  installing,
  installProgress,
}: {
  entry: ExpertAssetEntry;
  installedEntry: ExpertCatalogEntryView | null;
  onOpenDetail: () => void;
  onSummon: () => void;
  summonDisabled?: boolean;
  summoning?: boolean;
  installing?: boolean;
  installProgress?: number | null;
}) {
  return (
    <CatalogAssetCard
      entry={entry}
      avatarSrc={entry.iconDownloadUrl ?? entry.preset.avatarSrc}
      fallbackSeed={entry.preset.id}
      installedEntry={installedEntry}
      onOpenDetail={onOpenDetail}
      onSummon={onSummon}
      summonDisabled={summonDisabled}
      summoning={summoning}
      installing={installing}
      installProgress={installProgress}
    />
  );
}

function TeamCard({
  entry,
  installedEntry,
  onOpenDetail,
  onSummon,
  summonDisabled,
  summoning,
  installing,
  installProgress,
}: {
  entry: TeamAssetEntry;
  installedEntry: ExpertCatalogEntryView | null;
  onOpenDetail: () => void;
  onSummon: () => void;
  summonDisabled?: boolean;
  summoning?: boolean;
  installing?: boolean;
  installProgress?: number | null;
}) {
  return (
    <CatalogAssetCard
      entry={entry}
      avatarSrc={entry.iconDownloadUrl ?? entry.preset.avatarSrc}
      fallbackSeed={entry.preset.slug}
      installedEntry={installedEntry}
      onOpenDetail={onOpenDetail}
      onSummon={onSummon}
      summonDisabled={summonDisabled}
      summoning={summoning}
      installing={installing}
      installProgress={installProgress}
    />
  );
}

function assetDetailView(data: AssetDetailData | null | undefined): {
  title?: string;
  iconDownloadUrl?: string;
  description?: string;
  tags?: string[];
  assetType?: string;
  category?: string;
  businessTypeName?: string;
  expertPrompts?: string[];
  groupMembers?: TeamMemberView[];
  didContent?: string;
  createUserName?: string;
  orgName?: string;
} | null {
  if (!data) return null;

  const expertPrompts = expertPromptsFromAssetDetail(data);
  const groupMembers = parseGroupMemberDetails(data);

  return {
    ...(data.assetName ? { title: data.assetName } : {}),
    ...(data.iconDownloadUrl ? { iconDownloadUrl: data.iconDownloadUrl } : {}),
    ...(data.description ? { description: data.description } : {}),
    ...(data.tags ? { tags: data.tags } : {}),
    ...(data.assetType ? { assetType: data.assetType } : {}),
    ...(data.category ? { category: data.category, businessTypeName: data.category } : {}),
    ...(expertPrompts ? { expertPrompts } : {}),
    ...(groupMembers ? { groupMembers } : {}),
    ...didContentField(data.didContent),
    ...(data.createUserName ? { createUserName: data.createUserName } : {}),
    ...(data.orgName ? { orgName: data.orgName } : {}),
  };
}

export function ExpertDetailModal({
  detail,
  onClose,
  onSummonExpert,
  onSummonTeam,
  summonDisabled,
}: {
  detail: ExpertDetail;
  onClose: () => void;
  onSummonExpert: (expert: PresetExpert, assetId?: string, prompt?: string) => void | Promise<void>;
  onSummonTeam: (team: PresetTeam, assetId?: string, prompt?: string) => void | Promise<void>;
  summonDisabled?: boolean;
}) {
  const isTeam = detail.kind === "team";
  const assetId = detail.assetId;
  const assetInfoId = detail.assetInfoId;
  const assetQuery = useQuery({
    queryKey: ["asset-detail", assetId, assetsApiBaseUrl()],
    enabled: Boolean(assetId),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: () => getAssetDetail(assetId ?? ""),
  });

  // 联系人信息查询
  const contactQuery = useQuery({
    queryKey: ["asset-contact", assetInfoId, assetsApiBaseUrl()],
    enabled: Boolean(assetInfoId),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: () => getAssetContact(assetInfoId!),
  });

  const api = assetDetailView(assetQuery.data?.data);

  const presetTitle = isTeam ? detail.team.name : detail.expert.name;
  const title = api?.title ?? presetTitle;
  const didContent = firstVisibleDid(api?.didContent, detail.didContent);
  const introduction =
    api?.description ?? (isTeam ? detail.team.summary ?? "" : detail.expert.description ?? "");
  const tags = api?.tags?.length
    ? api.tags.map((tag) => tag.trim()).filter(Boolean).slice(0, 8)
    : isTeam
      ? cardTagsFor(detail.team.classification, "专家团", detail.team.tags)
      : cardTagsFor(detail.expert.classification, detail.expert.category, detail.expert.tags);
  const examples = expertSummonExamples({
    isTeam,
    apiExpertPrompts: api?.expertPrompts,
    preset: isTeam ? detail.team : detail.expert,
    title,
  });
  const avatarKey = isTeam ? detail.team.slug : detail.expert.id;
  const avatarSrc =
    api?.iconDownloadUrl ?? (isTeam ? detail.team.avatarSrc : detail.expert.avatarSrc);
  const avatarAlt = `${title}头像`;
  const avatarGradient = gradientFor(avatarKey);
  const teamMembers = (() => {
    // 详情接口有成员数据（市场安装专家团：assetId 拉详情）优先
    if (api?.groupMembers?.length) return api.groupMembers;
    if (detail.kind !== "team") return [];
    // 自建专家团无 assetId 不拉详情：回退 preset 自带成员——主理人置首
    // （与详情接口 groupMembers 的 isPrimary 语义一致），subagents 按 id 去重接后。
    const seen = new Set<string>();
    const views: TeamMemberView[] = [];
    const push = (member: PresetTeamSubagent, isPrimary: boolean) => {
      if (seen.has(member.id)) return;
      seen.add(member.id);
      const name = (member.name || member.title || member.id).trim();
      if (!name) return;
      const avatarSrc = member.avatarSrc ?? member.avatar;
      views.push({
        name,
        ...(member.title ? { title: member.title } : {}),
        ...(member.profession ? { profession: member.profession } : {}),
        ...(avatarSrc ? { avatarSrc } : {}),
        ...(isPrimary ? { isPrimary: true } : {}),
      });
    };
    if (detail.team.primaryMember) push(detail.team.primaryMember, true);
    for (const member of detail.team.subagents ?? []) {
      push(member, member.id === detail.team.primaryAgentId);
    }
    return views;
  })();
  const contactInfo: {
    /** 产品负责人姓名 */
    createUserName?: string;
    /** 所属部门 */
    orgName?: string;
    /** 联系邮箱 */
    email?: string;
    /** 联系电话 */
    phone?: string;
  } = {
    createUserName: contactQuery.data?.name || undefined,
    orgName: contactQuery.data?.orgName || undefined,
    email: contactQuery.data?.email || undefined,
    phone: contactQuery.data?.phone || undefined,
  }
  const category = (() => {
    // 优先使用调用方传入的 businessTypeName（资产列表接口值，与卡片底栏同一数据源，
    // 保证卡片与弹窗展示一致；我的专家已上架条目为发布记录回填值）
    if (detail.businessTypeName?.trim()) return detail.businessTypeName.trim();
    // 其次回退详情接口的 businessTypeName（assetDetailView 将详情 category 别名至此）
    if (api?.businessTypeName?.trim()) return api.businessTypeName;
    // 回退到 category 字段
    if (api?.category?.trim()) return categoryLabel(api.category);
    if (isTeam) {
      return detail.team.classification?.domain?.trim() || "通用";
    }
    // 本地专家不取 category_id 派生的 category：无值时取默认「通用」，
    // 避免 expert.json 的 category_id/profession 误当领域展示（与团队路对齐）。
    return detail.expert.classification?.domain?.trim() || "通用";
  })();

  const summon = (prompt?: string) => {
    if (summonDisabled) return;
    if (isTeam) void onSummonTeam(detail.team, assetId, prompt);
    else void onSummonExpert(detail.expert, assetId, prompt);
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/35 backdrop-blur-sm" onClick={onClose}>
      <div
        className="relative flex max-h-[88vh] w-[520px] max-w-[92vw] flex-col overflow-hidden rounded-[8px] bg-[var(--mw-dialog-surface)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex-1 overflow-y-auto px-8 pb-6 pt-8 [scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-4)]">
          <div className="flex items-center gap-4 pr-10">
            <AvatarTile
              src={avatarSrc}
              alt={avatarAlt}
              gradient={avatarGradient}
              fallback="default"
              fallbackSeed={avatarKey}
              shape="circle"
              size={72}
            />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1">
                <h2 className="min-w-0 truncate text-[20px] leading-7 font-medium text-[var(--mw-gray-1)]">{title}</h2>
                <AssetDidBadge did={didContent} />
              </div>
              <span
                className="mt-2 inline-flex h-6 items-center rounded-[4px] px-2 text-[12px] leading-5"
                style={{ background: "#F1EFFF", color: "#7262FD" }}
              >
                {category}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="absolute right-8 top-8 flex size-8 items-center justify-center rounded-full text-[var(--mw-gray-4)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
            aria-label="关闭弹窗"
          >
            <X className="size-5" />
          </button>

          {assetId && assetQuery.isLoading ? (
            <p className="mt-8 text-[14px] leading-6 text-[var(--mw-gray-4)]">正在加载详情…</p>
          ) : null}

          <section className="mt-6 flex flex-col gap-2">
            <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">能力介绍</h3>
            <p className="whitespace-pre-line text-[13px] leading-6 text-[var(--mw-gray-3)]">{introduction || "—"}</p>
          </section>

          {/* 非草稿态「资产来源」展示按设计稿下线（2026-10）；如需恢复解开此注释。
          {detail.constructionType && <section className="mt-6 flex flex-col gap-2">
            <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">资产来源</h3>
            <div className="flex flex-wrap gap-2">
              <TagChip variant="soft" className="dark:bg-[var(--mw-dropdown-surface)]">
                {t(SKILL_CONSTRUCTION_TYPE_I18N[detail.constructionType])}
              </TagChip>
            </div>
          </section>} */}

          {!detail.hideExpertise && (
            <section className="mt-6 flex flex-col gap-2">
              <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">擅长领域</h3>
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => (
                  <TagChip key={tag} variant="soft" className="dark:bg-[var(--mw-dropdown-surface)]">{tag}</TagChip>
                ))}
              </div>
            </section>
          )}

          {teamMembers.length > 0 ? (
            <section className="mt-6 flex flex-col gap-2">
              <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">团队成员</h3>
              <div className="flex flex-col">
                {teamMembers.map((member, index) => {
                  const role = member.title || member.name;
                  const person = member.name !== role
                    ? member.name
                    : member.profession && member.profession !== role
                      ? member.profession
                      : null;
                  const name = member.name;
                  return (
                    <div key={`${member.name}-${index}`} className="flex items-center gap-4 border-b border-[var(--mw-gray-7)] py-3 last:border-b-0">
                      <AvatarTile
                        src={member.avatarSrc}
                        alt={`${name}头像`}
                        gradient={gradientFor(`${avatarKey}-${member.name}-${index}`)}
                        fallback="default"
                        fallbackSeed={`${avatarKey}-${member.name}-${index}`}
                        shape="circle"
                        size={44}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[14px] leading-6 font-semibold text-[var(--mw-gray-1)]">{role}</span>
                          {member.isPrimary ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FFF3DE] px-2 py-0.5 text-[12px] leading-5 font-medium text-[#B86908]">
                              ⭐ 主理人
                            </span>
                          ) : null}
                        </div>
                        {person ? <span className="block truncate text-[13px] leading-5 text-[var(--mw-gray-4)]">{person}</span> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <section className="mt-6 flex flex-col gap-2">
            <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">试试这样问我</h3>
            <div className="flex flex-col gap-2">
              {examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  disabled={summonDisabled}
                  onClick={() => summon(example)}
                  className="flex min-h-[48px] items-center justify-between gap-4 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-4 text-left text-[13px] leading-6 text-[var(--mw-gray-3)] transition hover:border-[var(--mw-brand-200)] hover:bg-[var(--mw-gray-9)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--mw-gray-7)] disabled:hover:bg-[var(--mw-surface)] dark:bg-[var(--mw-dropdown-surface)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:disabled:hover:bg-[var(--mw-dropdown-surface)]"
                >
                  <span className="line-clamp-2">"{example}"</span>
                  <ChevronRight className="size-4 shrink-0 text-[var(--mw-gray-4)]" strokeWidth={2.2} />
                </button>
              ))}
            </div>
          </section>

          {/* 联系人信息暂时隐藏（2026-11-06），需要恢复展示时取消这段注释：
          <ContactInfoSection
            createUserName={contactInfo.createUserName || ""}
            orgName={contactInfo.orgName || ""}
            email={contactInfo.email || ""}
            phone={contactInfo.phone || ""}
          />
          */}
        </div>

        <div className="flex justify-center px-8 pb-6 pt-7">
          <button
            type="button"
            disabled={summonDisabled}
            onClick={() => summon()}
            className="h-10 min-w-[200px] rounded-[4px] bg-[var(--mw-brand)] px-10 text-[15px] leading-6 font-medium text-white transition-colors hover:bg-[var(--mw-brand-dark)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand-200)] disabled:cursor-not-allowed disabled:bg-[var(--mw-gray-6)] disabled:hover:bg-[var(--mw-gray-6)]"
          >
            {/* 召唤 {title} */}
            立即召唤
          </button>
        </div>
      </div>
    </div>
  );
}

/** 联系人信息展示区域 */
function ContactInfoSection({ createUserName, orgName, email, phone }: { createUserName: string; orgName: string; email?: string; phone?: string }) {
  const hasAnyInfo = createUserName || orgName || email || phone;
  if (!hasAnyInfo) return null;

  return (
    <section className="mt-6 flex flex-col gap-3">
      <h3 className="text-[15px] leading-6 font-medium text-[var(--mw-gray-1)]">联系人信息</h3>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex items-center gap-3 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-3 dark:bg-[var(--mw-dropdown-surface)]">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-9)]">
            <svg className="w-[40px] h-[40px]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 40 40">
              <defs>
                <clipPath id="master_svg0_2234_91942">
                  <rect x="0" y="0" width="40" height="40" rx="20" />
                </clipPath>
                <clipPath id="master_svg1_2234_91943">
                  <rect x="8" y="8" width="24" height="24" rx="0" />
                </clipPath>
              </defs>
              <g clipPath="url(#master_svg0_2234_91942)">
                <rect x="0" y="0" width="40" height="40" rx="20" fill="#FFFFFF" fillOpacity="1" />
                <g clipPath="url(#master_svg1_2234_91943)">
                  <path
                    d="M23.155897195312498,19.045950375C26.0260831953125,17.137283375000003,26.5586181953125,13.137652875,24.2878361953125,10.544484575C22.0170531953125,7.951316655,17.9821261953125,7.951317785,15.711345695312499,10.544486775C13.4405643953125,13.137654775,13.9731015953125,17.137283375000003,16.8432864953125,19.045950375C12.9350819953125,20.083906374999998,10.1644113953125,23.554311374999997,10.0177001953125,27.595340375C10.0320909113125,30.145948375,15.0198955953125,31.399948375,20.0065059953125,31.399948375C24.9931141953125,31.399948375,29.9808961953125,30.145948375,29.9808961953125,27.637947375C29.8526911953125,23.581101375,27.0785331953125,20.088709375,23.155897195312498,19.045950375ZM21.2460921953125,26.484146375L20.0064830953125,27.709341375L18.7668962953125,26.469732375L20.0065059953125,22.323167375L21.2460921953125,26.484146375ZM15.7320909953125,14.299948175C15.7042560953125,11.919548275,17.6262359953125,9.974962475,20.0067977953125,9.974962475C22.3873591953125,9.974962275,24.3093421953125,11.919548475,24.281505195312498,14.299948175C24.281505195312498,16.660966875,22.3675231953125,18.574948275,20.0065059953125,18.574948275C17.6454891953125,18.574948275,15.7315063953125,16.660966875,15.7315058953125,14.299948175L15.7320909953125,14.299948175ZM20.0065059953125,29.974338375C14.7912864953125,29.974338375,11.456504795312501,28.549339375,11.456504795312501,27.637338375C11.661054395312501,23.468256375,15.0232953953125,20.149814375,19.1947001953125,19.999948375000002L17.2854814953125,26.484167375C17.2104815953125,26.737341375,17.2818955953125,27.012144375,17.4708957953125,27.196340375L19.508504895312498,29.233947375C19.7871312953125,29.515018375,20.2414681953125,29.515018375,20.5200921953125,29.233947375L22.5576991953125,27.124948375C22.7466861953125,26.940239375,22.818029195312498,26.666162375,22.743091195312502,26.412754375L20.8188951953125,19.999948375000002C24.9900591953125,20.150446375,28.3516941953125,23.469068375,28.5558971953125,27.637947375C28.5558971953125,28.549949375,25.2216761953125,29.974338375,20.0065059953125,29.974338375Z"
                    fill="#1890FF"
                    fillOpacity="1"
                  />
                </g>
              </g>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[12px] leading-5 text-[var(--mw-gray-4)]">产品负责人</div>
            <div className="truncate text-[14px] leading-5.5 font-medium text-[var(--mw-gray-1)]">{createUserName}</div>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-3 dark:bg-[var(--mw-dropdown-surface)]">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-9)]">
            <svg className="w-[40px] h-[40px]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 40 40">
              <defs>
                <clipPath id="master_svg0_2234_91968">
                  <rect x="0" y="0" width="40" height="40" rx="20" />
                </clipPath>
              </defs>
              <g clipPath="url(#master_svg0_2234_91968)">
                <rect x="0" y="0" width="40" height="40" rx="20" fill="#FFFFFF" fillOpacity="1" />
                <path
                  d="M30.501423,30.461224L31.243879,30.461224C31.690264,30.461224,31.995445,30.762491,32,31.230612C32,31.689463,31.703928,32,31.243879,32L8.75612062,32C8.30518115,32,8,31.698732,8,31.230612C8,30.845919,8.29607147,30.461224,8.75612062,30.461224L9.5122415,30.461224L9.5122415,12.7606668C9.5122415,12.0747061,9.9586262,11.4629035,10.5598783,11.235795L21.131904,8.033102047C21.956348,7.88015144,22.625925000000002,8.26484519,22.931106,9.0295982L23.003984000000003,9.187184L23.003984000000003,16.2136421L29.7453,20.700194C30.278229,20.927303000000002,30.501423,21.539106,30.501423,21.993322L30.501423,30.461224ZM21.482633999999997,9.5579737L10.992598300000001,12.7606668L10.992598300000001,30.461224L21.482633999999997,30.461224L21.482633999999997,9.5579737ZM13.9990029,15.1244478L18.490178,15.1244478C18.936564,15.1244478,19.246299999999998,15.421079200000001,19.246299999999998,15.8938355C19.246299999999998,16.3619576,18.950228,16.663224200000002,18.490178,16.663224200000002L13.9990029,16.663224200000002C13.548063299999999,16.663224200000002,13.2428827,16.3619576,13.2428827,15.8938355C13.2428827,15.425714,13.5389538,15.1244478,13.9990029,15.1244478ZM28.993738,30.461224L28.993738,21.909893L23.003985,17.960988L23.003985,30.461224L28.993738,30.461224ZM13.9990029,19.689793L18.490178,19.689793C18.936564,19.689793,19.246299999999998,19.991058000000002,19.246299999999998,20.459182L19.246299999999998,20.468451C19.246299999999998,20.927301999999997,18.950228,21.237839,18.490178,21.237839L13.9990029,21.237839C13.548063299999999,21.237839,13.2428827,20.936571,13.2428827,20.468451L13.2428827,20.459182C13.2428827,20.000328,13.5389538,19.689793,13.9990029,19.689793ZM13.9990029,24.273676L18.490178,24.273676C18.936564,24.273676,19.246299999999998,24.574942,19.246299999999998,25.043062L19.246299999999998,25.052334C19.246299999999998,25.520454,18.950228,25.82172,18.490178,25.82172L13.9990029,25.82172C13.548063299999999,25.82172,13.2428827,25.520454,13.2428827,25.052334L13.2428827,25.043062C13.2428827,24.574942,13.5389538,24.273676,13.9990029,24.273676ZM25.245159,25.82172C24.79422,25.82172,24.489038,25.520454,24.489038,25.052334L24.489038,25.043062C24.489038,24.574942,24.78511,24.273676,25.245159,24.273676L26.743734,24.273676C27.194674,24.273676,27.499855,24.574942,27.499855,25.043062L27.499855,25.052334C27.499855,25.520454,27.203783,25.82172,26.743734,25.82172L25.245159,25.82172Z"
                  fillRule="evenodd"
                  fill="#1890FF"
                  fillOpacity="1"
                />
              </g>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[12px] leading-5 text-[var(--mw-gray-4)]">所属部门</div>
            <Tooltip>
              <TooltipTrigger render={<div className="truncate text-[14px] leading-5.5 font-medium text-[var(--mw-gray-1)]" />}>
                {orgName}
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {orgName}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-3 dark:bg-[var(--mw-dropdown-surface)]">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-9)]">
            <svg
              className="w-[40px] h-[40px]"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 39.39990234375 39.98059844970703"
            >
              <defs>
                <clipPath id="master_svg0_2234_91921">
                  <rect x="0" y="0" width="39.39990234375" height="39.98059844970703" rx="19.699951171875" />
                </clipPath>
              </defs>
              <g clipPath="url(#master_svg0_2234_91921)">
                <rect
                  x="0"
                  y="0"
                  width="39.39990234375"
                  height="39.98059844970703"
                  rx="19.699951171875"
                  fill="#FFFFFF"
                  fillOpacity="1"
                />
                <path
                  d="M29.296261,11.056336745625C29.064651,11.006169861625,28.828188,10.980813704165,28.591015,10.980712890625L11.4091229,10.980712890625C11.1669147,10.980712890625,10.9310513,11.007275964625,10.7038777,11.056336745625C9.1677308,11.321020100625,8,12.637388590625001,8,14.222641990625L8,26.765075890625C8,28.541013890625,9.4652499,29.980712890625,11.2727079,29.980712890625L28.727293,29.980712890625C30.53475,29.980712890625,32,28.541013890625,32,26.765075890625L32,14.222641990625C32.000141,12.637389090625,30.832409,11.321020100625,29.296261,11.056336745625ZM28.452671,12.882691590625L21.301595,19.431060790625C20.946972000000002,19.755782090625,20.484763,19.934541690625,20.000071,19.934541690625C19.515379,19.934541690625,19.053169,19.755646690625,18.698545,19.430924390625L11.5474689,12.882691590625L28.452671,12.882691590625ZM30.091026,26.764940890625C30.091026,27.503696890625,29.479298,28.104755890625,28.72743,28.104755890625L11.2727089,28.104755890625C10.5208423,28.104755890625,9.9091146,27.503696890625,9.9091146,26.764940890625L9.9091146,14.222641990625C9.9091146,14.136040690625,9.9182181,14.051742990625,9.934218,13.969614490625L17.3968811,20.803267490625C18.129989000000002,21.474664890625,19.065029,21.810363890625,20.000068,21.810363890625C20.935109,21.810363890625,21.870150000000002,21.474664890625,22.603257,20.803267490625L30.06592,13.969614790625C30.081921,14.051607890625,30.091026,14.136041190625,30.091026,14.222642690625L30.091026,26.764940890625Z"
                  fill="#1890FF"
                  fillOpacity="1"
                />
              </g>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[12px] leading-5 text-[var(--mw-gray-4)]">邮箱</div>
            <div className="truncate text-[14px] leading-5.5 font-medium text-[var(--mw-gray-1)]">{email || "—"}</div>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-[8px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-3 dark:bg-[var(--mw-dropdown-surface)]">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-9)]">
            <svg
              className="w-[40px] h-[40px]"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 40 40"
            >
              <defs>
                <clipPath id="master_svg0_2234_91955">
                  <rect x="0" y="0" width="40" height="40" rx="20" />
                </clipPath>
                <clipPath id="master_svg1_2234_91956">
                  <rect x="8" y="8" width="24" height="24" rx="0" />
                </clipPath>
              </defs>
              <g clipPath="url(#master_svg0_2234_91955)">
                <rect x="0" y="0" width="40" height="40" rx="20" fill="#FFFFFF" fillOpacity="1" />
                <g clipPath="url(#master_svg1_2234_91956)">
                  <path
                    d="M25.645664,32C24.097281,32,22.098272,30.968529,20.693936,30.102943C18.813247,28.94408,16.7872152,27.340784,14.9888949,25.588688L14.9824157,25.582209L14.4114075,25.011103C12.659215,23.212927,11.0560629,21.186751,9.8970071,19.306063C9.0316161,17.9017286,8,15.9027209,8,14.3543363C8,12.6973763,9.18488,10.9386561,9.694304,10.2595043C10.0917923,9.7294881,11.4805763,8,12.6605606,8C13.1451201,8,13.6669283,8.31713605,14.3527045,9.028352C14.9592805,9.6572,15.5413289,10.4389281,15.922737099999999,10.9839683C16.4350414,11.7157283,16.908752399999997,12.481904499999999,17.256897000000002,13.141472799999999C17.820561400000003,14.2093287,17.8857937,14.6672487,17.8857937,14.9188166C17.8857937,15.4265127,17.620594,15.8668652,17.097729700000002,16.2275372C16.7534256,16.4649935,16.3401451,16.6437931,15.9404969,16.816784900000002C15.6709294,16.9333773,15.2404656,17.119473499999998,15.0763049,17.2503691C15.1336169,17.4929609,15.3839374,18.078848999999998,16.0605936,19.072208C16.6910734,19.997793,17.5063524,21.000897000000002,18.242866,21.757281C18.999105,22.493698000000002,20.002067,23.309072999999998,20.927937999999997,23.939553C21.921008999999998,24.615873,22.506898,24.866339,22.749681000000002,24.923698C22.880434,24.759539,23.066674,24.329218,23.183265,24.05965C23.356113,23.659905000000002,23.534864,23.246578,23.772513,22.902275C24.133186,22.379410999999998,24.573538,22.114355,25.081234,22.114355C25.332804,22.114355,25.790722,22.179538,26.858723,22.743107000000002C27.518145,23.091250000000002,28.284466,23.564962,29.01613,24.077267C29.561169,24.458818,30.342848,25.040867,30.971844,25.647299C31.682865,26.333073,32,26.854879,32,27.339443C32,28.519426,30.270658,29.908211,29.740643,30.305696C29.061346,30.815123,27.302624,32,25.645664,32ZM15.9811521,24.576849C17.7063208,26.257376,19.643793000000002,27.791264,21.437506,28.896608C23.176448999999998,29.968306,24.710337,30.582945,25.645714,30.582945C26.478947,30.582945,27.666752,30.074049,28.823364,29.221905C29.330387,28.848225,29.791859,28.432064,30.122772,28.050175C30.433285,27.691664,30.546803,27.457809,30.575603,27.363441C30.45565,27.105682,29.742901,26.299664,28.079411,25.15213C27.426849,24.702034,26.752306,24.28837,26.17981,23.987457C25.46101,23.609553,25.161442,23.544272,25.09285,23.533569999999997C25.066212,23.551859,24.987923,23.617282,24.868883,23.816769999999998C24.735683,24.040163,24.60762,24.336226,24.483875,24.622404C24.331474,24.974867,24.173746,25.339331,23.980355,25.633381C23.665906,26.111698,23.279795,26.35434,22.832867,26.35463C22.824755,26.35463,22.816354,26.354485,22.807714,26.354197C22.590275,26.349588,21.927971,26.335526,20.130035,25.111044C19.137539,24.43482,18.059649999999998,23.558196000000002,17.247106600000002,22.765667999999998L17.234386399999998,22.753092000000002C16.4420023,21.940309,15.5653782,20.862563,14.8892503,19.870164000000003C13.6646261,18.072228000000003,13.650466,17.4099722,13.6458583,17.1923876C13.6361141,16.7372999,13.8763542,16.3444195,14.359570999999999,16.024451300000003C14.6550584,15.828851199999999,15.022498599999999,15.669971499999999,15.377794699999999,15.516179600000001C15.6640668,15.3924351,15.9599857,15.2643228,16.1834269,15.131267099999999C16.3829145,15.0123715,16.448531199999998,14.933938999999999,16.4666271,14.9072986C16.455922100000002,14.838707,16.3906431,14.539187,16.012786900000002,13.8203387C15.7118754,13.2479873,15.298162900000001,12.5732994,14.8480668,11.9208829C13.7005305,10.257251,12.8945146,9.544547,12.636755,9.4245948C12.5423388,9.4534907,12.3084831,9.5670108,11.9499705,9.8775228C11.5680344,10.2082908,11.1519225,10.669858699999999,10.778386600000001,11.1769309C9.9260987,12.333395,9.4173467,13.5212035,9.4173467,14.3544345C9.4173467,15.2897625,10.0318906,16.823555,11.103538799999999,18.562643C12.2089791,20.356355,13.742915199999999,22.293827,15.4232993,24.018995L15.9811521,24.576849Z"
                    fill="#1890FF"
                    fillOpacity="1"
                  />
                </g>
              </g>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[12px] leading-5 text-[var(--mw-gray-4)]">联系电话</div>
            <div className="truncate text-[14px] leading-5.5 font-medium text-[var(--mw-gray-1)]">{phone || "—"}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
