/** @jsxImportSource react */
import { readInterventionTurns, readUserStoppedTurns } from "../status/session-abort-reason";
import type { UIMessage } from "ai";
import { isOutputLengthFailure, isOutputLengthContinuation } from "@openwork/types/output-length-recovery";
import { createMobileWorkTraceId } from "@openwork/types/error-diagnostics";
import {
  sessionFailureIdentityForAbortReason,
  sessionFailureState,
  type SessionAbortReason,
  type SessionFailureState,
} from "@openwork/types/session-failure";
import type { FilePart, Part, ToolPart } from "@opencode-ai/sdk/v2/client";

import { t } from "@/i18n";
import type { OpenworkSessionSnapshot } from "../../../../app/lib/openwork-server";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../../../../app/types";
import {
  describeSessionError,
  errorRecords,
  firstNumberValue,
  firstStringValue,
  getSessionErrorMessage,
  isAbortError,
  resolveSessionErrorPresentation,
  resolveSessionFallbackErrorPresentation,
} from "../errors/session-error-classifier";
import { createMafNoticeUIMessage, mafRefusalKindFromErrorText } from "../maf/maf-refusal-store";
import {
  mobileWorkErrorMetadata,
  resolveMobileWorkError,
  type MobileWorkError,
} from "../../shared/errors/mobilework-error";
import {
  parseDynamicToolUIPart,
  parseStructuredOutputUIPart,
  STRUCTURED_OUTPUT_TOOL,
} from "./parse-tool-parts";
import { isRecoverableSessionConnectionError } from "./retry-policy";
import { compactionUIPart } from "./part-mapper";
import { opencodeMessageMetadata } from "./opencode-message-metadata";
import { opencodeGenerationTime } from "./opencode-part-metadata";
import {
  isOutputLengthAssistantMessage,
  normalizeOutputLengthToolPart,
} from "./output-length";

/** True when `text` is the rendered abort label, so the UI can attach the abort hint. */
export function isAbortErrorText(text: string | null | undefined): boolean {
  return Boolean(text) && text === t("session.run_aborted");
}

/**
 * 提取错误的原始 message,供**逻辑识别**用(MAF 拒答话术比对、断连恢复判定等)。
 * 与展示层 describeOpencodeSessionError 严格分离:识别需要原文,展示绝不出现原文。
 */
export function getOpencodeSessionErrorMessage(error: unknown): string | null {
  return getSessionErrorMessage(error);
}

/**
 * 会话错误的气泡文案。聊天气泡里只允许出现「策划过」的本地化话术——provider 返回
 * 的原始英文技术细节和 responseBody JSON 对非技术用户是噪音(且像系统提示泄漏)。
 * 分类与文案统一由 session-error-classifier 提供,这里是保留原签名的薄委托。
 */
export function describeOpencodeSessionError(error: unknown, fallback = t("app.error_session_failed")) {
  return describeSessionError(error, fallback);
}

export function resolveOpencodeSessionErrorPresentation(error: unknown): MobileWorkError | null {
  if (isAbortError(error)) return null;
  // 兜底身份同样要带诊断：识别不出种类的错误恰恰最需要原始成因，否则「复制诊断信息」
  // 给出的报告只有一个通用错误码。脱敏在 withDiagnosticMetadata 内部完成。
  return resolveSessionErrorPresentation(error)
    ?? resolveSessionFallbackErrorPresentation(error);
}

/**
 * 上游模型网关的火山引擎（huoshan）内容审核拦截：HTTP 403 + 「内容不合规」，
 * responseBody 里带 huoshan / DecisionType:2。这不是系统故障，应展示 MAF 合规
 * 提示气泡而不是红色错误。判定刻意保守——必须同时满足 403 与审核特征，避免把
 * 普通的鉴权 403 也吞成合规提示。
 */
