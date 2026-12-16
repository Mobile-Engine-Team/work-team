/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n";
import { MwSelect } from "../kit";
import type { AuditAction, BehaviorDto, BehaviorKind, BehaviorListQuery, RiskLevel } from "./api-types";
import { fetchVenusguardBehaviors } from "./client";
import { ActionState, AuditDialogShell, AuditFooter, DateRangeFilter, EmptyAuditState, FilterField, KindBadge, RefreshButton, RiskBadge, RuleNames, StatCard, useCompleteAuditDataset } from "./audit-kit";
import { behaviorCategoryLabel, formatTimestamp, kindLabel } from "./display";
import { BehaviorDetailDialog } from "./detail-dialog";
import { DEFAULT_AUDIT_FILTERS, paginateRows, sortBehaviorsNewestFirst, toVenusguardAuditQuery } from "./audit-requirements";

const PAGE_SIZE = 10

/** 行为审计列表(设计稿①:统计卡 + 筛选 + 7 列表格 + 分页;行点击看明细④⑤)。 */
export function BehaviorAuditDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { open } = props
  const [kind, setKind] = useState<BehaviorKind | "all">("all")
  const [filters, setFilters] = useState(() => ({ ...DEFAULT_AUDIT_FILTERS }))
  const [detail, setDetail] = useState<BehaviorDto | null>(null)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const [refreshVersion, setRefreshVersion] = useState(0)

  useEffect(() => {
    if (open) return;
    setFilters({ ...DEFAULT_AUDIT_FILTERS });
    setKind("all");
    setPageIndex(0);
  }, [open]);

  const serverQuery = useMemo<BehaviorListQuery>(() => ({
    ...toVenusguardAuditQuery(filters),
    kind: kind === "all" ? undefined : kind,
  }), [filters, kind])

  const dataset = useCompleteAuditDataset<BehaviorDto, import("./api-types").BehaviorListStats>({
    enabled: open,
    datasetKey: JSON.stringify(serverQuery),
    fetchPage: (cursor) => fetchVenusguardBehaviors({ ...serverQuery, limit: 100, cursor }),
  })

  // 需规:顶部统计显示全量数据,不随筛选变。筛选只影响下方列表。
  const [fullStats, setFullStats] = useState<import("./api-types").BehaviorListStats | undefined>();
  useEffect(() => {
    if (!open) {
      setFullStats(undefined);
      return;
    }
    fetchVenusguardBehaviors({ limit: 1 })
      .then((r) => setFullStats(r.stats))
      .catch(() => setFullStats(undefined));
  }, [open, refreshVersion]);
  const visibleRows = useMemo(
    () => paginateRows(sortBehaviorsNewestFirst(dataset.rows), pageIndex, pageSize),
    [dataset.rows, pageIndex, pageSize],
  )
  const hasMore = (pageIndex + 1) * pageSize < dataset.rows.length

  useEffect(() => {
    const lastPageIndex = Math.max(0, Math.ceil(dataset.rows.length / pageSize) - 1)
    setPageIndex((current) => Math.min(current, lastPageIndex))
  }, [dataset.rows.length, pageSize])

  return (
    <>
      <AuditDialogShell
        open={open}
        onOpenChange={props.onOpenChange}
        title={t("mw_settings.security.behavior.title")}
        subtitle={t("mw_settings.security.behavior.desc")}
        className="h-[min(803px,calc(100%-2rem))] w-[min(1273px,calc(100%-2rem))]"
      >
        <div className="grid grid-cols-3 gap-6 px-6 pt-6">
          <StatCard label={t("mw_settings.vg.stat.total")} value={fullStats?.totalEvents ?? dataset.stats?.totalEvents ?? "-"} variant="total" />
          <StatCard label={t("mw_settings.vg.stat.blocked")} value={fullStats?.blocked ?? dataset.stats?.blocked ?? "-"} variant="blocked" />
          <StatCard label={t("mw_settings.vg.stat.allowed")} value={fullStats?.allowed ?? dataset.stats?.allowed ?? "-"} variant="allowed" />
        </div>

        <div className="flex items-center justify-between gap-6 px-6 py-6">
          <div className="flex min-w-0 items-center gap-6">
            <FilterField label={t("mw_settings.vg.col.action")}>
              <MwSelect
                aria-label={t("mw_settings.vg.col.action")}
                value={filters.action}
                onChange={(next) => {
                  setFilters((current) => ({ ...current, action: next as AuditAction | "all" }))
                  setPageIndex(0)
                }}
                options={[
                  { value: "all", label: t("mw_settings.vg.filter.all_action") },
                  { value: "blocked", label: t("mw_settings.vg.stat.blocked") },
                  { value: "allowed", label: t("mw_settings.vg.stat.allowed") },
                ]}
                className="w-[112px]"
              />
            </FilterField>
            <FilterField label={t("mw_settings.vg.col.risk")}>
              <MwSelect
                aria-label={t("mw_settings.vg.col.risk")}
                value={filters.riskLevel}
                onChange={(next) => {
                  setFilters((current) => ({ ...current, riskLevel: next as RiskLevel | "all" }))
                  setPageIndex(0)
                }}
                options={[
                  { value: "all", label: t("mw_settings.vg.filter.all_risk") },
                  { value: "none", label: t("mw_settings.vg.risk.none") },
                  { value: "low", label: t("mw_settings.vg.risk.low") },
                  { value: "medium", label: t("mw_settings.vg.risk.medium") },
                  { value: "high", label: t("mw_settings.vg.risk.high") },
                  { value: "critical", label: t("mw_settings.vg.risk.critical") },
                ]}
                className="w-[112px]"
              />
            </FilterField>
            <FilterField label={t("mw_settings.vg.col.kind")}>
              <MwSelect
                aria-label={t("mw_settings.vg.col.kind")}
                value={kind}
                onChange={(next) => {
                  setKind(next as BehaviorKind | "all")
                  setPageIndex(0)
                }}
                options={[
                  { value: "all", label: t("mw_settings.vg.filter.all_kind") },
                  { value: "tool_call", label: kindLabel("tool_call") },
                  { value: "injection", label: kindLabel("injection") },
                ]}
                className="w-[112px]"
              />
            </FilterField>
            <DateRangeFilter
              from={filters.from}
              to={filters.to}
              onFromChange={(from) => {
                setFilters((current) => ({ ...current, from }))
                setPageIndex(0)
              }}
              onToChange={(to) => {
                setFilters((current) => ({ ...current, to }))
                setPageIndex(0)
              }}
            />
          </div>
          <RefreshButton
            onClick={() => {
              dataset.reload()
              setRefreshVersion((current) => current + 1)
            }}
            loading={dataset.loading}
            variant="secondary"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6">
          {dataset.error ? (
            <div className="flex h-full items-center justify-center px-4 py-10 text-[14px] text-[var(--mw-gray-3)]">
              {dataset.error}
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="flex h-full items-center justify-center px-4 py-10">
              <EmptyAuditState loading={dataset.loading} />
            </div>
          ) : (
            <Table className="[&_td:first-child]:pl-6 [&_th:first-child]:pl-6">
              <TableHeader className="bg-[var(--mw-audit-table-header-bg)]">
                <TableRow className="h-[54px] hover:bg-transparent">
                  <TableHead className="h-[54px] w-[187px]">{t("mw_settings.vg.col.time")}</TableHead>
                  <TableHead className="w-[150px]">{t("mw_settings.vg.col.kind")}</TableHead>
                  <TableHead className="w-[132px]">{t("mw_settings.vg.col.category")}</TableHead>
                  <TableHead className="w-[270px]">{t("mw_settings.vg.col.summary")}</TableHead>
                  <TableHead className="w-[190px] text-center">{t("mw_settings.vg.col.rules")}</TableHead>
                  <TableHead className="w-[120px]">{t("mw_settings.vg.col.risk")}</TableHead>
                  <TableHead className="w-[176px]">{t("mw_settings.vg.col.action")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row) => (
                  <TableRow
                    key={row.eventId}
                    className="h-[54px] cursor-pointer"
                    onClick={() => setDetail(row)}
                  >
                    <TableCell className="whitespace-nowrap text-[12px] text-[var(--mw-gray-2)]">
                      {formatTimestamp(row.occurredAt)}
                    </TableCell>
                    <TableCell><KindBadge kind={row.kind} /></TableCell>
                    <TableCell className="text-[12px]">
                      {behaviorCategoryLabel(row)}
                    </TableCell>
                    <TableCell className="max-w-[340px] truncate text-[12px]" title={behaviorSummaryFull(row)}>
                      {behaviorSummary(row)}
                    </TableCell>
                    <TableCell className="max-w-[160px] text-[12px]">
                      <RuleNames hits={row.ruleHits} />
                    </TableCell>
                    <TableCell>
                      <RiskBadge level={row.riskLevel} />
                    </TableCell>
                    <TableCell>
                      <ActionState action={row.action} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>

        <AuditFooter
          total={dataset.stats?.totalEvents}
          pageSize={pageSize}
          pageSizeOptions={[10, 15, 20]}
          onPageSizeChange={(next) => {
            setPageSize(next)
            setPageIndex(0)
          }}
          pageIndex={pageIndex}
          hasMore={hasMore}
          loading={dataset.loading}
          onPrev={() => setPageIndex((current) => Math.max(0, current - 1))}
          onNext={() => {
            if (hasMore) setPageIndex((current) => current + 1)
          }}
        />
      </AuditDialogShell>

      <BehaviorDetailDialog
        row={detail}
        onClose={() => setDetail(null)}
      />
    </>
  )
}

/** 摘要列:工具调用显示参数 JSON;注入显示命中文本;两者都取不到给占位符。 */
function behaviorSummary(row: BehaviorDto): string {
  const summary = behaviorSummaryFull(row)
  return summary.length > 120 ? `${summary.slice(0, 120)}…` : summary
}

function behaviorSummaryFull(row: BehaviorDto): string {
  if (row.kind === "injection") {
    const hit = row.ruleHits[0]
    return hit?.matchedText ?? row.status
  }
  const args = row.toolArgs?.trim()
  if (!args) return row.tool ?? "-"
  return args
}
