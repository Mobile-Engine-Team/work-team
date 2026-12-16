/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import type * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { CalendarDays, ChevronLeft, ChevronRight, FileText, RefreshCw } from "lucide-react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { MwButton } from "../kit";
import type { AuditAction, BehaviorKind, Cursor, RiskLevel, VenusGuardOk } from "./api-types";
import { actionBadgeClass, actionLabel, actionTextClass, auditLoadErrorMessage, directionLabel, kindLabel, riskBadgeClass, riskLabel, riskTextClass } from "./display";
import { fetchAllCursorRows, joinRuleNames } from "./audit-requirements";
import type { RuleHit } from "./api-types";
import { AuditAllowedStatIcon } from "./audit-stat-icon-allowed";
import { AuditBlockedStatIcon } from "./audit-stat-icon-blocked";
import { AuditRiskStatIcon } from "./audit-stat-icon-risk";
import { AuditTotalStatIcon } from "./audit-stat-icon-total";

/**
 * 审计弹窗共用壳:大尺寸 Dialog(设计稿①③的列表弹窗形态)。与 MwConfirmDialog
 * 一样开在设置弹窗之内,沿用 forceRender 遮罩 + z 层夹心的处理。
 */
export function AuditDialogShell(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay forceRender className="z-[55] bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={props.title}
          className={cn(
            "fixed start-1/2 top-1/2 z-[60] flex h-[min(871px,calc(100%-2rem))] w-[min(1276px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none",
            props.className,
          )}
        >
          <div className="flex h-[100px] shrink-0 items-start justify-between border-b border-[var(--mw-gray-6)] px-6 py-5">
            <div className="flex flex-col gap-1">
              <span className="text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">{props.title}</span>
              {props.subtitle ? (
                <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">{props.subtitle}</span>
              ) : null}
            </div>
            <button
              type="button"
              aria-label="close"
              className="rounded p-1 text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
              onClick={() => props.onOpenChange(false)}
            >
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">{props.children}</div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

type AuditStatVariant = "total" | "blocked" | "allowed" | RiskLevel;

const STAT_CARD_TOKENS: Record<AuditStatVariant, { background: string; accent: string; value: string }> = {
  total: {
    background: "var(--mw-audit-stat-total-bg)",
    accent: "var(--mw-audit-stat-total-accent)",
    value: "var(--mw-audit-stat-total-value)",
  },
  blocked: {
    background: "var(--mw-audit-stat-blocked-bg)",
    accent: "var(--mw-audit-stat-blocked-accent)",
    value: "var(--mw-audit-stat-blocked-value)",
  },
  allowed: {
    background: "var(--mw-audit-stat-allowed-bg)",
    accent: "var(--mw-audit-stat-allowed-accent)",
    value: "var(--mw-audit-stat-allowed-value)",
  },
  critical: {
    background: "var(--mw-audit-stat-critical-bg)",
    accent: "var(--mw-audit-stat-critical-accent)",
    value: "var(--mw-audit-stat-critical-value)",
  },
  high: {
    background: "var(--mw-audit-stat-high-bg)",
    accent: "var(--mw-audit-stat-high-accent)",
    value: "var(--mw-audit-stat-high-value)",
  },
  medium: {
    background: "var(--mw-audit-stat-medium-bg)",
    accent: "var(--mw-audit-stat-medium-accent)",
    value: "var(--mw-audit-stat-medium-value)",
  },
  low: {
    background: "var(--mw-audit-stat-low-bg)",
    accent: "var(--mw-audit-stat-low-accent)",
    value: "var(--mw-audit-stat-low-value)",
  },
  none: {
    background: "var(--mw-audit-stat-normal-bg)",
    accent: "var(--mw-audit-stat-normal-accent)",
    value: "var(--mw-audit-stat-normal-value)",
  },
};

/** MasterGo 审计统计卡：渐变底、左侧数据、右侧原始矢量图标。 */
export function StatCard(props: { label: string; value: React.ReactNode; variant: AuditStatVariant }) {
  const tokens = STAT_CARD_TOKENS[props.variant];
  return (
    <div
      className="relative flex h-[120px] flex-col items-start overflow-hidden rounded-[8px] px-6 pt-6"
      style={{ backgroundImage: tokens.background }}
    >
      <span
        aria-hidden="true"
        className="absolute -left-[18px] -top-[30px] size-[81px] rounded-full"
        style={{ backgroundImage: tokens.accent }}
      />
      <span className="relative z-[1] text-[16px] leading-6 text-[var(--mw-gray-2)]">{props.label}</span>
      <span className="relative z-[1] mt-2 text-[24px] font-semibold leading-8" style={{ color: tokens.value }}>
        {props.value}
      </span>
      <span className="absolute right-6 top-[27px]">
        {props.variant === "total" ? <AuditTotalStatIcon /> : null}
        {props.variant === "blocked" ? <AuditBlockedStatIcon /> : null}
        {props.variant === "allowed" ? <AuditAllowedStatIcon /> : null}
        {props.variant === "critical" || props.variant === "high" || props.variant === "medium" || props.variant === "low" || props.variant === "none" ? (
          <AuditRiskStatIcon level={props.variant} className="mt-1.5" />
        ) : null}
      </span>
    </div>
  );
}

export function RiskBadge(props: { level: RiskLevel | string | null | undefined }) {
  return (
    <span className={cn("inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-[4px] px-2 text-[14px] font-medium leading-5", riskBadgeClass(props.level))}>
      {riskLabel(props.level)}
    </span>
  )
}

export function ActionBadge(props: { action: AuditAction | string | null | undefined }) {
  return (
    <span className={cn("inline-flex items-center rounded-[4px] px-2 py-0.5 text-[12px] font-medium leading-5", actionBadgeClass(props.action))}>
      {actionLabel(props.action)}
    </span>
  )
}

export function RiskText(props: { level: RiskLevel | string | null | undefined }) {
  return <span className={cn("text-[12px] font-medium", riskTextClass(props.level))}>{riskLabel(props.level)}</span>
}

export function ActionText(props: { action: AuditAction | string | null | undefined }) {
  return <span className={cn("text-[12px] font-medium", actionTextClass(props.action))}>{actionLabel(props.action)}</span>
}

export function KindBadge(props: { kind: BehaviorKind | string | null | undefined }) {
  const injection = props.kind === "injection";
  return (
    <span
      className={cn(
        "inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-[4px] px-2 text-[14px] font-medium leading-5",
        injection
          ? "bg-[var(--mw-audit-kind-injection-bg)] text-[var(--mw-audit-kind-injection)]"
          : "bg-[var(--mw-audit-kind-behavior-bg)] text-[var(--mw-audit-kind-behavior)]",
      )}
    >
      {kindLabel(props.kind)}
    </span>
  );
}

export function DirectionBadge(props: { direction: "input" | "output" | string | null | undefined }) {
  const output = props.direction === "output";
  return (
    <span
      className={cn(
        "inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-[4px] px-2 text-[14px] font-medium leading-5",
        output
          ? "bg-[var(--mw-audit-direction-output-bg)] text-[var(--mw-audit-direction-output)]"
          : "bg-[var(--mw-audit-direction-input-bg)] text-[var(--mw-audit-direction-input)]",
      )}
    >
      {directionLabel(props.direction)}
    </span>
  );
}

export function ActionState(props: { action: AuditAction | string | null | undefined }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[14px] text-[var(--mw-gray-2)]">
      <span
        aria-hidden="true"
        className={cn(
          "size-[6px] rounded-full",
          props.action === "blocked"
            ? "bg-[var(--mw-audit-action-blocked)]"
            : "bg-[var(--mw-audit-action-allowed)]",
        )}
      />
      {actionLabel(props.action)}
    </span>
  );
}

