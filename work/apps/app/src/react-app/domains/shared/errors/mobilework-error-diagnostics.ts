import { t } from "@/i18n";
import { FEEDBACK_CONTENT_MAX_LENGTH } from "@/react-app/domains/settings/mobilework/lib/feedback-report-client";
import { redactMobileWorkDiagnosticValue } from "@openwork/types/error-diagnostics";

import { PRODUCT_VERSION } from "../../../shell/brand";
import type { MobileWorkError } from "./mobilework-error";

const APP_VERSION = String(import.meta.env.VITE_MOBILEWORK_APP_VERSION ?? PRODUCT_VERSION);
const reportedKeys = new Set<string>();

export function mobileWorkErrorAggregationKey(error: MobileWorkError): string {
  return [error.code, error.boundary ?? "renderer", APP_VERSION].join(":");
}

function diagnosticFields(error: MobileWorkError) {
  return {
    code: error.code,
    errorId: error.id,
    traceId: error.traceId ?? null,
    causeCode: error.causeCode ?? null,
    httpStatus: error.httpStatus ?? null,
    retryable: error.retryable ?? null,
    action: error.action ?? null,
    domain: error.domain ?? null,
    boundary: error.boundary ?? "renderer",
    appVersion: APP_VERSION,
    diagnosticMessage: error.diagnosticMessage ?? null,
  };
}

export function buildMobileWorkErrorDiagnosticReport(
  error: MobileWorkError,
  timestamp = new Date(),
): string {
  return JSON.stringify(redactMobileWorkDiagnosticValue({
    ...diagnosticFields(error), time: timestamp.toISOString(),
  }), null, 2);
}

/** 预填正文需要的事实；`SessionFailureRecord` 与 `MobileWorkError` 都满足。 */
export type ReportPrefillFacts = {
  title: string;
  description: string;
  code?: string | null;
  traceId?: string | null;
};

/**
 * 一键上报的预填正文（≤ `FEEDBACK_CONTENT_MAX_LENGTH` 字）。
 *
 * 意见箱正文是给用户补充描述的输入框，只有 150 字；把完整诊断 JSON 塞进去会被硬
 * 截断成半截（`"httpStat` 这种）。正文只放标题、说明与两个检索标识，完整的结构化
 * 诊断由「复制诊断信息」和上报包里的 `feedback/exception-context.json` 承担。
 */
export function buildReportPrefill(facts: ReportPrefillFacts): string {
  const identifiers = [
    facts.code ? `${t("session.failure.details.code")} ${facts.code}` : "",
    facts.traceId ? `${t("session.failure.details.trace_id")} ${facts.traceId}` : "",
  ].filter(Boolean).join(" · ");
  const headline = `${facts.title}：${facts.description}`;
  const separator = identifiers ? "\n" : "";
  // 码与追踪编号必须完整：它们是研发检索的唯一入口，宁可截说明也不截它们。
  const headBudget = FEEDBACK_CONTENT_MAX_LENGTH - identifiers.length - separator.length;
  if (headBudget <= 0) return identifiers.slice(0, FEEDBACK_CONTENT_MAX_LENGTH);
  if (headline.length <= headBudget) return `${headline}${separator}${identifiers}`;
  return `${headline.slice(0, headBudget - 1).trimEnd()}…${separator}${identifiers}`;
}

/** 每个展示实例持有自己的上报器，避免无 traceId 的历史错误随流式重渲染刷屏。 */
export function createMobileWorkErrorReporter() {
  let lastDiagnostic: string | undefined;
  return (error: MobileWorkError): void => {
    const diagnostic = JSON.stringify(redactMobileWorkDiagnosticValue(diagnosticFields(error)));
    if (diagnostic === lastDiagnostic) return;
    lastDiagnostic = diagnostic;
    reportMobileWorkError(error);
  };
}

export function reportMobileWorkError(error: MobileWorkError): void {
  if (error.traceId) {
    if (reportedKeys.has(error.traceId)) return;
    reportedKeys.add(error.traceId);
  }
  // 传字符串而不是对象:主进程经 console-message 落盘 renderer.log 时,对象会被
  // Chromium 序列化成 "[object Object]",错误码/诊断信息全部丢失(省侧登录工单
  // 排障时 4 条错误全是无内容的 [object Object])。
  console.error("[mobilework:error]", buildMobileWorkErrorDiagnosticReport(error));
}
