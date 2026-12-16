import { t } from "@/i18n";
import {
  FEEDBACK_EXCEPTION_CONTEXT_SCHEMA,
  normalizeFeedbackExceptionContext,
  sessionFailureDefinition,
  sessionFailureIdentityForAbortReason,
  type FeedbackExceptionContext,
  type SessionAbortReason,
  type SessionFailureAction,
  type SessionFailureState,
} from "@openwork/types/session-failure";

import { isHelpFeedbackEntryEnabled, isNetworkDiagnosticsEnabled } from "@/react-app/kernel/mock-flags";

import type { MobileWorkError } from "../../shared/errors/mobilework-error";
import { buildMobileWorkErrorDiagnosticReport } from "../../shared/errors/mobilework-error-diagnostics";

/**
 * 异常卡片的展示记录：把「注册表身份 / 中止原因」统一成卡片能直接渲染的四段结构。
 * 状态、动作来自 @openwork/types/session-failure 的目录，文案来自 i18n。
 * `diagnostic` 是「复制诊断信息 / 一键上报」的正文：注册表身份用它带的完整字段，
 * 中止卡没有 error 对象，用卡片四段拼出可检索的文本。
 * `httpStatus / retryAttempt / occurredAt` 是上报片段的事实来源，卡片本身不展示。
 */
export type SessionFailureRecord = {
  identity: string;
  state: SessionFailureState;
  code: string | null;
  title: string;
  description: string;
  traceId: string | null;
  httpStatus: number | null;
  retryAttempt: number | null;
  occurredAt: number;
  actions: SessionFailureAction[];
  diagnostic: string;
};

/** 随消息元数据带出的上报事实；缺省时按「没有」处理。 */
export type SessionFailureRecordExtras = {
  httpStatus?: number | null;
  retryAttempt?: number | null;
  occurredAt?: number;
};

function resolveExtras(
  presentation: MobileWorkError | null,
  extras?: SessionFailureRecordExtras,
): Pick<SessionFailureRecord, "httpStatus" | "retryAttempt" | "occurredAt"> {
  return {
    httpStatus: extras?.httpStatus ?? presentation?.httpStatus ?? null,
    retryAttempt: extras?.retryAttempt ?? null,
    occurredAt: extras?.occurredAt ?? Date.now(),
  };
}

/**
 * 中止卡的文案键。用户主动取消没有说明（产品 20261104：用户已明确结束本轮，
 * 不需要再解释，也不提供后续动作），因此 `descriptionKey` 可缺省。
 */
const ABORT_COPY: Record<string, { titleKey: string; descriptionKey?: string }> = {
  sessionUserStopped: {
    titleKey: "errors.session.abort.user_stopped.title",
  },
  sessionInterrupted: {
    titleKey: "errors.session.abort.interrupted.title",
    descriptionKey: "errors.session.abort.interrupted.description",
  },
  sessionRepeatedOutput: {
    titleKey: "errors.session.abort.repeated_output.title",
    descriptionKey: "errors.session.abort.repeated_output.description",
  },
  sessionPermissionTimeout: {
    titleKey: "errors.session.abort.permission_timeout.title",
    descriptionKey: "errors.session.abort.permission_timeout.description",
  },
};

/**
 * 目录动作的构建期裁剪：`VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED=0` 的包里不提供
 * 「检测网络」；`isHelpFeedbackEntryEnabled()` 关闭时（本期意见反馈云端不上线）不提供
 * 「提交反馈」。目录本身保持 SRS 原样；关掉后不出现点了没反应的按钮，主按钮顺延到
 * 目录里的下一个非上报/反馈动作。
 */
function definitionFor(identity: string) {
  const definition = sessionFailureDefinition(identity);
  const actions = definition.actions
    .filter((action) => isNetworkDiagnosticsEnabled() || action !== "network-check")
    .filter((action) => isHelpFeedbackEntryEnabled() || action !== "feedback");
  return {
    ...definition,
    actions: [...actions],
  };
}

