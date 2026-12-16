/** @jsxImportSource react */
import { useEffect, useState } from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n";
import type { BehaviorDto, MessageDto, RuleHit } from "./api-types";
import { fetchVenusguardBehaviorDetail, VenusGuardError } from "./client";
import { ActionBadge, AuditDialogShell, RiskBadge } from "./audit-kit";
import { formatTimestamp, ruleTypeLabel } from "./display";

/**
 * 审计记录明细(设计稿④⑤):顶部事件信息 + 中部记录原文 + 底部命中规则表。
 * 行为明细先拉详情接口拿 `toolOutput`(列表不带,契约 §6.2);会话明细直接用消息内容。
 */
export function BehaviorDetailDialog(props: { row: BehaviorDto | null; onClose: () => void }) {
  const { row } = props
  const [detail, setDetail] = useState<BehaviorDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setDetail(row)
    setError(null)
    if (!row) return
    setLoading(true)
    fetchVenusguardBehaviorDetail(row.eventId)
      .then((full) => setDetail(full))
      .catch((err: unknown) => {
        // 详情拉不到也照样展示列表行自带的字段(toolArgs/ruleHits),原文块给占位。
        setError(err instanceof VenusGuardError ? err.message : String(err))
      })
      .finally(() => setLoading(false))
  }, [row])

  if (!row || !detail) return null

  return (
    <AuditDialogShell
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={detail.ruleHits.length > 0 ? t("mw_settings.vg.detail.rules") : t("mw_settings.security.behavior.title")}
      subtitle={formatTimestamp(detail.occurredAt)}
      className="w-[min(860px,calc(100%-4rem))]"
    >
      <div className="flex flex-col gap-4 overflow-auto px-6 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <ActionBadge action={detail.action} />
          <RiskBadge level={detail.riskLevel} />
          {detail.ruleHits.slice(0, 1).map((hit) => (
            <span key={hit.ruleId} className="text-[13px] text-[var(--mw-gray-3)]">
              {hit.ruleName} · {ruleTypeLabel(hit.ruleType)}
            </span>
          ))}
        </div>

        <section className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.vg.detail.original")}</span>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-[6px] bg-[var(--mw-gray-9)] px-4 py-3 text-[13px] leading-6 text-[var(--mw-gray-1)]">
            {loading
              ? t("mw_settings.vg.detail.loading")
              : (detail.toolOutput ?? detail.toolArgs ?? detail.tool ?? "-")}
            {error && !detail.toolOutput ? `\n(${error})` : ""}
          </pre>
        </section>

        <RuleHitsTable hits={detail.ruleHits} />
      </div>
    </AuditDialogShell>
  )
}

/** 会话消息明细:布局与行为明细一致,原文即消息内容。 */
export function MessageDetailDialog(props: { message: MessageDto | null; onClose: () => void }) {
  const { message } = props
  if (!message) return null

  return (
    <AuditDialogShell
      open={message !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={message.ruleHits.length > 0 ? t("mw_settings.vg.detail.rules") : t("mw_settings.security.session.title")}
      subtitle={formatTimestamp(message.createdAt)}
      className="w-[min(860px,calc(100%-4rem))]"
    >
      <div className="flex flex-col gap-4 overflow-auto px-6 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <ActionBadge action={message.action} />
          <RiskBadge level={message.riskLevel} />
        </div>

        <section className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.vg.detail.original")}</span>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-[6px] bg-[var(--mw-gray-9)] px-4 py-3 text-[13px] leading-6 text-[var(--mw-gray-1)]">
            {message.content || "-"}
          </pre>
        </section>

        <RuleHitsTable hits={message.ruleHits} />
      </div>
    </AuditDialogShell>
  )
}

/** 命中规则表(§6.1:会话与行为的 RuleHit 结构一致,共用渲染)。 */
function RuleHitsTable(props: { hits: RuleHit[] }) {
  if (props.hits.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <span className="text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.vg.detail.rules")}</span>
      <div className="overflow-hidden rounded-[6px] border border-[var(--mw-gray-6)]">
        <Table>
          <TableHeader className="bg-[var(--mw-gray-9)]">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[180px]">{t("mw_settings.vg.detail.col.rule")}</TableHead>
              <TableHead className="w-[110px]">{t("mw_settings.vg.detail.col.type")}</TableHead>
              <TableHead className="w-[100px]">{t("mw_settings.vg.col.risk")}</TableHead>
              <TableHead className="min-w-[200px]">{t("mw_settings.vg.detail.col.matched")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.hits.map((hit) => (
              <TableRow key={`${hit.ruleId}-${hit.matchedText.slice(0, 24)}`}>
                <TableCell className="text-[12px]">{hit.ruleName}</TableCell>
                <TableCell className="text-[12px]">{ruleTypeLabel(hit.ruleType)}</TableCell>
                <TableCell>
                  <RiskBadge level={hit.severity} />
                </TableCell>
                <TableCell className="max-w-[360px] truncate text-[12px]" title={hit.matchedText}>
                  {hit.matchedText}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