export function isProviderModerationError(error: unknown): boolean {
  const records = errorRecords(error);
  if (records.length === 0) return false;
  const status = firstNumberValue(records, ["statusCode", "status", "code"]);
  if (status !== 403) return false;
  const message = firstStringValue(records, ["message", "detail", "reason", "error"]);
  if (message?.includes("内容不合规")) return true;
  const responseBody = firstStringValue(records, ["responseBody", "body", "response"]);
  if (!responseBody) return false;
  return responseBody.includes("\"huoshan\"")
    || responseBody.includes("\"DecisionType\":2")
    || responseBody.includes("\"DecisionType\": 2");
}

/**
 * 合成错误消息的 id：`session-error:<出错的助手消息 id>`（无助手消息时回退会话 id）。
 *
 * 导出给 `message.removed` 用：引擎撤销/重发会连带删掉那一轮的助手消息，挂在它名下的
 * 合成卡片也必须跟着走，否则留下没有宿主轮的孤立报错卡片。
 */
export function sessionErrorMessageId(turnKey: string) {
  return `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${turnKey}`;
}

/** 该消息是否客户端合成的「会话失败」卡片（撤销/删除宿主轮时按这个判定连带清掉）。 */
export function isSessionErrorMessageId(messageId: string): boolean {
  return messageId.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX);
}

/**
 * Build the synthetic chat message that surfaces a session error.
 *
 * The error is keyed to the *turn* that failed (`turnKey`), not the session.
 * Both the live `session.error` event and the snapshot reload derive the same
 * `turnKey` from the errored assistant message id, so they reconcile to one
 * message instead of duplicating — while a brand new error on a later turn
 * still produces its own message instead of overwriting the previous one.
 */
export type SessionFailureMetadata = {
  identity: string;
  state: SessionFailureState;
  traceId: string;
  abortReason?: SessionAbortReason;
  intervened?: boolean;
  /** 重试过程中的瞬态诊断气泡：不进统一卡片，仍在重试时随恢复撤回。 */
  transient?: boolean;
  /** 上游返回的 HTTP 状态码（有响应时）；上报片段用。 */
  httpStatus?: number;
  /** 出错时引擎已自动重试次数；上报片段用。 */
  retryAttempt?: number;
  /** 异常发生时间（毫秒）；上报片段用。 */
  occurredAt?: number;
};

function optionalNumberField(value: object, key: string): number | undefined {
  const field = Reflect.get(value, key);
  return typeof field === "number" && Number.isFinite(field) ? field : undefined;
}