/**
 * 拉取插件筛选后的全部不透明游标页，前端只负责需求稿要求的展示分页。 */
export function useCompleteAuditDataset<TRow, TStats>(options: {
  enabled: boolean
  fetchPage: (cursor: Cursor | undefined) => Promise<VenusGuardOk<TRow[], TStats>>
  datasetKey?: string
}) {
  const { datasetKey, enabled, fetchPage } = options
  const [rows, setRows] = useState<TRow[]>([])
  const [stats, setStats] = useState<TStats | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fetchRef = useRef(fetchPage)
  const requestIdRef = useRef(0)
  fetchRef.current = fetchPage

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    setError(null)
    try {
      const result = await fetchAllCursorRows(fetchRef.current)
      if (requestId !== requestIdRef.current) return
      setRows(result.rows)
      setStats(result.stats)
    } catch (err) {
      if (requestId !== requestIdRef.current) return
      setError(auditLoadErrorMessage(err))
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      requestIdRef.current += 1
      setRows([])
      setStats(undefined)
      setError(null)
      return
    }
    void load()
  }, [datasetKey, enabled, load])

  const reload = useCallback(() => {
    void load()
  }, [load])

  return { rows, stats, loading, error, reload }
}

/** 分页栏:需求稿的图标翻页 + 当前页码；游标只支持顺序翻页。 */
export function PagerBar(props: {
  pageIndex: number
  hasMore: boolean
  loading?: boolean
  onPrev: () => void
  onNext: () => void
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        disabled={props.pageIndex === 0 || props.loading}
        onClick={props.onPrev}
        aria-label={t("mw_settings.vg.page.prev")}
        className="inline-flex size-8 items-center justify-center rounded-[3px] border border-[var(--mw-gray-6)] text-[12px] text-[var(--mw-gray-2)] enabled:hover:bg-[var(--mw-gray-9)] disabled:opacity-40"
      >
        <ChevronLeft className="size-3.5" />
      </button>
      <span className="inline-flex size-8 items-center justify-center rounded-[3px] bg-[var(--mw-brand)] text-[13px] text-white">
        {props.pageIndex + 1}
      </span>
      {props.hasMore ? (
        <button
          type="button"
          disabled={props.loading}
          onClick={props.onNext}
          aria-label={t("mw_settings.vg.page.next")}
          className="inline-flex size-8 items-center justify-center rounded-[3px] border border-[var(--mw-gray-6)] text-[13px] text-[var(--mw-gray-2)] enabled:hover:bg-[var(--mw-gray-9)] disabled:opacity-40"
        >
          {props.pageIndex + 2}
        </button>
      ) : null}
      <button
        type="button"
        disabled={!props.hasMore || props.loading}
        onClick={props.onNext}
        aria-label={t("mw_settings.vg.page.next")}
        className="inline-flex size-8 items-center justify-center rounded-[3px] border border-[var(--mw-gray-6)] text-[12px] text-[var(--mw-gray-2)] enabled:hover:bg-[var(--mw-gray-9)] disabled:opacity-40"
      >
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  )
}

