import { ContextCompactionIcon } from "@/components/context-compaction-icon";
/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import { Check, ChevronDown, ChevronRight, FileCode, FileSpreadsheet, FileText, LoaderCircle, MessageCircle, Plus, Search, Sparkles, Square, SquarePen, Star, Terminal, Undo2, Users, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import fuzzysort from "fuzzysort";
import { toast } from "@/components/ui/sonner";
import type { ComposerAttachment, ModelRef, SkillCard, SlashCommandOption } from "@/app/types";
import { formatBytes } from "@/app/utils";
import { t } from "@/i18n";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkError,
} from "@/react-app/domains/shared/errors/mobilework-error";
import type { ConnectorWithStatus } from "@/react-app/domains/connectors/use-connector-registry";
import type { CatalogEntry as InternalCatalogEntry } from "@/react-app/domains/experts/tabs-connectors";
import type { SendMessageShortcut } from "@/react-app/kernel/local-provider";
import { ModelBehaviorSelect } from "@/components/model-behavior-select";
import { ModelSelect } from "@/components/model-select";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";
import { LexicalPromptEditor } from "./editor";
import { SlashMenuSections } from "./slash-menu-sections";
import { useComposerMenuSelection } from "./use-menu-selection";
import { ComposerEditContextMenu } from "./composer-context-menu";
import { usePromptEnhancement } from "./use-prompt-enhancement";
import { isComposerEnhancing } from "./prompt-enhancement-state";
import { useComposerStateStore } from "../composer-state-store";
import { useAsr } from "@/react-app/domains/session/voice/asr/use-asr";
import { isAsrConfigured, readAsrConfig } from "@/react-app/domains/session/voice/asr/asr-config";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import {
  buildSlashMenuItems,
  isSlashMenuItemBlocked,
  getSlashCommandQuery,
  slashMenuSelectionDraft,
  searchSlashMenuItems,
  isCompactCommandSelected,
  parseSlashCommandInvocation,
} from "./slash-command";
import { agentToMode, modeToAgent, WORK_MODES, type WorkMode } from "./work-mode";
import {
  composerModelBlocksSend,
  composerShowsPleaseSelectModel,
  composerToolbarExpertLabel,
  composerToolbarModelLabel,
} from "./toolbar-label";
import {
  COMPOSER_ICONS,
  COMPOSER_ACTION_BTN,
  COMPOSER_SEND_BTN,
  COMPOSER_SEND_ICON,
  COMPOSER_TOOLBAR_PILL,
  COMPOSER_TOOLBAR_FEATURE,
  COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT,
  COMPOSER_TOOLBAR_FEATURE_IDLE,
  composerToolbarPanelClassName,
  COMPOSER_DROPDOWN_PANEL_CHROME,
  ComposerIconMask,
} from "@/react-app/design-system/composer-icons";
import {
  ComposerGlyphCheck,
  ComposerGlyphDigitalStaff,
  ComposerGlyphExpert,
  ComposerGlyphKnowledge,
  ComposerGlyphMode,
  ComposerGlyphModel,
  ComposerGlyphSkill,
  ComposerGlyphTool,
} from "@/react-app/design-system/composer-toolbar-glyphs";
import { useComposerToolbarCompact } from "./use-composer-toolbar-compact";
import {
  consumePendingExpertPreset,
  clearActiveLeadAgent,
  selectExpertPreset,
  getRecentExperts,
  RECENT_EXPERTS_EVENT,
  type ActiveLeadAgent,
  type PendingExpert,
} from "../../../experts/expert-handoff";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { applyPendingConfigNow } from "@/react-app/domains/shared/apply-pending-config";
import {
  isPendingSelectionBlocked,
  PENDING_ITEM_BLOCKED_CLASS,
} from "@/react-app/domains/shared/pending-config-selectable";
import {
  pendingConfigItemNames,
  usePendingConfigItemsStore,
} from "@/react-app/domains/shared/pending-config-items-store";
import {
  EXPERT_PENDING_CONFIG_KIND,
  matchesPendingExpertInNames,
  pendingExpertPendingIdentity,
} from "../../../experts/expert-pending-identity";
import { filterAvailableRecentExperts } from "../../../experts/expert-handoff";
import { useExpertSelection } from "../../../experts/use-expert-selection";
import { useExpertAvatarSrc } from "../../../experts/use-expert-avatar";
import type { ExpertCatalogEntryView } from "../../../auth/mobilework-client";
import {
  buildExpertPickerRecent,
  expertCatalogIdentityKeys,
  findCatalogEntryForPreset,
} from "../../../experts/expert-catalog-view";
import { ComposerHoverTip, DescriptionHoverTip, PickerHoverTip } from "./picker-hover-tip";
import { useExpertCatalog } from "../../../experts/use-expert-catalog";
import { useRecentExpertsAvailability } from "../../../experts/use-recent-experts-availability";
import { useAssetImageSrc } from "../../../shared/use-asset-image";
import { isKnowledgeCenterEnabled } from "@/react-app/kernel/mock-flags";
import {
  DIGITAL_EMPLOYEES_EVENT,
  getInstalledDigitalEmployees,
  markDigitalEmployeeSummoned,
} from "../../../staff/staff-installed-store";
import { DRAFT_SEEDANCE_PANEL_SCOPE, clearSeedancePanelParams, setSeedancePanelParams } from "../../seedance/seedance-mode-store";
import {
  isAnyToolbarPanelOpen,
  isCapabilityOpen,
  type CapabilityMenuView,
  type ToolbarPanel,
} from "./toolbar-panel";
import { KnowledgePicker } from "./knowledge-picker";
import { ToolPicker } from "./tool-picker";
import type { ComposerToolState } from "../composer-state-store";
import { PermissionPicker, type PermissionMode } from "./permission-picker";
import {
  getSkillPickerChipIconVisual,
  getSkillPickerDisplayName,
  type SkillChipIconVisual,
} from "./skill-picker-dialog.presentation";
import { SkillPickerIcon } from "./skill-picker-icon";
import { SkillPickerDialog } from "./skill-picker-dialog";
import { addSkillToken, readSkillTokens, removeSkillToken } from "./skill-tokens";
import { canonicalSkillId } from "@/react-app/domains/shared/skill-id-aliases";
import { isWorkspaceMentionPath } from "../../workspace-mention-files";

// 语音输入按钮暂时隐藏；恢复入口=改回 true；确认下线=删除开关与语音输入相关代码。
const COMPOSER_VOICE_INPUT_ENABLED = false;

// TODO(2026-08-14): 任务会话框润色按钮按产品决策隐藏。
// 恢复入口=改回 true；确认下线=删除开关、handlePolishDraft 与 composer.polish* 文案。
const COMPOSER_POLISH_ENABLED = false;

/** @ 菜单一次最多渲染的候选数；超出部分靠输入关键词过滤，避免大工作区全量渲染卡顿。 */
const MENTION_MENU_LIMIT = 100;

/** 工作模式图标（对齐高保真 Ask=chat / Craft=edit / Plan=file，用 lucide 等价图标）。 */
const MODE_ICONS: Record<WorkMode, typeof MessageCircle> = {
  ask: MessageCircle,
  craft: SquarePen,
  plan: FileText,
};

type MentionItem = {
  id: string;
  kind: "agent" | "file";
  value: string;
  label: string;
};

// 文件类型 → 图标底色(取自中移信息设计规范 chart 色板:purple/azure/green/gray)与图标。
// 仅用于 @ 引用工作区文件弹窗的行图标;底色随类型变化,故以数据映射承载而非散落的 className。
const FILE_ACCENTS: Array<{ test: RegExp; color: string; Icon: LucideIcon }> = [
  { test: /\.pdf$/i, color: "var(--mw-skill-accent-purple)", Icon: FileText },
  { test: /\.(docx?|rtf|pages)$/i, color: "var(--mw-skill-accent-azure)", Icon: FileText },
  { test: /\.(xlsx?|csv|numbers)$/i, color: "#61DDAA", Icon: FileSpreadsheet },
  { test: /\.(md|markdown|txt|json|ya?ml|ini|toml)$/i, color: "#87A0CF", Icon: FileCode },
];
const DEFAULT_FILE_ACCENT: { color: string; Icon: LucideIcon } = { color: "#87A0CF", Icon: FileText };

function fileAccent(path: string): { color: string; Icon: LucideIcon } {
  return FILE_ACCENTS.find((entry) => entry.test.test(path)) ?? DEFAULT_FILE_ACCENT;
}

function fileBasename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

type PastedTextChip = {
  id: string;
  label: string;
  text: string;
  lines: number;
};

type ToolMenuSettingsSection = "commands" | "skills" | "mcps" | "plugins" | "models";

function activeLeadFallbackIcon(kind: ActiveLeadAgent["kind"]): string {
  return kind === "team" ? "🤝" : "🧑‍💼";
}

/** 圆形专家头像（24px 下拉 / 16px 胶囊），无图时回退 emoji。对齐高保真 #E8F4FF 底。 */
function ExpertAvatar({ src, kind, size = 24 }: { src?: string; kind: ActiveLeadAgent["kind"]; size?: number }) {
  // 资产平台 iconDownloadUrl 需 Authorization，<img> 直链会 401 回退默认图标；
  // 与专家目录卡片 AvatarTile 同一链路：useAssetImageSrc 经主进程代理鉴权拉图转 blob URL。
  const { src: resolvedSrc, broken, markBroken } = useAssetImageSrc(src);
  return (
    <span
      className="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[color:var(--mw-brand-bg)] leading-none"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
    >
      {resolvedSrc && !broken ? (
        <img src={resolvedSrc} alt="" className="size-full object-cover" onError={markBroken} />
      ) : (
        <span aria-hidden="true">{activeLeadFallbackIcon(kind)}</span>
      )}
    </span>
  );
}

/** 已选专家：hover 整颗工具栏项时头像换成关闭按钮，点击取消召唤。 */
export function SelectedExpertToolbarIcon({
  src,
  avatarPackageKind,
  avatarSlug,
  kind,
  name,
  onClear,
}: {
  src?: string;
  avatarPackageKind?: string;
  avatarSlug?: string;
  kind: ActiveLeadAgent["kind"];
  name: string;
  onClear: () => void;
}) {
  // avatarSrc 会因配额被丢弃（MRU 落盘 strip / lead 落盘失败 strip）：缺失时按 catalog 条目的
  // kind+slug 读包目录头像，与专家浮层行同一条取图链路。
  const fetchedAvatar = useExpertAvatarSrc(src ? undefined : avatarPackageKind, src ? undefined : avatarSlug);
  const clear = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onClear();
  };
  return (
    <span className="relative flex size-4 shrink-0 items-center justify-center">
      <span className="flex group-hover:hidden">
        <ExpertAvatar src={src || fetchedAvatar} kind={kind} size={16} />
      </span>
      <span
        role="button"
        aria-label={t("composer.expert_picker.exit_expert", { name })}
        className="hidden size-4 items-center justify-center group-hover:flex"
        onClick={clear}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <X size={16} strokeWidth={1.8} aria-hidden="true" />
      </span>
    </span>
  );
}

/** 专家选择行（最近召唤共用）：头像 + 名称 + 选中态；悬浮只展示能力介绍。 */
function ExpertPickerRow({
  name,
  description,
  avatarSrc,
  avatarPackageKind,
  avatarSlug,
  kind,
  active,
  pending,
  teamTag,
  onSelect,
}: {
  name: string;
  description?: string;
  avatarSrc?: string;
  avatarPackageKind?: string;
  avatarSlug?: string;
  kind: PendingExpert["kind"];
  active: boolean;
  /** 该专家未生效：不可选择（见 shared/pending-config-selectable.ts），已选中的仍可退出。 */
  pending?: boolean;
  teamTag?: string;
  onSelect: () => void;
}) {
  const blocked = isPendingSelectionBlocked(pending === true, active);
  const fetchedAvatar = useExpertAvatarSrc(avatarPackageKind, avatarSlug);
  return (
    <DescriptionHoverTip description={description}>
      <button
        type="button"
        aria-disabled={blocked || undefined}
        onClick={() => {
          if (blocked) return;
          onSelect();
        }}
        className={`flex h-[42px] w-full min-w-0 items-center gap-2 rounded-[3px] px-2 text-left transition-colors ${
          active
            ? "bg-[color:var(--mw-brand-bg)] hover:bg-[color:var(--mw-brand-bg)] dark:bg-[var(--mw-dropdown-row-selected)] dark:hover:bg-[var(--mw-dropdown-row-selected)]"
            : "hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)]"
        } ${blocked ? PENDING_ITEM_BLOCKED_CLASS : ""}`}
      >
        <ExpertAvatar src={avatarSrc ?? fetchedAvatar} kind={kind} />
        <span
          className={`min-w-0 flex-1 truncate text-[14px] leading-[22px] ${
            active ? "text-[color:var(--mw-brand)]" : "text-[color:var(--mw-gray-1)] dark:text-dls-primary"
          }`}
        >
          {name}
        </span>
        {pending ? <PendingConfigBadge onApplyNow={() => applyPendingConfigNow()} /> : null}
        {teamTag ? (
          <span className="shrink-0 text-[11px] leading-4 text-[color:var(--mw-gray-4)]">{teamTag}</span>
        ) : null}
        {active ? <ComposerGlyphCheck className="size-4 shrink-0 text-[color:var(--mw-brand)]" /> : null}
      </button>
    </DescriptionHoverTip>
  );
}

