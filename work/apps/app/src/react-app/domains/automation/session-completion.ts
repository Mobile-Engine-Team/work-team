import { sleep as defaultSleep } from "@/app/lib/backoff";
import { isOutputLengthFailure, outputLengthRecovery } from "@openwork/types/output-length-recovery";
import { isSessionRetryExhausted, MAX_SESSION_RETRY_ATTEMPTS } from "../session/sync/retry-policy";
import { t } from "@/i18n";
import { createMobileWorkPresentationError } from "../shared/errors/mobilework-error";

export type CompletionMessage = {
  info: {
    id: string;
    role: string;
    time?: { created?: number; completed?: number };
    error?: unknown;
    finish?: string;
    parentID?: string;
    summary?: unknown;
  };
  parts: Array<{ type?: string; text?: string }>;
};

export type SessionCompletionClient = {
  session: {
    messages(input: { sessionID: string }): Promise<{ data?: CompletionMessage[] }>;
    status(input: { directory: string }): Promise<{ data?: Record<string, { type?: string; attempt?: number }> }>;
  };
  permission?: { list(): Promise<{ data?: Array<{ sessionID?: string }> }> };
  question?: { list(): Promise<{ data?: Array<{ sessionID?: string }> }> };
};

export type SessionCompletionReason = "completed" | "error" | "stalled";

export type SessionCompletionResult = {
  text: string;
  error: unknown | null;
  reason: SessionCompletionReason;
};

type WaitForSessionCompletionInput = {
  client: SessionCompletionClient;
  sessionId: string;
  sessionDirectory: string;
  pollMs: number;
  idleMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  stopSession?: () => Promise<void>;
  pendingSandboxApproval?: () => Promise<boolean>;
  /** 进入权限、提问或沙箱审批等待。任务保持原会话，不在这里结束。 */
  onAwaitingUser?: () => void | Promise<void>;
  /** 用户已处理，同一轮等待继续，停滞计时从头算。 */
  onAwaitingUserCleared?: () => void | Promise<void>;
  /**
   * 复用会话时的历史基线：只把第 baselineMessageCount 条之后的消息当作本次执行。
   * 不传（或 0）时按整段会话判断——新建会话即此情形。复用会话若不带基线，会话里
   * 上一条已完成的回答会让等待器立刻判定「完成」并取到上一次的文本。
   */
  baselineMessageCount?: number;
  /** 被新一轮执行取代：立即中止并判本次失败（上一轮还在等待用户确认时）。 */
  shouldStop?: () => boolean;
};

function progressSignature(messages: CompletionMessage[]): string {
  if (messages.length === 0) return "0";
  const last = messages[messages.length - 1];
  return `${messages.length}|${JSON.stringify(last)}`;
}

function lastAssistantText(messages: CompletionMessage[]): string {
  const latest = messages.at(-1);
  const recoveries = messages.map((message) => outputLengthRecovery(message.info));
  const root = recoveries.find((recovery) => recovery?.state === "continued"
    && (recovery.continuationMessageId === latest?.info.parentID || recovery.rootMessageId === latest?.info.parentID))?.rootMessageId;
  if (root) {
    const parents = new Set([root, ...recoveries.flatMap((recovery) =>
      recovery?.rootMessageId === root && recovery.continuationMessageId ? [recovery.continuationMessageId] : [])]);
    return messages.filter((message) => message.info.role === "assistant" && message.info.summary !== true
      && message.info.parentID && parents.has(message.info.parentID))
      .flatMap((message) => message.parts.filter((part) => part.type === "text").map((part) => part.text ?? ""))
      .join("\n").trim();
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.info.role !== "assistant" || message.info.summary === true) continue;
    const text = message.parts
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("\n")
      .trim();
    if (text) return text;
  }
  return "";
}

async function stopSessionSafely(stopSession: (() => Promise<void>) | undefined): Promise<void> {
  await stopSession?.().catch(() => undefined);
}

/** 运行记录回写失败不能把还在等用户的任务变成结束。 */
async function notifyAwaitingUser(notify: (() => void | Promise<void>) | undefined): Promise<void> {
  try {
    await notify?.();
  } catch {
    // 状态展示写失败时继续等，不把这次运行记成失败。
  }
}

type InteractionObservation = "clear" | "pending" | "unavailable";

async function readInteraction(client: SessionCompletionClient, sessionId: string): Promise<InteractionObservation> {
  const [permissions, questions] = await Promise.all([
    client.permission ? client.permission.list().then((result) => result.data).catch(() => undefined) : [],
    client.question ? client.question.list().then((result) => result.data).catch(() => undefined) : [],
  ]);
  const pending = permissions?.some((item) => item.sessionID === sessionId) === true
    || questions?.some((item) => item.sessionID === sessionId) === true;
  return pending ? "pending" : permissions === undefined || questions === undefined ? "unavailable" : "clear";
}

type CompletionObservation = {
  messages: CompletionMessage[] | undefined;
  statuses: Record<string, { type?: string; attempt?: number }> | undefined;
  sessionId: string;
  interaction: InteractionObservation;
};

type CompletionPhase =
  | { kind: "running" }
  | { kind: "confirming"; signature: string }
  | { kind: "cancelled" }
  | { kind: "failed"; error: unknown; stop: boolean };

