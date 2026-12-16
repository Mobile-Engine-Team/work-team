import { resolveAutomationJobId } from "./automation-job-id";
/** @jsxImportSource react */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { TriangleAlert, ChevronDown, ChevronUp, AlarmClock, CircleAlert, Check, X, CircleHelp } from "lucide-react";
import { AUTO_MODEL_REF, isAutoModelRef } from "@openwork/mobilework-paths/constants";

import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { ModelSelect } from "@/components/model-select";
import type { ModelRef, SkillCard } from "@/app/types";
import { t } from "@/i18n";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { TimePicker } from "@/components/ui/time-picker";
import { useAccountId } from "../auth/auth-provider";
import { refreshWorkspaceModelsIfStale } from "../shared/refresh-workspace-models";
import {
  workspaceModelsInvalidatedEvent,
  workspaceModelsInvalidationApplies,
  type WorkspaceModelsInvalidatedDetail,
} from "@/app/lib/provider-events";
import { ModelFeatureTooltipContent } from "../shared/model-feature-tooltip-content";
import { listDisabledCustomProviderIds, selectedModelLabel } from "../shared/model-picker-options";
import {
  automationSelectableModelValues,
  automationSelectedModelOffShelf,
} from "./automation-model-availability";
import { intervalExecutionsFitRange } from "./interval-schedule";
import { isJobExpired } from "./job-schedule";
import {
  listAutomationJobs,
  listModels,
  saveAutomationJob,
  type AutomationJob,
} from "../auth/mobilework-client";
import { validateAutomationTaskCountLimits, type AutomationTaskCountViolation } from "./task-count-limits";
import type { ConnectorPreset } from "../shared/builtin-presets";
import {
  buildVisibleSessionSkillDisplayState,
  readExpertSkillDisplayState,
} from "../shared/skill-display-names";
import { useExpertAssets } from "../experts/use-expert-assets";
import { Field, ModalShell } from "../shared/modal-shell";
import { ToolPicker } from "../session/surface/composer/tool-picker";
import { SkillPickerDialog } from "../session/surface/composer/skill-picker-dialog";
import { PermissionPicker } from "../session/surface/composer/permission-picker";
import { ExpertPickerPanel, SelectedExpertToolbarIcon } from "../session/surface/composer/composer";
import { SkillPickerIcon } from "../session/surface/composer/skill-picker-icon";
import {
  getSkillPickerChipIconVisual,
  getSkillPickerDisplayName,
} from "../session/surface/composer/skill-picker-dialog.presentation";
import { composerToolbarModelLabel } from "../session/surface/composer/toolbar-label";
import { ComposerStatusStrip } from "../session/chat/new-task-draft";
import {
  COMPOSER_TOOLBAR_FEATURE,
  COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT,
  COMPOSER_TOOLBAR_FEATURE_IDLE,
  COMPOSER_TOOLBAR_FLOATING_PANEL,
} from "@/react-app/design-system/composer-icons";
import {
  ComposerGlyphExpert,
  ComposerGlyphModel,
  ComposerGlyphSkill,
  ComposerGlyphTool,
} from "@/react-app/design-system/composer-toolbar-glyphs";
import { PendingConfigBadge } from "@/react-app/domains/shared/pending-config-badge";
import { applyPendingSkillsNow } from "@/react-app/domains/shared/apply-pending-skills";
import {
  isPendingSelectionBlocked,
  PENDING_ITEM_BLOCKED_CLASS,
} from "@/react-app/domains/shared/pending-config-selectable";
import {
  filterAvailableRecentExperts,
  type PendingExpert,
} from "../experts/expert-handoff";
import {
  buildExpertPickerRecent,
  catalogEntryToPendingExpert,
  expertCatalogIdentityKeys,
} from "../experts/expert-catalog-view";
import { useExpertCatalog } from "../experts/use-expert-catalog";
import { useRecentExpertsAvailability } from "../experts/use-recent-experts-availability";
import {
  DIGITAL_EMPLOYEES_EVENT,
  getInstalledDigitalEmployees,
  markDigitalEmployeeSummoned,
} from "../staff/staff-installed-store";
import { stageAutomationExpertPick } from "./automation-expert-pick-handoff";
import {
  AUTOMATION_RECENT_EXPERTS_EVENT,
  getAutomationRecentExperts,
  pushAutomationRecentExpert,
} from "./automation-recent-experts";
import { isPendingSkill, useSkillApplicationState } from "@/react-app/domains/shared/skill-application-query";
import { globalSkillApplicationClient } from "@/react-app/domains/shared/skill-application-client";
import {
  connectorSecretsReady,
  useConnectorRegistry,
  type ConnectorWithStatus,
} from "../connectors/use-connector-registry";
import { fetchConnectorAssetPreset } from "../connectors/use-connector-assets";
import { formatMobileWorkError, resolveMobileWorkConnectorError } from "../shared/errors/mobilework-error";
import { McpKeyModal } from "../connectors/mcp-key-modal";
import type { CatalogEntry } from "../experts/tabs-connectors";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { selectActiveWorkspace } from "@/react-app/kernel/selectors";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { resolveWorkspaceEndpoint, workspaceOpencodeAuth } from "@/app/lib/workspace-endpoint";
import { createClient } from "@/app/lib/opencode";
import { isOpencodeZenModelValue } from "@/app/utils/providers";
import { readStoredWorkspaceOrDefaultModel } from "@/react-app/kernel/model-config";
import { ensureProviderListQuery, getConnectedProviderItems } from "../connections/provider-list-query";
import { getReactQueryClient } from "@/react-app/infra/query-client";

const AUTOMATION_CONNECTOR_SCOPE = "__automation__";

type ModelOption = {
  value: string;
  label: string;
  provider: string;
  providerID: string;
  modelID: string;
  featureDescription?: string;
};

/** 召唤专家下拉项（承载 job.expertSummon 所需的全部字段 + 门控状态）。 */
type ExpertOpt = {
  id: string;
  label: string;
  kind: NonNullable<AutomationJob["expertSummon"]>["kind"];
  prompt?: string;
  assetId?: string;
  packageVersion?: string;
  disabled?: boolean;
  disabledReason?: string;
};

function expertOptFromSummon(summon: AutomationJob["expertSummon"] | undefined): ExpertOpt | null {
  if (!summon?.id) return null;
  return {
    id: summon.id,
    label: summon.label?.trim() || summon.id,
    kind: summon.kind,
    ...(summon.prompt ? { prompt: summon.prompt } : {}),
    ...(summon.assetId ? { assetId: summon.assetId } : {}),
    ...(summon.packageVersion ? { packageVersion: summon.packageVersion } : {}),
  };
}

function expertSummonKindFromPreset(preset: PendingExpert): ExpertOpt["kind"] {
  if (preset.kind === "team") return "team";
  if (preset.kind === "staff") return "staff";
  return "asset";
}

type FreqKind = "cycle" | "interval" | "once";
type CycleEvery = "daily" | "weekly" | "biweekly" | "monthly" | "statutory";

function epochToDateString(ts: number | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Build an ISO date+time string from separate date(YYYY-MM-DD) and time(HH:MM) strings. */
function combineDateTime(dateStr: string, timeStr: string): string {
  if (!dateStr) return "";
  const t = timeStr || "00:00";
  return new Date(`${dateStr}T${t}:00`).toISOString();
}

function clockToMinute(value: string, allowDayEnd = false): number | undefined {
  const [hourText, minuteText] = value.split(":");
  const hour = parseInt(hourText ?? "", 10);
  const minute = parseInt(minuteText ?? "", 10);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return undefined;
  if (allowDayEnd && hour === 24 && minute === 0) return 1440;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return hour * 60 + minute;
}

function minuteToClock(minute: number | undefined, fallback: string): string {
  if (typeof minute !== "number" || !Number.isInteger(minute)) return fallback;
  if (minute === 1440) return "24:00";
  if (minute < 0 || minute >= 1440) return fallback;
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}
function splitDateTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: "", time: "" };
  return {
    date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
  };
}

function restoreCronUI(job: AutomationJob | null) {
  // Interval jobs schedule in hours. Older minute/day values round to at least 1 hour.
  if (job?.scheduleKind === "interval" && typeof job.intervalMs === "number" && job.intervalMs > 0) {
    return { freq: "interval" as FreqKind, intervalEvery: String(Math.max(1, Math.round(job.intervalMs / 3_600_000))) };
  }
  if (!job?.cron) return;
  const fields = job.cron.trim().split(/\s+/);
  if (fields.length !== 5) return;
  const [minute, hour, dom, mon, dow] = fields;

  const h = hour.padStart(2, "0");
  const m = minute.padStart(2, "0");

  if (minute.startsWith("*/")) return { freq: "interval" as FreqKind, intervalEvery: String(Math.max(1, Math.round(Number(minute.slice(2)) / 60))) };
  if (hour.startsWith("*/")) return { freq: "interval" as FreqKind, intervalEvery: hour.slice(2) };

  if (job.cycleEvery === "statutory") return { freq: "cycle" as FreqKind, cycleEvery: "statutory" as const, time: `${h}:${m}` };
  if (job.cycleEvery === "biweekly") return { freq: "cycle" as FreqKind, cycleEvery: "biweekly" as const, weekdays: dow === "*" ? [] : dow.split(",").map((s) => s.trim()).filter(Boolean), time: `${h}:${m}` };
  if (dow !== "*" && dom === "*" && mon === "*") return { freq: "cycle" as FreqKind, cycleEvery: "weekly" as const, weekdays: dow.split(",").map((s) => s.trim()).filter(Boolean), time: `${h}:${m}` };
  // 每月 = 几号（dom）；旧版误把「每月」存成选月份（mon），编辑时回退到 1 日以免无法打开。
  if (dom !== "*" && mon === "*") return { freq: "cycle" as FreqKind, cycleEvery: "monthly" as const, monthDays: dom.split(",").map((s) => s.trim()).filter(Boolean), time: `${h}:${m}` };
  if (mon !== "*" && dom === "*") return { freq: "cycle" as FreqKind, cycleEvery: "monthly" as const, monthDays: ["1"], time: `${h}:${m}` };

  return { freq: "cycle" as FreqKind, cycleEvery: "daily" as const, time: `${h}:${m}` };
}