/**
 * 专家选择浮层：搜索 + 最近召唤（专家与数智员工合并）+ 底部两个跳转入口。
 * 「个人专家」全量列表已移出浮层，改由「召唤个人专家」进入「我的专家」。
 */
export function ExpertPickerPanel({
  recentExperts,
  catalogEntries,
  search,
  onSearchChange,
  activeAgentId,
  onSummon,
  onExit,
  onSummonPersonal,
  onSummonOthers,
  showSummonLinks = true,
}: {
  recentExperts: PendingExpert[];
  /** 全量 catalog 条目：最近召唤行按它反查条目，取头像读图的 kind+slug。 */
  catalogEntries: ExpertCatalogEntryView[];
  search: string;
  onSearchChange: (value: string) => void;
  activeAgentId: string | null;
  onSummon: (preset: PendingExpert) => void;
  onExit: () => void;
  /** 底部「召唤个人专家」入口；showSummonLinks 为 false 时不需要传。 */
  onSummonPersonal?: () => void;
  /** 底部「召唤其他专家」入口；showSummonLinks 为 false 时不需要传。 */
  onSummonOthers?: () => void;
  /** 是否显示底部两个跳转入口（默认显示）。自动化任务弹窗里跳走不合适，置为 false。 */
  showSummonLinks?: boolean;
}) {
  const teamTag = t("composer.expert_picker.team_tag");
  // 「未生效」的专家不可召唤：一次取出全部 agent 项名，逐行匹配（身份清单与标记侧同源）。
  const pendingItems = usePendingConfigItemsStore((state) => state.items);
  const pendingAgentNames = pendingConfigItemNames(pendingItems, EXPERT_PENDING_CONFIG_KIND);
  const isExpertPending = (source: Parameters<typeof matchesPendingExpertInNames>[0]) =>
    matchesPendingExpertInNames(source, pendingAgentNames);
  const nothingFound = recentExperts.length === 0;
  return (
    <div className={`flex flex-col gap-4 rounded-lg bg-[color:var(--mw-dropdown-surface)] p-4 ${COMPOSER_DROPDOWN_PANEL_CHROME}`}>
      <div className="flex h-[30px] items-center gap-1.5 rounded-[4px] border border-[color:var(--mw-divider)] bg-transparent px-2 dark:border-[color:var(--mw-dropdown-field-border)]">
        <Search size={16} className="shrink-0 text-[color:var(--mw-gray-4)]" />
        <input
          type="text"
          value={search}
          autoFocus
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
          placeholder={t("composer.expert_picker.search_placeholder")}
          className="min-w-0 flex-1 bg-transparent text-[12px] leading-none text-[color:var(--mw-gray-1)] outline-none placeholder:text-[color:var(--mw-gray-4)]"
        />
      </div>

      {nothingFound ? (
        <div className="text-[12px] leading-5 text-[color:var(--mw-gray-4)]">
          {search.trim()
            ? t("composer.expert_picker.no_match")
            : t("composer.expert_picker.recent_empty")}
        </div>
      ) : (
        <div className="flex max-h-[186px] flex-col overflow-y-auto [&>*]:shrink-0">
          <div className="pb-2 text-[12px] leading-4 text-[color:var(--mw-gray-3)]">
            {t("composer.expert_picker.recent_title")}
          </div>
          {recentExperts.map((preset) => {
            const active = activeAgentId !== null && preset.agentId === activeAgentId;
            const pending = isExpertPending(pendingExpertPendingIdentity(preset));
            // 头像取图定位：MRU 落盘 strip 了 avatarSrc，改按 catalog 条目的 kind+slug 读包目录头像。
            const entry = findCatalogEntryForPreset(preset, catalogEntries);
            return (
              <ExpertPickerRow
                key={`recent-${preset.id}`}
                name={preset.name}
                description={preset.description}
                avatarSrc={preset.avatarSrc}
                avatarPackageKind={entry?.kind}
                avatarSlug={entry?.slug}
                kind={preset.kind}
                active={active}
                pending={pending}
                teamTag={preset.kind === "team" ? teamTag : undefined}
                onSelect={() => (active ? onExit() : onSummon(preset))}
              />
            );
          })}
        </div>
      )}

      {showSummonLinks && onSummonPersonal && onSummonOthers ? (
        <>
          <div className="h-px bg-[var(--mw-divider)] dark:bg-[var(--mw-dropdown-separator)]" />

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={onSummonPersonal}
              className="flex h-[22px] w-full items-center gap-1.5 text-left text-[14px] leading-[22px] text-[color:var(--mw-brand)] transition-colors hover:opacity-80"
            >
              <Users size={16} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
              <span className="flex-1 truncate">{t("composer.expert_picker.summon_personal")}</span>
              <ChevronRight size={16} className="shrink-0" />
            </button>
            <button
              type="button"
              onClick={onSummonOthers}
              className="flex h-[22px] w-full items-center gap-1.5 text-left text-[14px] leading-[22px] text-[color:var(--mw-brand)] transition-colors hover:opacity-80"
            >
              <ComposerGlyphDigitalStaff className="size-4 shrink-0" />
              <span className="flex-1 truncate">{t("composer.expert_picker.summon_others")}</span>
              <ChevronRight size={16} className="shrink-0" />
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

type ComposerProps = {
  composerScope: string;
  draft: string;
  mentions: Record<string, "agent" | "file">;
  onDraftChange: (value: string) => void;
  contextUsage?: React.ReactNode;
  allowContextCompaction?: boolean;
  onSend: (draftOverride?: string) => void | Promise<void>;
  onQueue: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
  busy: boolean;
  disabled: boolean;
  sendMessageShortcut?: SendMessageShortcut;
  modelUnavailable?: boolean;
  /** Model is unavailable only because auto-registration is still in flight. */
  modelPreparing?: boolean;
  modelReadiness?: WorkspaceModelReadinessSnapshot;
  onModelReadinessRetry?: () => void;
  onModelReadinessResolve?: () => void;
  modelReadinessResolveLabel?: string;
  statusLabel: string;
  modelPickerOpen: boolean;
  selectedModel: ModelRef;
  allowAutoModel: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  /**
   * 行为档位下拉展开。该下拉的选项来自引擎模型元数据（capabilities/variants），
   * 而工作区就绪展示只读本地配置（catalog，零引擎）；冷工作区首次展开时由宿主
   * 触发一次运行时读回，把档位补齐。
   */
  onModelBehaviorOpenChange?: (open: boolean) => void;
  onModelChange: (model: ModelRef) => void;
  attachments: ComposerAttachment[];
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string | null;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  /**
   * 任务权限档位 —— 真相源是 opencode 的 `Session.permission`，由上层（能拿到
   * workspace SDK client 的 session-route）负责读回与写入；composer 只负责展示
   * 与冒泡切档意图。
   */
  permissionMode: PermissionMode;
  onPermissionModeChange: (next: PermissionMode) => void;
  agentLabel: string;
  selectedAgent: string | null;
  /** Null for the new-task draft; otherwise the session that may own the active expert. */
  activeLeadWorkspaceId: string | null;
  activeLeadSessionId: string | null;
  listAgents: () => Promise<Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  /** 工作模式浮层中不展示的模式（如首页隐藏「问一问」）。 */
  hiddenWorkModes?: WorkMode[];
  listCommands: () => Promise<SlashCommandOption[]>;
  listSkills?: () => Promise<SkillCard[]>;
  skills?: SkillCard[];
  /** 已保存但尚未生效的技能名 —— 技能选择器里的「未生效」徽标（判据见 shared/skill-application-query.ts）。 */
  skillPendingNames?: ReadonlySet<string>;
  /** 徽标里的「立即生效」：等价 force 重载；工作区忙时由调用方走三选一弹窗。 */
  onApplyPendingSkill?: () => void | Promise<void>;
  /** 当前 workspace id — 供工具选择器按 workspace scope 连接器 overlay。 */
  workspaceId?: string;
  selectedToolIds: string[];
  /** 当前会话是否有「已连接且已开启」的工具（工具栏绿点）。 */
  hasLinkedTools: boolean;
  onToggleTool: (toolId: string, selected: boolean) => void;
  onReconcileTools: (tools: ComposerToolState[]) => void;
  /** 当前会话选中的知识库 id 集合（多选）。 */
  selectedKnowledgeBaseIds: string[];
  /** 切换知识库选中态。 */
  onToggleKnowledgeBase: (knowledgeBaseId: string, selected: boolean) => void;
  /** Toggle a connector on/off from the picker dialog. */
  onToggleConnector?: (connector: ConnectorWithStatus, next: boolean) => void;
  /** 连接 / 断开内部连接器（暂无 MCP 服务，仅本地记录连接状态）。 */
  onToggleInternalConnector?: (entry: InternalCatalogEntry, next: boolean) => void;
  /** Navigate to the connector config page (/experts/connectors). */
  onNavigateToConnectors?: () => void;
  /** Navigate to the experts catalog (/experts) — from 浮层「召唤其他专家」. */
  onNavigateToExperts?: () => void;
  /** Navigate to 我的专家 (/experts/my) — from 浮层「召唤个人专家」. */
  onNavigateToMyExperts?: () => void;
  onOpenSettingsSection?: (section: ToolMenuSettingsSection) => void;
  recentFiles: string[];
  searchFiles: (query: string) => Promise<string[]>;
  onInsertMention: (kind: "agent" | "file", value: string) => void;
  onRemoveMention?: (value: string) => void;
  /** 点击文件引用胶囊主体 → 在当前会话打开该引用的工作台预览。 */
  onOpenMention?: (value: string) => void;
  onPasteText: (text: string) => void;
  onUnsupportedFileLinks: (links: string[]) => void;
  pastedText: PastedTextChip[];
  onExpandPastedText: (id: string) => void;
  onRemovePastedText: (id: string) => void;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
  onUploadInboxFiles?: ((files: File[]) => void | Promise<unknown>) | null;
  draftScopeKey?: string;
  compactTopSpacing?: boolean;
  /**
   * Drop the composer's opaque surface-fade gutter so a backdrop (e.g. the 首页
   * 底图) shows through behind the floating input card. The card itself stays
   * white; only the surrounding sticky gradient is removed.
   */
  surfaceTransparent?: boolean;
  /**
   * 输入卡片中心列的最大宽度 class，默认 max-w-[800px]（会话内与消息列对齐）。
   * 新建任务首页传更宽的值以放大输入框。
   */
  contentMaxWidthClassName?: string;
  /** 去掉 sticky 左右 gutter，让输入卡与上方标签同宽对齐。 */
  flushGutter?: boolean;
  /** 工具栏只留「+」与右侧操作，模型/权限/行为放到 Gray9 底栏（首页与会话同款）。 */
  homeChrome?: boolean;
  /** 输入卡片背后的装饰，不占布局空间；由卡片背景遮住重叠部分。 */
  backgroundDecoration?: ReactNode;
  /** 渲染在 Gray9 外壳内、白卡片下方（首页工作空间 / 权限）。 */
  bottomAccessory?: ReactNode;
  topAccessory?: ReactNode;
  /** 命令问询或步骤问询出现时收起输入卡，问询卡占住原来的位置。 */
  hideInput?: boolean;
  /** 输入框遮罩：子会话查看时遮盖编辑器，引导用户返回主会话。 */
  showInputMask?: boolean;
  /** 遮罩按钮点击回调（返回主会话）。 */
  onInputMaskAction?: () => void;
};

const FLUSH_PROMPT_EVENT = "openwork:flushPromptDraft";
const FOCUS_PROMPT_EVENT = "openwork:focusPrompt";
// Keep in sync with the server inbox upload default (apps/server resolveInboxMaxBytes);
// anything over the server cap (250_000_000) is rejected with HTTP 413 anyway.
const MAX_ATTACHMENT_BYTES = 200_000_000;
const IMAGE_COMPRESS_MAX_PX = 2048;
const IMAGE_COMPRESS_QUALITY = 0.82;
const IMAGE_COMPRESS_TARGET_BYTES = 1_500_000;
const FILE_URL_RE = /^file:\/\//i;
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Extract external file/URL drops from a clipboard. Only used when the user
 * drag-drops a file reference from another app (Finder / browser), which sets
 * the text/uri-list MIME type explicitly. Plain text pastes — even ones that
 * contain absolute paths like "/Users/..." — are NEVER treated as links here
 * because that intercepted real text pastes and made composer paste feel
 * broken. Plain text goes straight into the editor via Lexical's default.
 */
function parseClipboardUriList(clipboard: DataTransfer) {
  const raw = clipboard.getData("text/uri-list") ?? "";
  if (!raw.trim()) return [];
  const links: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!FILE_URL_RE.test(trimmed) && !HTTP_URL_RE.test(trimmed)) continue;
    const normalized = encodeURI(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    links.push(normalized);
  }
  return links;
}

function isImageAttachment(attachment: ComposerAttachment) {
  return attachment.kind === "image" || attachment.mimeType.startsWith("image/");
}

async function compressImageFile(file: File): Promise<File> {
  if (file.type === "image/gif" || file.size <= IMAGE_COMPRESS_TARGET_BYTES) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  const maxDim = Math.max(width, height);
  const scale = maxDim > IMAGE_COMPRESS_MAX_PX ? IMAGE_COMPRESS_MAX_PX / maxDim : 1;
  const targetW = Math.round(width * scale);
  const targetH = Math.round(height * scale);

  let blob: Blob | null = null;

  if (typeof OffscreenCanvas !== "undefined") {
    const offscreen = new OffscreenCanvas(targetW, targetH);
    const ctx = offscreen.getContext("2d");
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      blob = await offscreen.convertToBlob({
        type: "image/jpeg",
        quality: IMAGE_COMPRESS_QUALITY,
      });
    }
  }

  if (!blob) {
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", IMAGE_COMPRESS_QUALITY),
      );
    }
  }

  bitmap.close();

  if (!blob || blob.size >= file.size) {
    return file;
  }

  const stem = file.name.replace(/\.[^.]+$/, "") || "image";
  return new File([blob], `${stem}.jpg`, { type: "image/jpeg" });
}