/** 消息终态与引擎活动共同决定结果；摘要、工具步骤与不可读快照不构成完成证据。 */
function observeCompletion(input: CompletionObservation): CompletionPhase {
  const last = input.messages?.at(-1);
  const status = input.statuses?.[input.sessionId];
  const assistant = last?.info.role === "assistant" && last.info.summary !== true ? last : undefined;
  if (assistant?.info.error) return { kind: "failed", error: assistant.info.error, stop: false };
  if (assistant && isOutputLengthFailure(assistant.info)) {
    return { kind: "failed", error: createMobileWorkPresentationError("outputLength"), stop: false };
  }
  if (isSessionRetryExhausted(status)) {
    return { kind: "failed", error: createMobileWorkPresentationError("sessionRetryExhausted", { count: MAX_SESSION_RETRY_ATTEMPTS }), stop: true };
  }
  const engineIdle = input.statuses !== undefined && (!status || status.type === "idle");
  const finished = assistant && typeof assistant.info.time?.completed === "number";
  if (engineIdle && finished && input.interaction === "clear") {
    if (assistant.info.finish === "length" && outputLengthRecovery(assistant.info)?.state === "cancelled") {
      return { kind: "cancelled" };
    }
    if (assistant.info.finish !== "length" && assistant.info.finish !== "tool-calls") {
      return { kind: "confirming", signature: JSON.stringify(assistant) };
    }
  }
  return { kind: "running" };
}

export async function waitForSessionCompletion(input: WaitForSessionCompletionInput): Promise<SessionCompletionResult> {
  const sleep = input.sleep ?? defaultSleep;
  const now = input.now ?? Date.now;
  let lastActivity = now();
  let lastSig = "";
  let confirmation = { signature: "", count: 0 };
  let lastText = "";
  let awaitingUser = false;

  // 总时长不限。停滞预算只用于引擎确实不再运行或无法读取；
  // 权限、提问或沙箱审批待处理时不累计这段时间，也不结束任务。
  while (true) {
    await sleep(input.pollMs);
    // 新触发把上一轮（等待用户确认中）判失败：中止本次内容并立刻返回失败。
    if (input.shouldStop?.()) {
      await stopSessionSafely(input.stopSession);
      return { text: lastText, error: new Error(t("automation.run_superseded")), reason: "error" };
    }
    let pendingSandboxApproval: boolean | undefined;
    try {
      pendingSandboxApproval = await input.pendingSandboxApproval?.();
    } catch {
      await stopSessionSafely(input.stopSession);
      return { text: lastText, error: new Error(t("sandbox.refresh_failed")), reason: "error" };
    }
    // 工具等待人工确认时消息尚未结束；三类事实独立读取，不从消息终态推导是否需要检查确认。
    const [messages, statuses, interaction] = await Promise.all([
      input.client.session.messages({ sessionID: input.sessionId }).then((result) => result.data).catch(() => undefined),
      input.client.session.status({ directory: input.sessionDirectory }).then((result) => result.data).catch(() => undefined),
      readInteraction(input.client, input.sessionId),
    ]);
    // 复用会话：只认本次执行开始之后产生的消息，历史消息不参与完成判定与摘要提取。
    const baseline = input.baselineMessageCount ?? 0;
    const scopedMessages = messages && baseline > 0 ? messages.slice(baseline) : messages;
    if (scopedMessages) {
      const text = lastAssistantText(scopedMessages);
      if (text) lastText = text;
    }
    // 已经在等人工时，列表暂时读不到仍视为还在等，避免一次读取失败把任务判成停滞。
    const awaitingUserNow = pendingSandboxApproval === true
      || interaction === "pending"
      || (awaitingUser && interaction === "unavailable");
    if (awaitingUserNow) {
      lastActivity = now();
      confirmation = { signature: "", count: 0 };
      if (!awaitingUser) {
        awaitingUser = true;
        await notifyAwaitingUser(input.onAwaitingUser);
      }
      continue;
    }
    if (awaitingUser) {
      awaitingUser = false;
      lastActivity = now();
      await notifyAwaitingUser(input.onAwaitingUserCleared);
    }
    const phase = observeCompletion({ messages: scopedMessages, statuses, sessionId: input.sessionId, interaction });
    if (scopedMessages) {
      const sig = progressSignature(scopedMessages);
      if (sig !== lastSig) {
        lastSig = sig;
        lastActivity = now();
      }
    }
    switch (phase.kind) {
      case "failed":
        if (phase.stop) await stopSessionSafely(input.stopSession);
        return { text: lastText, error: phase.error, reason: "error" };
      case "cancelled":
        return { text: lastText, error: null, reason: "completed" };
      case "confirming":
        confirmation = { signature: phase.signature, count: confirmation.signature === phase.signature ? confirmation.count + 1 : 1 };
        if (confirmation.count >= 2) return { text: lastText, error: null, reason: "completed" };
        break;
      case "running":
        confirmation = { signature: "", count: 0 };
        break;
    }
    if (now() - lastActivity > input.idleMs) {
      const status = statuses?.[input.sessionId];
      if (status?.type === "busy" || status?.type === "retry") {
        lastActivity = now();
      } else {
        await stopSessionSafely(input.stopSession);
        return { text: lastText, error: null, reason: "stalled" };
      }
    }
  }
}
