/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";

import type { SandboxAuditPage, SandboxAuditRecord, SandboxClient } from "@/app/lib/engine-sandbox";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { MwButton, MwSelect } from "../kit";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";
import { SandboxSubPageHeader } from "./sub-page-header";
import {
  DEFAULT_SANDBOX_AUDIT_FILTER,
  SANDBOX_AUDIT_OUTCOME_DOT_CLASS,
  SANDBOX_AUDIT_PAGE_SIZE,
  formatSandboxAuditTime,
  sandboxAuditChoiceKey,
  sandboxAuditDecisionSourceKey,
  sandboxAuditHitTypeKey,
  sandboxAuditKindKey,
  sandboxAuditOperationLabelKey,
  sandboxAuditOutcome,
  sandboxAuditOutcomeKey,
  sandboxAuditTimestamp,
  toSandboxAuditResult,
  type SandboxAuditFilter,
  type SandboxAuditOutcome,
} from "./audit-log";

// 列宽照高保 359:47796（安全能力 82 / 操作自适应 / 结果 63 / 时间 163）；处置模式列已按 PRD 4.3 删除。
const COLUMN = {
  capability: "w-[82px] shrink-0",
  operation: "min-w-0 flex-1",
  result: "w-[63px] shrink-0",
  time: "w-[163px] shrink-0",
} as const;

/**
 * 设置页内的沙箱审计日志子页（PRD 4.3 与高保 359:16881）：统计区为全部/放行/拒绝，
 * 筛选只保留结果，列表按 SDK 接收时间倒序分页，点行进详情。
 * 数据源为 SDK 0.1.2 的审计历史接口（GET /global/sandbox/audit/records）：一条记录＝一次审批或一条
 * 不弹审批窗的文件判定，同一个审批的选择与最终处置已由 SDK 合并成一条，因此审批类操作也会出现在这里。
 * 接口按游标分页，高保的编号分页器无法据此还原（跳页需要重新走游标），改为固定 20 条/页 + 上一页/下一页 + 当前页码。
 */
