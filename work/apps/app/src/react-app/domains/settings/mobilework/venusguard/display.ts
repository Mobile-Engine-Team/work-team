/**
 * VenusGuard 审计数据的展示映射(中文文案 + 视觉 tone 的唯一来源)。
 * 需规截图的五级风险色:正常绿 / 低危浅橙 / 中危橙 / 高危深橙 / 严重红。
 */
import type { AuditAction, BehaviorDto, BehaviorKind, InjectionSource, RiskLevel } from "./api-types"
import { t } from "@/i18n"
import { logDebug } from "@/react-app/domains/settings/mobilework/debug-log/debug-log-store"
import { VenusGuardError } from "./client"

const RISK_LABEL_KEY: Record<RiskLevel, string> = {
  none: "mw_settings.vg.risk.none",
  low: "mw_settings.vg.risk.low",
  medium: "mw_settings.vg.risk.medium",
  high: "mw_settings.vg.risk.high",
  critical: "mw_settings.vg.risk.critical",
}

/** 风险等级 badge 的配色(浅底深字,表格行内使用)。 */
export const RISK_BADGE_CLASS: Record<RiskLevel, string> = {
  none: "bg-[var(--mw-audit-risk-normal-bg)] text-[var(--mw-audit-risk-normal)]",
  low: "bg-[var(--mw-audit-risk-low-bg)] text-[var(--mw-audit-risk-low)]",
  medium: "bg-[var(--mw-audit-risk-medium-bg)] text-[var(--mw-audit-risk-medium)]",
  high: "bg-[var(--mw-audit-risk-high-bg)] text-[var(--mw-audit-risk-high)]",
  critical: "bg-[var(--mw-audit-risk-critical-bg)] text-[var(--mw-audit-risk-critical)]",
}

export function riskLabel(level: RiskLevel | string | null | undefined): string {
  if (level && level in RISK_LABEL_KEY) return t(RISK_LABEL_KEY[level as RiskLevel])
  return t(RISK_LABEL_KEY.none)
}

export function riskBadgeClass(level: RiskLevel | string | null | undefined): string {
  if (level && level in RISK_BADGE_CLASS) return RISK_BADGE_CLASS[level as RiskLevel]
  return RISK_BADGE_CLASS.none
}

export function riskTextClass(level: RiskLevel | string | null | undefined): string {
  if (level === "critical") return "text-[var(--mw-audit-risk-critical)]"
  if (level === "high") return "text-[var(--mw-audit-risk-high)]"
  if (level === "medium") return "text-[var(--mw-audit-risk-medium)]"
  if (level === "low") return "text-[var(--mw-audit-risk-low)]"
  return "text-[var(--mw-audit-risk-normal)]"
}

export function actionLabel(action: AuditAction | string | null | undefined): string {
  if (action === "blocked") return t("mw_settings.vg.stat.blocked")
  if (action === "allowed") return t("mw_settings.vg.stat.allowed")
  return String(action ?? "-")
}

export function actionBadgeClass(action: AuditAction | string | null | undefined): string {
  if (action === "blocked") return "bg-[var(--mw-audit-action-blocked-bg)] text-[var(--mw-audit-action-blocked)]"
  if (action === "allowed") return "bg-[var(--mw-audit-action-allowed-bg)] text-[var(--mw-audit-action-allowed)]"
  return "bg-[var(--mw-gray-9)] text-[var(--mw-gray-2)]"
}

export function actionTextClass(action: AuditAction | string | null | undefined): string {
  if (action === "blocked") return "text-[var(--mw-audit-action-blocked)]"
  if (action === "allowed") return "text-[var(--mw-audit-action-allowed)]"
  return "text-[var(--mw-gray-2)]"
}

const KIND_LABEL_KEY: Record<BehaviorKind, string> = {
  tool_call: "mw_settings.vg.kind.tool_call",
  injection: "mw_settings.vg.kind.injection",
}

export function kindLabel(kind: BehaviorKind | string | null | undefined): string {
  if (kind && kind in KIND_LABEL_KEY) return t(KIND_LABEL_KEY[kind as BehaviorKind])
  return String(kind ?? "-")
}

