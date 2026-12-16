import { ensureLingxiAuthorizedForSend } from "@/react-app/domains/knowledge/lingxi-auth-gate";
/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import composerRobotSrc from "@/assets/session/composer-robot.svg";

import type { Agent } from "@opencode-ai/sdk/v2/client";
import type {
  ComposerAttachment,
  ComposerDraft,
  ModelRef,
  SkillCard,
  SlashCommandOption,
} from "@/app/types";
import type { ConnectorWithStatus } from "@/react-app/domains/connectors/use-connector-registry";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";
import type { CatalogEntry as InternalCatalogEntry } from "@/react-app/domains/experts/tabs-connectors";
import { t } from "@/i18n";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ReactSessionComposer } from "@/react-app/domains/session/surface/composer/composer";
import { PermissionPicker, type PermissionMode } from "@/react-app/domains/session/surface/composer/permission-picker";
import {
  COMPOSER_DROPDOWN_PANEL_CHROME,
  COMPOSER_FOOTER_TRIGGER,
} from "@/react-app/design-system/composer-icons";
import { ComposerGlyphWorkspace } from "@/react-app/design-system/composer-toolbar-glyphs";
import { promptWithSkillTokens } from "@/react-app/domains/session/surface/composer/skill-tokens";
import { HomeWelcomeDialog } from "@/react-app/domains/session/surface/home-welcome-dialog";
import { WelcomeHero } from "@/react-app/domains/session/surface/welcome-hero";
import { TokenQuotaBar } from "@/react-app/domains/session/status/token-quota-bar";
import { buildComposerAttachments } from "@/react-app/domains/session/surface/composer/attachments";
import { applyPendingSkillsNow } from "@/react-app/domains/shared/apply-pending-skills";
import { useSkillApplicationState } from "@/react-app/domains/shared/skill-application-query";
import { globalSkillApplicationClient } from "@/react-app/domains/shared/skill-application-client";
import { buildComposerDraft } from "@/react-app/domains/session/surface/composer/build-draft";
import { encodeComposerMentionValue } from "@/react-app/domains/session/surface/composer/mention-encoding";
import {
  getComposerAttachments,
  getComposerDraft,
  getComposerMentions,
  getComposerPasteParts,
  getComposerSelectedToolIds,
  getComposerHasLinkedTools,
  getComposerSelectedKnowledgeBaseIds,
  type ComposerToolState,
  useComposerStateStore,
} from "@/react-app/domains/session/surface/composer-state-store";

/** Shared scope key for the not-yet-created "new task" draft. */
export const NEW_TASK_DRAFT_SCOPE = "new-task";

const HOME_ROBOT_CENTER = "85%";
// 正方形仅裁掉素材左右的透明留白；快捷操作按这一包围框避让。
const HOME_ROBOT_SIZE = 140;

export type WorkspaceOption = {
  id: string;
  name: string;
};