export function SandboxAuditLogPage(props: { client: SandboxClient | null; onBack: () => void }) {
  const [filter, setFilter] = useState<SandboxAuditFilter>(DEFAULT_SANDBOX_AUDIT_FILTER);
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [pageIndex, setPageIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<SandboxAuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<SandboxAuditRecord | null>(null);
  const cursor = cursors[pageIndex];

  useEffect(() => {
    const client = props.client;
    if (!client) {
      setLoading(false);
      setFailed(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void (async () => {
      try {
        const result = await client.audit({
          result: filter.result === "all" ? undefined : filter.result,
          limit: SANDBOX_AUDIT_PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        });
        if (cancelled) return;
        setData(result);
        setLoading(false);
      } catch {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.client, filter.result, cursor, attempt]);

  const reload = () => setAttempt((value) => value + 1);
  const applyFilter = (next: Partial<SandboxAuditFilter>) => {
    setFilter((current) => ({ ...current, ...next }));
    setCursors([undefined]);
    setPageIndex(0);
  };
  const nextPage = () => {
    if (!data?.nextCursor) return;
    setCursors((current) => [...current.slice(0, pageIndex + 1), data.nextCursor]);
    setPageIndex(pageIndex + 1);
  };

  if (selected) return <AuditDetail entry={selected} onBack={() => setSelected(null)} />;

  const summary = data?.summary;
  const statBlocks: Array<{ label: string; value: number | undefined }> = [
    { label: t(`${KEY}.audit.stat.total`), value: summary?.total },
    { label: t(`${KEY}.audit.stat.allowed`), value: summary?.allowed },
    { label: t(`${KEY}.audit.stat.blocked`), value: summary?.blocked },
  ];

  return (
    <div className="flex flex-col gap-4 [font-family:var(--mw-font-family-cn)]">
      <SandboxSubPageHeader title={t(`${KEY}.audit.title`)} onBack={props.onBack} />

      {/* 统计区按高保：全部 / 放行 / 拒绝；不随结果筛选收窄。 */}
      <div className="grid grid-cols-3 gap-4">
        {statBlocks.map((block) => (
          <StatBlock key={block.label} label={block.label} value={block.value} />
        ))}
      </div>

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <FilterSelect
            label={t(`${KEY}.audit.filter.result`)}
            value={filter.result}
            options={[
              { value: "all", label: t(`${KEY}.audit.filter.result.all`) },
              { value: "allow", label: t(`${KEY}.audit.result.allow`) },
              { value: "block", label: t(`${KEY}.audit.result.block`) },
              { value: "pending", label: t(`${KEY}.audit.result.pending`) },
              { value: "unconfirmed", label: t(`${KEY}.audit.result.unconfirmed`) },
            ]}
            onChange={(value) => {
              const result = toSandboxAuditResult(value);
              if (result !== null) applyFilter({ result });
            }}
          />
        </div>
        <MwButton
          variant="secondary"
          size="sm"
          disabled={loading}
          className="gap-1.5 border-[var(--mw-gray-6)] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-2)]"
          onClick={reload}
        >
          <RefreshCw className={cn("size-4", loading && "animate-spin")} aria-hidden />
          {t(`${KEY}.audit.action.refresh`)}
        </MwButton>
      </div>

      {data?.incomplete ? <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{t(`${KEY}.audit.incomplete`)}</p> : null}

      <div>
        <TableHeader />
        {failed ? <TableNotice text={t(`${KEY}.audit.load_failed`)} tone="error" /> : null}
        {!failed && loading && data === null ? <TableNotice text={t("mw_settings.security.loading")} /> : null}
        {!failed && data !== null && data.items.length === 0 ? <TableNotice text={t(`${KEY}.audit.list.empty`)} /> : null}
        {data?.items.map((entry) => (
          <AuditRow key={entry.id} entry={entry} onOpen={() => setSelected(entry)} />
        ))}
      </div>

      {data !== null && (pageIndex > 0 || data.nextCursor) ? (
        <AuditPager page={pageIndex + 1} canPrev={pageIndex > 0} canNext={data.nextCursor !== undefined} onPrev={() => setPageIndex(pageIndex - 1)} onNext={nextPage} />
      ) : null}
    </div>
  );
}

function StatBlock(props: { label: string; value: number | undefined }) {
  return (
    <div className="flex min-h-[76px] flex-col justify-center gap-0.5 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3">
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{props.label}</span>
      <span className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">{props.value ?? "-"}</span>
    </div>
  );
}

// 触发器几何照高保 359:40656：宽 112、左右内边距 8、与箭头间距 8，文字区实测 70 宽，四字文案（56）不外溢。
// MwSelect 缺省的 px-3 + gap-5 在 112 宽里只余 50，会把「全部模式」「全部结果」截成省略号；
// 宽度只设下限不写死，英文长选项（Default protection 需 110）才不会被切。
const FILTER_SELECT_CLASS = "min-w-[112px] gap-2 px-2";

function FilterSelect(props: { label: string; value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void }) {
  return (
    <span className="flex items-center gap-2">
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{props.label}</span>
      <MwSelect aria-label={props.label} value={props.value} options={props.options} onChange={props.onChange} className={FILTER_SELECT_CLASS} />
    </span>
  );
}

function TableHeader() {
  return (
    <div className="flex items-center border-b border-[var(--mw-gray-7)] bg-[var(--mw-gray-9)] text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
      <span className={cn(COLUMN.capability, "px-2 py-4 text-center")}>{t(`${KEY}.audit.column.capability`)}</span>
      <span className={cn(COLUMN.operation, "px-2 py-4")}>{t(`${KEY}.audit.column.operation`)}</span>
      <span className={cn(COLUMN.result, "px-2 py-4 text-center")}>{t(`${KEY}.audit.column.result`)}</span>
      <span className={cn(COLUMN.time, "px-2 py-4")}>{t(`${KEY}.audit.column.time`)}</span>
    </div>
  );
}

function AuditRow(props: { entry: SandboxAuditRecord; onOpen: () => void }) {
  const { entry } = props;
  const outcome = sandboxAuditOutcome(entry);
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className="flex w-full items-center border-b border-[var(--mw-gray-7)] text-left last:border-b-0 hover:bg-[var(--mw-gray-9)]"
    >
      <span className={cn(COLUMN.capability, "flex items-center justify-center px-2 py-4")}>
        <span className="inline-flex items-center rounded-[4px] bg-[var(--mw-gray-8)] px-2 py-[3px] text-[12px] leading-5 text-[var(--mw-gray-2)]">
          {t(`${KEY}.audit.capability.file`)}
        </span>
      </span>
      <span className={cn(COLUMN.operation, "truncate px-2 py-4 text-[14px] leading-[22px] text-[var(--mw-gray-2)]")} title={entry.path}>
        {entry.path}
      </span>
      <span className={cn(COLUMN.result, "flex items-center justify-center gap-1.5 px-2 py-4")}>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", SANDBOX_AUDIT_OUTCOME_DOT_CLASS[outcome])} />
        <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">{t(sandboxAuditOutcomeKey(outcome))}</span>
      </span>
      <span className={cn(COLUMN.time, "px-2 py-4 text-[14px] leading-[22px] text-[var(--mw-gray-2)]")}>
        {formatSandboxAuditTime(sandboxAuditTimestamp(entry))}
      </span>
    </button>
  );
}

function TableNotice(props: { text: string; tone?: "error" }) {
  return (
    <div className="border-b border-[var(--mw-gray-7)] py-10 text-center text-[14px] leading-[22px]">
      <span className={props.tone === "error" ? "text-[var(--mw-error)]" : "text-[var(--mw-gray-3)]"}>{props.text}</span>
    </div>
  );
}

/**
 * 游标分页器：固定 20 条/页（PRD 4.2/4.3 禁止全量），只保留上一页/下一页与当前页码。
 * 高保的编号分页器需要服务端页码，SDK 审计接口按游标翻页，跳页只能重新走游标，故不还原编号按钮。
 */
function AuditPager(props: { page: number; canPrev: boolean; canNext: boolean; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="flex items-center justify-end gap-4">
      <span className="inline-flex h-[30px] items-center rounded-[3px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
        {t(`${KEY}.audit.page_size`, { size: SANDBOX_AUDIT_PAGE_SIZE })}
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t(`${KEY}.audit.pager.prev`)}
          disabled={!props.canPrev}
          onClick={props.onPrev}
          className="flex size-[18px] items-center justify-center text-[var(--mw-gray-2)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <span className="min-w-[64px] text-center text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
          {t(`${KEY}.audit.pager.page`, { page: props.page })}
        </span>
        <button
          type="button"
          aria-label={t(`${KEY}.audit.pager.next`)}
          disabled={!props.canNext}
          onClick={props.onNext}
          className="flex size-[18px] items-center justify-center text-[var(--mw-gray-2)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** 详情（高保 359:53017）：操作信息 + 操作内容灰底；命中来源供方 V2.6 起提供，按可用字段展示。 */
function AuditDetail(props: { entry: SandboxAuditRecord; onBack: () => void }) {
  const { entry } = props;
  const outcome = sandboxAuditOutcome(entry);
  const operationKey = sandboxAuditOperationLabelKey(entry);
  const operationLabel = operationKey ? t(operationKey) : entry.operation ?? "-";
  const hitTypeKey = sandboxAuditHitTypeKey(entry.hitType);
  return (
    <div className="flex flex-col gap-4 [font-family:var(--mw-font-family-cn)]">
      <SandboxSubPageHeader title={t(`${KEY}.audit.detail.title`)} onBack={props.onBack} />
      <div className="flex flex-col gap-4 rounded-[10px] border border-[var(--mw-gray-7)] p-4">
        <SectionTitle text={t(`${KEY}.audit.section.operation`)} />
        <div className="flex flex-col gap-2">
          <DetailRow label={t(`${KEY}.audit.row.time`)} value={formatSandboxAuditTime(sandboxAuditTimestamp(entry))} />
          <DetailRow label={t(`${KEY}.audit.row.capability`)} value={t(`${KEY}.audit.capability.file`)} />
          <DetailRow label={t(`${KEY}.audit.row.kind`)} value={t(sandboxAuditKindKey(entry.kind))} />
          {hitTypeKey || entry.hitType ? (
            <DetailRow label={t(`${KEY}.audit.row.hit_type`)} value={hitTypeKey ? t(hitTypeKey) : entry.hitType ?? "-"} />
          ) : null}
          <DetailRow
            label={t(`${KEY}.audit.row.result`)}
            value={
              <span className="flex items-center gap-1.5">
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", SANDBOX_AUDIT_OUTCOME_DOT_CLASS[outcome])} />
                {t(sandboxAuditOutcomeKey(outcome))}
              </span>
            }
          />
        </div>
        <span aria-hidden className="block h-px w-full bg-[var(--mw-gray-7)]" />
        <SectionTitle text={t(`${KEY}.audit.section.content`)} />
        <div className="flex flex-col gap-2 rounded-[10px] bg-[var(--mw-gray-9)] p-4">
          <DetailRow label={`${operationLabel}：`} value={entry.path} labelClassName="w-[70px]" gapClassName="gap-1.5" wrap />
          {entry.dstPath ? <DetailRow label={`${t("sandbox.destination")}：`} value={entry.dstPath} labelClassName="w-[70px]" gapClassName="gap-1.5" wrap /> : null}
          <DetailRow label={t(`${KEY}.audit.row.disposition`)} value={t(sandboxAuditOutcomeKey(outcome))} labelClassName="w-[70px]" gapClassName="gap-1.5" />
          {entry.choice ? (
            <DetailRow label={t(`${KEY}.audit.row.choice`)} value={t(sandboxAuditChoiceKey(entry.choice))} labelClassName="w-[70px]" gapClassName="gap-1.5" />
          ) : null}
          {entry.decisionSource ? (
            <DetailRow label={t(`${KEY}.audit.row.decision_source`)} value={t(sandboxAuditDecisionSourceKey(entry.decisionSource))} labelClassName="w-[70px]" gapClassName="gap-1.5" />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function SectionTitle(props: { text: string }) {
  return <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{props.text}</span>;
}

function DetailRow(props: { label: string; value: ReactNode; labelClassName?: string; gapClassName?: string; wrap?: boolean }) {
  return (
    <span className={cn("flex items-start", props.gapClassName ?? "gap-4")}>
      <span className={cn("shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-3)]", props.labelClassName ?? "w-14")}>
        {props.label}
      </span>
      <span className={cn("min-w-0 flex-1 text-[14px] leading-[22px] text-[var(--mw-gray-1)]", props.wrap && "break-all")}>
        {props.value}
      </span>
    </span>
  );
}