export function behaviorCategoryLabel(row: BehaviorDto): string {
  const hitCategory = row.ruleHits.find((hit) => hit.category.trim())?.category.trim()
  if (hitCategory) return hitCategory
  const tool = row.tool?.trim().toLocaleLowerCase() ?? ""
  if (/^(read|read_file|glob|grep|list|ls)$/.test(tool)) return t("mw_settings.vg.category.file_read")
  if (/^(bash|shell|terminal|command|cmd|powershell|pwsh)$/.test(tool)) return t("mw_settings.vg.category.command")
  if (/^(write|edit|apply_patch)$/.test(tool)) return t("mw_settings.vg.category.file_write")
  if (row.kind === "injection") return sourceLabel(row.source)
  return row.tool ?? "-"
}

const DIRECTION_LABEL_KEY: Record<"input" | "output", string> = {
  input: "mw_settings.vg.direction.input",
  output: "mw_settings.vg.direction.output",
}

export function directionLabel(direction: string | null | undefined): string {
  if (direction === "input") return t(DIRECTION_LABEL_KEY.input)
  if (direction === "output") return t(DIRECTION_LABEL_KEY.output)
  return "-"
}

const SOURCE_LABEL_KEY: Record<string, string> = {
  user_input: "mw_settings.vg.source.user_input",
  tool_output: "mw_settings.vg.source.tool_output",
  attachment: "mw_settings.vg.source.attachment",
  llm_output: "mw_settings.vg.source.llm_output",
  memory_prompt: "mw_settings.vg.source.memory_prompt",
  memory_summary: "mw_settings.vg.source.memory_summary",
  unknown: "mw_settings.vg.source.unknown",
}

export function sourceLabel(source: string | null | undefined): string {
  if (source && source in SOURCE_LABEL_KEY) return t(SOURCE_LABEL_KEY[source] ?? SOURCE_LABEL_KEY.unknown)
  return t(SOURCE_LABEL_KEY.unknown)
}

const RULE_TYPE_LABEL_KEY: Record<string, string> = {
  sensitive: "mw_settings.vg.rule_type.sensitive",
  behavior: "mw_settings.vg.rule_type.behavior",
  injection: "mw_settings.vg.rule_type.injection",
}

export function ruleTypeLabel(ruleType: string | null | undefined): string {
  if (ruleType && ruleType in RULE_TYPE_LABEL_KEY) return t(RULE_TYPE_LABEL_KEY[ruleType] ?? "")
  return String(ruleType ?? "-")
}

/** 相对时间("1分钟前 / 2天前"),会话列表卡片用。 */
export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "-"
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return "-"
  const diffMs = Date.now() - time
  if (diffMs < 60_000) return t("mw_settings.vg.time.just_now")
  if (diffMs < 3_600_000) return t("mw_settings.vg.time.minutes", { count: Math.floor(diffMs / 60_000) })
  if (diffMs < 86_400_000) return t("mw_settings.vg.time.hours", { count: Math.floor(diffMs / 3_600_000) })
  return t("mw_settings.vg.time.days", { count: Math.floor(diffMs / 86_400_000) })
}

/** 本地化时间戳("2026/8/21 16:24:24"),审计表格用。 */
export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "-"
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return "-"
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 审核数据加载失败时给用户看的话术。
 *
 * 只有本目录自己产出的 `VenusGuardError` 才带可展示文案(客户端已按 code 本地化);
 * 其余来源(网络中断、信封解析失败、`fetchAllCursorRows` 的分页游标内部断言)都没有
 * 面向用户的措辞,一律用兜底话术,原始原因只进设置页调试日志——用户不该在审核面板上
 * 读到英文内部串,但排查时仍要拿得到真实成因。
 */
export function auditLoadErrorMessage(error: unknown): string {
  if (error instanceof VenusGuardError) return error.message
  const fallback = t("mw_settings.vg.error.load_failed")
  logDebug(
    "venusguard",
    "error",
    fallback,
    error instanceof Error ? error.message : String(error),
  )
  return fallback
}