export function parseSessionFailureMetadata(value: unknown): SessionFailureMetadata | null {
  if (!value || typeof value !== "object") return null;
  const identity = firstStringValue([value], ["identity"]);
  const state = firstStringValue([value], ["state"]);
  const traceId = firstStringValue([value], ["traceId"]);
  if (!identity || !traceId) return null;
  if (state !== "abort" && state !== "failure" && state !== "timeout") return null;
  const abortReason = firstStringValue([value], ["abortReason"]);
  const transient = typeof value === "object" && value !== null
    && Reflect.get(value, "transient") === true;
  const httpStatus = optionalNumberField(value, "httpStatus");
  const retryAttempt = optionalNumberField(value, "retryAttempt");
  const occurredAt = optionalNumberField(value, "occurredAt");
  return {
    identity,
    state,
    traceId,
    ...(transient ? { transient } : {}),
    ...(Reflect.get(value, "intervened") === true ? { intervened: true } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(retryAttempt !== undefined ? { retryAttempt } : {}),
    ...(occurredAt !== undefined ? { occurredAt } : {}),
    ...(abortReason === "user-stop"
      || abortReason === "repeated-output"
      || abortReason === "permission-timeout"
      || abortReason === "app-exit-or-engine-restart"
      || abortReason === "policy-blocked"
      ? { abortReason }
      : {}),
  };
}

export function createSessionErrorUIMessage(
  turnKey: string,
  error: string | MobileWorkError,
  options?: {
    created?: number;
    aborted?: boolean;
    failure?: {
      abortReason?: SessionAbortReason;
      intervened?: boolean;
      traceId?: string;
      transient?: boolean;
      retryAttempt?: number;
    };
  },
): UIMessage {
  const id = sessionErrorMessageId(turnKey);
  const created = options?.created;
  const presentation = typeof error === "string" ? null : error;
  const text = typeof error === "string" ? error : error.description;
  const aborted = options?.aborted === true;
  const abortReason = aborted
    ? options?.failure?.abortReason ?? "app-exit-or-engine-restart"
    : options?.failure?.abortReason;
  // 只有「有展示身份」或「确实是中止」才挂卡片元数据。没有身份、也没被中止的
  // 纯文本错误（未知供应商报错、工具失败等）继续走原有红卡，不能被归成 A1/A4。
  const failure: SessionFailureMetadata | null = presentation || aborted ? {
    identity: presentation?.id ?? sessionFailureIdentityForAbortReason(abortReason),
    state: presentation ? sessionFailureState(presentation.id) : "abort",
    // traceId 必须随消息固化：卡片重渲染/刷新后仍是同一个号，用户报上来的编号可检索。
    traceId: options?.failure?.traceId ?? presentation?.traceId ?? createMobileWorkTraceId("session"),
    ...(options?.failure?.transient ? { transient: true } : {}),
    ...(presentation?.httpStatus !== undefined ? { httpStatus: presentation.httpStatus } : {}),
    ...(options?.failure?.retryAttempt !== undefined
      ? { retryAttempt: options.failure.retryAttempt }
      : {}),
    occurredAt: created ?? Date.now(),
    ...(abortReason ? { abortReason } : {}),
    ...(options?.failure?.intervened ? { intervened: true } : {}),
  } : null;
  return {
    id,
    role: "assistant",
    metadata: opencodeMessageMetadata({
      role: "assistant", time: { created },
      error: { name: aborted ? "MessageAbortedError" : "SessionError" },
    }),
    parts: [{
      type: "text",
      text,
      state: "done",
      providerMetadata: {
        opencode: { partId: `${id}:text` },
        ...(presentation ? { mobilework: mobileWorkErrorMetadata(presentation) } : {}),
        ...(failure ? { sessionFailure: failure } : {}),
      },
    }],
  };
}

function fileProviderMetadata(part: FilePart) {
  if (part.source) {
    return { opencode: { partId: part.id, source: part.source } };
  }
  return { opencode: { partId: part.id } };
}

function getTextPartValue(part: Part) {
  if (part.type === "text") {
    return part.text;
  }
  if (part.type === "reasoning") {
    return part.text;
  }
  return "";
}

function mapFilePart(part: FilePart): UIMessage["parts"][number] {
  return {
    type: "file",
    url: part.url,
    filename: part.filename,
    mediaType: part.mime,
    providerMetadata: fileProviderMetadata(part),
  };
}

function mapFileSourcePart(part: FilePart): UIMessage["parts"][number] | null {
  const source = part.source;
  if (!source) return null;

  const sourceId = `${part.id}:source`;
  const providerMetadata = { opencode: { partId: sourceId, sourcePartId: part.id, source } };

  if (source.type === "resource") {
    if (source.uri.startsWith("http://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    if (source.uri.startsWith("https://")) {
      return { type: "source-url", sourceId, url: source.uri, title: source.uri, providerMetadata };
    }
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.uri, providerMetadata };
  }

  if (source.type === "symbol") {
    return { type: "source-document", sourceId, mediaType: part.mime, title: source.name, filename: source.path, providerMetadata };
  }

  return { type: "source-document", sourceId, mediaType: part.mime, title: source.path, filename: source.path, providerMetadata };
}

function mapFileParts(part: FilePart): UIMessage["parts"] {
  const sourcePart = mapFileSourcePart(part);
  if (sourcePart) return [mapFilePart(part), sourcePart];
  return [mapFilePart(part)];
}

function mapSnapshotToolParts(part: ToolPart, outputLength: boolean): UIMessage["parts"] {
  if (part.tool === STRUCTURED_OUTPUT_TOOL) {
    const mapped = parseStructuredOutputUIPart(part);
    return mapped ? [mapped] : [];
  }

  const rawMapped = parseDynamicToolUIPart(part);
  const mapped = rawMapped && outputLength ? normalizeOutputLengthToolPart(rawMapped) : rawMapped;
  if (!mapped) return [];

  if (part.state.status === "completed" && part.state.attachments) {
    return [mapped, ...part.state.attachments.flatMap(mapFileParts)];
  }

  return [mapped];
}

export function shouldSuppressSessionConnectionError(input: {
  description: string;
  parentId: string | undefined;
  recoveringMessageId: string | undefined;
  recovered: boolean;
}): boolean {
  return isRecoverableSessionConnectionError(input.description)
    && (input.parentId === input.recoveringMessageId || input.recovered);
}

/** 轮次账本按用户消息 id 记录；缺身份的助手消息不能借用账本。 */
function hasTurn(turns: Set<string>, turnId: string | undefined): boolean {
  return turnId !== undefined && turnId !== "" && turns.has(turnId);
}

/**
 * Convert raw opencode messages (`{ info, parts }[]`, as returned by
 * `client.session.messages` or carried on a session snapshot) into UIMessages.
 * Shared by snapshot seeding and the SSE reconnect backfill.
 */
export function messagesToUIMessages(
  messages: OpenworkSessionSnapshot["messages"],
  options?: { recoveringMessageId?: string; workspaceId?: string },
): UIMessage[] {
  const interventionTurnsBySession = new Map<string, Set<string>>();
  const userStoppedTurnsBySession = new Map<string, Set<string>>();
  const recoveredParentIds = new Set(messages.flatMap((message) => (
    message.info.role === "assistant"
    && message.info.error === undefined
    && message.info.time.completed !== undefined
    && message.info.parentID
      ? [message.info.parentID]
      : []
  )));
  function interventionTurns(sessionId: string): Set<string> {
    const cached = interventionTurnsBySession.get(sessionId);
    if (cached) return cached;
    const turns = new Set(options?.workspaceId ? readInterventionTurns(options.workspaceId, sessionId) : []);
    interventionTurnsBySession.set(sessionId, turns);
    return turns;
  }
  function userStoppedTurns(sessionId: string): Set<string> {
    const cached = userStoppedTurnsBySession.get(sessionId);
    if (cached) return cached;
    const turns = new Set(options?.workspaceId ? readUserStoppedTurns(options.workspaceId, sessionId) : []);
    userStoppedTurnsBySession.set(sessionId, turns);
    return turns;
  }
  return messages.flatMap((message) => {
    if (isOutputLengthContinuation(message.info)) return [];
    // 合成错误消息（下方 createSessionErrorUIMessage）要沿用同一条消息的 created。
    const created = message.info.time?.created;
    // 引擎消息事实一律由 opencodeMessageMetadata 派生（与 event-router 的实时帧
    // 同一构造器）：耗时 / 压缩标记 / 输出长度 / finish / errorName / token 五桶
    // 全走一处，历史消息与实时消息的消耗、终态口径因此必然一致。
    const metadata = opencodeMessageMetadata(message.info);
    const outputLength = isOutputLengthAssistantMessage(message.info);
    const uiMessage = {
      id: message.info.id,
      role: message.info.role,
      ...(metadata ? { metadata } : {}),
      parts: message.parts.flatMap<UIMessage["parts"][number]>((part) => {
        if (part.type === "compaction") {
          const compactCommand = compactionUIPart(part);
          return compactCommand ? [compactCommand] : [];
        }
        if (part.type === "text") {
          if (part.synthetic || part.ignored) return [];
          return [{
            type: "text",
            text: getTextPartValue(part),
            state: "done" as const,
            providerMetadata: { opencode: { partId: part.id, ...opencodeGenerationTime(part.time) } },
          }];
        }
        if (part.type === "reasoning") {
          return [{
            type: "reasoning",
            text: getTextPartValue(part),
            state: "done" as const,
            providerMetadata: { opencode: { partId: part.id, ...opencodeGenerationTime(part.time) } },
          }];
        }
        if (part.type === "file") {
          return mapFileParts(part);
        }
        if (part.type === "tool") {
          return mapSnapshotToolParts(part, outputLength);
        }
        if (part.type === "agent") {
          return [{
            type: "text",
            text: part.name ? `@${part.name}` : "@agent",
            state: "done",
            providerMetadata: { opencode: { partId: part.id } },
          }];
        }
        if (part.type === "step-start") {
          return [{ type: "step-start", providerMetadata: { opencode: { partId: part.id } } }];
        }
        return [];
      }),
    };

    // Surface a failed turn as its own synthetic error message keyed by the
    // errored assistant message id. The live `session.error` event keys its
    // message off the latest assistant turn the same way, so the two
    // reconcile to one message instead of duplicating — while a later turn's
    // error still gets its own message. An empty assistant carcass for the
    // errored turn is dropped so the error reads as that turn's outcome.
    const error = message.info.role === "assistant" && "error" in message.info ? message.info.error : undefined;
    if (!error) {
      if (!isOutputLengthFailure(message.info)) return [uiMessage];
      const presentation = resolveMobileWorkError("outputLength");
      const errorMessage = createSessionErrorUIMessage(message.info.id, presentation, { created });
      return uiMessage.parts.length > 0 ? [uiMessage, errorMessage] : [errorMessage];
    }
    // 上游内容审核拦截不是系统故障：换成 MAF 合规提示气泡。id 用被拦 assistant
    // 消息 id 派生，与实时路径 appendMafNoticeMessage 收敛到同一条，重载不重复。
    if (isProviderModerationError(error)) {
      const notice = createMafNoticeUIMessage(message.info.id, "interrupted");
      return uiMessage.parts.length > 0 ? [uiMessage, notice] : [notice];
    }
    const description = describeOpencodeSessionError(error);
    const presentation = resolveOpencodeSessionErrorPresentation(error);
    // 识别（拒答话术、断连抑制）一律走原始 message，不走展示文案——展示层只返回
    // 本地化话术，拿不到可识别的原文。
    const rawMessage = getOpencodeSessionErrorMessage(error);
    // 插件侧输入拦截（opencode 把拒答话术落到 assistant 消息的 error 上；≥ 1.16
    // 的 payload 可能带整段调用栈，按首行话术识别）。换成合规提示气泡而非红色
    // 错误。id 锚到父级用户消息——与实时路径 latestUserMessageId
    // / recordMafRefusal 的锚一致，三条路径收敛到同一条提示。
    const mafRefusalKind = rawMessage ? mafRefusalKindFromErrorText(rawMessage) : null;
    if (mafRefusalKind) {
      // error 为真时 role 必为 assistant（见上面 320 行的取法），但 TS 不跟踪
      // 这个推论，这里显式收窄再取 parentID。
      const anchor = message.info.role === "assistant" && message.info.parentID
        ? message.info.parentID
        : message.info.id;
      const notice = createMafNoticeUIMessage(anchor, mafRefusalKind);
      return uiMessage.parts.length > 0 ? [uiMessage, notice] : [notice];
    }
    if (message.info.role === "assistant" && shouldSuppressSessionConnectionError({
      description: rawMessage ?? "",
      parentId: message.info.parentID,
      recoveringMessageId: options?.recoveringMessageId,
      recovered: recoveredParentIds.has(message.info.parentID),
    })) {
      return uiMessage.parts.length > 0 ? [uiMessage] : [];
    }

    const aborted = isAbortError(error);
    const parentId = message.info.role === "assistant" ? message.info.parentID : undefined;
    const stoppedTurn = aborted && options?.workspaceId !== undefined;
    const intervened = stoppedTurn && hasTurn(interventionTurns(message.info.sessionID), parentId);
    // 用户主动停止的轮次：快照/切换任务后仍还原 A1「用户已取消」，不回落成 A4。
    const userStopped = stoppedTurn && !intervened
      && hasTurn(userStoppedTurns(message.info.sessionID), parentId);
    const errorMessage = createSessionErrorUIMessage(message.info.id, presentation ?? description, {
      created, aborted,
      ...(intervened ? { failure: { abortReason: "user-stop", intervened: true } }
        : userStopped ? { failure: { abortReason: "user-stop" } }
        : {}),
    });
    return uiMessage.parts.length > 0 ? [uiMessage, errorMessage] : [errorMessage];
  });
}