function ComposerToolbarFeatureButton(props: {
  label: string;
  /** Hover tip; defaults to `label` so truncated names can still show the full string. */
  tipLabel?: string;
  collapsed: boolean;
  open: boolean;
  disabled?: boolean;
  invalid?: boolean;
  /** 已连接且已开启的工具 / 已开启知识库：文案后的绿色圆点（折叠时跟在图标后）。 */
  linkedDot?: boolean;
  /** Skip the 176px CSS cap when the label is already character-truncated. */
  unboundedLabel?: boolean;
  onClick: () => void;
  icon: ReactNode;
}) {
  // 蓝边框/浅蓝底只跟 hover 与面板打开走，不再用「已召唤专家 / 已选模型」常驻选中态。
  const toneClass = props.open
    ? COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT
    : COMPOSER_TOOLBAR_FEATURE_IDLE;
  return (
    <ComposerHoverTip label={props.tipLabel ?? props.label}>
      <button
        type="button"
        disabled={props.disabled}
        onClick={props.onClick}
        aria-expanded={props.open}
        aria-invalid={props.invalid || undefined}
        style={props.invalid ? { borderColor: "var(--mw-danger)" } : undefined}
        aria-label={props.tipLabel ?? props.label}
        className={`group ${COMPOSER_TOOLBAR_FEATURE} ${toneClass}`}
      >
        <span className="relative flex shrink-0 items-center">
          {props.icon}
          {props.collapsed && props.linkedDot ? (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-[color:var(--mw-success)]"
            />
          ) : null}
        </span>
        {props.collapsed ? null : (
          <span className={props.unboundedLabel ? "whitespace-nowrap" : "min-w-0 max-w-44 truncate"}>
            {props.label}
          </span>
        )}
        {!props.collapsed && props.linkedDot ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-[color:var(--mw-success)]"
          />
        ) : null}
        <ChevronDown
          size={16}
          className={`shrink-0 ${props.open ? "" : "text-[color:var(--mw-gray-3)] group-hover:text-[color:var(--mw-brand)]"}`}
        />
      </button>
    </ComposerHoverTip>
  );
}

function ComposerToolbarFloatingPanel(props: {
  open: boolean;
  align?: "left" | "right";
  widthClass?: string;
  className?: string;
  children: ReactNode;
}) {
  if (!props.open) return null;
  return (
    <div className={`${composerToolbarPanelClassName(props.align)} ${props.widthClass ?? ""} ${props.className ?? ""}`}>
      {props.children}
    </div>
  );
}