export type NewTaskDraftProps = {
  /**
   * 是否允许新手指引改侧栏/窗宽。
   * 冷启动若会 restore 上次会话，须为 false，避免闪过首页时把折叠侧栏打开。
   */
  guideChromeAllowed?: boolean;
  selectedModel: ModelRef;
  allowAutoModel: boolean;
  modelUnavailable: boolean;
  /** 模型不可用仅因为还在加载/重试中——显示「准备中」而非红色「已不可用」。 */
  modelPreparing?: boolean;
  modelReadiness?: WorkspaceModelReadinessSnapshot;
  onModelReadinessRetry?: () => void;
  onModelReadinessResolve?: () => void;
  modelReadinessResolveLabel?: string;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  /** 行为档位下拉展开：宿主据此触发一次运行时模型读回（见 composer 同名 prop）。 */
  onModelBehaviorOpenChange?: (open: boolean) => void;
  onModelChange: (model: ModelRef) => void;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  /** 权限档位 —— 首发消息创建 session 时随 `session.create` 一并写入。 */
  permissionMode: PermissionMode;
  onPermissionModeChange: (next: PermissionMode) => void;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<SlashCommandOption[]>;
  listSkills?: () => Promise<SkillCard[]>;
  /** Toggle a connector on/off from the picker dialog. */
  onToggleConnector?: (connector: ConnectorWithStatus, next: boolean) => void;
  /** 连接 / 断开内部连接器（暂无 MCP 服务，仅本地记录连接状态）。 */
  onToggleInternalConnector?: (entry: InternalCatalogEntry, next: boolean) => void;
  /** Navigate to the connector config page (/experts/connectors). */
  onNavigateToConnectors?: () => void;
  /** Navigate to the experts catalog (/experts) — 模式下拉「召唤其他专家」。 */
  onNavigateToExperts?: () => void;
  /** Navigate to 我的专家 (/experts/my) — 输入框浮层「召唤个人专家」。 */
  onNavigateToMyExperts?: () => void;
  searchFiles: (query: string) => Promise<string[]>;
  onOpenSettingsSection?: (
    section: "commands" | "skills" | "mcps" | "plugins" | "providers" | "models",
  ) => void;
  attachmentsEnabled: boolean;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
  busy: boolean;
  /** Create the session (in the target workspace) and send. Throws on failure. */
  onSend: (draft: ComposerDraft) => Promise<void>;
  workspaces: WorkspaceOption[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  /** 从条栏下拉发起「选择本地文件夹创建」——系统选择器,文件夹名即空间名。 */
  onAddWorkspaceByLocalFolder?: () => Promise<void> | void;
  /** 从条栏下拉发起「默认存储空间创建」——先弹名称输入框。 */
  onAddWorkspaceInDefaultStorage?: () => void;
  /** 默认存储位置可解析时才允许「默认存储空间创建」。 */
  canCreateInDefaultStorage?: boolean;
};

/**
 * Composer status strip — the row beneath the composer from the 中移信息设计规范
 * hi-fi 首页 (§组 118424): the active 工作空间 below the composer toolbar.
 * Aligned to the composer's max-w-[880px] center column.
 */
export function ComposerStatusStrip({
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onAddWorkspaceByLocalFolder,
  onAddWorkspaceInDefaultStorage,
  canCreateInDefaultStorage,
  permissionMode,
  onPermissionModeChange,
  permissionDisabled,
  permissionSlot,
  workspaceDisabled,
}: {
  workspaces: WorkspaceOption[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onAddWorkspaceByLocalFolder?: () => Promise<void> | void;
  onAddWorkspaceInDefaultStorage?: () => void;
  canCreateInDefaultStorage?: boolean;
  permissionMode?: PermissionMode;
  onPermissionModeChange?: (next: PermissionMode) => void;
  permissionDisabled?: boolean;
  /** 复用会话任务不允许更换所属空间：锁定工作空间选择。 */
  workspaceDisabled?: boolean;
  /** 替换首页权限下拉。自动化任务用固定的完全访问开关，不走确认弹窗。 */
  permissionSlot?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = workspaces.find((w) => w.id === selectedWorkspaceId);
  const label = selected?.name ?? "选工作空间";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter((w) => w.name.toLowerCase().includes(q));
  }, [workspaces, query]);

  // Reset the search box each time the panel closes so the next open starts clean.
  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  }, []);

  return (
    <div className="flex items-center gap-[27px]">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (workspaceDisabled) return;
          handleOpenChange(next);
        }}
      >
        <PopoverTrigger
          className={`${COMPOSER_FOOTER_TRIGGER} ${workspaceDisabled ? "cursor-not-allowed opacity-60" : ""}`}
          disabled={workspaceDisabled}
          aria-label={workspaceDisabled ? t("automation.modal.workspace_locked_reuse") : undefined}
          title={workspaceDisabled ? t("automation.modal.workspace_locked_reuse") : undefined}
        >
          <ComposerGlyphWorkspace className="size-4" />
          <span className="truncate">{label}</span>
          <ChevronDown size={16} strokeWidth={1.6} className="shrink-0 opacity-60" />
        </PopoverTrigger>
        {/* hi-fi 工作空间下拉：外 px-3 + 行 px-2 → 内容距边 20px（对齐模式下拉）。 */}
        <PopoverContent
          align="start"
          side="top"
          sideOffset={6}
          className={`w-[206px] gap-2 rounded-lg bg-[var(--mw-dropdown-surface)] px-3 py-2 ring-0 ${COMPOSER_DROPDOWN_PANEL_CHROME}`}
        >
          <div className="relative">
            <Search
              size={16}
              strokeWidth={1.6}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[color:var(--mw-gray-4)]"
            />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("workspace_list.search_placeholder")}
              className="h-[30px] w-full rounded-[4px] border border-[color:var(--mw-divider)] bg-transparent pl-8 pr-2 text-[12px] leading-5 text-[color:var(--mw-gray-1)] outline-none placeholder:text-[color:var(--mw-gray-4)] focus:border-[color:var(--mw-divider)] dark:border-[color:var(--mw-dropdown-field-border)] dark:text-dls-primary dark:focus:border-[color:var(--mw-dropdown-field-border)]"
            />
          </div>

          {onAddWorkspaceByLocalFolder ? (
            <button
              type="button"
              onClick={() => {
                handleOpenChange(false);
                void onAddWorkspaceByLocalFolder();
              }}
              className="flex h-8 w-full items-center rounded-[3px] px-2 text-left text-[14px] leading-[22px] text-[color:var(--mw-gray-1)] transition-colors hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:text-dls-primary"
            >
              <span className="truncate">{t("workspace_list.add_workspace_by_local_folder")}</span>
            </button>
          ) : null}
          {onAddWorkspaceInDefaultStorage ? (
            <button
              type="button"
              disabled={!canCreateInDefaultStorage}
              onClick={() => {
                handleOpenChange(false);
                onAddWorkspaceInDefaultStorage();
              }}
              className="flex h-8 w-full items-center rounded-[3px] px-2 text-left text-[14px] leading-[22px] text-[color:var(--mw-gray-1)] transition-colors hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] disabled:cursor-not-allowed disabled:opacity-50 dark:text-dls-primary"
            >
              <span className="truncate">{t("workspace_list.add_workspace_in_default_storage")}</span>
            </button>
          ) : null}

          <div className="flex max-h-[240px] flex-col overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="px-2 py-2 text-[12px] leading-5 text-[color:var(--mw-gray-4)]">
                {t("workspace_list.no_search_results")}
              </div>
            ) : (
              filtered.map((workspace) => {
                const isSelected = workspace.id === selectedWorkspaceId;
                return (
                  <button
                    key={workspace.id}
                    type="button"
                    onClick={() => {
                      onSelectWorkspace(workspace.id);
                      handleOpenChange(false);
                    }}
                    className={`flex h-8 w-full items-center gap-2 rounded-[3px] px-2 text-left text-[14px] leading-[22px] transition-colors ${
                      isSelected
                        ? "bg-[var(--mw-row-active-bg)] text-[color:var(--mw-brand)] dark:bg-[var(--mw-dropdown-row-selected)]"
                        : "text-[color:var(--mw-gray-1)] hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:text-dls-primary"
                    }`}
                  >
                    <ComposerGlyphWorkspace
                      className={`size-4 ${isSelected ? "" : "text-[color:var(--mw-gray-3)]"}`}
                    />
                    <span className="flex-1 truncate">{workspace.name}</span>
                    {isSelected ? (
                      <Check size={14} strokeWidth={2} className="shrink-0" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
      {permissionSlot ?? (
        <PermissionPicker
          variant="footer"
          value={permissionMode ?? "default"}
          onChange={onPermissionModeChange ?? (() => {})}
          disabled={permissionDisabled}
        />
      )}
    </div>
  );
}

/**
 * The "new task" landing surface — a composer that exists BEFORE any session is
 * created. Clicking 新建任务 lands here; the session is only created when the
 * user sends (see SessionRoute.handleSendNewTaskDraft), optionally falling back
 * to the single default workspace(收敛后即 ~/MobileWork). Mirrors SessionSurface's composer
 * state wiring but against the shared NEW_TASK_DRAFT_SCOPE key so the draft
 * survives the create-session navigation.
 */
export function NewTaskDraft(props: NewTaskDraftProps) {
  const scope = NEW_TASK_DRAFT_SCOPE;
  // 技能未生效标识：全局状态（见 shared/skill-application-query.ts），徽标挂在技能选择器上。
  const { pendingSkillIds: skillPendingIds } = useSkillApplicationState({
    client: globalSkillApplicationClient,
  });
  const homeScrollRef = useRef<HTMLDivElement | null>(null);
  // Tab 焦点触发的 scrollIntoView 会把首页顶出大空隙，锁住 scrollTop 抵消这次滚动。
  useEffect(() => {
    const scroller = homeScrollRef.current;
    if (!scroller) return;
    let lockedTop = scroller.scrollTop;
    let raf1 = 0;
    let raf2 = 0;
    const restore = () => {
      if (scroller.scrollTop !== lockedTop) scroller.scrollTop = lockedTop;
    };
    const onFocusIn = () => {
      lockedTop = scroller.scrollTop;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      // 双 rAF：覆盖浏览器在当前帧与下一帧的 scrollIntoView。
      raf1 = requestAnimationFrame(() => {
        restore();
        raf2 = requestAnimationFrame(() => {
          raf2 = 0;
          restore();
        });
      });
    };
    scroller.addEventListener("focusin", onFocusIn);
    return () => {
      scroller.removeEventListener("focusin", onFocusIn);
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, []);
  const draft = useComposerStateStore((state) => getComposerDraft(state, scope));
  const attachments = useComposerStateStore((state) => getComposerAttachments(state, scope));
  const mentions = useComposerStateStore((state) => getComposerMentions(state, scope));
  const pasteParts = useComposerStateStore((state) => getComposerPasteParts(state, scope));
  const selectedToolIds = useComposerStateStore((state) => getComposerSelectedToolIds(state, scope));
  const hasLinkedTools = useComposerStateStore((state) => getComposerHasLinkedTools(state, scope));
  const selectedKnowledgeBaseIds = useComposerStateStore((state) => getComposerSelectedKnowledgeBaseIds(state, scope));
  const setDraft = useComposerStateStore((state) => state.setDraft);
  const setAttachments = useComposerStateStore((state) => state.setAttachments);
  const setMentions = useComposerStateStore((state) => state.setMentions);
  const setPasteParts = useComposerStateStore((state) => state.setPasteParts);
  const toggleToolSelection = useComposerStateStore((state) => state.toggleToolSelection);
  const reconcileToolSelection = useComposerStateStore((state) => state.reconcileToolSelection);
  const toggleKnowledgeBaseSelection = useComposerStateStore((state) => state.toggleKnowledgeBaseSelection);

  const handleToggleTool = useCallback(
    (toolId: string, selected: boolean) => toggleToolSelection(scope, toolId, selected),
    [scope, toggleToolSelection],
  );
  const handleReconcileTools = useCallback(
    (tools: ComposerToolState[]) => reconcileToolSelection(scope, tools),
    [reconcileToolSelection, scope],
  );
  const handleToggleKnowledgeBase = useCallback(
    (knowledgeBaseId: string, selected: boolean) =>
      toggleKnowledgeBaseSelection(scope, knowledgeBaseId, selected),
    [scope, toggleKnowledgeBaseSelection],
  );

  const handleSend = useCallback(async (draftOverride?: string) => {
    if (props.busy || props.modelUnavailable) return;
    const snapshot = useComposerStateStore.getState().sessions[scope];
    if (!snapshot) return;
    const text = (draftOverride ?? snapshot.draft).trim();
    if (!text && snapshot.attachments.length === 0) return;
    // 选了灵犀知识库时先确认授权；取消即中止，输入框原样保留（尚未认领）。
    const isLingxiReady = await ensureLingxiAuthorizedForSend(
      getComposerSelectedKnowledgeBaseIds(useComposerStateStore.getState(), scope),
    );
    if (!isLingxiReady) return;
    const nextDraft = buildComposerDraft({ text, attachments: snapshot.attachments, mentions: snapshot.mentions, pasteParts: snapshot.pasteParts });
    // 认领（冻结内容 + 清空输入 + 失败回填）统一由首发 SendAttempt 负责。
    await props.onSend(nextDraft);
  }, [props, scope]);

  const handleAttachFiles = useCallback(
    (files: File[]) => {
      if (!props.attachmentsEnabled) return;
      if (!files.length) return;
      const next = buildComposerAttachments(files);
      setAttachments(scope, [...attachments, ...next]);
    },
    [attachments, props.attachmentsEnabled, scope, setAttachments],
  );

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      const target = attachments.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      setAttachments(scope, attachments.filter((item) => item.id !== id));
    },
    [attachments, scope, setAttachments],
  );

  const handleInsertMention = useCallback(
    (kind: "agent" | "file", value: string) => {
      setDraft(scope, draft.replace(/@([^\s@]*)$/, `@${encodeComposerMentionValue(value)} `));
      setMentions(scope, { ...mentions, [value]: kind });
    },
    [draft, mentions, scope, setDraft, setMentions],
  );

  const handleRemoveMention = useCallback(
    (value: string) => {
      const token = `@${encodeComposerMentionValue(value)}`;
      const next = draft.includes(`${token} `) ? draft.replace(`${token} `, "") : draft.replace(token, "");
      setDraft(scope, next);
      const nextMentions = { ...mentions };
      delete nextMentions[value];
      setMentions(scope, nextMentions);
    },
    [draft, mentions, scope, setDraft, setMentions],
  );

  const handlePasteText = useCallback(
    (text: string) => {
      const id = `paste-${Math.random().toString(36).slice(2)}`;
      const label = `${id.slice(-4)} · ${text.split(/\r?\n/).length} lines`;
      setPasteParts(scope, [...pasteParts, { id, label, text, lines: text.split(/\r?\n/).length }]);
      setDraft(scope, `${draft}[pasted text ${label}]`);
    },
    [draft, pasteParts, scope, setDraft, setPasteParts],
  );

  const handleExpandPastedText = useCallback(
    (id: string) => {
      const part = pasteParts.find((item) => item.id === id);
      if (!part) return;
      setDraft(scope, draft.replace(`[pasted text ${part.label}]`, part.text));
      setPasteParts(scope, pasteParts.filter((item) => item.id !== id));
    },
    [draft, pasteParts, scope, setDraft, setPasteParts],
  );

  const handleRemovePastedText = useCallback(
    (id: string) => {
      const target = pasteParts.find((item) => item.id === id);
      if (!target) return;
      setDraft(scope, draft.replace(`[pasted text ${target.label}]`, ""));
      setPasteParts(scope, pasteParts.filter((item) => item.id !== id));
    },
    [draft, pasteParts, scope, setDraft, setPasteParts],
  );

  const handleUnsupportedFileLinks = useCallback(
    (links: string[]) => {
      if (!links.length) return;
      setDraft(scope, `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${links.join("\n")}`);
    },
    [draft, scope, setDraft],
  );

  const statusLabel = useMemo(
    () => (props.modelUnavailable ? "" : t("status.connected")),
    [props.modelUnavailable],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      <HomeWelcomeDialog guideChromeAllowed={props.guideChromeAllowed === true} />
      {/* 左右留白随窗口宽度变化；操作区最大 990px，达到上限后只增加留白，整块垂直居中。 */}
      <div
        ref={homeScrollRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[var(--mw-home-inline-padding)] py-6"
      >
        <div className="my-auto flex w-full flex-col">
          <div
            className="mx-auto flex w-full max-w-[990px] flex-col items-stretch"
          >
        <WelcomeHero
          className="w-full"
          actionsMaxWidth={`calc(${HOME_ROBOT_CENTER} - ${HOME_ROBOT_SIZE / 2 + 12}px)`}
          onSelectAgent={props.onSelectAgent}
          onPickPrompt={(prompt, skills, files) => {
            setDraft(scope, promptWithSkillTokens(prompt, skills));
            if (files?.length) handleAttachFiles(files);
          }}
        />
        <div className="mt-3.5 relative w-full">
          <TokenQuotaBar providerId={props.selectedModel.providerID} />
          <ReactSessionComposer
            composerScope={scope}
            skillPendingNames={skillPendingIds}
            onApplyPendingSkill={() => applyPendingSkillsNow()}
            draft={draft}
            mentions={mentions}
            onDraftChange={(value) => setDraft(scope, value)}
            onSend={handleSend}
            onQueue={handleSend}
            onStop={() => {}}
            busy={props.busy}
            disabled={props.busy}
            modelUnavailable={props.modelUnavailable}
            modelPreparing={props.modelPreparing}
            permissionMode={props.permissionMode}
            onPermissionModeChange={props.onPermissionModeChange}
            modelReadiness={props.modelReadiness}
            onModelReadinessRetry={props.onModelReadinessRetry}
            onModelReadinessResolve={props.onModelReadinessResolve}
            modelReadinessResolveLabel={props.modelReadinessResolveLabel}
            statusLabel={statusLabel}
            modelPickerOpen={props.modelPickerOpen}
            selectedModel={props.selectedModel}
            allowAutoModel={props.allowAutoModel}
            onModelPickerOpenChange={props.onModelPickerOpenChange}
            onModelBehaviorOpenChange={props.onModelBehaviorOpenChange}
            onModelChange={props.onModelChange}
            workspaceId={props.selectedWorkspaceId}
            selectedToolIds={selectedToolIds}
            hasLinkedTools={hasLinkedTools}
            onToggleTool={handleToggleTool}
            onReconcileTools={handleReconcileTools}
            selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
            onToggleKnowledgeBase={handleToggleKnowledgeBase}
            attachments={attachments}
            onAttachFiles={handleAttachFiles}
            onRemoveAttachment={handleRemoveAttachment}
            attachmentsEnabled={props.attachmentsEnabled}
            attachmentsDisabledReason={null}
            modelVariantLabel={props.modelVariantLabel}
            modelVariant={props.modelVariant}
            modelBehaviorOptions={props.modelBehaviorOptions}
            onModelVariantChange={props.onModelVariantChange}
            agentLabel={props.agentLabel}
            selectedAgent={props.selectedAgent}
            activeLeadSessionId={null}
            activeLeadWorkspaceId={null}
            listAgents={props.listAgents}
            onSelectAgent={props.onSelectAgent}
            hiddenWorkModes={["ask"]}
            listCommands={props.listCommands}
            listSkills={props.listSkills}
            onToggleConnector={props.onToggleConnector}
            onToggleInternalConnector={props.onToggleInternalConnector}
            onNavigateToConnectors={props.onNavigateToConnectors}
            onNavigateToExperts={props.onNavigateToExperts}
            onNavigateToMyExperts={props.onNavigateToMyExperts}
            onOpenSettingsSection={props.onOpenSettingsSection}
            recentFiles={[]}
            searchFiles={props.searchFiles}
            onInsertMention={handleInsertMention}
            onRemoveMention={handleRemoveMention}
            onPasteText={handlePasteText}
            onUnsupportedFileLinks={handleUnsupportedFileLinks}
            pastedText={pasteParts}
            onExpandPastedText={handleExpandPastedText}
            onRemovePastedText={handleRemovePastedText}
            isRemoteWorkspace={props.isRemoteWorkspace}
            isSandboxWorkspace={props.isSandboxWorkspace}
            draftScopeKey={NEW_TASK_DRAFT_SCOPE}
            surfaceTransparent
            flushGutter
            homeChrome
            backgroundDecoration={
              <img
                src={composerRobotSrc}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="pointer-events-none absolute top-[22px] -z-10 max-w-none -translate-x-1/2 -translate-y-full select-none object-cover"
                style={{ left: HOME_ROBOT_CENTER, width: HOME_ROBOT_SIZE, height: HOME_ROBOT_SIZE }}
              />
            }
            contentMaxWidthClassName="w-full max-w-none"
            bottomAccessory={
              <ComposerStatusStrip
                workspaces={props.workspaces}
                selectedWorkspaceId={props.selectedWorkspaceId}
                onSelectWorkspace={props.onSelectWorkspace}
                onAddWorkspaceByLocalFolder={props.onAddWorkspaceByLocalFolder}
                onAddWorkspaceInDefaultStorage={props.onAddWorkspaceInDefaultStorage}
                canCreateInDefaultStorage={props.canCreateInDefaultStorage}
                permissionMode={props.permissionMode}
                onPermissionModeChange={props.onPermissionModeChange}
                permissionDisabled={props.busy}
              />
            }
          />
        </div>
          </div>
        </div>
      </div>
    </div>
  );
}
