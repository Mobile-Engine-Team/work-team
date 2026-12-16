/**
 * 沙箱审计历史的展示口径（PRD 4.3 与高保 359:16881；数据源为 SDK 0.1.2 的审计历史接口）：
 * 时间格式、结果/命中来源/处理来源文案键、标签配色、筛选取值收窄。只产出键与类名，翻译由调用方经 t() 完成。
 */
import type { SandboxAuditRecord, SandboxAuditResultFilter } from "@/app/lib/engine-sandbox";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";

/** 每页条数（PRD 4.2/4.3：分页每次 20 条，禁止全量）；接口上限 100，取 20 与高保一致。 */
export const SANDBOX_AUDIT_PAGE_SIZE = 20;

export type SandboxAuditFilter = { result: "all" | SandboxAuditResultFilter };

export const DEFAULT_SANDBOX_AUDIT_FILTER: SandboxAuditFilter = { result: "all" };

/** 筛选与列表共用的结果维度：SDK 的 result 为 null 时按状态区分「待处理」与「未确认」。 */
export type SandboxAuditOutcome = "allow" | "block" | "pending" | "unconfirmed";

/**
 * 结果口径照 SDK 展示规则：最终 allow/block 只来自沙箱处置，提交获确认（accepted）不算放行；
 * 未知结果、连接中断与取消归入「未确认」，其余未结算项归入「待处理」，都不得并入放行或拒绝。
 */
export function sandboxAuditOutcome(record: SandboxAuditRecord): SandboxAuditOutcome {
  if (record.result === "allow" || record.result === "block") return record.result;
  return record.state === "unconfirmed" ? "unconfirmed" : "pending";
}

/** 记录时间：优先沙箱给出的判定时间，缺失时用 SDK 接收时间（均为 Unix 毫秒）。 */
export function sandboxAuditTimestamp(record: Pick<SandboxAuditRecord, "occurredAt" | "receivedAt">): number {
  return record.occurredAt ?? record.receivedAt;
}

/** 列表时间列与详情「操作时间」：高保口径 YYYY-MM-DD HH:mm:ss。 */
export function formatSandboxAuditTime(milliseconds: number | null): string {
  if (milliseconds === null || !Number.isFinite(milliseconds)) return "-";
  const time = new Date(milliseconds);
  if (Number.isNaN(time.getTime())) return "-";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`;
}

/** 命中来源文案键；未知取值返回 null，由调用方原样展示或回落短横线。 */
export function sandboxAuditHitTypeKey(hitType: string | undefined): string | null {
  if (hitType === "whitelist") return `${KEY}.audit.hit.whitelist`;
  if (hitType === "blacklist") return `${KEY}.audit.hit.blacklist`;
  if (hitType === "outOfWorkDirs") return `${KEY}.audit.hit.out_of_work_dirs`;
  return null;
}

/** 处理来源：宿主自动结算与用户手点用不同文案，缺省按用户处理。 */
export function sandboxAuditDecisionSourceKey(
  source: NonNullable<SandboxAuditRecord["decisionSource"]>,
): string {
  return source.actor === "host" ? `${KEY}.audit.source.host` : `${KEY}.audit.source.user`;
}

export function sandboxAuditOutcomeKey(outcome: SandboxAuditOutcome): string {
  return `${KEY}.audit.result.${outcome}`;
}

export function sandboxAuditKindKey(kind: SandboxAuditRecord["kind"]): string {
  return `${KEY}.audit.kind.${kind}`;
}

export function sandboxAuditChoiceKey(choice: NonNullable<SandboxAuditRecord["choice"]>): string {
  return `${KEY}.audit.choice.${choice}`;
}

/** 结果圆点：放行绿、拒绝红、待处理品牌蓝（需人处理）、未确认灰（结果未知）。 */
export const SANDBOX_AUDIT_OUTCOME_DOT_CLASS: Record<SandboxAuditOutcome, string> = {
  allow: "bg-[var(--mw-audit-action-allowed)]",
  block: "bg-[var(--mw-audit-action-blocked)]",
  pending: "bg-[var(--mw-brand)]",
  unconfirmed: "bg-[var(--mw-gray-4)]",
};

const OPERATION_LABEL_KEYS: Record<string, string> = {
  create: `${KEY}.audit.op.create`,
  write: `${KEY}.audit.op.write`,
  append: `${KEY}.audit.op.append`,
  truncate: `${KEY}.audit.op.truncate`,
  delete: `${KEY}.audit.op.delete`,
  remove: `${KEY}.audit.op.delete`,
  read: `${KEY}.audit.op.read`,
  rename: `${KEY}.audit.op.rename`,
  move: `${KEY}.audit.op.move`,
  chmod: `${KEY}.audit.op.chmod`,
  copy: `${KEY}.audit.op.copy`,
};

/**
 * 操作类型文案键：只认沙箱给出的 operation。未取得或没有对应文案时返回 null，由调用方原样展示或回落短横线。
 */
export function sandboxAuditOperationLabelKey(record: Pick<SandboxAuditRecord, "operation">): string | null {
  const operation = record.operation?.trim().toLowerCase();
  if (!operation) return null;
  return OPERATION_LABEL_KEYS[operation] ?? null;
}

/** 筛选控件取值收窄；未知取值返回 null，调用方忽略。 */
export function toSandboxAuditResult(value: string): SandboxAuditResultFilter | "all" | null {
  if (value === "all") return "all";
  return value === "allow" || value === "block" || value === "pending" || value === "unconfirmed" ? value : null;
}