export function ReactSessionComposer(props: ComposerProps) {
  const compactSelected = isCompactCommandSelected(props.draft);
  const enhancement = usePromptEnhancement({
    scope: props.composerScope, workspaceId: props.workspaceId, model: props.selectedModel,
    mode: agentToMode(props.selectedAgent), disabled: props.disabled,
    available: !props.modelUnavailable && !props.modelPreparing,
  });
  const submitDisabled = props.disabled || enhancement.running || enhancement.submitting;
  let fileInput: HTMLInputElement | undefined;
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [sendHintOpen, setSendHintOpen] = useState(false);
  // The active lead agent (主智能体) — kept selected after summon so the composer
  // can show its name in place of the work-mode selector.
  const { activeLead, expertSelected } = useExpertSelection(
    props.activeLeadWorkspaceId, props.activeLeadSessionId, props.selectedAgent,
  );
  // Seedance video mode: when the summoned lead is the Seedance video expert, the
  // composer shows a small generation-parameter panel (画幅/时长/风格/分辨率).
  const isSeedanceMode = activeLead?.agentId === "seedance-video-expert";
  const [seedanceRatio, setSeedanceRatio] = useState("16:9");
  const [seedanceResolution, setSeedanceResolution] = useState("720p");
  const [seedanceDuration, setSeedanceDuration] = useState(15);
  const [seedanceStyle, setSeedanceStyle] = useState("动漫风格电影感");
  // Push the chosen params to the driver's override store whenever they change.
  // 作用域 = 当前会话（草稿态用 DRAFT 作用域，首发激活时并入）；退出 seedance
  // 模式或卸载时清掉本作用域，不再全局残留。
  useEffect(() => {
    if (!isSeedanceMode) return;
    const scope = props.activeLeadSessionId ?? DRAFT_SEEDANCE_PANEL_SCOPE;
    setSeedancePanelParams(scope, {
      ratio: seedanceRatio,
      resolution: seedanceResolution,
      duration: seedanceDuration,
      style: seedanceStyle,
    });
    return () => clearSeedancePanelParams(scope);
  }, [isSeedanceMode, props.activeLeadSessionId, seedanceRatio, seedanceResolution, seedanceDuration, seedanceStyle]);
  const [commands, setCommands] = useState<SlashCommandOption[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skills, setSkills] = useState<SkillCard[]>(props.skills ?? []);
  const [slashOpen, setSlashOpen] = useState(false);
  const [activeToolbarPanel, setActiveToolbarPanel] = useState<ToolbarPanel>(null);
  // 最近召唤专家（本地 MRU，来自 expert-handoff 的 recent store；含数智员工）。
  const [recentExperts, setRecentExperts] = useState<PendingExpert[]>(() => getRecentExperts());
  // 本地已组装数智员工（staff-installed-store）：补齐头像 + 历史召唤记录合并。
  const [installedStaff, setInstalledStaff] = useState(() => getInstalledDigitalEmployees());
  // 统一专家存储 catalog：最近召唤行取头像 + 可用性过滤，拉取失败静默降级为空。
  const expertCatalog = useExpertCatalog();
  // 「最近召唤」的可用性台账：在架目录取自己手里的目录数据（不重复请求），已安装取本地索引。
  const recentCatalogKeys = useMemo(
    () => new Set(expertCatalog.entries.flatMap(expertCatalogIdentityKeys)),
    [expertCatalog.entries],
  );
  const recentAvailability = useRecentExpertsAvailability(recentCatalogKeys);
  // 专家选择浮层内的搜索关键词（只过滤最近召唤列表，支持中文）。
  const [expertPickerSearch, setExpertPickerSearch] = useState("");
  const capabilityOpen = isCapabilityOpen(activeToolbarPanel);
  const capabilityView: CapabilityMenuView = capabilityOpen ? activeToolbarPanel.view : "root";
  // 模式/专家子页打开时清空对应搜索框。
  const workModeOpen =
    capabilityOpen && (capabilityView === "modes" || capabilityView === "experts");
  const modelBehaviorOpen = activeToolbarPanel?.kind === "modelBehavior";
  const [mentionItems, setMentionItems] = useState<MentionItem[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const { menuIndex, setMenuIndex, menuItemRefs, revealSelectedMenuItem } = useComposerMenuSelection();

  useEffect(() => {
    setMentionItems([]);
    setMenuIndex(0);
  }, [props.workspaceId]);

  const commandsCacheRef = useRef<SlashCommandOption[] | null>(null);
  const commandsRequestRef = useRef<Promise<SlashCommandOption[]> | null>(null);
  const commandsLoadVersionRef = useRef(0);
  const listCommandsRef = useRef(props.listCommands);
  const listSkillsRef = useRef(props.listSkills);
  const toolMenuLoadRef = useRef({
    openId: 0,
    commands: false,
    skills: false,
  });
  const [skillsLoaded, setSkillsLoaded] = useState(Boolean(props.skills));
  const [agentMenuIndex, setAgentMenuIndex] = useState(0);
  const agentItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [dropzoneActive, setDropzoneActive] = useState(false);
  const toolMenuRef = useRef<HTMLDivElement | null>(null);
  const {
    ref: toolbarRef,
    compact: compactToolbar,
    collapsedKeys: collapsedToolbarKeys,
  } = useComposerToolbarCompact({
    // 权限/提问面板 hideInput 会卸掉工具栏；停观测并复位，避免 0 宽测量残留挤坏右侧文案。
    active: !props.hideInput,
  });
  const behaviorCollapsed = collapsedToolbarKeys.has("behavior");
  const permissionCollapsed = collapsedToolbarKeys.has("permission");
  const modelUnavailableLabel = formatMobileWorkErrorTitle(
    resolveMobileWorkError("composerModelUnavailable"),
  );
  const modeCollapsed = collapsedToolbarKeys.has("mode");
  const skillCollapsed = collapsedToolbarKeys.has("skill");
  const expertCollapsed = collapsedToolbarKeys.has("expert");
  const toolCollapsed = collapsedToolbarKeys.has("tool");
  const knowledgeCollapsed = collapsedToolbarKeys.has("knowledge");
  const behaviorPillClass = behaviorCollapsed
    ? `${COMPOSER_TOOLBAR_FEATURE} ${COMPOSER_TOOLBAR_FEATURE_IDLE}`
    : COMPOSER_TOOLBAR_PILL;
  const agentMenuRef = useRef<HTMLDivElement | null>(null);
  // IME composition guard: while an IME composition is active, we must not
  // treat Enter as a submit. Three signals keep this reliable across WebKit,
  // Chrome, and Safari: event.isComposing, event.keyCode === 229, and the
  // compositionstart/compositionend events below.
  const imeComposingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef(props.draft);
  useEffect(() => {
    draftRef.current = props.draft;
  }, [props.draft]);

  // ---- Voice input (ASR) -------------------------------------------------
  // The mic button does a single push-to-talk utterance; the 连续聆听 toggle
  // runs hands-free continuous recognition (VAD-segmented, auto-send). Live
  // partials stream into the draft; finals commit (push: stay in draft;
  // continuous: auto-send). See domains/session/voice/asr.
  const voiceBaseDraftRef = useRef("");
  const accountIdForAsr = useAccountId();
  const asr = useAsr({
    onPartial: (text) => {
      // Show realtime text appended to whatever was in the draft when we started.
      const base = voiceBaseDraftRef.current;
      props.onDraftChange(base ? `${base}${text}` : text);
    },
    onUtterance: (text, mode) => {
      const wasEnhancing = isComposerEnhancing(useComposerStateStore.getState(), props.composerScope);
      if (mode === "continuous") {
        // Hands-free: set the final text and send it, then keep listening.
        props.onDraftChange(text);
        voiceBaseDraftRef.current = "";
        // Defer so onDraftChange's state lands before send reads the draft.
        const expectedDraft = useComposerStateStore.getState().sessions[props.composerScope];
        if (!wasEnhancing) setTimeout(() => {
          if (useComposerStateStore.getState().sessions[props.composerScope] !== expectedDraft) return;
          if (!isComposerEnhancing(useComposerStateStore.getState(), props.composerScope)) void props.onSend();
        }, 0);
      } else {
        // Push-to-talk: leave the recognized text in the draft for review/edit.
        const base = voiceBaseDraftRef.current;
        props.onDraftChange(base ? `${base}${text}` : text);
        voiceBaseDraftRef.current = "";
      }
    },
    onError: (message) => toast.error(message),
  });
  const voiceActive = asr.active;
  const continuousOn = asr.mode === "continuous" && asr.active;
  const togglePushVoice = useCallback(() => {
    if (asr.mode === "continuous") return; // continuous owns the mic
    if (asr.active) {
      asr.stop();
      return;
    }
    voiceBaseDraftRef.current = draftRef.current ? `${draftRef.current} ` : "";
    void asr.start("push");
  }, [asr]);
  // TODO(2026-08-08): 连续聆听（免点击语音）按产品决策隐藏：保留实现，但暂不在挂载时自动开启，
  // 否则会出现无法从 UI 停止的持续录音（设置页「连续聆听默认」开关仍写 asr 配置）。
  // 恢复入口=改回 true；确认下线=连同设置项一起删除。产品决策落定前保留。
  const CONTINUOUS_VOICE_ENABLED = false;
  const toggleContinuousVoice = useCallback(() => {
    if (continuousOn) {
      asr.stop();
      return;
    }
    voiceBaseDraftRef.current = "";
    void asr.start("continuous");
  }, [asr, continuousOn]);
  void toggleContinuousVoice; // referenced; button hidden for now

  // Honor the 连续聆听默认 preference: auto-start continuous listening once on
  // mount when configured + enabled. Runs at most once per composer instance.
  const continuousAutoStartedRef = useRef(false);
  useEffect(() => {
    if (!CONTINUOUS_VOICE_ENABLED) return;
    if (continuousAutoStartedRef.current) return;
    continuousAutoStartedRef.current = true;
    let cancelled = false;
    void readAsrConfig(accountIdForAsr).then((cfg) => {
      if (cancelled) return;
      if (cfg.continuousDefault && isAsrConfigured(cfg.wsUrl)) {
        voiceBaseDraftRef.current = "";
        void asr.start("continuous");
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow-up message UX (only relevant while the agent is busy): Enter adds
  // the draft to the FIFO queue. Escape still uses a two-step stop safeguard.
  const [escapeArmed, setEscapeArmed] = useState(false);
  const escapeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const disarmEscape = useCallback(() => {
    if (escapeTimerRef.current) {
      clearTimeout(escapeTimerRef.current);
      escapeTimerRef.current = null;
    }
    setEscapeArmed(false);
  }, []);

  // Reset the escape-to-stop prompt whenever the agent stops being busy.
  useEffect(() => {
    if (!props.busy) disarmEscape();
  }, [props.busy, disarmEscape]);

  useEffect(() => () => {
    if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
  }, []);

  const closeToolbarPanel = useCallback(() => {
    setActiveToolbarPanel(null);
    props.onModelPickerOpenChange(false);
  }, [props.onModelPickerOpenChange]);

  const toggleUploadMenu = useCallback(() => {
    props.onModelPickerOpenChange(false);
    setActiveToolbarPanel((current) =>
      current?.kind === "capability" && current.view === "root"
        ? null
        : { kind: "capability", view: "root" },
    );
  }, [props.onModelPickerOpenChange]);

  const toggleCapabilityView = useCallback((view: Exclude<CapabilityMenuView, "root">) => {
    const isSame = activeToolbarPanel?.kind === "capability" && activeToolbarPanel.view === view;
    if (isSame) {
      closeToolbarPanel();
      return;
    }
    if (view === "model") {
      props.onModelPickerOpenChange(true);
    } else {
      props.onModelPickerOpenChange(false);
    }
    setActiveToolbarPanel({ kind: "capability", view });
  }, [activeToolbarPanel, closeToolbarPanel, props.onModelPickerOpenChange]);

  // Keep the recent-experts list live: every 召唤 pushes a new MRU entry.
  useEffect(() => {
    const refresh = () => setRecentExperts(getRecentExperts());
    window.addEventListener(RECENT_EXPERTS_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(RECENT_EXPERTS_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  // Keep the assembled digital-staff list live: 立即召唤/卸载 都会改写登记表。
  useEffect(() => {
    const refresh = () => setInstalledStaff(getInstalledDigitalEmployees());
    window.addEventListener(DIGITAL_EMPLOYEES_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(DIGITAL_EMPLOYEES_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  // 浮层关闭时清空专家搜索词，下次打开回到最近召唤列表。
  useEffect(() => {
    if (!workModeOpen) setExpertPickerSearch("");
  }, [workModeOpen]);

  // 最近召唤 = 专家 MRU + 数智员工；数智员工在当前登记表里不存在时视为已卸载。
  const expertPickerRecent = useMemo(() => {
    const staffKeys = new Set(installedStaff.flatMap((item) => [item.agentId, item.agentSlug]));
    const availableExperts = new Set(
      filterAvailableRecentExperts(
        recentExperts.filter((preset) => preset.kind !== "staff"),
        recentAvailability,
      ),
    );
    const availableRecent = recentExperts.filter((preset) =>
      preset.kind === "staff"
        ? [preset.assetId, preset.agentId].some((key) => (key ? staffKeys.has(key) : false))
        : availableExperts.has(preset),
    );
    return buildExpertPickerRecent({
      entries: expertCatalog.entries,
      recentSummons: availableRecent,
      installedStaff,
      search: expertPickerSearch,
    });
  }, [expertCatalog.entries, installedStaff, recentAvailability, recentExperts, expertPickerSearch]);

  // Summon an expert from the composer picker — mirrors 召唤 in the 专家工作区:
  // queue the full preset for install-on-next-send and mark it the active lead
  // (draft- or session-scoped depending on where this composer lives).
  const summonExpert = useCallback((preset: PendingExpert) => {
    selectExpertPreset(preset,
      props.activeLeadWorkspaceId && props.activeLeadSessionId
        ? {
            kind: "session",
            workspaceId: props.activeLeadWorkspaceId,
            sessionId: props.activeLeadSessionId,
          }
        : { kind: "draft" },
    );
    props.onSelectAgent(preset.agentId);
    setActiveToolbarPanel(null);
  }, [props.activeLeadSessionId, props.activeLeadWorkspaceId, props.onSelectAgent]);

  // 专家与数智员工走同一召唤交接；数智员工额外刷新登记表的最近召唤时间。
  const summonRecent = useCallback((preset: PendingExpert) => {
    summonExpert(preset);
    if (preset.kind === "staff") markDigitalEmployeeSummoned(preset.assetId ?? preset.agentId);
  }, [summonExpert]);

  // Exit the active expert — drop the pending preset + active lead and fall back
  // to plain work-mode execution (panel selected-row tap restores「专家」).
  const exitExpert = useCallback(() => {
    consumePendingExpertPreset(props.activeLeadWorkspaceId && props.activeLeadSessionId
      ? { kind: "session", workspaceId: props.activeLeadWorkspaceId, sessionId: props.activeLeadSessionId }
      : { kind: "draft" });
    clearActiveLeadAgent(props.activeLeadWorkspaceId, props.activeLeadSessionId);
    props.onSelectAgent(null);
    setActiveToolbarPanel(null);
  }, [props.activeLeadSessionId, props.activeLeadWorkspaceId, props.onSelectAgent]);

  const handleSummonPersonalExperts = useCallback(() => {
    setActiveToolbarPanel(null);
    props.onNavigateToMyExperts?.();
  }, [props.onNavigateToMyExperts]);

  const handleSummonOthers = useCallback(() => {
    setActiveToolbarPanel(null);
    props.onNavigateToExperts?.();
  }, [props.onNavigateToExperts]);

  const handleModelBehaviorOpenChange = useCallback((open: boolean) => {
    props.onModelBehaviorOpenChange?.(open);
    if (open) {
      props.onModelPickerOpenChange(false);
      setActiveToolbarPanel({ kind: "modelBehavior" });
      return;
    }
    setActiveToolbarPanel((current) => (current?.kind === "modelBehavior" ? null : current));
  }, [props.onModelBehaviorOpenChange, props.onModelPickerOpenChange]);

  useEffect(() => {
    if (props.modelPickerOpen) {
      setActiveToolbarPanel({ kind: "capability", view: "model" });
      return;
    }
    setActiveToolbarPanel((current) =>
      current?.kind === "capability" && current.view === "model" ? null : current,
    );
  }, [props.modelPickerOpen]);

  // Editor submit (Enter). While idle this sends normally; while busy the
  // same action appends the draft to the local FIFO queue.
  const handleEditorSubmit = useCallback(() => {
    if (props.disabled || isComposerEnhancing(useComposerStateStore.getState(), props.composerScope)) return;
    if (composerModelBlocksSend({
      modelUnavailable: props.modelUnavailable,
      modelPreparing: props.modelPreparing,
    })) {
      setSendHintOpen(true);
      return;
    }
    closeToolbarPanel();
    if (props.busy) {
      void props.onQueue();
      return;
    }
    void props.onSend();
  }, [
    closeToolbarPanel,
    props.busy,
    props.composerScope,
    props.disabled,
    props.modelPreparing,
    props.modelUnavailable,
    props.onQueue,
    props.onSend,
  ]);

  const handlePolishDraft = useCallback(() => {
    if (
      !COMPOSER_POLISH_ENABLED ||
      props.disabled ||
      enhancement.running ||
      enhancement.submitting ||
      composerModelBlocksSend({
        modelUnavailable: props.modelUnavailable,
        modelPreparing: props.modelPreparing,
      })
    ) {
      return;
    }
    const content = draftRef.current.trim();
    if (!content) return;

    const polishPrompt = t("composer.polish_prompt", { content });
    props.onDraftChange(polishPrompt);
    void props.onSend(polishPrompt);
  }, [
    enhancement.running,
    enhancement.submitting,
    props.disabled,
    props.modelPreparing,
    props.modelUnavailable,
    props.onDraftChange,
    props.onSend,
  ]);

  const slashCommandQuery = getSlashCommandQuery(props.draft);
  const slashOpenNext = slashCommandQuery !== null;
  const slashQuery = slashCommandQuery ?? "";
  const mentionMatch = props.draft.match(/@([^\s@]*)$/);
  const mentionOpenNext = Boolean(mentionMatch);
  const mentionQuery = mentionMatch?.[1] ?? "";

  useEffect(() => {
    setSlashOpen(slashOpenNext);
  }, [slashOpenNext, slashQuery]);

  useEffect(() => {
    setMentionOpen(mentionOpenNext);
    setMenuIndex(0);
  }, [mentionOpenNext, mentionQuery]);

  useEffect(() => {
    // Load the agent list on mount (and when the menu opens) so the MobileWork
    // work-mode selector can resolve 问一问 / 计划模式（执行模式） / 仅问答模式 to engine agent names.
    void props.listAgents().then(setAgents).catch(() => setAgents([]));
  }, [agentMenuOpen, props.listAgents]);

  /** 已召唤专家在 catalog 里的条目（按引擎 agent id 精确匹配）：工具栏 chip 的 avatarSrc
   *  被配额丢弃时，按条目的 kind+slug 读包目录头像。数智员工不在 catalog，自然为 undefined。 */
  const leadCatalogEntry = useMemo(
    () => expertCatalog.entries.find((entry) => entry.primaryAgentId === activeLead?.agentId),
    [expertCatalog.entries, activeLead?.agentId],
  );
  /** 已召唤专家/数智员工：工具栏「专家」入口替换为其头像+名称，取消时复原。 */
  const expertToolbar = expertSelected && activeLead
    ? composerToolbarExpertLabel(activeLead.name)
    : null;
  const modelBlocksSend = composerModelBlocksSend({
    modelUnavailable: props.modelUnavailable,
    modelPreparing: props.modelPreparing,
  });
  const showPleaseSelectModel = composerShowsPleaseSelectModel({
    modelUnavailable: props.modelUnavailable,
    modelPreparing: props.modelPreparing,
    model: props.selectedModel,
  });
  const modelToolbar = useMemo(
    () =>
      composerToolbarModelLabel(props.selectedModel, t("model_select.auto"), {
        unavailable: showPleaseSelectModel,
      }),
    [props.selectedModel, showPleaseSelectModel],
  );
  const modelTriggerLabel = modelToolbar.selected
    ? modelToolbar.display
    : showPleaseSelectModel
      ? t("model_select.please_select_model")
      : t("model_select.auto");
  const modelTriggerTip = modelToolbar.selected ? modelToolbar.full : modelTriggerLabel;
  const blockedSendHint = t("composer.model_delisted");

  useEffect(() => {
    if (!modelBlocksSend) setSendHintOpen(false);
  }, [modelBlocksSend]);

  useEffect(() => {
    setSkills(props.skills ?? []);
  }, [props.skills]);

  useEffect(() => {
    listCommandsRef.current = props.listCommands;
  }, [props.listCommands]);

  useEffect(() => {
    listSkillsRef.current = props.listSkills;
  }, [props.listSkills]);

  useEffect(() => {
    setAgentMenuIndex(0);
  }, [agentMenuOpen]);

  useEffect(() => {
    const target = agentItemRefs.current[agentMenuIndex];
    target?.scrollIntoView({ block: "nearest" });
  }, [agentMenuIndex, agentMenuOpen]);

  useEffect(() => {
    commandsLoadVersionRef.current += 1;
    commandsCacheRef.current = null;
    commandsRequestRef.current = null;
  }, [props.listCommands]);

  const loadCommands = useCallback(() => {
    if (commandsCacheRef.current !== null) {
      return Promise.resolve(commandsCacheRef.current);
    }
    if (commandsRequestRef.current) {
      return commandsRequestRef.current;
    }
    const version = commandsLoadVersionRef.current;
    const request = listCommandsRef.current().then((next) => {
      if (commandsLoadVersionRef.current === version) {
        commandsCacheRef.current = next;
      }
      return next;
    }).finally(() => {
      if (commandsLoadVersionRef.current === version) {
        commandsRequestRef.current = null;
      }
    });
    commandsRequestRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    if (!slashOpen) return;
    toolMenuLoadRef.current = {
      openId: toolMenuLoadRef.current.openId + 1,
      commands: false,
      skills: false,
    };
    setSkillsLoaded(Boolean(props.skills));
  }, [slashOpen]);

  useEffect(() => {
    if (!slashOpen) return;
    let cancelled = false;
    const cached = commandsCacheRef.current;
    if (cached !== null) {
      setCommands(cached);
      setCommandsLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setCommandsLoading(true);
    void loadCommands()
      .then((next) => {
        if (!cancelled) {
          setCommands(next);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCommands([]);
        }
      })
      .finally(() => {
        if (!cancelled) setCommandsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slashOpen, loadCommands]);

  useEffect(() => {
    if (!mentionOpen) return;
    let cancelled = false;
    // @ 仅用于引用工作区文件(对齐高保真「文件框」)。agent 通过工作模式/专家选择器指定,不再混入 @ 菜单。
    setMentionLoading(true);
    void props.searchFiles(mentionQuery).then((files) => {
      if (cancelled) return;
      const recent = props.recentFiles.filter(isWorkspaceMentionPath).slice(0, 8);
      const next: MentionItem[] = [
        ...recent.map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
        ...files.filter((file) => isWorkspaceMentionPath(file) && !recent.includes(file)).map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
      ];
      setMentionItems(next);
    }).catch(() => {
      if (!cancelled) setMentionItems([]);
    }).finally(() => {
      if (!cancelled) setMentionLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mentionOpen, mentionQuery, props.recentFiles, props.searchFiles]);

  useEffect(() => {
    if (!activeToolbarPanel || activeToolbarPanel.kind !== "capability") {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (toolbarRef.current?.contains(target)) return;
      const el = target instanceof Element ? target : target.parentElement;
      if (el?.closest("[data-composer-toolbar-retain]")) return;
      closeToolbarPanel();
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [activeToolbarPanel, closeToolbarPanel]);

  useEffect(() => {
    if (!agentMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (agentMenuRef.current?.contains(target)) return;
      setAgentMenuOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [agentMenuOpen]);

  useEffect(() => {
    // Load skills when the slash menu opens, so `/` can list skills alongside
    // commands (prototype: / 调用技能与指令).
    if (!slashOpen) return;
    const openId = toolMenuLoadRef.current.openId;
    const listSkills = listSkillsRef.current;
    if (listSkills && !toolMenuLoadRef.current.skills) {
      let cancelled = false;
      toolMenuLoadRef.current.skills = true;
      setSkillsLoading(true);
      void listSkills()
        .then((next) => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) {
            setSkills(next);
            setSkillsLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) {
            setSkills([]);
            setSkillsLoaded(true);
          }
        })
        .finally(() => {
          if (!cancelled && toolMenuLoadRef.current.openId === openId) setSkillsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [slashOpen]);

  // Load skills when the toolbar「技能」面板打开（与 slash 菜单加载独立）。
  useEffect(() => {
    if (capabilityView !== "skills") return;
    const listSkills = listSkillsRef.current;
    if (!listSkills) return;
    let cancelled = false;
    setSkillsLoading(true);
    void listSkills()
      .then((next) => {
        if (!cancelled) {
          setSkills(next);
          setSkillsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSkills([]);
          setSkillsLoaded(true);
        }
      })
      .finally(() => {
        if (!cancelled) setSkillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [capabilityView]);

  // Keep this reference stable while the command list is unchanged. Rebuilding
  // it on every draft keystroke also rebuilt skillDisplayNames, which caused
  // the Lexical skill-label plugin to run during text input.
  const toolSkillItems = useMemo(
    () => commands.filter((command) => command.source === "skill"),
    [commands],
  );
  // 技能列表 = 专家工作区技能（skills，listSkills 结果，已收窄为两档：用户技能 + 内置技能，
  // 带中文 displayName/描述）∪ command.list 里 source=skill 的项（toolSkillItems，英文技能名、
  // 无 display 元数据）。同名时以专家工作区技能为准（skills 排在前、优先）。
  // `/` 菜单与技能按钮弹窗共用这一份，保证两处内容完全一致。
  const pickerSkillNames = useMemo(
    () => new Set(skills.map((skill) => canonicalSkillId(skill.name))),
    [skills],
  );
  const skillPickerItems = useMemo(() => {
    const items = [
      ...skills.map((skill) => ({
        id: `skill:${skill.name}`,
        name: skill.name,
        displayName: skill.displayName,
        displayIcon: skill.displayIcon,
        iconDownloadUrl: skill.iconDownloadUrl,
        description: skill.description,
      })),
      ...toolSkillItems
        .filter((command) => !skills.some((skill) => skill.name === command.name))
        .map((command) => ({
          id: command.id,
          name: command.name,
          displayName: command.displayName,
          displayIcon: command.displayIcon,
          iconDownloadUrl: command.iconDownloadUrl,
          description: command.description,
        })),
    ];
    // 收窄到 listSkills 给出的技能集合（预置/随包技能已在 listSkills 侧过滤）。
    // 降级兜底：listSkills 未返回数据时不做收窄，避免选择面板整个空掉。
    if (pickerSkillNames.size === 0) return items;
    return items.filter((item) => pickerSkillNames.has(canonicalSkillId(item.name)));
  }, [toolSkillItems, pickerSkillNames, skills]);
  const selectedSkillNames = useMemo(() => readSkillTokens(props.draft), [props.draft]);
  // 输入框技能胶囊展示名：与技能选择面板同一数据源（skillPickerItems 已合并去重）。
  const skillDisplayNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const skill of skillPickerItems) {
      const displayName = skill.displayName?.trim();
      if (displayName) map[skill.name] = displayName;
    }
    return map;
  }, [skillPickerItems]);
  const skillChipIcons = useMemo(() => {
    const map: Record<string, SkillChipIconVisual> = {};
    skillPickerItems.forEach((skill, index) => {
      map[skill.name] = getSkillPickerChipIconVisual(skill, index);
    });
    return map;
  }, [skillPickerItems]);
  // 两个入口共用技能列表；压缩只在可压缩会话的 `/` 菜单中展示。
  const slashItems = useMemo<SlashCommandOption[]>(
    () => buildSlashMenuItems(skillPickerItems, props.allowContextCompaction),
    [skillPickerItems, props.allowContextCompaction],
  );
  const { groups: slashGroups, items: slashFiltered, defaultIndex: slashDefaultIndex } = useMemo(
    () => searchSlashMenuItems(slashOpen ? slashItems : [], slashQuery),
    [slashItems, slashOpen, slashQuery],
  );
  useEffect(() => {
    if (slashOpen) {
      setMenuIndex(slashDefaultIndex);
    }
  }, [slashOpen, slashQuery, slashDefaultIndex, slashFiltered]);
  const mentionFiltered = useMemo(() => {
    if (!mentionOpen) return [];
    if (!mentionQuery) return mentionItems.slice(0, MENTION_MENU_LIMIT);
    return fuzzysort.go(mentionQuery, mentionItems, { keys: ["label"], limit: MENTION_MENU_LIMIT }).map((entry) => entry.obj);
  }, [mentionItems, mentionOpen, mentionQuery]);
  const pastedTextTokens = useMemo(
    () => props.pastedText.map((item) => ({ label: item.label, lines: item.lines })),
    [props.pastedText],
  );

  const handleExpandPastedText = useCallback((label: string) => {
    const target = props.pastedText.find((item) => item.label === label);
    if (!target) return;
    props.onExpandPastedText(target.id);
  }, [props.onExpandPastedText, props.pastedText]);

  const activeMenu = slashOpen ? "slash" : mentionOpen ? "mention" : null;
  const activeItems = activeMenu === "slash" ? slashFiltered : activeMenu === "mention" ? mentionFiltered : [];
  const canSend = props.draft.trim().length > 0 || props.attachments.length > 0;
  const sendEnabled = canSend && !submitDisabled && !modelBlocksSend;

  useEffect(() => {
    if (!activeItems.length) {
      setMenuIndex(0);
      return;
    }
    setMenuIndex((current) => Math.max(0, Math.min(current, activeItems.length - 1)));
  }, [activeItems.length]);

  useEffect(() => {
    menuItemRefs.current.length = activeItems.length;
    revealSelectedMenuItem();
  }, [revealSelectedMenuItem, activeItems.length, activeMenu, slashFiltered]);

  const applyCommandSelection = (command: SlashCommandOption) => {
    // 未生效的技能不可选（斜杠菜单里也一样）：选进去只会得到发不出去的引用
    // （见 shared/pending-config-selectable.ts）。命令不受影响。
    if (isSlashMenuItemBlocked(command, props.skillPendingNames)) return;
    props.onDraftChange(slashMenuSelectionDraft(command));
    setSlashOpen(false);
    closeToolbarPanel();
  };

  /**
   * 技能面板支持多选：草稿里每个 `[skill name]` 就是一个已选技能，
   * 点击行做增删而不是整体替换草稿（面板保持打开，可继续勾选）。
   */
  const toggleSkillSelection = (name: string) => {
    props.onDraftChange(
      selectedSkillNames.includes(name)
        ? removeSkillToken(props.draft, name)
        : addSkillToken(props.draft, name),
    );
  };

  const acceptActiveItem = () => {
    if (!activeItems.length) return false;
    if (activeMenu === "slash") {
      const command = slashFiltered[menuIndex];
      if (!command) return false;
      applyCommandSelection(command);
      return true;
    }
    if (activeMenu === "mention") {
      const item = mentionFiltered[menuIndex];
      if (!item) return false;
      props.onInsertMention(item.kind, item.value);
      setMentionOpen(false);
      return true;
    }
    return false;
  };

  // Listen for cross-app focus + draft flush events. The Solid shell uses
  // these from deep-link handlers, the command palette, and the browser
  // pagehide/beforeunload cycle so no in-flight draft is lost.
  useEffect(() => {
    const handleFocus = () => {
      const root = rootRef.current;
      if (!root) return;
      const editable = root.querySelector<HTMLElement>("[contenteditable='true']");
      editable?.focus();
    };
    const handleFlush = () => {
      // onDraftChange always runs synchronously on every keystroke, so this
      // listener is effectively a hook for the shell to signal "we're about
      // to unmount, commit any debounced state". Re-fire with the current
      // draft so downstream stores can checkpoint it.
      props.onDraftChange(draftRef.current);
    };
    window.addEventListener(FOCUS_PROMPT_EVENT, handleFocus);
    window.addEventListener(FLUSH_PROMPT_EVENT, handleFlush);
    window.addEventListener("beforeunload", handleFlush);
    window.addEventListener("pagehide", handleFlush);
    return () => {
      window.removeEventListener(FOCUS_PROMPT_EVENT, handleFocus);
      window.removeEventListener(FLUSH_PROMPT_EVENT, handleFlush);
      window.removeEventListener("beforeunload", handleFlush);
      window.removeEventListener("pagehide", handleFlush);
    };
  }, [props.onDraftChange]);

  const moveMenuSelection = (delta: number) => {
    const next = (menuIndex + delta + activeItems.length) % activeItems.length;
    setMenuIndex(next);
  };

  const handleKeyDownCapture: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest("[data-slash-group-heading]")) return;
    // IME composition guard — block Enter while IME is mid-character.
    const imeActive =
      imeComposingRef.current ||
      (event.nativeEvent as KeyboardEvent).isComposing === true ||
      event.keyCode === 229;
    if (event.key === "Enter" && imeActive) {
      return;
    }
    // Escape-to-stop while the agent is busy. Only when no menu is open so
    // Escape can still close menus. First press arms a confirmation prompt
    // for 3s; a second Escape within that window stops the agent.
    const anyMenuOpen = agentMenuOpen || isAnyToolbarPanelOpen(activeToolbarPanel) || props.modelPickerOpen || Boolean(activeMenu);
    if (event.key === "Escape" && props.busy && !anyMenuOpen) {
      event.preventDefault();
      if (escapeArmed) {
        disarmEscape();
        void props.onStop();
      } else {
        setEscapeArmed(true);
        if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
        escapeTimerRef.current = setTimeout(() => {
          setEscapeArmed(false);
          escapeTimerRef.current = null;
        }, 3000);
      }
      return;
    }
    if (agentMenuOpen) {
      const total = agents.length + 1;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setAgentMenuIndex((current) => (current + 1) % total);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setAgentMenuIndex((current) => (current - 1 + total) % total);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const selected = agentMenuIndex === 0 ? null : agents[agentMenuIndex - 1]?.name ?? null;
        props.onSelectAgent(selected);
        setAgentMenuOpen(false);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setAgentMenuOpen(false);
        return;
      }
    }

    if (activeToolbarPanel && event.key === "Escape") {
      event.preventDefault();
      closeToolbarPanel();
      return;
    }

    if (!activeMenu || !activeItems.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      moveMenuSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      moveMenuSelection(-1);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      void acceptActiveItem();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSlashOpen(false);
      setMentionOpen(false);
    }
  };

  const addAttachments = async (inputFiles: File[]) => {
    if (!inputFiles.length || isCompactCommandSelected(draftRef.current)) return;
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return;
    }

    const accepted: File[] = [];
    const oversize: string[] = [];

    for (const original of inputFiles) {
      const processed = original.type.startsWith("image/") ? await compressImageFile(original) : original;
      if (processed.size > MAX_ATTACHMENT_BYTES) {
        oversize.push(processed.name || original.name);
        continue;
      }
      accepted.push(processed);
    }

    if (accepted.length && !isCompactCommandSelected(draftRef.current)) {
      props.onAttachFiles(accepted);
    }

    if (oversize.length) {
      toast.warning(
        oversize.length === 1
          ? t("composer.file_exceeds_limit", { name: oversize[0] })
          : `${oversize.length} files exceed the 200MB limit.`,
      );
    }

  };

  const panelRoundedClass =
    mentionOpen
      ? "rounded-t-[18px] border-t-transparent"
      : "";

  const renderSlashMenu = () => {
    if (!slashOpen) return null;
    return (
      <div className="absolute bottom-full left-0 right-0 z-30 mb-2">
        <SlashMenuSections
          groups={slashGroups}
          onNavigateGroup={(source) => {
            const group = slashGroups.find((entry) => entry.source === source);
            if (group) setMenuIndex(group.startIndex, false);
          }}
          empty={commandsLoading || (!skillsLoaded && skillsLoading) ? t("composer.loading_commands_and_skills") : t("composer.no_commands_or_skills")}
          renderItem={(command, index) => {
            const active = menuIndex === index;
            const blocked = isSlashMenuItemBlocked(command, props.skillPendingNames);
            return (
                <button
                  key={command.id}
                  ref={(element) => { menuItemRefs.current[index] = element; }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  aria-disabled={blocked || undefined}
                  className={[
                    "flex min-w-0 w-full items-center gap-3 rounded-[4px] text-left transition-colors",
                    blocked ? PENDING_ITEM_BLOCKED_CLASS : "hover:bg-[var(--mw-hover)] dark:hover:bg-[var(--mw-dropdown-row-hover)]",
                    active && !blocked ? "bg-[var(--mw-hover)] dark:bg-[var(--mw-dropdown-row-selected)]" : "",
                  ].join(" ")}
                  onMouseEnter={() => setMenuIndex(index, false)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    applyCommandSelection(command);
                  }}
                  onClick={(event) => { if (event.detail === 0) applyCommandSelection(command); }}
                >
                  {command.source === "command" ? (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-[4px] bg-[var(--mw-compaction-chip-bg)]"><ContextCompactionIcon /></span>
                  ) : (
                    <SkillPickerIcon name={command.name} displayName={command.displayName} displayIcon={command.displayIcon} iconDownloadUrl={command.iconDownloadUrl} />
                  )}
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="min-w-0 truncate text-[14px] leading-6 text-[var(--mw-gray-1)]">
                      {command.source === "command" ? command.name : getSkillPickerDisplayName(command.name, command.displayName)}
                    </span>
                    {blocked ? <PendingConfigBadge /> : null}
                    {command.description ? <span className="min-w-0 flex-1 truncate text-[12px] leading-5 text-[var(--mw-gray-3)]" title={command.description}>{command.description}</span> : null}
                  </span>
                </button>
            );
          }}
        />
      </div>
    );
  };

  const renderMentionMenu = () => {
    if (!mentionOpen) return null;
    // 引用工作区文件弹窗:悬浮白卡(radius 8 + 柔和蓝阴影),每行彩色文件类型图标 + 文件名。对齐高保真「文件框」。
    return (
      <div className="absolute bottom-full left-0 right-0 z-30 mb-2">
        <div
          role="presentation"
          className="max-h-64 overflow-y-auto rounded-lg border border-dls-border bg-dls-surface p-2 shadow-[0px_12px_20px_0px_rgba(159,179,216,0.4)]"
          onMouseDown={(event) => event.preventDefault()}
        >
          {mentionFiltered.length === 0 ? (
            <div className="px-2 py-2.5 text-sm text-dls-secondary">
              {mentionLoading ? t("composer.mention_loading") : t("composer.mention_empty")}
            </div>
          ) : (
          <div className="grid gap-1">
            {mentionFiltered.map((item, index) => {
              const accent = fileAccent(item.value);
              const AccentIcon = accent.Icon;
              const active = activeMenu === "mention" && mentionFiltered[menuIndex]?.id === item.id;
              return (
                <button
                  key={item.id}
                  ref={(element) => {
                    menuItemRefs.current[index] = element;
                  }}
                  type="button"
                  className={`flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-gray-3/60 ${active ? "bg-gray-3/70" : ""}`}
                  onMouseEnter={() => setMenuIndex(index)}
                  onClick={() => {
                    props.onInsertMention(item.kind, item.value);
                    setMentionOpen(false);
                  }}
                  title={item.value}
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]"
                    style={{ backgroundColor: accent.color }}
                  >
                    <AccentIcon size={12} className="text-white" />
                  </span>
                  <span className="truncate text-sm text-dls-text">{fileBasename(item.label)}</span>
                </button>
              );
            })}
          </div>
          )}
        </div>
      </div>
    );
  };
  // 输入区菜单与权限卡片高于会话滚动浮层，避免跳转按钮穿透菜单。
  return (
    <div
      ref={rootRef}
      className={`${props.homeChrome ? "relative" : "sticky bottom-0"} ${slashOpen || mentionOpen || activeToolbarPanel || props.modelPickerOpen || props.topAccessory ? "z-50" : "z-20"} ${props.surfaceTransparent ? "bg-transparent" : "from-dls-surface via-dls-surface/95 to-transparent"} ${props.flushGutter ? "px-0 pb-2" : "px-4 pb-2 md:px-8"} ${props.compactTopSpacing ? "pt-0" : "pt-1"}`}
      style={{ contain: "layout style" }}
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => {
        enhancement.invalidate();
        imeComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        imeComposingRef.current = false;
      }}
    >
      <div className={`${props.contentMaxWidthClassName ?? "max-w-[1038px]"} mx-auto relative`}>
        {props.topAccessory ? <div className={props.hideInput ? "z-10" : "z-10 mb-3"}>{props.topAccessory}</div> : null}

        {/* Main composer panel — 浅色外层 Gray9、内层白底。深色主体改用外壳色 #2F3034，
            工作空间/默认权限条单独用 --mw-composer-inner（#3A3B3F）。 */}
        {props.hideInput ? null : <div
          data-home-guide="composer"
          className={`relative overflow-visible rounded-[24px] bg-[var(--mw-composer-shell)] p-[3px] transition-all ${panelRoundedClass}`}
        >
          {props.backgroundDecoration}
          <div className="relative overflow-visible rounded-[22px] bg-[var(--mw-composer-inner)] dark:bg-[var(--mw-composer-shell)]">
          {renderMentionMenu()}
          {renderSlashMenu()}

          {isSeedanceMode ? (
            <div className="mx-5 mt-4 flex flex-wrap items-center gap-2 md:mx-6">
              <span className="text-[12px] text-[var(--mw-gray-3)]">生成参数</span>
              <select
                aria-label="画幅"
                value={seedanceRatio}
                onChange={(e) => setSeedanceRatio(e.currentTarget.value)}
                className="h-7 rounded-md border border-[var(--mw-gray-6)] bg-white px-2 text-[12px] text-[var(--mw-gray-1)]"
              >
                <option value="16:9">16:9 横屏</option>
                <option value="9:16">9:16 竖屏</option>
                <option value="1:1">1:1 方形</option>
              </select>
              <select
                aria-label="分辨率"
                value={seedanceResolution}
                onChange={(e) => setSeedanceResolution(e.currentTarget.value)}
                className="h-7 rounded-md border border-[var(--mw-gray-6)] bg-white px-2 text-[12px] text-[var(--mw-gray-1)]"
              >
                <option value="720p">720p</option>
                <option value="480p">480p</option>
              </select>
              <select
                aria-label="单集时长"
                value={String(seedanceDuration)}
                onChange={(e) => setSeedanceDuration(Number(e.currentTarget.value))}
                className="h-7 rounded-md border border-[var(--mw-gray-6)] bg-white px-2 text-[12px] text-[var(--mw-gray-1)]"
              >
                <option value="5">5 秒</option>
                <option value="10">10 秒</option>
                <option value="15">15 秒</option>
                <option value="20">20 秒</option>
              </select>
              <select
                aria-label="风格"
                value={seedanceStyle}
                onChange={(e) => setSeedanceStyle(e.currentTarget.value)}
                className="h-7 rounded-md border border-[var(--mw-gray-6)] bg-white px-2 text-[12px] text-[var(--mw-gray-1)]"
              >
                <option value="动漫风格电影感">动漫风格电影感</option>
                <option value="写实广告片">写实广告片</option>
                <option value="赛博朋克">赛博朋克</option>
                <option value="国风水墨">国风水墨</option>
                <option value="3D 卡通">3D 卡通</option>
              </select>
              {props.attachments.some((a) => !isImageAttachment(a)) ? (
                <span className="text-[11px] text-amber-600">仅图片作为参考图，其它附件将被忽略</span>
              ) : null}
            </div>
          ) : null}

          {props.attachments.length > 0 ? (
            <div className="mx-5 pt-3 flex flex-wrap gap-2 md:mx-6">
              {props.attachments.map((attachment) => (
                <div key={attachment.id} className="flex items-center gap-2 rounded-xl bg-[var(--mw-gray-9)] px-3 py-2 text-xs text-gray-10 dark:bg-[var(--mw-composer-inner)]">
                  {isImageAttachment(attachment) && attachment.previewUrl ? (
                    <div className="h-10 w-10 overflow-hidden rounded-xl border border-gray-6 bg-gray-1">
                      <img src={attachment.previewUrl} alt={attachment.name} decoding="async" className="h-full w-full object-cover" />
                    </div>
                  ) : (
                    <FileText size={14} className="text-gray-9" />
                  )}
                  <div className="max-w-[160px] min-w-0">
                    <div className="truncate text-[12px] font-medium text-[var(--mw-gray-2)]">{attachment.name}</div>
                    <div className="flex items-center gap-1.5 text-[11px] text-[var(--mw-gray-2)]">
                      <span>{isImageAttachment(attachment) ? t("composer.image_kind") : t("composer.file_kind")}</span>
                      <span>·</span>
                      <span>{formatBytes(attachment.size)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12"
                    onClick={() => props.onRemoveAttachment(attachment.id)}
                    title={t("action.remove")}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {/*
            The pasted-text chip used to render twice — once inline inside
            the Lexical editor (via ComposerPastedTextNode) and again as a
            separate rail here above the composer. Keep only the inline
            chip; its pill already shows label + line count, and the user
            removes it with backspace like any other inline token.
          */}

          {dropzoneActive ? (
            <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[20px] border-2 border-dashed border-dls-accent bg-[color:color-mix(in_oklab,var(--dls-accent)_10%,transparent)]">
              <div className="rounded-2xl border border-dls-border bg-dls-surface/95 px-5 py-4 text-center backdrop-blur-sm">
                <div className="text-sm font-medium text-dls-text">{t("composer.attach_files")}</div>
                <div className="mt-1 text-xs text-dls-secondary">{t("composer.any_file_type_supported")}</div>
              </div>
            </div>
          ) : null}

          <div className="relative">
          <ComposerEditContextMenu onAddAttachments={addAttachments} readOnly={compactSelected}>
            {/* Editor */}
            <LexicalPromptEditor
              historyRevision={enhancement.historyRevision}
              value={props.draft}
              mentions={props.mentions}
              skillDisplayNames={skillDisplayNames}
              skillChipIcons={skillChipIcons}
              pastedText={pastedTextTokens}
              disabled={props.disabled}
              inputLocked={compactSelected}
              onRemoveCommand={() => {
                const command = parseSlashCommandInvocation(props.draft);
                if (command) props.onDraftChange(command.arguments);
              }}
              sendMessageShortcut={props.sendMessageShortcut ?? "enter"}
              placeholder={t("composer.placeholder")}
              onChange={props.onDraftChange}
              onSubmit={handleEditorSubmit}
              onExpandPastedText={handleExpandPastedText}
              onRemoveMention={props.onRemoveMention}
              onOpenMention={props.onOpenMention}
              onRemoveSkill={(name) => props.onDraftChange(removeSkillToken(props.draft, name))}
              onPasteText={props.onPasteText}
              onPaste={(event) => {
                if (compactSelected) { event.preventDefault(); return; }
                // Paste policy:
                // 1. Actual files on the clipboard -> attach them.
                // 2. Explicit text/uri-list (drag from Finder / browser) -> insert links.
                // 3. Plain text -> DO NOTHING. Let Lexical's PlainTextPlugin
                //    handle the paste natively so newlines render correctly
                //    and no content is silently dropped. Previous behavior
                //    hijacked pastes that merely contained absolute paths
                //    like "/Users/..." or pastes longer than 10 lines, which
                //    was the root cause of "paste into composer is broken".
                const files = Array.from(event.clipboardData?.files ?? []);
                if (files.length) {
                  event.preventDefault();
                  void addAttachments(files);
                  return;
                }

                const uriList = event.clipboardData
                  ? parseClipboardUriList(event.clipboardData)
                  : [];
                if (uriList.length) {
                  event.preventDefault();
                  props.onUnsupportedFileLinks(uriList);
                  return;
                }

                const text = event.clipboardData?.getData("text/plain") ?? "";

                // Long pastes (3+ lines / 200+ chars) are collapsed into
                // an inline chip by PasteChipPlugin inside the Lexical
                // editor. Do NOT duplicate that here — calling onPasteText
                // from both the React onPaste handler and the Lexical
                // PASTE_COMMAND handler causes double chip creation.

                if (
                  text.trim() &&
                  (props.isRemoteWorkspace || props.isSandboxWorkspace) &&
                  /file:\/\/|(^|\s)\/(Users|home|var|etc|opt|tmp|private|Volumes|Applications)\//.test(text)
                ) {
                  const attachedFiles = props.attachments.map((attachment) => attachment.file);
                  toast.warning(t("composer.remote_worker_paste_warning"), {
                    action:
                      props.onUploadInboxFiles && attachedFiles.length > 0
                        ? {
                            label: t("composer.upload_to_shared_folder"),
                            onClick: () => void props.onUploadInboxFiles?.(attachedFiles),
                          }
                        : undefined,
                  });
                  // Intentionally no preventDefault — the notice is advisory,
                  // the paste still goes through the editor.
                }
              }}
              onDragOver={(event) => {
                if (compactSelected) { event.preventDefault(); return; }
                if (event.dataTransfer?.files?.length) {
                  event.preventDefault();
                  if (!dropzoneActive) setDropzoneActive(true);
                }
              }}
              onDragLeave={(event) => {
                const nextTarget = event.relatedTarget;
                if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                setDropzoneActive(false);
              }}
              onDrop={(event) => {
                if (compactSelected) { event.preventDefault(); return; }
                const files = Array.from(event.dataTransfer?.files ?? []);
                setDropzoneActive(false);
                if (!files.length) return;
                event.preventDefault();
                void addAttachments(files);
              }}
            />
          </ComposerEditContextMenu>

          <div className="px-6">
            <div className="h-px bg-[var(--mw-divider)]" />
            <input
              ref={(element) => {
                fileInput = element ?? undefined;
              }}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                if (files.length) void addAttachments(files);
                event.currentTarget.value = "";
              }}
            />
            <div
              ref={toolbarRef}
              className="flex items-center justify-between gap-4 py-[13px]"
            >
              <div
                ref={toolMenuRef}
                data-composer-toolbar-items
                className={`no-scrollbar relative flex min-w-0 flex-1 flex-nowrap items-center overscroll-x-contain ${compactToolbar ? "gap-1" : "gap-4"}`}
              >
                <div data-composer-toolbar-leading className="relative shrink-0">
                  <ComposerHoverTip label={t("composer.upload_file")}>
                    <button
                      type="button"
                      disabled={props.busy || compactSelected}
                      onClick={toggleUploadMenu}
                      aria-expanded={capabilityOpen && capabilityView === "root"}
                      aria-label={t("composer.upload_file")}
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--mw-gray-2)] transition-colors hover:bg-[color:var(--mw-divider)] disabled:pointer-events-none disabled:opacity-60${
                        capabilityOpen && capabilityView === "root" ? " bg-[color:var(--mw-divider)]" : ""
                      }`}
                    >
                      <Plus size={16} strokeWidth={1.8} />
                    </button>
                  </ComposerHoverTip>
                  <ComposerToolbarFloatingPanel open={capabilityOpen && capabilityView === "root"} widthClass="w-[127px]">
                    <button
                      type="button"
                      disabled={!props.attachmentsEnabled || compactSelected}
                      title={props.attachmentsDisabledReason ?? t("composer.upload_file")}
                      onClick={() => {
                        if (!props.attachmentsEnabled) return;
                        fileInput?.click();
                        closeToolbarPanel();
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-[14px] text-[color:var(--mw-gray-1)] hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] disabled:pointer-events-none disabled:opacity-60"
                    >
                      <ComposerIconMask name="upload" className="size-[15px]" />
                      <span className="min-w-0 flex-1 truncate text-left">{t("composer.upload_file")}</span>
                    </button>
                  </ComposerToolbarFloatingPanel>
                </div>

                <div
                  data-composer-toolbar-item="mode"
                  data-composer-toolbar-collapsed={modeCollapsed ? "true" : "false"}
                  className="relative shrink-0"
                >
                  <ComposerToolbarFeatureButton
                    label={t("composer.toolbar_mode")}
                    collapsed={modeCollapsed}
                    open={capabilityOpen && capabilityView === "modes"}
                    disabled={props.busy}
                    onClick={() => toggleCapabilityView("modes")}
                    icon={<ComposerGlyphMode className="size-4" />}
                  />
                  {/* MasterGo 940:42137：选中条距边 12px、行内容 20px（外 px-3 + 行 px-2），对齐模型下拉。 */}
                  <ComposerToolbarFloatingPanel
                    open={capabilityOpen && capabilityView === "modes"}
                    widthClass="w-[240px]"
                    className="!px-3 !py-2"
                  >
                    {WORK_MODES.filter((m) => !props.hiddenWorkModes?.includes(m.key)).map((m) => {
                      const currentMode = agentToMode(props.selectedAgent);
                      const active = currentMode === m.key;
                      const Icon = MODE_ICONS[m.key];
                      return (
                        <PickerHoverTip key={m.key} title={m.hint}>
                          <button
                            type="button"
                            disabled={props.busy}
                            onClick={() => {
                              const agentNames = agents.map((a) => a.name);
                              exitExpert();
                              props.onSelectAgent(modeToAgent(m.key, agentNames));
                              closeToolbarPanel();
                            }}
                            className={`flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-left text-[14px] leading-[22px] transition-colors ${
                              active
                                ? "bg-[color:var(--mw-brand-bg)] text-[color:var(--mw-dropdown-text-selected)] dark:bg-[var(--mw-dropdown-row-selected)] dark:hover:bg-[var(--mw-dropdown-row-hover)]"
                                : "text-[color:var(--mw-gray-1)] hover:bg-[color:var(--mw-divider)] dark:text-dls-primary dark:hover:bg-[var(--mw-dropdown-row-hover)]"
                            }`}
                          >
                            <Icon size={16} className="shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{m.label}</span>
                            {active ? <Check size={16} className="shrink-0 text-[color:var(--mw-success-normal)]" /> : null}
                          </button>
                        </PickerHoverTip>
                      );
                    })}
                  </ComposerToolbarFloatingPanel>
                </div>

                <div
                  data-composer-toolbar-item="skill"
                  data-composer-toolbar-collapsed={skillCollapsed ? "true" : "false"}
                  className="relative shrink-0"
                >
                  <ComposerToolbarFeatureButton
                    label={t("composer.toolbar_skill")}
                    collapsed={skillCollapsed}
                    open={capabilityOpen && capabilityView === "skills"}
                    disabled={props.busy || compactSelected}
                    onClick={() => toggleCapabilityView("skills")}
                    icon={<ComposerGlyphSkill className="size-4" />}
                  />
                  <ComposerToolbarFloatingPanel open={capabilityOpen && capabilityView === "skills"} className="!p-0">
                    <SkillPickerDialog
                      panelOnly
                      open
                      onOpenChange={(open) => {
                        if (!open) closeToolbarPanel();
                      }}
                      disabled={props.busy}
                      skills={skillPickerItems}
                      loading={skillsLoading || commandsLoading}
                      selectedNames={selectedSkillNames}
                      pendingSkillNames={props.skillPendingNames}
                      onApplyPendingSkill={props.onApplyPendingSkill}
                      onSelect={toggleSkillSelection}
                      onAddSkill={() => props.onOpenSettingsSection?.("skills")}
                    />
                  </ComposerToolbarFloatingPanel>
                </div>

                <div
                  data-composer-toolbar-item="expert"
                  data-composer-toolbar-collapsed={expertCollapsed ? "true" : "false"}
                  className="relative shrink-0"
                >
                  <ComposerToolbarFeatureButton
                    label={expertToolbar ? expertToolbar.display : t("composer.toolbar_expert")}
                    tipLabel={expertToolbar ? expertToolbar.full : t("composer.toolbar_expert")}
                    collapsed={expertCollapsed}
                    open={capabilityOpen && capabilityView === "experts"}
                    unboundedLabel={Boolean(expertToolbar)}
                    disabled={props.busy}
                    onClick={() => toggleCapabilityView("experts")}
                    icon={
                      expertToolbar && activeLead ? (
                        <SelectedExpertToolbarIcon
                          // agentId 变化=换专家：重建实例，避免 useExpertAvatarSrc 沿用上一个专家已解析出的头像。
                          key={activeLead.agentId}
                          src={activeLead.avatarSrc}
                          avatarPackageKind={leadCatalogEntry?.kind}
                          avatarSlug={leadCatalogEntry?.slug}
                          kind={activeLead.kind}
                          name={activeLead.name}
                          onClear={exitExpert}
                        />
                      ) : (
                        <ComposerGlyphExpert className="size-4" />
                      )
                    }
                  />
                  <ComposerToolbarFloatingPanel
                    open={capabilityOpen && capabilityView === "experts"}
                    widthClass="w-[283px]"
                    className="overflow-visible rounded-lg border-0 bg-transparent p-0 shadow-none"
                  >
                    <ExpertPickerPanel
                      recentExperts={expertPickerRecent}
                      catalogEntries={expertCatalog.entries}
                      search={expertPickerSearch}
                      onSearchChange={setExpertPickerSearch}
                      activeAgentId={activeLead?.agentId ?? null}
                      onSummon={summonRecent}
                      onExit={exitExpert}
                      onSummonPersonal={handleSummonPersonalExperts}
                      onSummonOthers={handleSummonOthers}
                    />
                  </ComposerToolbarFloatingPanel>
                </div>

                <div
                  data-composer-toolbar-item="tool"
                  data-composer-toolbar-collapsed={toolCollapsed ? "true" : "false"}
                  className="relative shrink-0"
                >
                  <ComposerToolbarFeatureButton
                    label={t("composer.toolbar_tool")}
                    collapsed={toolCollapsed}
                    open={capabilityOpen && capabilityView === "tools"}
                    disabled={props.busy}
                    linkedDot={props.hasLinkedTools}
                    onClick={() => toggleCapabilityView("tools")}
                    icon={<ComposerGlyphTool className="size-4" />}
                  />
                  {/* 内边距由 ToolPicker 自管（px-3 + 行 px-2），浮层 !p-0 以便 footer 通栏分隔。 */}
                  <div
                    className={
                      capabilityOpen && capabilityView === "tools"
                        ? `${composerToolbarPanelClassName()} !p-0`
                        : "hidden"
                    }
                  >
                    <ToolPicker
                      panelOnly
                      open={capabilityOpen && capabilityView === "tools"}
                      onOpenChange={(open) => {
                        if (!open) closeToolbarPanel();
                      }}
                      workspaceId={props.workspaceId ?? "default"}
                      onToggle={(connector, next) => props.onToggleConnector?.(connector, next)}
                      onToggleInternal={(entry, next) => props.onToggleInternalConnector?.(entry, next)}
                      onNavigateToConfig={() => props.onNavigateToConnectors?.()}
                      selectedToolIds={props.selectedToolIds}
                      onToggleTool={props.onToggleTool}
                      onReconcileTools={props.onReconcileTools}
                      disabled={props.busy}
                    />
                  </div>
                </div>

                {isKnowledgeCenterEnabled() ? (
                  <div
                    data-composer-toolbar-item="knowledge"
                    data-composer-toolbar-collapsed={knowledgeCollapsed ? "true" : "false"}
                    className="relative shrink-0"
                  >
                    <ComposerToolbarFeatureButton
                      label={t("composer.knowledge_reference_label")}
                      collapsed={knowledgeCollapsed}
                      open={capabilityOpen && capabilityView === "knowledge"}
                      disabled={props.busy}
                      linkedDot={props.selectedKnowledgeBaseIds.length > 0}
                      onClick={() => toggleCapabilityView("knowledge")}
                      icon={<ComposerGlyphKnowledge className="size-4" />}
                    />
                    <div
                      className={
                        capabilityOpen && capabilityView === "knowledge"
                          ? `${composerToolbarPanelClassName()} !p-0`
                          : "hidden"
                      }
                    >
                      <KnowledgePicker
                        panelOnly
                        open={capabilityOpen && capabilityView === "knowledge"}
                        onOpenChange={(open) => {
                          if (!open) closeToolbarPanel();
                        }}
                        selectedKnowledgeBaseIds={props.selectedKnowledgeBaseIds}
                        onToggleKnowledgeBase={props.onToggleKnowledgeBase}
                        disabled={props.busy}
                      />
                    </div>
                  </div>
                ) : null}

                {props.activeLeadSessionId !== null ? (
                  <div
                    data-composer-toolbar-item="permission"
                    data-composer-toolbar-collapsed={permissionCollapsed ? "true" : "false"}
                    className="relative shrink-0"
                  >
                    <PermissionPicker
                      value={props.permissionMode}
                      onChange={props.onPermissionModeChange}
                      disabled={props.busy}
                      compact={permissionCollapsed}
                    />
                  </div>
                ) : null}

                {!props.homeChrome ? (
                  <div
                    data-composer-toolbar-item={props.modelBehaviorOptions?.length ? "behavior" : undefined}
                    data-composer-toolbar-collapsed={behaviorCollapsed ? "true" : "false"}
                    className={props.modelBehaviorOptions?.length ? "shrink-0" : "contents"}
                  >
                    <ComposerHoverTip label={props.modelVariantLabel || t("composer.behavior_label")}>
                      <div className="shrink-0">
                        <ModelBehaviorSelect
                          value={props.modelVariant}
                          label={props.modelVariantLabel}
                          options={props.modelBehaviorOptions}
                          onChange={props.onModelVariantChange}
                          open={modelBehaviorOpen}
                          onOpenChange={handleModelBehaviorOpenChange}
                          disabled={props.busy}
                          triggerIconSrc={COMPOSER_ICONS.limit}
                          triggerClassName={behaviorPillClass}
                          compact={behaviorCollapsed}
                        />
                      </div>
                    </ComposerHoverTip>
                  </div>
                ) : null}
              </div>

              <div
                data-composer-toolbar-actions
                className="ml-auto flex h-8 shrink-0 items-center gap-4"
              >
                {props.contextUsage}
                {enhancement.visible ? (
                  <ComposerHoverTip
                    label={t(enhancement.running ? "composer.enhancing" : enhancement.canRevert ? "composer.enhance_undo" : "composer.enhance")}
                  >
                    <button
                      type="button"
                      data-prompt-enhancement-state={enhancement.running ? "running" : enhancement.canRevert ? "applied" : "idle"}
                      disabled={props.disabled || enhancement.running || enhancement.submitting}
                      onClick={() => enhancement.canRevert ? enhancement.revert() : void enhancement.enhance()}
                      aria-label={t(enhancement.running ? "composer.enhancing" : enhancement.canRevert ? "composer.enhance_undo" : "composer.enhance")}
                      className={`${COMPOSER_ACTION_BTN} gap-1.5 disabled:cursor-default disabled:opacity-60`}
                      style={enhancement.running || enhancement.canRevert ? { width: "auto", paddingInline: 8 } : undefined}
                    >
                      {enhancement.running ? <LoaderCircle size={16} className="animate-spin" /> : enhancement.canRevert ? <Undo2 size={16} /> : <Sparkles size={16} />}
                      {enhancement.running || enhancement.canRevert ? (
                        <span className="whitespace-nowrap text-xs">{t(enhancement.running ? "composer.enhancing" : "composer.enhance_undo")}</span>
                      ) : null}
                    </button>
                  </ComposerHoverTip>
                ) : null}
                <span className="sr-only" role="status" aria-live="polite">
                  {enhancement.running ? t("composer.enhancing") : enhancement.canRevert ? t("composer.enhance_undo") : ""}
                </span>
                <div className="relative shrink-0">
                  <ComposerToolbarFeatureButton
                    label={modelTriggerLabel}
                    tipLabel={modelTriggerTip}
                    invalid={showPleaseSelectModel}
                    collapsed={compactToolbar && !showPleaseSelectModel}
                    open={capabilityOpen && capabilityView === "model"}
                    unboundedLabel={modelToolbar.selected}
                    disabled={props.busy}
                    onClick={() => toggleCapabilityView("model")}
                    icon={<ComposerGlyphModel className="size-4" />}
                  />
                  {/* 模型目录随输入框预读，关闭只隐藏，不卸载后重新读取。 */}
                    <ModelSelect
                      key={`${accountIdForAsr}:${props.workspaceId}`}
                      panelOnly
                      deferPanelUntilReady
                      panelClassName={composerToolbarPanelClassName("right")}
                      open={capabilityOpen && capabilityView === "model"}
                      workspaceId={props.workspaceId}
                      value={props.selectedModel}
                      onOpenChange={(open) => {
                        if (!open) closeToolbarPanel();
                      }}
                      onChange={props.onModelChange}
                      disabled={props.busy}
                      triggerStatusLabel={
                        props.modelUnavailable && !props.modelPreparing
                          ? modelUnavailableLabel
                          : undefined
                      }
                      readiness={props.modelReadiness}
                      onReadinessRetry={props.onModelReadinessRetry}
                      onReadinessResolve={props.onModelReadinessResolve}
                      readinessResolveLabel={props.modelReadinessResolveLabel}
                      onConfigureModels={() => props.onOpenSettingsSection?.("models")}
                      allowAuto={props.allowAutoModel}
                    />
                </div>
                {props.busy ? (
                  <>
                    {escapeArmed && !compactToolbar ? (
                      <span className="self-center pr-1 text-[12px] font-medium text-gray-10">
                        {t("composer.escape_to_stop")}
                      </span>
                    ) : null}
                    {canSend ? (
                      <ComposerHoverTip
                        label={modelBlocksSend ? blockedSendHint : t("composer.queue_send")}
                        disabled={submitDisabled || modelBlocksSend}
                        open={sendHintOpen}
                        onOpenChange={setSendHintOpen}
                      >
                        <button
                          type="button"
                          disabled={submitDisabled || modelBlocksSend}
                          onClick={() => {
                            closeToolbarPanel();
                            void props.onQueue();
                          }}
                          aria-label={t("composer.queue_send")}
                          className={COMPOSER_SEND_BTN}
                        >
                          <img
                            src={COMPOSER_ICONS.send}
                            alt=""
                            decoding="async"
                            draggable={false}
                            className={submitDisabled || modelBlocksSend
                              ? `${COMPOSER_SEND_ICON} brightness-0 opacity-35`
                              : COMPOSER_SEND_ICON}
                          />
                        </button>
                      </ComposerHoverTip>
                    ) : (
                      <ComposerHoverTip label={t("composer.stop")}>
                        <button
                          type="button"
                          onClick={props.onStop}
                          aria-label={t("composer.stop")}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--mw-brand)] text-[color:var(--mw-brand)] transition-colors hover:bg-[color:var(--mw-brand-surface)]"
                        >
                          <Square size={10} fill="currentColor" />
                        </button>
                      </ComposerHoverTip>
                    )}
                  </>
                ) : (
                  <>
                    {COMPOSER_POLISH_ENABLED ? (
                      <ComposerHoverTip label={t("composer.polish")}>
                        <button
                          type="button"
                          disabled={!props.draft.trim() || submitDisabled || modelBlocksSend}
                          onClick={handlePolishDraft}
                          aria-label={t("composer.polish")}
                          className={COMPOSER_ACTION_BTN}
                        >
                          <Star size={15} strokeWidth={1.6} className="text-current" />
                        </button>
                      </ComposerHoverTip>
                    ) : null}
                    {COMPOSER_VOICE_INPUT_ENABLED ? (
                      <ComposerHoverTip
                        label={
                          !asr.configured
                            ? "请在设置 → 系统设置配置语音识别地址"
                            : asr.mode === "push" && voiceActive
                              ? "停止语音输入"
                              : "语音输入"
                        }
                      >
                        <button
                          type="button"
                          className={`${COMPOSER_ACTION_BTN}${
                            asr.mode === "push" && voiceActive
                              ? " text-[color:var(--mw-brand)]"
                              : ""
                          }${!asr.configured || continuousOn ? " cursor-not-allowed opacity-40" : ""}`}
                          onClick={togglePushVoice}
                          disabled={!asr.configured || continuousOn}
                          aria-label={
                            !asr.configured
                              ? "请在设置 → 系统设置配置语音识别地址"
                              : asr.mode === "push" && voiceActive
                                ? "停止语音输入"
                                : "语音输入"
                          }
                        >
                          <ComposerIconMask name="voice" className="size-[15px]" />
                        </button>
                      </ComposerHoverTip>
                    ) : null}
                    {/* 连续聆听（免点击语音）按钮暂时隐藏 — 见 toggleContinuousVoice。 */}
                    <ComposerHoverTip
                      label={modelBlocksSend ? blockedSendHint : t("composer.run_task")}
                      disabled={!sendEnabled}
                      open={sendHintOpen}
                      onOpenChange={setSendHintOpen}
                    >
                      <button
                        type="button"
                        disabled={!sendEnabled}
                        onClick={() => {
                          closeToolbarPanel();
                          void props.onSend();
                        }}
                        aria-label={t("composer.run_task")}
                        className={COMPOSER_SEND_BTN}
                      >
                        <img
                          src={COMPOSER_ICONS.send}
                          alt=""
                          decoding="async"
                          draggable={false}
                          className={
                            sendEnabled
                              ? COMPOSER_SEND_ICON
                              : `${COMPOSER_SEND_ICON} brightness-0 opacity-35`
                          }
                        />
                      </button>
                    </ComposerHoverTip>
                  </>
                )}
              </div>
            </div>
          </div>
          </div>
          {props.showInputMask ? (
            <div className="absolute inset-0 z-20 flex items-center justify-center rounded-[22px] bg-white/70 backdrop-blur-sm dark:bg-dls-surface/10">
              <button
                type="button"
                onClick={props.onInputMaskAction}
                className="h-10 w-[194px] rounded-lg bg-[image:var(--mw-message-linear-bg)] text-sm font-medium text-white transition-opacity hover:opacity-90"
              >
                {t("composer.back_to_main_session")}
              </button>
            </div>
          ) : null}
          </div>
          {props.bottomAccessory ? (
            <div className="flex items-center px-[25px] pb-2.5 pt-3 dark:-mx-[3px] dark:mb-[-3px] dark:rounded-b-[24px] dark:bg-[var(--mw-composer-inner)] dark:px-[28px] dark:pb-[13px]">
              {props.bottomAccessory}
            </div>
          ) : null}
        </div>}
      </div>
    </div>
  );
}
