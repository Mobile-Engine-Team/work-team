import type {
  AuditAction,
  AuditRangeQuery,
  BehaviorDto,
  Cursor,
  MessageDto,
  MessageListStats,
  RiskLevel,
  RuleHit,
  SessionDto,
  VenusGuardOk,
} from "./api-types";

export type AuditFilters = {
  action: AuditAction | "all";
  riskLevel: RiskLevel | "all";
  from: string;
  to: string;
};

export const DEFAULT_AUDIT_FILTERS: AuditFilters = {
  action: "blocked",
  riskLevel: "all",
  from: "",
  to: "",
};

export function toVenusguardAuditQuery(filters: AuditFilters): AuditRangeQuery {
  const query: AuditRangeQuery = {};
  if (filters.action !== "all") query.action = filters.action;
  if (filters.riskLevel !== "all") query.risk = filters.riskLevel;
  if (filters.from) query.from = localDayBoundaryIso(filters.from, false);
  if (filters.to) query.to = localDayBoundaryIso(filters.to, true);
  return query;
}

export function allowedMessageCount(stats: MessageListStats | undefined): number | undefined {
  if (!stats) return undefined;
  return Math.max(0, stats.totalMessages - stats.blockedMessages);
}

export function joinRuleNames(hits: RuleHit[]): string {
  const names = [...new Set(hits.map((hit) => hit.ruleName.trim()).filter(Boolean))];
  return names.length > 0 ? names.join("、") : "-";
}

export async function fetchAllCursorRows<TRow, TStats>(
  fetchPage: (cursor: Cursor | undefined) => Promise<VenusGuardOk<TRow[], TStats>>,
): Promise<{ rows: TRow[]; stats: TStats | undefined }> {
  const rows: TRow[] = [];
  const seen = new Set<Cursor>();
  let cursor: Cursor | undefined;
  let stats: TStats | undefined;

  while (true) {
    const page = await fetchPage(cursor);
    rows.push(...page.data);
    stats ??= page.stats;

    const next = page.page?.nextCursor ?? null;
    if (!page.page?.hasMore || !next) break;
    if (seen.has(next)) throw new Error("VenusGuard returned a repeated pagination cursor");
    seen.add(next);
    cursor = next;
  }

  return { rows, stats };
}

export function paginateRows<TRow>(rows: TRow[], pageIndex: number, pageSize: number): TRow[] {
  const start = Math.max(0, pageIndex) * pageSize;
  return rows.slice(start, start + pageSize);
}

export function sortBehaviorsNewestFirst(rows: BehaviorDto[]): BehaviorDto[] {
  return rows.toSorted((left, right) => compareNewest(left.occurredAt, right.occurredAt, left.eventId, right.eventId));
}

export function sortSessionsNewestFirst(rows: SessionDto[]): SessionDto[] {
  return rows.toSorted((left, right) => compareNewest(left.lastActiveAt, right.lastActiveAt, left.sessionId, right.sessionId));
}

export function sortMessagesNewestFirst(rows: MessageDto[]): MessageDto[] {
  return rows.toSorted((left, right) => {
    return compareNewest(left.createdAt, right.createdAt, left.messageId, right.messageId);
  });
}

function compareNewest(
  leftTimestamp: string | null | undefined,
  rightTimestamp: string | null | undefined,
  leftId: string,
  rightId: string,
): number {
  const leftCreatedAt = leftTimestamp ?? "";
  const rightCreatedAt = rightTimestamp ?? "";
  const leftTime = Date.parse(leftCreatedAt);
  const rightTime = Date.parse(rightCreatedAt);
  if (Number.isFinite(leftTime) && !Number.isFinite(rightTime)) return -1;
  if (!Number.isFinite(leftTime) && Number.isFinite(rightTime)) return 1;
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  const byTimestamp = rightCreatedAt.localeCompare(leftCreatedAt);
  return byTimestamp !== 0 ? byTimestamp : rightId.localeCompare(leftId);
}

function localDayBoundaryIso(value: string, endOfDay: boolean): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(
    year,
    month - 1,
    day,
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  ).toISOString();
}
