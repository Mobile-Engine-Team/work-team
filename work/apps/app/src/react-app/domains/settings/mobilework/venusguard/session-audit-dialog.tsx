/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { MwSelect } from "../kit";
import type { AuditAction, MessageDto, MessageListQuery, RiskLevel, SessionDto, SessionListQuery } from "./api-types";
import {
  ActionState,
  AuditDialogShell,
  AuditFooter,
  DateRangeFilter,
  EmptyAuditState,
  CompactAuditFooter,
  FilterField,
  RefreshButton,
  DirectionBadge,
  RiskBadge,
  RuleNames,
  StatCard,
  useCompleteAuditDataset,
} from "./audit-kit";
import {
  allowedMessageCount,
  DEFAULT_AUDIT_FILTERS,
  paginateRows,
  sortSessionsNewestFirst,
  sortMessagesNewestFirst,
  toVenusguardAuditQuery,
} from "./audit-requirements";
import { fetchVenusguardMessages, fetchVenusguardSessions, VenusGuardError } from "./client";
import { formatTimestamp, relativeTime, riskLabel } from "./display";
import { MessageDetailDialog } from "./detail-dialog";

const SESSION_PAGE_SIZE = 15;
const MESSAGE_PAGE_SIZE = 10;

/** 会话审计：由插件筛选完整任务/消息集，前端仅按需求稿做展示分页。 */
export function SessionAuditDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { open } = props;
  const [query, setQuery] = useState("");
  const [sessionPageIndex, setSessionPageIndex] = useState(0);
  const [selected, setSelected] = useState<SessionDto | null>(null);
  const [filters, setFilters] = useState(() => ({ ...DEFAULT_AUDIT_FILTERS }));
  const [messagePageIndex, setMessagePageIndex] = useState(0);
  const [messagePageSize, setMessagePageSize] = useState(MESSAGE_PAGE_SIZE);
  const [message, setMessage] = useState<MessageDto | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    if (open) return;
    setFilters({ ...DEFAULT_AUDIT_FILTERS });
    setMessagePageIndex(0);
  }, [open]);

  const sessionQuery = useMemo<SessionListQuery>(() => {
    const normalizedQuery = query.trim();
    return normalizedQuery ? { q: normalizedQuery } : {};
  }, [query]);

  const sessions = useCompleteAuditDataset<SessionDto, import("./api-types").SessionListStats>({
    enabled: open,
    datasetKey: JSON.stringify(sessionQuery),
    fetchPage: (cursor) => fetchVenusguardSessions({ ...sessionQuery, limit: 100, cursor }),
  });
  const orderedSessions = useMemo(() => sortSessionsNewestFirst(sessions.rows), [sessions.rows]);
  const visibleSessions = useMemo(
    () => paginateRows(orderedSessions, sessionPageIndex, SESSION_PAGE_SIZE),
    [orderedSessions, sessionPageIndex],
  );
  const hasMoreSessions = (sessionPageIndex + 1) * SESSION_PAGE_SIZE < sessions.rows.length;
  const messageQuery = useMemo<MessageListQuery>(
    () => toVenusguardAuditQuery(filters),
    [filters],
  );

  const messages = useCompleteAuditDataset<MessageDto, import("./api-types").MessageListStats>({
    enabled: open && selected !== null,
    datasetKey: `${selected?.sessionId ?? ""}:${JSON.stringify(messageQuery)}`,
    fetchPage: (cursor) => {
      if (!selected) return Promise.reject(new VenusGuardError("INVALID_ARGUMENT", t("mw_settings.vg.error.no_session")));
      return fetchVenusguardMessages(selected.sessionId, { ...messageQuery, limit: 100, cursor });
    },
  });
  const orderedMessages = useMemo(() => sortMessagesNewestFirst(messages.rows), [messages.rows]);

  // 需规:顶部统计显示该会话的全量数据,不随筛选变。筛选只影响下方列表。
  const [fullMessageStats, setFullMessageStats] = useState<import("./api-types").MessageListStats | undefined>();
  useEffect(() => {
    if (!open || !selected) {
      setFullMessageStats(undefined);
      return;
    }
    fetchVenusguardMessages(selected.sessionId, { limit: 1 })
      .then((r) => setFullMessageStats(r.stats))
      .catch(() => setFullMessageStats(undefined));
  }, [open, selected?.sessionId, refreshVersion]);
  const visibleMessages = useMemo(
    () => paginateRows(orderedMessages, messagePageIndex, messagePageSize),
    [orderedMessages, messagePageIndex, messagePageSize],
  );
  const hasMoreMessages = (messagePageIndex + 1) * messagePageSize < messages.rows.length;

  useEffect(() => {
    if (!open) {
      setSelected(null);
      return;
    }
    if (sessions.rows.length === 0) {
      setSelected(null);
      return;
    }
    if (!selected || !sessions.rows.some((row) => row.sessionId === selected.sessionId)) {
      setSelected(orderedSessions[0] ?? null);
      setMessagePageIndex(0);
    }
  }, [open, selected, orderedSessions]);

  useEffect(() => {
    const lastSessionPage = Math.max(0, Math.ceil(sessions.rows.length / SESSION_PAGE_SIZE) - 1);
    setSessionPageIndex((current) => Math.min(current, lastSessionPage));
  }, [sessions.rows.length]);

  useEffect(() => {
    const lastMessagePage = Math.max(0, Math.ceil(messages.rows.length / messagePageSize) - 1);
    setMessagePageIndex((current) => Math.min(current, lastMessagePage));
  }, [messages.rows.length, messagePageSize]);

  const updateFilter = (next: Partial<typeof filters>) => {
    setFilters((current) => ({ ...current, ...next }));
    setMessagePageIndex(0);
  };

  return (
    <>
      <AuditDialogShell
        open={open}
        onOpenChange={props.onOpenChange}
        title={t("mw_settings.security.session.title")}
        subtitle={t("mw_settings.security.session.desc")}
      >
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[304px] shrink-0 flex-col border-r border-[var(--mw-gray-6)]">
            <div className="mx-6 flex items-center justify-between pb-3 pt-4">
              <span className="text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">{t("mw_settings.vg.session.list_title")}</span>
              <RefreshButton
                onClick={() => {
                  sessions.reload();
                  if (selected) messages.reload();
                  setRefreshVersion((current) => current + 1);
                }}
                loading={sessions.loading || messages.loading}
                variant="secondary"
              />
            </div>
            <label className="mx-6 mb-3 flex h-[38px] items-center gap-2 rounded-[6px] border border-[var(--mw-gray-6)] px-3 text-[var(--mw-gray-3)]">
              <Search className="size-3.5 shrink-0" />
              <input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSessionPageIndex(0);
                }}
                placeholder={t("mw_settings.vg.session.search")}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)]"
              />
            </label>
            <div className="min-h-0 flex-1 overflow-auto px-6">
              {sessions.error ? (
                <div className="p-4 text-[13px] text-[var(--mw-gray-3)]">{sessions.error}</div>
              ) : visibleSessions.length === 0 ? (
                <div className="flex h-full items-center justify-center py-8"><EmptyAuditState loading={sessions.loading} /></div>
              ) : (
                <div className="flex flex-col gap-4">
                  {visibleSessions.map((row) => (
                    <button
                      key={row.sessionId}
                      type="button"
                      onClick={() => {
                        setSelected(row);
                        setMessagePageIndex(0);
                      }}
                      className={cn(
                        "flex w-full flex-col gap-2 rounded-[16px] border px-4 py-4 text-left transition-colors",
                        row.sessionId === selected?.sessionId
                          ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)]"
                          : "border-[var(--mw-gray-6)] hover:bg-[var(--mw-gray-9)]",
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium text-[var(--mw-gray-1)]" title={row.title}>{row.title}</span>
                        <RiskBadge level={row.riskLevel} />
                      </span>
                      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{relativeTime(row.lastActiveAt)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <CompactAuditFooter
              total={sessions.stats?.totalSessions}
              pageIndex={sessionPageIndex}
              hasMore={hasMoreSessions}
              loading={sessions.loading}
              onPrev={() => setSessionPageIndex((current) => Math.max(0, current - 1))}
              onNext={() => {
                if (hasMoreSessions) setSessionPageIndex((current) => current + 1);
              }}
            />
          </aside>

          <section className="flex min-w-0 flex-1 flex-col">
            {selected ? (
              <>
                <div className="px-6 pt-4">
                  <div className="text-[16px] font-semibold leading-6 text-[var(--mw-gray-1)]">{t("mw_settings.vg.session.detail_title")}</div>
                  <div className="mt-4 flex items-center justify-between gap-6">
                    <span className="min-w-0 truncate text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]" title={selected.title}>{selected.title}</span>
                    <span className="shrink-0 text-[12px] text-[var(--mw-gray-3)]">{relativeTime(selected.lastActiveAt)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-6 px-6 pb-6 pt-6">
                  <StatCard label={t("mw_settings.vg.session.stat_messages")} value={fullMessageStats?.totalMessages ?? messages.stats?.totalMessages ?? "-"} variant="total" />
                  <StatCard label={t("mw_settings.vg.stat.blocked")} value={fullMessageStats?.blockedMessages ?? messages.stats?.blockedMessages ?? "-"} variant="blocked" />
                  <StatCard label={t("mw_settings.vg.stat.allowed")} value={allowedMessageCount(fullMessageStats) ?? allowedMessageCount(messages.stats) ?? "-"} variant="allowed" />
                  <StatCard
                    label={t("mw_settings.vg.col.risk")}
                    value={riskLabel(fullMessageStats?.riskLevel ?? messages.stats?.riskLevel)}
                    variant={riskStatLevel(fullMessageStats?.riskLevel ?? messages.stats?.riskLevel)}
                  />
                </div>

                <div className="flex items-center gap-6 px-6 pb-6">
                <FilterField label={t("mw_settings.vg.col.action")}>
                  <MwSelect
                    aria-label={t("mw_settings.vg.col.action")}
                    value={filters.action}
                    onChange={(value) => updateFilter({ action: value as AuditAction | "all" })}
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
                    onChange={(value) => updateFilter({ riskLevel: value as RiskLevel | "all" })}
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
                <div className="ml-auto">
                <DateRangeFilter
                  from={filters.from}
                  to={filters.to}
                  onFromChange={(from) => updateFilter({ from })}
                  onToChange={(to) => updateFilter({ to })}
                />
                </div>
              </div>

                <div className="min-h-0 flex-1 overflow-auto px-6">
              {messages.error ? (
                <div className="flex h-full items-center justify-center text-[14px] text-[var(--mw-gray-3)]">{messages.error}</div>
              ) : visibleMessages.length === 0 ? (
                <div className="flex h-full items-center justify-center py-10"><EmptyAuditState loading={messages.loading} /></div>
              ) : (
                <Table className="[&_td:first-child]:pl-6 [&_th:first-child]:pl-6">
                  <TableHeader className="bg-[var(--mw-audit-table-header-bg)]">
                    <TableRow className="h-[54px] hover:bg-transparent">
                      <TableHead className="h-[54px] w-[187px]">{t("mw_settings.vg.col.time")}</TableHead>
                      <TableHead className="w-[108px]">{t("mw_settings.vg.col.direction")}</TableHead>
                      <TableHead className="w-[197px]">{t("mw_settings.vg.col.content")}</TableHead>
                      <TableHead className="w-[190px]">{t("mw_settings.vg.col.rules")}</TableHead>
                      <TableHead className="w-[120px]">{t("mw_settings.vg.col.risk")}</TableHead>
                      <TableHead className="w-[122px]">{t("mw_settings.vg.col.action")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleMessages.map((row) => (
                      <TableRow key={row.messageId} className="h-[54px] cursor-pointer" onClick={() => setMessage(row)}>
                        <TableCell className="whitespace-nowrap text-[12px] text-[var(--mw-gray-2)]">{formatTimestamp(row.createdAt)}</TableCell>
                        <TableCell><DirectionBadge direction={row.direction} /></TableCell>
                        <TableCell className="max-w-[320px] truncate text-[12px]" title={row.content}>{row.content || "-"}</TableCell>
                        <TableCell className="max-w-[150px] text-[12px]"><RuleNames hits={row.ruleHits} /></TableCell>
                        <TableCell><RiskBadge level={row.riskLevel} /></TableCell>
                        <TableCell><ActionState action={row.action} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>

                <AuditFooter
              total={messages.stats?.totalMessages}
              pageSize={messagePageSize}
              pageSizeOptions={[10, 15, 20]}
              onPageSizeChange={(next) => {
                setMessagePageSize(next);
                setMessagePageIndex(0);
              }}
              pageIndex={messagePageIndex}
              hasMore={hasMoreMessages}
              loading={messages.loading}
              onPrev={() => setMessagePageIndex((current) => Math.max(0, current - 1))}
              onNext={() => {
                if (hasMoreMessages) setMessagePageIndex((current) => current + 1);
              }}
            />
              </>
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center">
                <EmptyAuditState loading={sessions.loading} />
              </div>
            )}
          </section>
        </div>
      </AuditDialogShell>

      <MessageDetailDialog message={message} onClose={() => setMessage(null)} />
    </>
  );
}

function riskStatLevel(level: RiskLevel | string | null | undefined): RiskLevel {
  if (level === "critical" || level === "high" || level === "medium" || level === "low") return level;
  return "none";
}