export function presentationFailureRecord(
  presentation: MobileWorkError,
  traceId?: string | null,
  extras?: SessionFailureRecordExtras,
): SessionFailureRecord {
  const definition = definitionFor(presentation.id);
  // 卡片显示的号与复制/上报正文里的号必须是同一个；消息元数据里固化的 traceId 优先。
  const resolvedTraceId = traceId ?? presentation.traceId ?? null;
  const reported = resolvedTraceId ? { ...presentation, traceId: resolvedTraceId } : presentation;
  return {
    identity: presentation.id,
    state: definition.state,
    code: presentation.code,
    title: presentation.title,
    description: presentation.description,
    traceId: resolvedTraceId,
    ...resolveExtras(presentation, extras),
    actions: definition.actions,
    diagnostic: buildMobileWorkErrorDiagnosticReport(reported),
  };
}

function abortDiagnostic(record: Omit<SessionFailureRecord, "diagnostic">): string {
  return [
    record.title,
    record.description,
    record.traceId ? `${t("session.failure.details.trace_id")}: ${record.traceId}` : "",
    `identity: ${record.identity}`,
    `state: ${record.state}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function abortFailureRecord(
  reason: SessionAbortReason | null | undefined,
  traceId?: string | null,
  extras?: SessionFailureRecordExtras,
): SessionFailureRecord {
  const identity = sessionFailureIdentityForAbortReason(reason);
  const definition = definitionFor(identity);
  const copy = ABORT_COPY[identity] ?? ABORT_COPY.sessionInterrupted;
  const record = {
    identity,
    state: definition.state,
    code: null,
    title: t(copy.titleKey),
    description: copy.descriptionKey ? t(copy.descriptionKey) : "",
    traceId: traceId ?? null,
    ...resolveExtras(null, extras),
    actions: definition.actions,
  };
  return { ...record, diagnostic: abortDiagnostic(record) };
}

/**
 * 单一入口：有稳定错误身份就按注册表身份建卡；只有中止事实就按中止原因建卡。
 * 两者都没有返回 null，调用方保留原有纯文本呈现。
 */
export function resolveSessionFailure(input: {
  presentation?: MobileWorkError | null;
  aborted?: boolean;
  abortReason?: SessionAbortReason | null;
  traceId?: string | null;
  httpStatus?: number | null;
  retryAttempt?: number | null;
  occurredAt?: number;
}): SessionFailureRecord | null {
  const extras: SessionFailureRecordExtras = {
    httpStatus: input.httpStatus ?? null,
    retryAttempt: input.retryAttempt ?? null,
    ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
  };
  if (input.presentation) return presentationFailureRecord(input.presentation, input.traceId, extras);
  if (input.aborted || input.abortReason) return abortFailureRecord(input.abortReason, input.traceId, extras);
  return null;
}

/**
 * 会话页的异常呈现是**单卡槽**：卡只属于「最新一次失败」，固定在输入框上方；
 * 更早的轮次只留一行文字。一次会话里可能同时存在多条失败记录（每一轮一条合成
 * 错误消息，外加没有转录位置的会话级错误），各自出卡会让历史失败与新失败同屏，
 * 用户会看到两张一模一样的「会话失败」。
 *
 * 判定规则（优先级从上到下）：
 * - 历史轮、已被用户处理过的记录（`dismissed`）：只留文字，不占卡位；
 * - 同一个失败写了两条记录（身份相同，例如看门狗同时写会话错误与合成消息）：
 *   只出本组的一张卡，会话错误不重复呈现；
 * - 会话级错误更新（本组失败之后又发生了一次发送失败）：由它出卡，本组错误降为文字；
 * - 其余情况：本组错误出卡。
 *
 * 判不出身份（纯文本错误）时不做「同一失败」去重，按更新的一侧出卡。
 */
export type SessionFailureSlotPlan = {
  /** 本组合成错误：出卡，还是只留一行文字（无本组错误时也是 text，由调用方按有无错误决定是否渲染）。 */
  group: "card" | "text";
  /** 会话级错误：出卡、只留文字，还是不呈现（已由本组卡片代表同一失败）。 */
  session: "card" | "text" | "hidden";
};

export function planSessionFailureSlot(input: {
  isCurrentTurn: boolean;
  hasGroupError: boolean;
  hasSessionError: boolean;
  /** 两边各自的错误身份；判不出身份时为 null。 */
  groupIdentity?: string | null;
  sessionIdentity?: string | null;
  /** 用户已经处理过这条失败（点了可能消除错误的动作，或之后又发了新消息）。 */
  dismissed?: boolean;
}): SessionFailureSlotPlan {
  const current = input.isCurrentTurn && !input.dismissed;
  const sameFailure = input.groupIdentity != null && input.groupIdentity === input.sessionIdentity;
  if (!current) {
    return {
      group: "text",
      // 同一次失败写了两条记录时只留一行文字，不因为「已处理」又重复一遍。
      session: input.hasSessionError && !(input.hasGroupError && sameFailure) ? "text" : "hidden",
    };
  }
  return {
    group: input.hasGroupError && (!input.hasSessionError || sameFailure) ? "card" : "text",
    session: input.hasSessionError && (!input.hasGroupError || !sameFailure) ? "card" : "hidden",
  };
}

/**
 * 点下去**立刻**收起卡片的动作：重新发送、继续执行——点下就已经在做这件事了。
 * 上报、反馈、检测网络、开启完全访问不改变失败本身，卡片保留；切换模型也不在此列：
 * 它只是打开模型浮层，用户放弃选择时这次失败并没有被处理（选中模型后才收起，
 * 见 `session-surface` 的浮层回调）。
 */
export function dismissesFailureCardOnClick(action: SessionFailureAction): boolean {
  return action === "resend" || action === "continue";
}


/**
 * 一键上报的异常现场片段（SRS v1.1 4.2.6 BR-11）：把卡片上展示的码、状态、追踪编号
 * 与会话轮次绑成结构化事实。没有会话上下文时不带片段；字段不合法时返回 null，
 * 由调用方按「无片段」上报（运行环境与卡片身份都在，不会静默伪造）。
 */
export function sessionFailureExceptionContext(input: {
  record: SessionFailureRecord;
  session: { workspaceId: string; sessionId: string } | null;
  turnKey?: string | null;
}): FeedbackExceptionContext | null {
  if (!input.session) return null;
  return normalizeFeedbackExceptionContext({
    schema: FEEDBACK_EXCEPTION_CONTEXT_SCHEMA,
    sessionId: input.session.sessionId,
    workspaceId: input.session.workspaceId,
    turnKey: input.turnKey ?? input.session.sessionId,
    state: input.record.state,
    identity: input.record.identity,
    code: input.record.code,
    traceId: input.record.traceId,
    httpStatus: input.record.httpStatus,
    retryAttempt: input.record.retryAttempt,
    occurredAt: input.record.occurredAt,
  });
}

/** 上报与反馈是每张卡都可能有的求助入口，不占主按钮位（4.2.6「主按钮唯一」）。 */
const SUPPORT_ACTIONS: ReadonlySet<SessionFailureAction> = new Set(["report", "feedback"]);

/**
 * 主按钮 = 目录里第一个「非上报/反馈」的动作。目录注释明确「顺序即按钮顺序」，
 * 所以主按钮不能按动作类型另判（T1 的主入口是「检测网络」，不是「重新发送」）。
 * 只有上报/反馈的卡（如内容审核未通过）没有主按钮，全部按次要按钮渲染。
 */
export function failurePrimaryAction(record: SessionFailureRecord): SessionFailureAction | null {
  return record.actions.find((action) => !SUPPORT_ACTIONS.has(action)) ?? null;
}

/** 其余动作按目录顺序渲染（含上报/反馈）；视觉上统一为次要按钮。 */
export function failureSecondaryActions(record: SessionFailureRecord): SessionFailureAction[] {
  const primary = failurePrimaryAction(record);
  return record.actions.filter((action) => action !== primary);
}