export function AuditFooter(props: {
  total: number | undefined;
  pageSize: number;
  pageSizeOptions?: readonly number[];
  onPageSizeChange?: (pageSize: number) => void;
  pageIndex: number;
  hasMore: boolean;
  loading?: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex items-center justify-between border-t border-[var(--mw-gray-6)] px-6 py-4">
      <span className="text-[13px] text-[var(--mw-gray-3)]">
        {t("mw_settings.vg.footer", {
          total: String(props.total ?? 0),
          pageSize: String(props.pageSize),
          page: String(props.pageIndex + 1),
        })}
      </span>
      <div className="flex items-center gap-4">
        {props.pageSizeOptions && props.onPageSizeChange ? (
          <select
            aria-label={t("mw_settings.vg.footer_page_size")}
            value={props.pageSize}
            onChange={(event) => props.onPageSizeChange?.(Number(event.target.value))}
            className="h-8 rounded-[3px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 text-[13px] text-[var(--mw-gray-2)] outline-none"
          >
            {props.pageSizeOptions.map((size) => (
              <option key={size} value={size}>{t("mw_settings.vg.footer_page_size_option", { size: String(size) })}</option>
            ))}
          </select>
        ) : null}
        <PagerBar {...props} />
      </div>
    </div>
  );
}

export function CompactAuditFooter(props: Omit<Parameters<typeof AuditFooter>[0], "pageSize">) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-[var(--mw-gray-6)] px-4 py-3">
      <span className="whitespace-nowrap text-[12px] text-[var(--mw-gray-3)]">
        {t("mw_settings.vg.footer_compact", { total: String(props.total ?? 0) })}
      </span>
      <PagerBar {...props} />
    </div>
  )
}

export function EmptyAuditState(props: { loading?: boolean }) {
  if (props.loading) {
    return <div className="text-[14px] text-[var(--mw-gray-3)]">{t("mw_settings.security.loading")}</div>;
  }
  return (
    <div className="flex flex-col items-center gap-3 text-[var(--mw-gray-4)]">
      <span className="relative flex size-20 items-center justify-center rounded-full bg-[var(--mw-gray-9)]">
        <FileText className="size-10 opacity-50" strokeWidth={1.4} />
      </span>
      <span className="text-[13px]">{t("mw_settings.vg.empty")}</span>
    </div>
  );
}

export function RuleNames(props: { hits: RuleHit[] }) {
  const text = joinRuleNames(props.hits);
  return (
    <span className="block max-w-full truncate" title={text === "-" ? undefined : text}>
      {text}
    </span>
  );
}

export function DateRangeFilter(props: {
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
}) {
  return (
    <div className="flex h-9 items-center rounded-[3px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 text-[13px] text-[var(--mw-gray-3)]">
      <CalendarDays className="mr-1 size-3.5 shrink-0 text-[var(--mw-gray-4)]" />
      <input
        type="date"
        aria-label={t("mw_settings.vg.filter.from")}
        value={props.from}
        max={props.to || undefined}
        onChange={(event) => props.onFromChange(event.target.value)}
        className="w-[124px] bg-transparent text-[13px] text-[var(--mw-gray-2)] outline-none"
      />
      <span className="px-1">—</span>
      <input
        type="date"
        aria-label={t("mw_settings.vg.filter.to")}
        value={props.to}
        min={props.from || undefined}
        onChange={(event) => props.onToChange(event.target.value)}
        className="w-[124px] bg-transparent text-[13px] text-[var(--mw-gray-2)] outline-none"
      />
    </div>
  );
}

/** 「更新」按钮(设计稿:蓝色 + 刷新图标)。 */
export function FilterField(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex h-[38px] items-center gap-1 text-[14px] text-[var(--mw-gray-2)]">
      <span className="whitespace-nowrap">{props.label}</span>
      {props.children}
    </label>
  )
}

export function RefreshButton(props: { onClick: () => void; loading?: boolean; variant?: "primary" | "secondary" }) {
  return (
    <MwButton variant={props.variant ?? "primary"} size="sm" onClick={props.onClick} disabled={props.loading}>
      <RefreshCw className={cn("size-3.5", props.loading && "animate-spin")} />
      {t("mw_settings.vg.refresh")}
    </MwButton>
  )
}