/** Pill-chip trigger used inside the 任务指令 box (容器118153/118154/118155). */
const chipTriggerClass =
  "flex items-center gap-1.5 rounded-2xl border border-[var(--mw-dialog-chip-border)] bg-[var(--mw-dialog-chip-bg)] px-3 py-1 text-sm text-[var(--mw-dialog-chip-fg)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]";

/** Select-like trigger for Dropdown — matches dialogFieldClass visual style. */
const selectTriggerClass =
  "flex w-full items-center justify-between rounded-md border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-field-bg)] px-3 py-1 text-sm text-[var(--mw-gray-1)] transition-colors hover:border-[var(--mw-brand)]";

const dialogFieldClass =
  "w-full rounded-md border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-field-bg)] px-3 py-1 text-sm text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-3)] focus:border-[var(--mw-brand)]";

const dialogPickerClass =
  "!border-[var(--mw-dialog-field-border)] !bg-[var(--mw-dialog-field-bg)] focus-visible:!ring-0";

/** Small popover dropdown anchored to a trigger; closes on outside click. */
function Dropdown({
  open,
  onOpenChange,
  trigger,
  children,
  align = "left",
  placement = "top",
  width,
  triggerClassName = chipTriggerClass,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: "left" | "right";
  placement?: "top" | "bottom";
  /** number = px；也支持字符串如 "60%"、"240px"、"20rem" */
  width?: number | string;
  triggerClassName?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOpenChange(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [open, onOpenChange]);
  const resolvedWidth: React.CSSProperties["width"] = (() => {
    const v = width ?? 200;
    return typeof v === "number" ? v : v;
  })();
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => onOpenChange(!open)} className={triggerClassName}>
        {trigger}
        <ChevronDown className="size-3.5 text-[var(--mw-gray-4)]" />
      </button>
      {open ? (
        <div
          className={`absolute z-50 max-h-64 overflow-auto rounded-md border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-surface)] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)] ${align === "right" ? "right-0" : "left-0"} ${placement === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}
          style={{ width: resolvedWidth }}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function ToolbarMenu({
  open,
  onOpenChange,
  label,
  icon,
  linkedDot = false,
  panelClassName,
  panelWidth,
  pin = "trigger",
  boundsRef,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  icon: ReactNode;
  linkedDot?: boolean;
  panelClassName?: string;
  panelWidth: number;
  /** trigger：对齐按钮左缘；trigger-end：右缘对齐按钮，面板向左展开；bounds：对齐指令卡片左缘。 */
  pin?: "trigger" | "trigger-end" | "bounds";
  boundsRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const bounds = boundsRef?.current?.getBoundingClientRect();
      const margin = 8;
      const minLeft = bounds?.left ?? margin;
      const maxRight = (bounds?.right ?? window.innerWidth) - margin;
      let left = pin === "bounds"
        ? minLeft
        : pin === "trigger-end"
          ? rect.right - panelWidth
          : rect.left;
      if (left + panelWidth > maxRight) left = Math.max(minLeft, maxRight - panelWidth);
      if (left < minLeft) left = minLeft;
      setBox({
        left,
        bottom: window.innerHeight - rect.top + 6,
        maxHeight: Math.min(325, Math.max(120, rect.top - 12)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, panelWidth, pin, boundsRef]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [open, onOpenChange]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className={`group ${COMPOSER_TOOLBAR_FEATURE} ${open ? COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT : COMPOSER_TOOLBAR_FEATURE_IDLE}`}
      >
        {icon}
        <span className="min-w-0 max-w-44 truncate">{label}</span>
        {linkedDot ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--mw-success)]" /> : null}
        <ChevronDown size={16} className={`shrink-0 ${open ? "" : "text-[var(--mw-gray-3)] group-hover:text-[var(--mw-brand)]"}`} />
      </button>
      {open && box
        ? createPortal(
            <div
              ref={panelRef}
              style={{ position: "fixed", left: box.left, bottom: box.bottom, zIndex: 80 }}
              className="overflow-visible"
            >
              <div
                style={{ maxHeight: box.maxHeight }}
                className={`${COMPOSER_TOOLBAR_FLOATING_PANEL} !static !mb-0 flex max-h-[325px] flex-col overflow-hidden [&>*]:min-h-0 [&>*]:flex-1 [&>*]:overflow-hidden [&>*]:!border-0 [&>*]:!shadow-[none] ${panelClassName ?? ""}`}
              >
                {children}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function jobModelToRef(model: string): ModelRef {
  const trimmed = model.trim();
  if (!trimmed) return { providerID: AUTO_MODEL_REF.providerID, modelID: AUTO_MODEL_REF.modelID };
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return { providerID: "", modelID: trimmed };
  return { providerID: trimmed.slice(0, slash), modelID: trimmed.slice(slash + 1) };
}

function AutomationSkillChip({
  name,
  displayName,
  displayIcon,
  iconDownloadUrl,
  index,
  onRemove,
}: {
  name: string;
  displayName?: string;
  displayIcon?: string;
  iconDownloadUrl?: string;
  index: number;
  onRemove: (name: string) => void;
}) {
  const visual = getSkillPickerChipIconVisual({ displayIcon, iconDownloadUrl }, index);
  // 与首页 ComposerSkillNode 同为 inline-flex，才能和正文同一行内流、换行贴左。
  return (
    <span className="group mx-0.5 inline-flex items-center gap-1 rounded-[4px] border border-violet-6/35 bg-violet-3/20 py-0.5 pl-1.5 pr-2 align-middle text-xs font-medium text-violet-11">
      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
        <span className="flex group-hover:hidden">
          <SkillPickerIcon
            name={name}
            displayName={displayName}
            displayIcon={displayIcon}
            iconDownloadUrl={iconDownloadUrl}
            size="sm"
            toneClassName={visual.toneClassName}
          />
        </span>
        <button
          type="button"
          aria-label="移除技能"
          className="hidden h-4 w-4 items-center justify-center group-hover:flex"
          onClick={() => onRemove(name)}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </span>
      <span className="max-w-[220px] truncate">{getSkillPickerDisplayName(name, displayName)}</span>
    </span>
  );
}

function focusPromptCaret(node: HTMLElement) {
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function AutomationPromptEditor({
  value,
  placeholder,
  caretToken,
  onChange,
}: {
  value: string;
  placeholder: string;
  caretToken: number;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || document.activeElement === node) return;
    if ((node.textContent ?? "") !== value) node.textContent = value;
  }, [value]);
  // 仅在用户点选/编辑会话框时出光标（caretToken 递增），不在弹窗打开时自动聚焦。
  useEffect(() => {
    if (caretToken === 0) return;
    const node = ref.current;
    if (!node) return;
    focusPromptCaret(node);
  }, [caretToken]);
  const showPlaceholder = placeholder.length > 0 && value.length === 0;
  return (
    <>
      {/* 浮层 placeholder，不用 empty:before，避免聚焦后挡住 caret。 */}
      {showPlaceholder ? (
        <span
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 text-sm leading-[22px] text-[var(--mw-gray-4)]"
        >
          {placeholder}
        </span>
      ) : null}
      <span
        ref={ref}
        role="textbox"
        aria-multiline="true"
        aria-placeholder={placeholder || undefined}
        contentEditable
        suppressContentEditableWarning
        // 必须是 inline（不能是 block/inline-block/flex 项），换行才回到容器左缘，与首页会话框一致。
        className="relative z-[1] inline min-w-[1px] whitespace-pre-wrap break-words text-sm leading-[22px] text-[var(--mw-gray-1)] caret-[var(--mw-gray-1)] outline-none"
        onInput={(event) => onChange(event.currentTarget.textContent ?? "")}
      />
    </>
  );
}

function DropdownItem({
  active,
  onClick,
  children,
  featureDescription,
  pending,
  onApplyPending,
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  featureDescription?: string;
  /** 未生效：行禁用（不可新选中，已选中的仍可取消）+ 「未生效」徽标（hover 有「立即生效」）。 */
  pending?: boolean;
  onApplyPending?: () => void | Promise<void>;
}) {
  return (
    <Tooltip disabled={!featureDescription}>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-disabled={pending || undefined}
            onClick={onClick}
            className={`flex w-full items-center justify-between gap-2 rounded-[3px] px-2.5 py-1.5 text-left text-sm text-[var(--mw-gray-1)] transition-colors ${
              pending
                ? PENDING_ITEM_BLOCKED_CLASS
                : active
                  ? // 浅色沿用品牌浅底；深色对齐会话框下拉选中行 #2C4056。
                    "bg-[#E5F3FF] text-[var(--mw-brand)] dark:bg-[var(--mw-dropdown-row-selected)] dark:text-[var(--mw-gray-1)]"
                  : "hover:bg-[var(--mw-gray-9)] dark:hover:bg-[var(--mw-dropdown-row-hover)]"
            }`}
          />
        }
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate">{children}</span>
          {pending ? <PendingConfigBadge kind="skill" onApplyNow={onApplyPending} /> : null}
        </span>
        {active ? <Check className="size-3.5 shrink-0 text-[var(--mw-brand)]" /> : null}
      </TooltipTrigger>
      {featureDescription ? (
        <ModelFeatureTooltipContent>
          {featureDescription}
        </ModelFeatureTooltipContent>
      ) : null}
    </Tooltip>
  );
}

/** 高保 Alert 警告（791:54993）文案中的数字用 500 字重：「最多可创建 **10** 条任务」。 */
function renderDigitsMedium(text: string): ReactNode[] {
  return text.split(/(\d+)/).map((segment, index) =>
    /^\d+$/.test(segment) ? (
      <span key={index} className="font-medium">{segment}</span>
    ) : (
      segment
    ),
  );
}

/** cron dow 顺序: 0=星期日, 1=星期一, …, 6=星期六。UI 按 星期一~星期日 排列（设计稿顺序）。 */
const WEEKDAY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "1", label: t("automation.modal.weekday_full_mon") },
  { value: "2", label: t("automation.modal.weekday_full_tue") },
  { value: "3", label: t("automation.modal.weekday_full_wed") },
  { value: "4", label: t("automation.modal.weekday_full_thu") },
  { value: "5", label: t("automation.modal.weekday_full_fri") },
  { value: "6", label: t("automation.modal.weekday_full_sat") },
  { value: "0", label: t("automation.modal.weekday_full_sun") },
];

/** 面板底与会话框下拉同源：浅色 dialog 白底，深色 `--mw-dropdown-surface`（#444548）。 */
const SCHEDULE_MULTI_PANEL_CLASS =
  "w-[161px] overflow-auto rounded-md border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-surface)] p-1 shadow-[0_8px_10px_1px_rgba(0,0,0,0.06),0_5px_5px_-3px_rgba(0,0,0,0.1),0_3px_14px_2px_rgba(0,0,0,0.05)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]";

/** 仅每月几号面板的固定可视高度（约 6 行）；每周等短列表不传，按内容撑开。 */
const MONTH_DAY_PANEL_HEIGHT_PX = 370;

/**
 * 执行时间多选面板：portal 到 body 向上展开，避开弹窗 body 的 overflow-auto 裁切
 * （每月 1–31 日列表尤甚，absolute bottom-full 会被对话框顶边削掉）。
 */
function ScheduleMultiSelectPanel({
  open,
  onOpenChange,
  triggerRef,
  fixedHeightPx,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  /** 传入则固定高度并内部滚动；不传则高度随内容（仍受上方可用空间 maxHeight 限制）。 */
  fixedHeightPx?: number;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; bottom: number; height?: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const margin = 8;
      const available = Math.max(120, rect.top - margin);
      setBox({
        left: Math.min(Math.max(margin, rect.left), window.innerWidth - 161 - margin),
        bottom: window.innerHeight - rect.top + 6,
        maxHeight: available,
        ...(typeof fixedHeightPx === "number"
          ? { height: Math.min(fixedHeightPx, available) }
          : {}),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, triggerRef, fixedHeightPx]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [open, onOpenChange, triggerRef]);

  if (!open || !box) return null;
  return createPortal(
    <div
      ref={panelRef}
      style={{
        position: "fixed",
        left: box.left,
        bottom: box.bottom,
        zIndex: 80,
        maxHeight: box.maxHeight,
        ...(typeof box.height === "number" ? { height: box.height } : {}),
      }}
      className={SCHEDULE_MULTI_PANEL_CLASS}
    >
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>,
    document.body,
  );
}

function ScheduleCheckOption({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`flex h-[34px] w-full items-center gap-2 rounded-[3px] px-3 py-1.5 text-left text-sm transition-colors ${
        checked
          ? // 浅色稿 367:51870 品牌浅蓝底；深色对齐会话框下拉：选中行 #2C4056、字 Gray1。
            "bg-[#E5F3FF] text-[var(--mw-brand)] dark:bg-[var(--mw-dropdown-row-selected)] dark:text-[var(--mw-gray-1)]"
          : "text-[var(--mw-gray-2)] hover:bg-[var(--mw-gray-9)] dark:text-[var(--mw-gray-1)] dark:hover:bg-[var(--mw-dropdown-row-hover)]"
      }`}
    >
      <span
        className={`flex size-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
          checked
            ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]"
            : // 深色面板是 #444548，field-border 同色会导致空勾选框「消失」；描边抬到 #525256。
              "border-[var(--mw-gray-6)] bg-transparent dark:border-[var(--mw-dropdown-field-border)]"
        }`}
      >
        {checked ? <Check className="size-3 text-white" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

/** 每周多选 — 中移信息设计规范 367:51870 Select 多选样式。 */
function WeekdayMultiSelect({
  open,
  onOpenChange,
  weekdays,
  onToggle,
  showTwo = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  weekdays: string[];
  onToggle: (value: string) => void;
  /** 每双周：展示两个完整星期名，框宽固定，不参与右侧时间框的伸缩。 */
  showTwo?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  const displayText = useMemo(() => {
    if (weekdays.length === 0) return t("automation.modal.weekday_select");
    const labels = WEEKDAY_OPTIONS.filter((o) => weekdays.includes(o.value)).map((o) => o.label);
    if (labels.length === 0) return t("automation.modal.weekday_select");
    if (showTwo) {
      if (labels.length <= 2) return labels.join("、");
      return `${labels.slice(0, 2).join("、")}…`;
    }
    const joined = labels.join("、");
    return joined.length > 6 ? `${joined.slice(0, 6)}…` : joined;
  }, [showTwo, weekdays]);

  return (
    <div className="relative shrink-0" style={showTwo ? { width: 160, flexShrink: 0 } : undefined}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        className={`flex h-8 w-[160px] shrink-0 items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm transition-colors ${
          open
            ? "border-[var(--mw-brand)] ring-[3px] ring-[#D9E1FF]"
            : "border-[var(--mw-dialog-field-border)] hover:border-[var(--mw-brand)]"
        } bg-[var(--mw-dialog-field-bg)] text-[var(--mw-gray-1)]`}
      >
        <span className="min-w-0 flex-1 truncate text-left">{displayText}</span>
        {open ? <ChevronUp className="size-4 shrink-0 text-[var(--mw-gray-4)]" /> : <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)]" />}
      </button>
      <ScheduleMultiSelectPanel open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
        {WEEKDAY_OPTIONS.map((opt) => (
          <ScheduleCheckOption
            key={opt.value}
            checked={weekdays.includes(opt.value)}
            label={opt.label}
            onToggle={() => onToggle(opt.value)}
          />
        ))}
      </ScheduleMultiSelectPanel>
    </div>
  );
}

/** 每月多选日期(1-31 日) — 与每周多选同视觉风格。 */
const MONTH_DAY_OPTIONS: Array<{ value: string; label: string }> = Array.from(
  { length: 31 },
  (_, i) => ({ value: String(i + 1), label: t("automation.modal.monthday_n", { n: i + 1 }) }),
);

function MonthDayMultiSelect({
  open,
  onOpenChange,
  monthDays,
  onToggle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  monthDays: string[];
  onToggle: (value: string) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  const displayText = useMemo(() => {
    if (monthDays.length === 0) return t("automation.modal.monthday_select");
    const labels = MONTH_DAY_OPTIONS.filter((o) => monthDays.includes(o.value)).map((o) => o.label);
    if (labels.length === 0) return t("automation.modal.monthday_select");
    const joined = labels.join("、");
    return joined.length > 6 ? `${joined.slice(0, 6)}…` : joined;
  }, [monthDays]);

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        className={`flex h-8 w-[160px] shrink-0 items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm transition-colors ${
          open
            ? "border-[var(--mw-brand)] ring-[3px] ring-[#D9E1FF]"
            : "border-[var(--mw-dialog-field-border)] hover:border-[var(--mw-brand)]"
        } bg-[var(--mw-dialog-field-bg)] text-[var(--mw-gray-1)]`}
      >
        <span className="min-w-0 flex-1 truncate text-left">{displayText}</span>
        {open ? <ChevronUp className="size-4 shrink-0 text-[var(--mw-gray-4)]" /> : <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)]" />}
      </button>
      <ScheduleMultiSelectPanel
        open={open}
        onOpenChange={onOpenChange}
        triggerRef={triggerRef}
        fixedHeightPx={MONTH_DAY_PANEL_HEIGHT_PX}
      >
        {MONTH_DAY_OPTIONS.map((opt) => (
          <ScheduleCheckOption
            key={opt.value}
            checked={monthDays.includes(opt.value)}
            label={opt.label}
            onToggle={() => onToggle(opt.value)}
          />
        ))}
      </ScheduleMultiSelectPanel>
    </div>
  );
}

/** Create / template-prefilled automation job — styled per the 中移信息设计规范
 * 「添加自动化任务」hi-fi (576px dialog). */
export function CreateAutomationModal({
  prefill,
  onClose,
  onSaved,
}: {
  prefill: Partial<AutomationJob> | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const accountId = useAccountId();
  const navigate = useNavigate();
  const isEditing = !!(prefill as AutomationJob)?.id;
  const [name, setName] = useState(prefill?.name ?? "");
  const [workspace, setWorkspace] = useState(prefill?.workspace ?? "");
  const [prompt, setPrompt] = useState(prefill?.prompt ?? "");
  const [promptCaret, setPromptCaret] = useState(0);
  // Work mode is kept on the job (runner resolves the agent from it) but no
  // longer surfaced in the toolbar; the leftmost selector is now the model.
  const mode: AutomationJob["mode"] = prefill?.mode ?? "craft";
  const prefilledModel = prefill?.model?.trim() ?? "";
  const replacesHiddenZenModel = isOpencodeZenModelValue(prefilledModel);
  const [model, setModel] = useState<string>(replacesHiddenZenModel ? "" : prefilledModel);
  const [skills, setSkills] = useState<string[]>(prefill?.skills ?? []);
  const [expert, setExpert] = useState<string>(prefill?.experts?.[0] ?? prefill?.expertSummon?.id ?? "");
  const [expertOverride, setExpertOverride] = useState<ExpertOpt | null>(() =>
    expertOptFromSummon(prefill?.expertSummon),
  );
  const [summonedPreset, setSummonedPreset] = useState<PendingExpert | null>(null);
  const [connectors, setConnectors] = useState<string[]>(prefill?.connectors ?? []);
  // 新建默认开启完全访问；编辑沿用已保存的值。开关直接生效，不再弹确认框。
  const [fullAccess, setFullAccess] = useState<boolean>(prefill?.fullAccess ?? true);
  // 执行方式：隔离会话（每次新建，默认）/ 复用会话（同一任务共用最近一次会话）。
  const [sessionMode, setSessionMode] = useState<"isolated" | "reuse">(
    prefill?.sessionMode === "reuse" ? "reuse" : "isolated",
  );

  // 工具(连接器)作用域:绑定工作区→该 ws;自动分配→专用全局作用域。工具定义+密钥存该作用域注册表,
  // runner 运行时按 connectorScopeId 读回再注册进运行空间(与对话页 ToolPicker 同一套连接器数据)。
  const toolScopeId = workspace.trim() || AUTOMATION_CONNECTOR_SCOPE;
  const { overrides: connectorOverrides, setKey: setConnectorKey } = useConnectorRegistry(toolScopeId);
  const [keyEditor, setKeyEditor] = useState<{ connector: ConnectorPreset } | null>(null);

  // 连接(初始化)工具:精简版——只把定义/密钥写进作用域 overlay,不做引擎注册(运行时才注册进运行空间)。
  const connectTool = useCallback(
    async (connector: ConnectorWithStatus, next: boolean) => {
      if (!next) {
        await setConnectorKey(connector.id, { connected: false, lifecycleState: "disconnected" });
        return;
      }
      // 合成 preset 无 mcp 定义 → 拉资产详情补全,缓存进 overlay.custom。
      let def: ConnectorPreset | null = connector.mcp ? connector : (connectorOverrides[connector.id]?.custom ?? null);
      let nextOverrides = connectorOverrides;
      if (!def?.mcp) {
        try {
          def = await fetchConnectorAssetPreset({ assetId: connector.id, assetName: connector.name, description: connector.description });
        } catch (error) {
          toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(error, "mcpLoadFailed")));
          return;
        }
        const ov = { ...connectorOverrides[connector.id], custom: def };
        await setConnectorKey(connector.id, ov);
        nextOverrides = { ...connectorOverrides, [connector.id]: ov };
      }
      // 声明了密钥但未填 → 弹密钥窗;填齐(或无需密钥)→ 标记已连接。
      if (!connectorSecretsReady(def, nextOverrides)) {
        setKeyEditor({ connector: def });
        return;
      }
      await setConnectorKey(def.id, { ...nextOverrides[def.id], custom: def, connected: true, lifecycleState: "connected" });
    },
    [connectorOverrides, setConnectorKey],
  );

  const saveConnectorKeys = useCallback(
    async (secrets: Record<string, string>) => {
      const def = keyEditor?.connector;
      if (!def) return;
      await setConnectorKey(def.id, { ...connectorOverrides[def.id], custom: def, secrets, connected: true, lifecycleState: "connected" });
      setKeyEditor(null);
    },
    [keyEditor, connectorOverrides, setConnectorKey],
  );

  const toggleInternalTool = useCallback(
    (entry: CatalogEntry, next: boolean) => {
      void setConnectorKey(entry.id, { ...connectorOverrides[entry.id], connected: next, lifecycleState: next ? "connected" : "disconnected" });
    },
    [connectorOverrides, setConnectorKey],
  );

  // Frequency
  const cronUI = restoreCronUI(prefill as AutomationJob | null);
  const [freq, setFreq] = useState<FreqKind>((prefill?.scheduleKind as FreqKind) ?? cronUI?.freq ?? "cycle");
  const [cycleEvery, setCycleEvery] = useState<CycleEvery>((cronUI?.cycleEvery as CycleEvery) ?? "daily");
  const [time, setTime] = useState(cronUI?.time ?? "09:00");
  const [weekdays, setWeekdays] = useState<string[]>(
    (cronUI && "weekdays" in cronUI ? cronUI.weekdays : undefined) ?? ["1"],
  );
  // 每月复选日期(1-31)——可多选，cron day-of-month 用逗号列表表达。
  const [monthDays, setMonthDays] = useState<string[]>(
    (cronUI && "monthDays" in cronUI ? cronUI.monthDays : undefined) ?? ["1"],
  );
  const [intervalEvery, setIntervalEvery] = useState(
    cronUI && "intervalEvery" in cronUI && typeof cronUI.intervalEvery === "string" ? cronUI.intervalEvery : "1",
  );
  const [intervalWindowStart, setIntervalWindowStart] = useState(minuteToClock(prefill?.intervalStartMinute, "00:00"));
  const [intervalWindowEnd, setIntervalWindowEnd] = useState(minuteToClock(prefill?.intervalEndMinute, "24:00"));
  const [onceDate, setOnceDate] = useState(epochToDateString(prefill?.startDate));
  const [onceTime, setOnceTime] = useState(cronUI?.time ?? "09:00");
  const [onceAlertDismissed, setOnceAlertDismissed] = useState(false);

  // 需规数量上限的高保警告条（中移规范 Alert 警告 791:54993）：提交超限时在弹窗上方
  // 顶部居中展示，5 秒后自动消失；再次提交仍超限时重置计时。
  const [countLimitAlert, setCountLimitAlert] = useState<AutomationTaskCountViolation | null>(null);
  // 提交幂等：savingRef 同步挡住连点/重试的第二次进入（saving 只用于禁用按钮态）；
  // pendingJobIdRef 固定本次新建的 id，失败重试复用同一 id，服务端 upsert 不会多出一条。
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const pendingJobIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!countLimitAlert) return;
    const timer = window.setTimeout(() => setCountLimitAlert(null), 5000);
    return () => window.clearTimeout(timer);
  }, [countLimitAlert]);

  // 当用户修改单次执行日期/时间后，重新展示被关闭的校验提示
  useEffect(() => {
    setOnceAlertDismissed(false);
  }, [onceDate, onceTime, freq]);

  // Effective window
  const [startDate, setStartDate] = useState(epochToDateString(prefill?.startDate));
  const [endDate, setEndDate] = useState(epochToDateString(prefill?.endDate));

  // Dropdown open state
  const [modelOpen, setModelOpen] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [expertOpen, setExpertOpen] = useState(false);
  const [toolOpen, setToolOpen] = useState(false);
  const [expertPickerSearch, setExpertPickerSearch] = useState("");
  // 自动化专用最近召唤（与新建任务/首页 MRU 分离）。
  const [recentExperts, setRecentExperts] = useState<PendingExpert[]>(() => getAutomationRecentExperts());
  // 数智员工登记表仍与新建任务同源；展示进自动化最近召唤，但不写会话 MRU。
  const [installedStaff, setInstalledStaff] = useState(() => getInstalledDigitalEmployees());
  const composerBoundsRef = useRef<HTMLDivElement>(null);
  const [cycleEveryOpen, setCycleEveryOpen] = useState(false);
  const [weekdaysOpen, setWeekdaysOpen] = useState(false);
  const [monthDaysOpen, setMonthDaysOpen] = useState(false);

  const [models, setModels] = useState<ModelOption[]>([]);
  /** 本地已启用自定义模型的 value（providerId/modelId），与 ModelSelect 的 savedCustom 同源。 */
  const [catalogSelectableValues, setCatalogSelectableValues] = useState<string[] | null>(null);
  const [modelsReady, setModelsReady] = useState(false);
  const modelsLoadedRef = useRef(false);
  // 引擎 reload 落地（如设置页启用/停用自定义模型后的热重载）会广播失效事件。
  // 官方目录仍新鲜时不再请求；过期或投影有变化才走刷新。本地 models.json 变化
  // 不改目录（changed 恒 false），只能靠事件感知——与任务会话选择器订阅同一事件。
  const modelsInvalidationRef = useRef(false);
  const [modelsInvalidatedTick, setModelsInvalidatedTick] = useState(0);
  const [skillOptions, setSkillOptions] = useState<SkillCard[]>([]);
  // 「未生效」：技能取服务端待生效集合，专家取按项台账（与新建任务的入口同一套判据与组件）。
  const { pendingSkillIds } = useSkillApplicationState({ client: globalSkillApplicationClient });
  const [skillsLoading, setSkillsLoading] = useState(false);
  // 专家 / 团 与专家工作区同源：走 useExpertAssets(资产中心接口 + 本地回退)。
  const { expertEntries } = useExpertAssets("experts");
  const { teamEntries } = useExpertAssets("teams");
  const workspaces = useOpenworkStore((s) => s.workspaces);
  const expertCatalog = useExpertCatalog();
  const recentCatalogKeys = useMemo(
    () => new Set(expertCatalog.entries.flatMap(expertCatalogIdentityKeys)),
    [expertCatalog.entries],
  );
  const recentAvailability = useRecentExpertsAvailability(recentCatalogKeys);

  useEffect(() => {
    // Real engine models — same source as the session composer's model picker
    // (connected providers' models), keyed as "providerID/modelID". provider.list
    // is a workspace-mounted call, so build the client from the active
    // workspace's opencodeBaseUrl (not the bare host, which 404s on /provider).
    let cancelled = false;
    void (async () => {
      try {
        const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
        if (!normalizedBaseUrl) return;
        const state = useOpenworkStore.getState();
        const ws = selectActiveWorkspace(state) ?? state.workspaces[0];
        if (!ws) return;
        const refreshResult = await refreshWorkspaceModelsIfStale(ws.id);
        if (cancelled) return;
        const endpoint = resolveWorkspaceEndpoint(ws, { baseUrl: normalizedBaseUrl, token: resolvedToken });
        if (!endpoint) return;
        const client = createClient(
          endpoint.opencodeBaseUrl,
          endpoint.opencodeDirectory || undefined,
          workspaceOpencodeAuth(endpoint),
        );
        // 与任务会话共用同一 provider query key 和 5 分钟缓存。目录投影有变化、
        // 或收到过引擎 reload 落地的失效广播（本地自定义模型启停只改 providers
        // 投影、不改目录，changed 恒 false）时，强制读取重载后的 provider；两者
        // 都没有时直接复用已有数据，避免每次打开自动化模型下拉都等待 /provider。
        const forceProviderRefresh = refreshResult?.changed === true || modelsInvalidationRef.current;
        const list = await ensureProviderListQuery(getReactQueryClient(), {
          client,
          baseUrl: endpoint.opencodeBaseUrl,
          // Scope to this workspace's opencode.jsonc so per-workspace custom
          // providers (e.g. the bundled MoMA models) are included.
          directory: endpoint.opencodeDirectory || undefined,
          // A changed projection has just reloaded the engine, so bypass the old
          // query value once. Unchanged catalogs keep using the warm task cache.
          force: forceProviderRefresh,
        });
        modelsInvalidationRef.current = false;
        const localModels = await listModels();
        // 目录刷新后仍启用的模型才算可选。引擎 /provider 里残留的已下架模型不计入，
        // 这样工具栏会显示「请选择模型」，而不是继续显示已下架的名称。
        const selectable = automationSelectableModelValues(localModels);
        const selectableSet = new Set(selectable);
        const locallyDisabledProviderIds = listDisabledCustomProviderIds(localModels);
        const opts = getConnectedProviderItems(list).flatMap((p) =>
          Object.entries(p.models ?? {}).map(([id, m]) => ({
            providerID: p.id,
            modelID: id,
            value: `${p.id}/${id}`,
            label: m.name ?? id,
            provider: p.name,
          })),
        ).filter((option) => !locallyDisabledProviderIds.has(option.providerID) && selectableSet.has(option.value));
        if (cancelled) return;
        setCatalogSelectableValues(selectable);
        setModels(opts);
        modelsLoadedRef.current = true;
        setModelsReady(true);
        if (replacesHiddenZenModel) {
          const fallback = readStoredWorkspaceOrDefaultModel(prefill?.workspace);
          const fallbackValue = `${fallback.providerID}/${fallback.modelID}`;
          setModel((current) => current || (opts.some((option) => option.value === fallbackValue) ? fallbackValue : ""));
        }
      } catch {
        // 后台刷新失败时保留上一次成功列表，与任务选择器的 query 行为一致。
        if (!cancelled && !modelsLoadedRef.current) {
          setModels([]);
          setCatalogSelectableValues([]);
          setModelsReady(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [modelOpen, prefill?.workspace, replacesHiddenZenModel, modelsInvalidatedTick]);

  // 订阅引擎 reload 落地的失效广播：设置页保存自定义模型（启停/增删）触发的
  // 热重载完成后即时刷新下拉，而不是等下次打开或 provider 查询缓存过期。
  // 过滤条件与任务会话选择器一致：仅响应对当前工作区生效的失效。
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceModelsInvalidatedDetail>).detail;
      const state = useOpenworkStore.getState();
      const ws = selectActiveWorkspace(state) ?? state.workspaces[0];
      if (ws && !workspaceModelsInvalidationApplies(ws.id, detail)) return;
      modelsInvalidationRef.current = true;
      setModelsInvalidatedTick((tick) => tick + 1);
    };
    window.addEventListener(workspaceModelsInvalidatedEvent, handler);
    return () => window.removeEventListener(workspaceModelsInvalidatedEvent, handler);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSkillsLoading(true);
    void (async () => {
      try {
        const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
        if (!normalizedBaseUrl) throw new Error("OpenWork server unavailable");
        const state = useOpenworkStore.getState();
        const selectedWorkspace = workspace
          ? workspaces.find((entry) => entry.id === workspace)
          : selectActiveWorkspace(state) ?? workspaces[0];
        if (!selectedWorkspace) {
          if (!cancelled) setSkillOptions([]);
          return;
        }
        const endpoint = resolveWorkspaceEndpoint(selectedWorkspace, {
          baseUrl: normalizedBaseUrl,
          token: resolvedToken,
        });
        if (!endpoint) throw new Error("Workspace endpoint unavailable");
        const [response, displayState] = await Promise.all([
          endpoint.client.listSkills(endpoint.workspaceId, { includeGlobal: true }),
          readExpertSkillDisplayState(accountId),
        ]);
        const raw = (response.items ?? []).map((skill) => ({
          name: skill.name,
          path: skill.path,
          description: skill.description,
          trigger: skill.trigger,
        } satisfies SkillCard));
        const next = buildVisibleSessionSkillDisplayState(raw, displayState).skills;
        if (!cancelled) setSkillOptions(next);
      } catch {
        if (!cancelled) setSkillOptions([]);
      } finally {
        if (!cancelled) setSkillsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, workspace, workspaces]);

  useEffect(() => {
    const refresh = () => setRecentExperts(getAutomationRecentExperts());
    window.addEventListener(AUTOMATION_RECENT_EXPERTS_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(AUTOMATION_RECENT_EXPERTS_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  useEffect(() => {
    const refresh = () => setInstalledStaff(getInstalledDigitalEmployees());
    window.addEventListener(DIGITAL_EMPLOYEES_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(DIGITAL_EMPLOYEES_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  useEffect(() => {
    if (!expertOpen) setExpertPickerSearch("");
  }, [expertOpen]);

  useEffect(() => {
    if (workspace.trim()) return;
    const localDefault = workspaces.find((entry) => entry.isDefault && (entry.workspaceType ?? "local") === "local");
    const next = localDefault?.id ?? workspaces.find((entry) => entry.isDefault)?.id ?? workspaces[0]?.id;
    if (next) setWorkspace(next);
  }, [workspace, workspaces]);

  const modelRef = useMemo(() => jobModelToRef(model), [model]);
  const modelAvailableValues = catalogSelectableValues ?? [];
  const modelOffShelf = automationSelectedModelOffShelf({
    model,
    modelsReady,
    availableValues: modelAvailableValues,
  });
  const modelToolbar = composerToolbarModelLabel(modelRef, t("model_select.auto"), { unavailable: modelOffShelf });
  const modelLabel = modelOffShelf
    ? t("model_select.please_select_model")
    : modelToolbar.selected ? modelToolbar.display : t("model_select.auto");
  const selectedLabel = selectedModelLabel(models, model, prefill ?? undefined);

  // 最近召唤 = 专家 MRU + 已组装数智员工（与新建任务 ExpertPickerPanel 同源，含市场「手动创建」）。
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

  const applyExpertPreset = (preset: PendingExpert) => {
    // 数智员工 MRU 可能缺人设/头像：按本机已组装登记表补全后再落 job.expertSummon。
    const staff = preset.kind === "staff"
      ? installedStaff.find((item) =>
        item.agentId === preset.assetId || item.agentSlug === preset.agentId,
      )
      : undefined;
    const enriched: PendingExpert = staff
      ? {
          ...preset,
          assetId: preset.assetId ?? staff.agentId,
          ...(preset.prompt || !staff.prompt ? {} : { prompt: staff.prompt }),
          ...(preset.description || !staff.description ? {} : { description: staff.description }),
          ...(preset.avatarSrc || !staff.avatarSrc ? {} : { avatarSrc: staff.avatarSrc }),
        }
      : preset;
    const id = enriched.agentId || enriched.id;
    setExpert(id);
    setExpertOverride({
      id,
      label: enriched.name,
      kind: expertSummonKindFromPreset(enriched),
      ...(enriched.prompt ? { prompt: enriched.prompt } : {}),
      ...(enriched.assetId ? { assetId: enriched.assetId } : {}),
      ...(enriched.version ? { packageVersion: enriched.version } : {}),
    });
    setSummonedPreset(enriched);
    // 只写入自动化专用最近召唤，不污染新建任务/首页 MRU。
    pushAutomationRecentExpert(enriched);
    if (enriched.kind === "staff") markDigitalEmployeeSummoned(enriched.assetId ?? enriched.agentId);
    setExpertOpen(false);
  };

  // 召唤专家选项：与专家工作区同源（资产中心专家 + 本地回退 + 团），
  // 每项带 kind/人设/assetId/specialist，供保存进 job.expertSummon 让执行器无头召唤。
  const expertOptions = useMemo<ExpertOpt[]>(() => {
    const experts = expertEntries.map((e): ExpertOpt => ({
      id: e.preset.id || e.assetId,
      label: e.preset.name || e.assetName,
      kind: "asset",
      ...(e.preset.defaultPrompt ? { prompt: e.preset.defaultPrompt } : {}),
      assetId: e.assetId,
      ...(e.latestVersion ? { packageVersion: e.latestVersion } : {}),
    }));
    const teamOpts = teamEntries.map((entry): ExpertOpt => ({
      id: entry.preset.slug || entry.assetId,
      label: `${entry.preset.name}${t("automation.modal.expert_team_suffix")}`,
      kind: "team",
      ...(entry.preset.defaultPrompt ? { prompt: entry.preset.defaultPrompt } : {}),
      assetId: entry.assetId,
      ...(entry.latestVersion ? { packageVersion: entry.latestVersion } : {}),
    }));
    return [...experts, ...teamOpts];
  }, [expertEntries, teamEntries]);
  const selectedExpertOpt = (expertOverride && expertOverride.id === expert)
    ? expertOverride
    : expertOptions.find((o) => o.id === expert);
  const catalogExpertName = expertCatalog.entries.find((entry) => entry.primaryAgentId === expert || entry.id === expert)?.name;
  const expertLabel = selectedExpertOpt?.label ?? catalogExpertName;
  const activeAgentId = expert
    ? expertCatalog.entries.find((entry) => entry.primaryAgentId === expert || entry.id === expert)?.primaryAgentId ?? expert
    : null;
  const leadEntry = expert
    ? expertCatalog.entries.find((entry) => entry.primaryAgentId === expert || entry.id === expert)
    : undefined;
  const staffVisual = selectedExpertOpt?.kind === "staff"
    ? installedStaff.find((item) => item.agentSlug === selectedExpertOpt.id || item.agentId === selectedExpertOpt.assetId)
    : undefined;
  const expertVisual = summonedPreset && (summonedPreset.agentId === expert || summonedPreset.id === expert)
    ? summonedPreset
    : leadEntry
      ? catalogEntryToPendingExpert(leadEntry)
      : staffVisual
        ? {
            kind: "staff" as const,
            id: `digital-employee:${staffVisual.agentId}`,
            name: staffVisual.name,
            agentId: staffVisual.agentSlug,
            assetId: staffVisual.agentId,
            ...(staffVisual.avatarSrc ? { avatarSrc: staffVisual.avatarSrc } : {}),
            ...(staffVisual.prompt ? { prompt: staffVisual.prompt } : {}),
            ...(staffVisual.description ? { description: staffVisual.description } : {}),
            packageInstalled: true,
          }
        : selectedExpertOpt?.kind === "staff"
          ? {
              kind: "staff" as const,
              id: selectedExpertOpt.id,
              name: selectedExpertOpt.label,
              agentId: selectedExpertOpt.id,
              ...(selectedExpertOpt.assetId ? { assetId: selectedExpertOpt.assetId } : {}),
              ...(selectedExpertOpt.prompt ? { prompt: selectedExpertOpt.prompt } : {}),
              packageInstalled: true,
            }
          : null;
  const clearExpert = () => {
    setExpert("");
    setExpertOverride(null);
    setSummonedPreset(null);
    setExpertOpen(false);
  };

  const buildIntervalMs = (): number | undefined =>
    freq === "interval" ? Math.max(1, parseInt(intervalEvery, 10) || 1) * 3_600_000 : undefined;

  /** 去专家页选专家前暂存当前表单，选完回跳后用同一份草稿重开弹窗。 */
  const snapshotDraftForExpertPick = (): Partial<AutomationJob> => {
    const runOnce = freq === "once";
    const start = runOnce ? dateToTs(onceDate, "00:00") : dateToTs(startDate, "00:00");
    const end = runOnce
      ? dateToTs(onceDate, "23:59")
      : endDate
        ? dateToTs(endDate, "23:59")
        : undefined;
    const existingId = (prefill as AutomationJob)?.id;
    return {
      ...(existingId ? { id: existingId } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(workspace.trim() ? { workspace: workspace.trim() } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      mode,
      ...(model.trim() ? { model } : {}),
      skills,
      experts: expert ? [expert] : [],
      ...(selectedExpertOpt
        ? {
            expertSummon: {
              id: selectedExpertOpt.id,
              label: selectedExpertOpt.label,
              kind: selectedExpertOpt.kind,
              ...(selectedExpertOpt.prompt ? { prompt: selectedExpertOpt.prompt } : {}),
              ...(selectedExpertOpt.assetId ? { assetId: selectedExpertOpt.assetId } : {}),
              ...(selectedExpertOpt.packageVersion ? { packageVersion: selectedExpertOpt.packageVersion } : {}),
            },
          }
        : {}),
      connectors,
      fullAccess,
      scheduleKind: freq,
      ...(freq === "cycle" ? { cycleEvery } : {}),
      cron: buildCron(),
      intervalMs: buildIntervalMs(),
      ...(freq === "interval" && intervalStartMinute !== undefined && intervalEndMinute !== undefined
        ? { intervalStartMinute, intervalEndMinute }
        : {}),
      runOnce,
      ...(start !== undefined ? { startDate: start } : {}),
      ...(end !== undefined ? { endDate: end } : {}),
      ...((prefill as AutomationJob)?.autoWorkspaceId
        ? { autoWorkspaceId: (prefill as AutomationJob).autoWorkspaceId }
        : {}),
      ...((prefill as AutomationJob)?.createdAt ? { createdAt: (prefill as AutomationJob).createdAt } : {}),
      ...((prefill as AutomationJob)?.enabled !== undefined
        ? { enabled: (prefill as AutomationJob).enabled }
        : {}),
    };
  };

  const leaveToPickExpert = (path: "/experts/my" | "/experts/experts") => {
    stageAutomationExpertPick(snapshotDraftForExpertPick());
    onClose();
    navigate(path);
  };

  const buildCron = (): string => {
    // Interval jobs don't use cron — the runner fires them off intervalMs.
    if (freq === "interval") return "";
    if (freq === "once") {
      // Approximate: fire at the chosen time of day; the runner disables the
      // job after the first run and the effective window pins it to the date.
      const [h, m] = onceTime.split(":").map((n) => parseInt(n, 10));
      return `${m} ${h} * * *`;
    }
    // cycle
    const [h, m] = time.split(":").map((n) => parseInt(n, 10));
    if (cycleEvery === "weekly" || cycleEvery === "biweekly")
      return `${m} ${h} * * ${weekdays.length ? [...weekdays].map(Number).sort((a, b) => a - b).join(",") : "*"}`;
    if (cycleEvery === "monthly")
      return `${m} ${h} ${monthDays.length ? [...monthDays].map(Number).sort((a, b) => a - b).join(",") : "1"} * *`;
    return `${m} ${h} * * *`;
  };

  const dateToTs = (d: string, t: string): number | undefined => {
    if (!d) return undefined;
    const ms = new Date(`${d}T${t || "00:00"}:00`).getTime();
    return Number.isNaN(ms) ? undefined : ms;
  };

  // 单次必须选日期(需求:单次未选日期不可创建),且执行时间须晚于当前时间(hi-fi Alert)。
  const onceMissing = freq === "once" && !onceDate;
  const oncePast =
    freq === "once" && !!onceDate && (() => {
      const ts = dateToTs(onceDate, onceTime);
      return ts !== undefined && ts <= Date.now();
    })();
  const onceInvalid = onceMissing || oncePast;

  const intervalStartMinute = clockToMinute(intervalWindowStart);
  const intervalEndMinute = clockToMinute(intervalWindowEnd, true);
  const intervalWindowInvalid = freq === "interval" && (
    intervalStartMinute === undefined || intervalEndMinute === undefined || intervalStartMinute >= intervalEndMinute
  );

  const canSubmit = prompt.trim().length > 0 && !onceInvalid && !modelOffShelf && !intervalWindowInvalid;

  const submitJob = async () => {
    if (!canSubmit) return;
    const runOnce = freq === "once";
    // One-shot window pins to the chosen day; otherwise honor the optional range.
    const start = runOnce ? dateToTs(onceDate, "00:00") : dateToTs(startDate, "00:00");
    const end = runOnce
      ? dateToTs(onceDate, "23:59")
      : endDate
        ? dateToTs(endDate, "23:59")
        : undefined;

    // 编辑保留原 id（历史 auto-<毫秒> 或新 automation-<时间戳> 均不动）；新建用
    // automation-<创建时刻>（存储主键需唯一，同秒撞 id 自动加后缀）。
    // 任务清单同用于提交前数量限额校验（编辑时排除自身）。
    const existingId = (prefill as AutomationJob)?.id;
    const existingJobs = await listAutomationJobs(accountId).catch(() => []);
    // 新建的任务 id 首次提交生成一次并缓存：连点/失败重试都复用同一 id，
    // 否则第二次会按最新列表生成 `-2` 新 id，把同一个任务存成两条。
    const id = resolveAutomationJobId({
      existingId,
      cachedId: pendingJobIdRef.current,
      existingIds: new Set(existingJobs.map((j) => j.id)),
    });
    pendingJobIdRef.current = id;

    const job: AutomationJob = {
      id,
      name: name.trim() || t("automation.modal.untitled"),
      workspace: workspace.trim() || undefined,
      useDefaultWorkspace: !workspace || workspaces.some((entry) => entry.id === workspace && entry.isDefault && (entry.workspaceType ?? "local") === "local"),
      prompt: prompt.trim(),
      cron: buildCron(),
      mode,
      model: model || undefined,
      modelLabel: model.trim() ? (selectedLabel ?? modelToolbar.full) : t("model_select.auto"),
      skills,
      experts: expert ? [expert] : [],
      // 结构化召唤描述符（执行器无头召唤用）；门控置灰的项不会被选中(见 reset effect)。
      ...(selectedExpertOpt
        ? {
            expertSummon: {
              id: selectedExpertOpt.id,
              label: selectedExpertOpt.label,
              kind: selectedExpertOpt.kind,
              ...(selectedExpertOpt.prompt ? { prompt: selectedExpertOpt.prompt } : {}),
              ...(selectedExpertOpt.assetId ? { assetId: selectedExpertOpt.assetId } : {}),
              ...(selectedExpertOpt.packageVersion ? { packageVersion: selectedExpertOpt.packageVersion } : {}),
            },
          }
        : {}),
      connectors,
      connectorScopeId: toolScopeId,
      fullAccess,
      sessionMode,
      // 保留已绑定的自建空间 id(编辑时不丢),让删除仍能级联清理。
      ...((prefill as AutomationJob)?.autoWorkspaceId ? { autoWorkspaceId: (prefill as AutomationJob).autoWorkspaceId } : {}),
      scheduleKind: freq,
      ...(freq === "cycle" ? { cycleEvery } : {}),
      intervalMs: buildIntervalMs(),
      ...(freq === "interval" && intervalStartMinute !== undefined && intervalEndMinute !== undefined
        ? { intervalStartMinute, intervalEndMinute }
        : {}),
      createdAt: isEditing ? (prefill as AutomationJob).createdAt ?? Date.now() : Date.now(),
      runOnce,
      startDate: start,
      endDate: end,
      enabled: isEditing ? ((prefill as AutomationJob).enabled ?? true) : true,
    };
    const now = Date.now();
    if (
      (freq === "interval" && !intervalExecutionsFitRange(job, now))
      || (freq === "cycle" && isJobExpired(job, now))
    ) {
      toast.warning(t("automation.modal.interval_schedule_invalid"));
      return;
    }
    // 需规（JZA-MW-2026.01.10）：提交时校验并行生效任务 ≤50、同一时间点任务 ≤10，
    // 停用/已超过生效时间范围的不计数；超限提示且不保存、弹窗保持打开。
    // 提示形态按中移高保（Alert 警告 791:54993）为弹窗上方顶部居中的警告条，非 toast。
    const violation = validateAutomationTaskCountLimits(existingJobs, job, Date.now());
    if (violation) {
      setCountLimitAlert(violation);
      return;
    }
    await saveAutomationJob(accountId, job);
    pendingJobIdRef.current = null;
    onSaved();
  };

  // 提交入口：同步 ref 挡住连点/双击（state 更新是异步的，挡不住同一帧里的第二次点击）；
  // saving 只负责按钮禁用与样式。
  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await submitJob();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // 执行时间 tabs — discrete buttons (button/default) per hi-fi, not a track.
  // hi-fi「执行时间」button/default: active = 浅蓝底(primary/background) + 品牌描边 + 品牌字；
  // inactive = Gray9 底 + Gray1 字。
  // hi-fi「执行时间」581:50302：选中只改品牌描边+品牌字。深色不铺底，与未选同一透明底。
  const cycleEveryLabel = (every: CycleEvery) => {
    if (every === "daily") return t("automation.modal.cycle_daily");
    if (every === "weekly") return t("automation.modal.cycle_weekly");
    if (every === "biweekly") return t("automation.modal.cycle_biweekly");
    if (every === "monthly") return t("automation.modal.cycle_monthly");
    return t("automation.modal.cycle_statutory");
  };

  const freqBtn = (active: boolean) =>
    `h-8 w-[68px] rounded-[6px] px-3 text-center text-sm transition-colors ${
      active
        ? "border border-[var(--mw-brand)] bg-[#F3F7FF] text-[var(--mw-brand)] dark:bg-transparent"
        : "border border-transparent bg-[var(--mw-gray-9)] text-[var(--mw-gray-1)] hover:text-[var(--mw-brand)] dark:border-[var(--mw-dialog-chip-border)] dark:bg-transparent"
    }`;

  return (
    <>
    <ModalShell
      title={isEditing ? t("automation.modal.title_edit") : t("automation.modal.title_add")}
      onClose={onClose}
      width={700}
      shellClassName="rounded-lg"
      headerClassName="border-none px-6 pt-6 pb-0"
      titleClassName="text-[20px] leading-7 font-semibold"
      bodyClassName="px-6 pt-6 pb-0"
      footerClassName="border-none px-6 pb-6 pt-4"
      footer={
        <div className="flex w-full items-center justify-center gap-8">
          <button
            type="button"
            onClick={onClose}
            className="h-10 w-[194px] rounded border border-[var(--mw-dialog-cancel-border)] bg-[var(--mw-dialog-cancel-bg)] text-base text-[var(--mw-dialog-cancel-fg)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
          >
            {t("automation.modal.cancel")}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!canSubmit || saving}
            className={`h-10 w-[194px] rounded text-base text-white transition-colors disabled:cursor-not-allowed ${
              canSubmit && !saving
                ? "bg-[var(--mw-brand)]"
                : "bg-[#CFE8FF] dark:bg-[var(--mw-dialog-submit-disabled-bg)] dark:text-[var(--mw-dialog-submit-disabled-fg)]"
            }`}
          >
             {isEditing ? t("common.save") : "添加"}
          </button>
        </div>
      }
    >
      <Field label={t("automation.modal.field_name")}>
        <input className={`${dialogFieldClass} h-8`} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("automation.modal.field_name_placeholder")} />
      </Field>

      <div className="mb-4 flex flex-col gap-2">
        <label className="text-base leading-6 text-[var(--mw-gray-2)]">{t("automation.modal.field_prompt")}</label>
        <div className="rounded-[24px] border border-transparent bg-[var(--mw-composer-shell)] p-[3px] dark:border-[color:var(--mw-divider)]">
          <div ref={composerBoundsRef} className="rounded-[22px] bg-[var(--mw-composer-inner)] px-6 pb-3 pt-4 dark:bg-[var(--mw-composer-shell)]">
            <div
              className="relative min-h-[72px]"
              onMouseDown={(event) => {
                if ((event.target as HTMLElement).closest("button")) return;
                // 点空白或浮层 placeholder 都聚焦指令框（与首页点会话区出光标一致）。
                if (
                  event.target !== event.currentTarget &&
                  !(event.target as HTMLElement).hasAttribute("aria-hidden")
                ) {
                  return;
                }
                event.preventDefault();
                setPromptCaret((token) => token + 1);
              }}
            >
              {skills.map((name) => {
                const card = skillOptions.find((item) => item.name === name);
                const index = Math.max(0, skillOptions.findIndex((item) => item.name === name));
                return (
                  <AutomationSkillChip
                    key={name}
                    name={name}
                    displayName={card?.displayName}
                    displayIcon={card?.displayIcon}
                    iconDownloadUrl={card?.iconDownloadUrl}
                    index={index}
                    onRemove={(skillName) => setSkills((prev) => prev.filter((item) => item !== skillName))}
                  />
                );
              })}
              <AutomationPromptEditor
                value={prompt}
                caretToken={promptCaret}
                onChange={setPrompt}
                placeholder={skills.length > 0 ? "" : t("automation.modal.field_prompt_placeholder")}
              />
            </div>
            <div className="mt-3 h-px bg-[var(--mw-divider)]" />
            <div className="flex flex-wrap items-center gap-4 pt-3">
              <ToolbarMenu
                open={modelOpen}
                onOpenChange={(open) => {
                  setModelOpen(open);
                  if (open) {
                    setSkillOpen(false);
                    setExpertOpen(false);
                    setToolOpen(false);
                  }
                }}
                label={modelLabel}
                icon={<ComposerGlyphModel className="size-4" />}
                panelWidth={310}
                boundsRef={composerBoundsRef}
              >
                <ModelSelect
                  panelOnly
                  open
                  allowAuto
                  workspaceId={workspace || undefined}
                  value={modelRef}
                  onOpenChange={(open) => { if (!open) setModelOpen(false); }}
                  onChange={(next) => {
                    setModel(isAutoModelRef(next) ? "" : `${next.providerID}/${next.modelID}`);
                    setModelOpen(false);
                  }}
                  onConfigureModels={onClose}
                />
              </ToolbarMenu>

              <ToolbarMenu
                open={skillOpen}
                onOpenChange={(open) => {
                  setSkillOpen(open);
                  if (open) {
                    setModelOpen(false);
                    setExpertOpen(false);
                    setToolOpen(false);
                  }
                }}
                label={t("automation.modal.skills")}
                icon={<ComposerGlyphSkill className="size-4" />}
                panelClassName="!p-0"
                panelWidth={283}
                boundsRef={composerBoundsRef}
              >
                <SkillPickerDialog
                  panelOnly
                  open
                  onOpenChange={(open) => { if (!open) setSkillOpen(false); }}
                  skills={skillOptions.map((item) => ({
                    id: item.name,
                    name: item.name,
                    displayName: item.displayName,
                    description: item.description,
                  }))}
                  loading={skillsLoading}
                  selectedNames={skills}
                  pendingSkillNames={pendingSkillIds}
                  onApplyPendingSkill={() => applyPendingSkillsNow()}
                  onSelect={(name) => {
                    const card = skillOptions.find((item) => item.name === name);
                    const pendingSkill = card ? isPendingSkill(card, pendingSkillIds) : false;
                    const selected = skills.includes(name);
                    if (!isPendingSelectionBlocked(pendingSkill, selected) && !selected) {
                      setPromptCaret((token) => token + 1);
                    }
                    setSkills((prev) => {
                      const already = prev.includes(name);
                      if (isPendingSelectionBlocked(pendingSkill, already)) return prev;
                      return already ? prev.filter((item) => item !== name) : [...prev, name];
                    });
                  }}
                  onAddSkill={() => {
                    onClose();
                    navigate("/experts/skills");
                  }}
                />
              </ToolbarMenu>

              <ToolbarMenu
                open={expertOpen}
                onOpenChange={(open) => {
                  setExpertOpen(open);
                  if (open) {
                    setModelOpen(false);
                    setSkillOpen(false);
                    setToolOpen(false);
                  }
                }}
                label={expertLabel ?? t("composer.toolbar_expert")}
                icon={expertVisual ? (
                  <SelectedExpertToolbarIcon
                    src={expertVisual.avatarSrc}
                    avatarPackageKind={leadEntry?.kind}
                    avatarSlug={leadEntry?.slug}
                    kind={expertVisual.kind}
                    name={expertVisual.name}
                    onClear={clearExpert}
                  />
                ) : (
                  <ComposerGlyphExpert className="size-4" />
                )}
                panelClassName="w-[283px] !p-0"
                panelWidth={283}
                boundsRef={composerBoundsRef}
              >
                <ExpertPickerPanel
                  recentExperts={expertPickerRecent}
                  catalogEntries={expertCatalog.entries}
                  search={expertPickerSearch}
                  onSearchChange={setExpertPickerSearch}
                  activeAgentId={activeAgentId}
                  onSummon={applyExpertPreset}
                  onExit={clearExpert}
                  onSummonPersonal={() => leaveToPickExpert("/experts/my")}
                  onSummonOthers={() => leaveToPickExpert("/experts/experts")}
                />
              </ToolbarMenu>

              <ToolbarMenu
                open={toolOpen}
                onOpenChange={(open) => {
                  setToolOpen(open);
                  if (open) {
                    setModelOpen(false);
                    setSkillOpen(false);
                    setExpertOpen(false);
                  }
                }}
                label={t("composer.toolbar_tool")}
                icon={<ComposerGlyphTool className="size-4" />}
                linkedDot={connectors.length > 0}
                panelClassName="!p-0 overflow-x-hidden"
                panelWidth={283}
                pin="trigger-end"
                boundsRef={composerBoundsRef}
              >
                <ToolPicker
                  panelOnly
                  open
                  onOpenChange={(open) => { if (!open) setToolOpen(false); }}
                  workspaceId={toolScopeId}
                  selectedToolIds={connectors}
                  onToggleTool={(id, sel) =>
                    setConnectors((prev) => (sel ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)))
                  }
                  onToggle={connectTool}
                  onToggleInternal={toggleInternalTool}
                  onReconcileTools={() => {}}
                  onNavigateToConfig={() => {
                    onClose();
                    navigate("/experts/connectors");
                  }}
                />
              </ToolbarMenu>
            </div>
          </div>
          <div className="px-6 py-3 dark:rounded-b-[21px] dark:bg-[var(--mw-composer-inner)]">
            <ComposerStatusStrip
              workspaces={workspaces.map((item) => ({ id: item.id, name: item.name || item.id }))}
              selectedWorkspaceId={workspace}
              onSelectWorkspace={setWorkspace}
              workspaceDisabled={sessionMode === "reuse"}
              permissionSlot={
                <PermissionPicker
                  variant="footer"
                  value={fullAccess ? "full" : "default"}
                  onChange={(next) => setFullAccess(next === "full")}
                  confirmFullAccess={false}
                  fullAccessHintText={t("automation.modal.full_access_hint")}
                  triggerIconFollowsValue
                />
              }
            />
          </div>
        </div>
      </div>

      {/* 运行模式：隔离会话（每次新建）/ 复用会话（同一任务共用最近一次会话） */}
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex items-center gap-1.5">
          <label className="text-sm leading-[22px] text-[var(--mw-gray-2)]">{t("automation.modal.field_session_mode")}</label>
          <Tooltip>
            <TooltipTrigger
              type="button"
              aria-label={t("automation.modal.session_mode_help_label")}
              className="flex size-4 items-center justify-center text-[var(--mw-gray-3)] hover:text-[var(--mw-brand)]"
            >
              <CircleHelp className="size-4" />
            </TooltipTrigger>
            <TooltipContent
              side="right"
              sideOffset={8}
              className="!block !w-[268px] !max-w-[268px] !rounded-[6px] !bg-[var(--mw-gray-1)] !px-3 !py-2 !text-[12px] !leading-5 !text-white !shadow-[0_2px_8px_rgba(0,0,0,0.2)]"
            >
              <div className="flex flex-col gap-1 text-left">
                <span>{t("automation.modal.session_mode_help_isolated")}</span>
                <span>{t("automation.modal.session_mode_help_reuse")}</span>
              </div>
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="flex gap-6">
          {([
            ["isolated", t("automation.modal.session_mode_isolated")],
            ["reuse", t("automation.modal.session_mode_reuse")],
          ] as const).map(([k, label]) => (
            <label
              key={k}
              className={`flex items-center gap-2 text-sm leading-[22px] ${
                isEditing ? "cursor-not-allowed opacity-60" : "cursor-pointer"
              }`}
            >
              <input
                type="radio"
                name="automation-session-mode"
                value={k}
                checked={sessionMode === k}
                disabled={isEditing}
                onChange={() => setSessionMode(k)}
                className="size-4 accent-[var(--mw-brand)]"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {isEditing ? (
          <p className="text-sm leading-5 text-[var(--mw-gray-3)]">
            {t("automation.modal.session_mode_locked")}
          </p>
        ) : null}
        {sessionMode === "reuse" ? (
          <p className="text-sm leading-5 text-[var(--mw-gray-3)]">
            {t("automation.modal.workspace_locked_reuse")}
          </p>
        ) : null}
      </div>

      {/* 执行时间 */}
      <div className="mb-4 flex flex-col gap-3">
        <label className="text-sm leading-[22px] text-[var(--mw-gray-2)]">{t("automation.modal.field_execution_time")}</label>
        <div className="flex gap-3">
          {([
            ["cycle", t("automation.modal.freq_cycle")],
            ["interval", t("automation.modal.freq_interval")],
            ["once", t("automation.modal.freq_once")],
          ] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setFreq(k)} className={freqBtn(freq === k)}>
              {label}
            </button>
          ))}
        </div>

        {freq === "cycle" ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <Dropdown
                open={cycleEveryOpen}
                onOpenChange={setCycleEveryOpen}
                placement="top"
                width={110}
                triggerClassName={`flex h-8 items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm transition-colors ${cycleEveryOpen ? "border-[var(--mw-brand)] ring-[3px] ring-[#D9E1FF]" : "border-[var(--mw-dialog-field-border)] hover:border-[var(--mw-brand)]"} bg-[var(--mw-dialog-field-bg)] text-[var(--mw-gray-1)]`}
                trigger={
                  <span className="min-w-0 flex-1 truncate text-left">
                    {cycleEveryLabel(cycleEvery)}
                  </span>
                }
              >
                <DropdownItem active={cycleEvery === "daily"} onClick={() => { setCycleEvery("daily"); setCycleEveryOpen(false); }}>
                  {t("automation.modal.cycle_daily")}
                </DropdownItem>
                <DropdownItem active={cycleEvery === "weekly"} onClick={() => { setCycleEvery("weekly"); setCycleEveryOpen(false); }}>
                  {t("automation.modal.cycle_weekly")}
                </DropdownItem>
                <DropdownItem active={cycleEvery === "biweekly"} onClick={() => { setCycleEvery("biweekly"); setCycleEveryOpen(false); }}>
                  {t("automation.modal.cycle_biweekly")}
                </DropdownItem>
                <DropdownItem active={cycleEvery === "monthly"} onClick={() => { setCycleEvery("monthly"); setCycleEveryOpen(false); }}>
                  {t("automation.modal.cycle_monthly")}
                </DropdownItem>
                <DropdownItem active={cycleEvery === "statutory"} onClick={() => { setCycleEvery("statutory"); setCycleEveryOpen(false); }}>
                  {t("automation.modal.cycle_statutory")}
                </DropdownItem>
              </Dropdown>
              {cycleEvery === "weekly" || cycleEvery === "biweekly" ? (
                <WeekdayMultiSelect
                  open={weekdaysOpen}
                  onOpenChange={setWeekdaysOpen}
                  weekdays={weekdays}
                  onToggle={(v) =>
                    setWeekdays((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]))
                  }
                  showTwo={cycleEvery === "biweekly"}
                />
              ) : null}
              {cycleEvery === "monthly" ? (
                <MonthDayMultiSelect
                  open={monthDaysOpen}
                  onOpenChange={setMonthDaysOpen}
                  monthDays={monthDays}
                  onToggle={(v) =>
                    setMonthDays((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]))
                  }
                />
              ) : null}
              <TimePicker
                placement="top"
                value={time}
                onChange={setTime}
                placeholder={t("automation.modal.time_select")}
                className={`!w-auto flex-1 ${dialogPickerClass}`}
              />
            </div>
          </div>
        ) : null}

        {freq === "interval" ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-nowrap items-center gap-3 text-sm leading-5 text-[var(--mw-gray-1)]">
              <TimePicker
                placement="top"
                value={intervalWindowStart}
                onChange={setIntervalWindowStart}
                className="!h-8 !w-[135px] shrink-0 !rounded-[6px] !border-[var(--mw-gray-6)] !bg-white dark:!border-[color:var(--mw-divider)] dark:!bg-transparent"
              />
              <span className="shrink-0">{t("automation.modal.interval_start")}</span>
              <TimePicker
                placement="top"
                allowDayEnd
                value={intervalWindowEnd}
                onChange={setIntervalWindowEnd}
                className="!h-8 !w-[135px] shrink-0 !rounded-[6px] !border-[var(--mw-gray-6)] !bg-white dark:!border-[color:var(--mw-divider)] dark:!bg-transparent"
              />
              <span className="shrink-0">{t("automation.modal.interval_end")}</span>
              <span className="shrink-0">{t("automation.modal.interval_every")}</span>
              <input
                type="number"
                min={1}
                className="h-8 w-[72px] shrink-0 rounded-[6px] border border-[var(--mw-gray-6)] bg-white px-2 text-sm leading-[22px] text-[var(--mw-gray-1)] outline-none focus:border-[var(--mw-brand)] dark:border-[color:var(--mw-divider)] dark:bg-transparent"
                value={intervalEvery}
                onChange={(e) => setIntervalEvery(e.target.value)}
              />
              <span className="flex h-8 w-[72px] shrink-0 items-center rounded-[6px] border border-[var(--mw-gray-6)] bg-white px-2 text-sm text-[var(--mw-gray-1)] dark:border-[color:var(--mw-divider)] dark:bg-transparent">
                {t("automation.modal.unit_hour")}
              </span>
              <span>{t("automation.modal.interval_once")}</span>
            </div>
            {intervalWindowInvalid ? (
              <p className="m-0 text-sm leading-[22px] text-[var(--mw-error)]">{t("automation.modal.interval_window_invalid")}</p>
            ) : null}
          </div>
        ) : null}

        {freq === "once" ? (
          <div className="flex flex-col gap-2">
            <DateTimePicker
              side="top"
              value={combineDateTime(onceDate, onceTime)}
              showSeconds={false}
              onChange={(iso) => {
                const { date, time } = splitDateTime(iso);
                setOnceDate(date);
                setOnceTime(time);
              }}
              placeholder={t("automation.modal.datetime_select")}
              className={dialogPickerClass}
            />
            {onceInvalid && !onceAlertDismissed ? (
              <div className="flex items-center gap-2 rounded-[6px] bg-[var(--mw-error-surface)] px-6 py-2">
                <CircleAlert className="size-[18px] shrink-0 text-[var(--mw-error)]" />
                <span className="flex-1 text-sm leading-[22px] text-[var(--mw-gray-1)]">
                  {onceMissing ? t("automation.modal.once_alert_missing") : t("automation.modal.once_alert_past")}
                </span>
                <button
                  type="button"
                  onClick={() => setOnceAlertDismissed(true)}
                  className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-3)]"
                  aria-label={t("automation.modal.alert_close")}
                >
                  <X className="size-4" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 生效日期区间 (cycle / interval only) */}
      {freq !== "once" ? (
        <div className="mb-1 flex flex-col gap-2">
          <label className="text-base text-[var(--mw-gray-2)]">
            {t("automation.modal.field_effective_range")}<span className="text-[var(--mw-gray-3)]">{t("automation.modal.field_effective_range_hint")}</span>
          </label>
          <DateRangePicker
            side="top"
            startValue={startDate ? new Date(`${startDate}T00:00:00`).toISOString() : ""}
            endValue={endDate ? new Date(`${endDate}T23:59:00`).toISOString() : ""}
            onStartChange={(iso) => {
              const { date } = splitDateTime(iso);
              setStartDate(date);
            }}
            onEndChange={(iso) => {
              const { date } = splitDateTime(iso);
              setEndDate(date);
            }}
            className={dialogPickerClass}
          />
        </div>
      ) : null}
    </ModalShell>
    {countLimitAlert ? (
      <div className="fixed left-1/2 top-[52px] z-[60] flex h-12 w-[574px] -translate-x-1/2 items-center gap-2 rounded-[6px] bg-[var(--mw-notice-chip-bg)] px-6">
        <TriangleAlert className="size-5 shrink-0 text-[var(--mw-notice)]" />
        <span className="flex-1 text-sm leading-[22px] text-[var(--mw-gray-1)]">
          {renderDigitsMedium(
            t(
              countLimitAlert.kind === "active-count"
                ? "automation.modal.limit_active_count"
                : "automation.modal.limit_timepoint_count",
              { limit: countLimitAlert.limit },
            ),
          )}
        </span>
      </div>
    ) : null}
    {keyEditor ? (
      <McpKeyModal
        connector={keyEditor.connector}
        saved={connectorOverrides[keyEditor.connector.id]?.secrets ?? {}}
        onClose={() => setKeyEditor(null)}
        onSave={saveConnectorKeys}
      />
    ) : null}
    </>
  );
}
