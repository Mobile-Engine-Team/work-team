import { ApiError, formatError } from "./errors.js";

const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const DEFAULT_INTERRUPTED_TOOL_SETTLE_DELAYS_MS = [100, 250, 500, 1_000, 2_000] as const;
const RECENT_RECOVERY_TTL_MS = 5 * 60_000;
const ACCEPTED_RECOVERY_TTL_MS = 10 * 60_000;
const DEFAULT_SEND_TIMEOUT_MS = 300_000;
const DEFAULT_INSPECTION_TIMEOUT_MS = 30_000;
// R8：单次 send 有 300s 超时，但 (1+5) 次重试 + 退避的最坏耗时 ~30 分钟，期间
// 只有进度事件、没有硬上限。总时长预算 10 分钟：超限即 exhausted
// （deadline-exceeded），把处置权交回用户而不是无限重放。
const DEFAULT_OVERALL_DEADLINE_MS = 10 * 60_000;
const MAX_RETAINED_RECOVERY_BYTES = 64 * 1024 * 1024;
const MAX_RETAINED_RUN_BYTES = 16 * 1024 * 1024;

export type PromptRecoverySnapshot = {
  messageExists: boolean;
  messageCompleted: boolean;
  assistantStarted: boolean;
  assistantErrored: boolean;
  assistantProducedOutput: boolean;
  interruptedTool: boolean;
  sessionStatus: "idle" | "busy" | "retry" | "unknown";
  pendingPermission: boolean;
  pendingQuestion: boolean;
  activeTool: boolean;
  incompleteAssistant: boolean;
  trustworthy: boolean;
};

export type PromptRecoveryInspection = () => Promise<PromptRecoverySnapshot>;

export type RunRecoveryOptions = {
  key: string;
  /** Admission also wraps retained replays, before registering this run as pending. */
  admit?: (launch: () => Promise<Response>) => Promise<Response>;
  send: (signal?: AbortSignal) => Promise<Response>;
  inspect: PromptRecoveryInspection;
  sleep?: (delayMs: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  sendTimeoutMs?: number;
  inspectionTimeoutMs?: number;
  /** 重放循环总时长硬上限（默认 10 分钟）；超限按 exhausted 收尾。 */
  overallDeadlineMs?: number;
  retentionBytes?: number;
  allowInterruptedToolReplay?: boolean;
  interruptedToolSettleDelaysMs?: readonly number[];
  context?: RunRecoveryContext;
};

export type RunRecoveryContext = {
  workspaceId: string;
  sessionId: string;
  messageId: string;
};

export type RunRecoveryPauseReason = "permission" | "question" | "tool" | "active-run" | "interrupted";

export type RunRecoveryProgress = RunRecoveryContext & {
  phase: "waiting" | "reconnecting" | "reconnected" | "paused" | "exhausted" | "fatal" | "stopped";
  failedAttempts: number;
  nextAttempt: number;
  nextRetryAt: number | null;
  maxAttempts: number;
  errorCategory: "network" | "auth" | "invalid-model" | "validation" | "unknown";
  pauseReason?: RunRecoveryPauseReason;
};

export type RunRecoveryProgressListener = (progress: RunRecoveryProgress) => void;

export type PromptRecoveryIdentity = {
  messageId: string;
  partIds: string[];
};

export type RunRecoveryControlAction = "retry-now" | "force-retry" | "stop";

export type RunRecoveryControlResult =
  | { status: "accepted"; source: "active" | "retained" | "accepted" }
  | { status: "not-found" };

export function runRecoveryKey(context: RunRecoveryContext): string {
  return `${context.workspaceId}\0${context.sessionId}\0${context.messageId}`;
}

const sleepFor = (delayMs: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, delayMs);
});

function retryAfterMs(response: Response | null): number | null {
  if (!response) return null;
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);

  const date = Date.parse(value);
  if (!Number.isFinite(date)) return null;
  return Math.max(0, date - Date.now());
}

export function isRecoverablePromptStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function canReplayPrompt(snapshot: PromptRecoverySnapshot): boolean {
  // A persisted user message without an assistant is not a failed delivery:
  // prompt_async already accepted that stable identity. Sending the same body
  // again is an idempotent 204 no-op and cannot restart inference. Only replay
  // before the user message exists, or after an explicit zero-output assistant
  // failure where the engine can create a replacement assistant turn.
  const assistantSafeToReplay = !snapshot.messageExists
    || (snapshot.assistantErrored && !snapshot.assistantProducedOutput);
  return snapshot.trustworthy
    && !snapshot.messageCompleted
    && assistantSafeToReplay
    && snapshot.sessionStatus === "idle"
    && !snapshot.pendingPermission
    && !snapshot.pendingQuestion
    && !snapshot.activeTool
    && !snapshot.incompleteAssistant;
}

export function canReplayInterruptedToolPrompt(snapshot: PromptRecoverySnapshot): boolean {
  return snapshot.trustworthy
    && snapshot.messageExists
    && !snapshot.messageCompleted
    && snapshot.assistantStarted
    && snapshot.interruptedTool
    && snapshot.sessionStatus === "idle"
    && !snapshot.pendingPermission
    && !snapshot.pendingQuestion
    && !snapshot.activeTool
    && !snapshot.incompleteAssistant;
}

export function resolvePromptMessageExistence(input: {
  exactFound: boolean;
  exactStatus: number;
  listed: boolean;
}): boolean | null {
  if (input.exactFound) return true;
  if (input.exactStatus !== 404) return null;
  return input.listed;
}

function acceptedResponse(reason: string): Response {
  return new Response(null, {
    status: 204,
    headers: { "x-openwork-run-recovery": reason },
  });
}

function unavailableResponse(reason: string): Response {
  return Response.json(
    {
      ...formatError(new ApiError(
        503,
        "run_recovery_unavailable",
        "The run state could not be reconciled safely. Retry after the connection is restored.",
      )),
      category: reason,
    },
    { status: 503 },
  );
}

type RecoveryWaitResult = "timer" | "retry-now" | "stopped";

class ActiveRecoveryControl {
  #stopped = false;
  #retryNowPending = false;
  #wake: ((result: RecoveryWaitResult) => void) | null = null;
  #sendController: AbortController | null = null;

  get stopped(): boolean {
    return this.#stopped;
  }

  retryNow(): void {
    if (this.#stopped) return;
    const wake = this.#wake;
    if (wake) {
      this.#wake = null;
      wake("retry-now");
      return;
    }
    this.#retryNowPending = true;
  }

  stop(): void {
    this.#stopped = true;
    this.#retryNowPending = false;
    this.#sendController?.abort();
    const wake = this.#wake;
    if (!wake) return;
    this.#wake = null;
    wake("stopped");
  }

  attachSend(controller: AbortController): void {
    this.#sendController = controller;
    if (this.#stopped) controller.abort();
  }

  detachSend(controller: AbortController): void {
    if (this.#sendController === controller) this.#sendController = null;
  }

  async wait(delayMs: number, sleep: (delayMs: number) => Promise<void>): Promise<RecoveryWaitResult> {
    if (this.#stopped) return "stopped";
    if (this.#retryNowPending) {
      this.#retryNowPending = false;
      return "retry-now";
    }

    return new Promise<RecoveryWaitResult>((resolve) => {
      let settled = false;
      const settle = (result: RecoveryWaitResult) => {
        if (settled) return;
        settled = true;
        if (this.#wake === settle) this.#wake = null;
        resolve(result);
      };
      this.#wake = settle;
      void sleep(delayMs).then(
        () => settle("timer"),
        () => settle("timer"),
      );
    });
  }
}

async function inspectSafely(
  inspect: PromptRecoveryInspection,
  timeoutMs = DEFAULT_INSPECTION_TIMEOUT_MS,
): Promise<PromptRecoverySnapshot> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      inspect(),
      new Promise<PromptRecoverySnapshot>((_, reject) => {
        timer = setTimeout(() => reject(new Error("recovery inspection timed out")), timeoutMs);
      }),
    ]);
  } catch {
    return {
      messageExists: false,
      messageCompleted: false,
      assistantStarted: false,
      assistantErrored: false,
      assistantProducedOutput: false,
      interruptedTool: false,
      sessionStatus: "unknown",
      pendingPermission: false,
      pendingQuestion: false,
      activeTool: false,
      incompleteAssistant: false,
      trustworthy: false,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function canReplayForOptions(snapshot: PromptRecoverySnapshot, options: RunRecoveryOptions): boolean {
  return canReplayPrompt(snapshot)
    || (options.allowInterruptedToolReplay === true && canReplayInterruptedToolPrompt(snapshot));
}

async function settleInterruptedToolSnapshot(
  options: RunRecoveryOptions,
  control: ActiveRecoveryControl,
  initialSnapshot: PromptRecoverySnapshot,
): Promise<PromptRecoverySnapshot> {
  if (options.allowInterruptedToolReplay !== true) return initialSnapshot;
  const sleep = options.sleep ?? sleepFor;
  const delays = options.interruptedToolSettleDelaysMs ?? DEFAULT_INTERRUPTED_TOOL_SETTLE_DELAYS_MS;
  let snapshot = initialSnapshot;
  for (const delayMs of delays) {
    if (
      snapshot.messageCompleted
      || canReplayInterruptedToolPrompt(snapshot)
      || snapshot.pendingPermission
      || snapshot.pendingQuestion
    ) {
      return snapshot;
    }
    const waitResult = await control.wait(delayMs, sleep);
    if (waitResult === "stopped") return snapshot;
    snapshot = await inspectSafely(options.inspect, options.inspectionTimeoutMs);
  }
  return snapshot;
}

async function sendWithTimeout(options: RunRecoveryOptions, control: ActiveRecoveryControl): Promise<Response> {
  const controller = new AbortController();
  control.attachSend(controller);
  // 同时受总时长预算约束（R8）：首次 send 不允许一口吃掉整个 deadline。
  const timeoutMs = Math.min(
    options.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS,
    options.overallDeadlineMs ?? DEFAULT_OVERALL_DEADLINE_MS,
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      options.send(controller.signal),
      new Promise<Response>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("recovery upstream send timed out"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    control.detachSend(controller);
  }
}

function pauseReasonFor(snapshot: PromptRecoverySnapshot): RunRecoveryPauseReason | null {
  if (snapshot.pendingPermission) return "permission";
  if (snapshot.pendingQuestion) return "question";
  if (snapshot.activeTool) return "tool";
  if (snapshot.sessionStatus === "busy" || snapshot.sessionStatus === "retry") return "active-run";
  if (snapshot.assistantStarted || snapshot.incompleteAssistant || (snapshot.messageExists && !snapshot.messageCompleted)) return "interrupted";
  return null;
}

async function responsePreview(response: Response, maxBytes = 4_096): Promise<string> {
  const body = response.clone().body;
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let result = "";
  let bytes = 0;
  try {
    while (bytes < maxBytes) {
      const item = await reader.read();
      if (item.done) break;
      const remaining = maxBytes - bytes;
      const chunk = item.value.subarray(0, remaining);
      bytes += chunk.byteLength;
      result += decoder.decode(chunk, { stream: bytes < maxBytes });
      if (item.value.byteLength > remaining) break;
    }
    result += decoder.decode();
  } catch {
    return "";
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return result;
}

async function fatalCategory(response: Response): Promise<RunRecoveryProgress["errorCategory"]> {
  if (response.status === 401 || response.status === 403) return "auth";
  if (response.status === 400 || response.status === 404 || response.status === 422) {
    const preview = (await responsePreview(response)).toLowerCase();
    if (preview.includes("model") || preview.includes("provider")) return "invalid-model";
    return "validation";
  }
  return "unknown";
}

function progressFor(
  options: RunRecoveryOptions,
  progress: Omit<RunRecoveryProgress, keyof RunRecoveryContext | "maxAttempts">,
): RunRecoveryProgress | null {
  if (!options.context) return null;
  return {
    ...options.context,
    ...progress,
    maxAttempts: (options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS).length,
  };
}

async function executeRecovery(
  options: RunRecoveryOptions,
  emit: RunRecoveryProgressListener,
  control: ActiveRecoveryControl,
): Promise<Response> {
  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const overallDeadlineMs = options.overallDeadlineMs ?? DEFAULT_OVERALL_DEADLINE_MS;
  const startedAt = Date.now();
  const deadlineExceeded = () => Date.now() - startedAt >= overallDeadlineMs;
  const sleep = options.sleep ?? sleepFor;
  const report = (progress: Omit<RunRecoveryProgress, keyof RunRecoveryContext | "maxAttempts">) => {
    const value = progressFor(options, progress);
    if (value) emit(value);
  };
  const stop = (failedAttempts: number, nextAttempt: number) => {
    report({
      phase: "stopped",
      failedAttempts,
      nextAttempt,
      nextRetryAt: null,
      errorCategory: "network",
    });
    return acceptedResponse("stopped");
  };

  // A duplicate request may arrive after the first proxy call already returned.
  // Reattach to that logical message instead of creating a second user turn.
  const initialSnapshot = await settleInterruptedToolSnapshot(
    options,
    control,
    await inspectSafely(options.inspect, options.inspectionTimeoutMs),
  );
  if (control.stopped) return stop(0, 1);
  if (initialSnapshot.messageCompleted) {
    report({ phase: "reconnected", failedAttempts: 0, nextAttempt: 1, nextRetryAt: null, errorCategory: "network" });
    return acceptedResponse("reattached");
  }
  if (!canReplayForOptions(initialSnapshot, options)) {
    if (initialSnapshot.trustworthy) {
      const pauseReason = pauseReasonFor(initialSnapshot);
      if (pauseReason) {
        report({
          phase: "paused",
          failedAttempts: 0,
          nextAttempt: 1,
          nextRetryAt: null,
          errorCategory: "network",
          pauseReason,
        });
        return acceptedResponse(`paused-${pauseReason}`);
      }
    }
    report({
      phase: "exhausted",
      failedAttempts: 0,
      nextAttempt: 1,
      nextRetryAt: null,
      errorCategory: "unknown",
    });
    return unavailableResponse(initialSnapshot.trustworthy ? "unsafe-to-replay" : "state-unreachable");
  }

  let latestResponse: Response | null = null;
  try {
    latestResponse = await sendWithTimeout(options, control);
    if (latestResponse.ok) {
      if (control.stopped) return stop(0, 1);
      return latestResponse;
    }
    if (!isRecoverablePromptStatus(latestResponse.status)) {
      if (control.stopped) return stop(0, 1);
      report({
        phase: "fatal",
        failedAttempts: 1,
        nextAttempt: 1,
        nextRetryAt: null,
        errorCategory: await fatalCategory(latestResponse),
      });
      return latestResponse;
    }
  } catch {
    // Network failures and premature EOF are recoverable after reconciliation.
  }

  for (let index = 0; index < delays.length; index += 1) {
    if (control.stopped) return stop(index, Math.min(index + 1, delays.length));
    // R8：总时长预算——超限不再重放，按 exhausted 收尾给出可见失败。
    if (deadlineExceeded()) {
      report({
        phase: "exhausted",
        failedAttempts: index,
        nextAttempt: index,
        nextRetryAt: null,
        errorCategory: "network",
      });
      return unavailableResponse("deadline-exceeded");
    }
    const fallbackDelayMs = delays[index]!;
    const snapshot = await inspectSafely(options.inspect, options.inspectionTimeoutMs);
    if (control.stopped) return stop(index, Math.min(index + 1, delays.length));
    if (snapshot.messageCompleted) {
      report({
        phase: "reconnected",
        failedAttempts: index,
        nextAttempt: Math.min(index + 1, delays.length),
        nextRetryAt: null,
        errorCategory: "network",
      });
      return acceptedResponse("reattached");
    }
    if (!canReplayForOptions(snapshot, options)) {
      if (snapshot.trustworthy) {
        const pauseReason = pauseReasonFor(snapshot);
        if (pauseReason) {
          report({
            phase: "paused",
            failedAttempts: index,
            nextAttempt: Math.min(index + 1, delays.length),
            nextRetryAt: null,
            errorCategory: "network",
            pauseReason,
          });
          return acceptedResponse(`paused-${pauseReason}`);
        }
      }
      report({
        phase: "exhausted",
        failedAttempts: index,
        nextAttempt: Math.min(index + 1, delays.length),
        nextRetryAt: null,
        errorCategory: "unknown",
      });
      return unavailableResponse(snapshot.trustworthy ? "unsafe-to-replay" : "state-unreachable");
    }

    const delayMs = retryAfterMs(latestResponse) ?? fallbackDelayMs;
    report({
      phase: "waiting",
      failedAttempts: index,
      nextAttempt: index + 1,
      nextRetryAt: Date.now() + delayMs,
      errorCategory: "network",
    });
    const waitResult = await control.wait(delayMs, sleep);
    if (waitResult === "stopped") return stop(index, index + 1);
    report({
      phase: "reconnecting",
      failedAttempts: index,
      nextAttempt: index + 1,
      nextRetryAt: null,
      errorCategory: "network",
    });
    try {
      latestResponse = await sendWithTimeout(options, control);
      if (latestResponse.ok) {
        // Delivery recovered, but inference completion is still unknown. Keep
        // the transaction in reconnecting until observeEvent sees the final
        // assistant message.
        return latestResponse;
      }
      if (!isRecoverablePromptStatus(latestResponse.status)) {
        report({
          phase: "fatal",
          failedAttempts: index + 1,
          nextAttempt: index + 1,
          nextRetryAt: null,
          errorCategory: await fatalCategory(latestResponse),
        });
        return latestResponse;
      }
    } catch {
      latestResponse = null;
    }
  }

  const finalSnapshot = await inspectSafely(options.inspect, options.inspectionTimeoutMs);
  if (control.stopped) return stop(delays.length, delays.length);
  if (finalSnapshot.messageCompleted) {
    report({
      phase: "reconnected",
      failedAttempts: delays.length,
      nextAttempt: delays.length,
      nextRetryAt: null,
      errorCategory: "network",
    });
    return acceptedResponse("reattached");
  }
  if (finalSnapshot.trustworthy) {
    const pauseReason = pauseReasonFor(finalSnapshot);
    if (pauseReason) {
      report({
        phase: "paused",
        failedAttempts: delays.length,
        nextAttempt: delays.length,
        nextRetryAt: null,
        errorCategory: "network",
        pauseReason,
      });
      return acceptedResponse(`paused-${pauseReason}`);
    }
  }
  report({
    phase: "exhausted",
    failedAttempts: delays.length,
    nextAttempt: delays.length,
    nextRetryAt: null,
    errorCategory: "network",
  });
  return latestResponse ?? unavailableResponse("retry-exhausted");
}

type RetainedRecoveryOptions = {
  options: RunRecoveryOptions;
  bytes: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
};

type SessionIdleWait = {
  promise: Promise<boolean>;
  cancel: () => void;
};

export class RunRecoveryCoordinator {
  readonly #pending = new Map<string, Promise<Response>>();
  readonly #pendingContexts = new Map<string, RunRecoveryContext>();
  readonly #controls = new Map<string, ActiveRecoveryControl>();
  readonly #listeners = new Set<RunRecoveryProgressListener>();
  readonly #latest = new Map<string, { progress: RunRecoveryProgress; expiresAt: number }>();
  readonly #recent = new Map<string, RetainedRecoveryOptions>();
  readonly #accepted = new Map<string, RetainedRecoveryOptions>();
  readonly #completed = new Map<string, { expiresAt: number; timer: ReturnType<typeof setTimeout> }>();
  readonly #forceRetries = new Set<string>();
  readonly #modelRetryAttempts = new Map<string, number>();
  readonly #modelRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #observedModelErrors = new Map<string, Set<string>>();
  readonly #sessionIdleWaiters = new Map<string, Set<() => void>>();

  #sessionIdleKey(workspaceId: string, sessionId: string): string {
    return `${workspaceId}\0${sessionId}`;
  }

  #createSessionIdleWait(
    workspaceId: string,
    sessionId: string,
    timeoutMs: number,
  ): SessionIdleWait {
    const key = this.#sessionIdleKey(workspaceId, sessionId);
    let finish = (_observed: boolean) => {};
    const promise = new Promise<boolean>((resolve) => {
      let settled = false;
      const waiters = this.#sessionIdleWaiters.get(key) ?? new Set<() => void>();
      const wake = () => finish(true);
      let timer: ReturnType<typeof setTimeout> | null = null;
      finish = (observed) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        waiters.delete(wake);
        if (waiters.size === 0) this.#sessionIdleWaiters.delete(key);
        resolve(observed);
      };
      waiters.add(wake);
      this.#sessionIdleWaiters.set(key, waiters);
      timer = setTimeout(() => finish(false), timeoutMs);
    });
    return { promise, cancel: () => finish(false) };
  }

  #observeSessionIdle(workspaceId: string, sessionId: string): void {
    const waiters = this.#sessionIdleWaiters.get(this.#sessionIdleKey(workspaceId, sessionId));
    if (!waiters) return;
    for (const wake of [...waiters]) wake();
  }

  #deleteRecent(key: string): void {
    const retained = this.#recent.get(key);
    if (retained) clearTimeout(retained.timer);
    this.#recent.delete(key);
  }

  #deleteAccepted(key: string): void {
    const retained = this.#accepted.get(key);
    if (retained) clearTimeout(retained.timer);
    this.#accepted.delete(key);
  }

  #deleteCompleted(key: string): void {
    const completed = this.#completed.get(key);
    if (completed) clearTimeout(completed.timer);
    this.#completed.delete(key);
  }

  #clearModelRecovery(key: string): void {
    const timer = this.#modelRetryTimers.get(key);
    if (timer) clearTimeout(timer);
    this.#modelRetryTimers.delete(key);
    this.#modelRetryAttempts.delete(key);
    this.#observedModelErrors.delete(key);
  }

  #markCompleted(key: string): void {
    this.#deleteCompleted(key);
    const expiresAt = Date.now() + ACCEPTED_RECOVERY_TTL_MS;
    const timer = setTimeout(() => this.#completed.delete(key), ACCEPTED_RECOVERY_TTL_MS);
    this.#completed.set(key, { expiresAt, timer });
  }

  #retainedBytes(): number {
    let total = 0;
    for (const retained of this.#recent.values()) total += retained.bytes;
    for (const retained of this.#accepted.values()) total += retained.bytes;
    return total;
  }

  #retentionBytes(options: RunRecoveryOptions): number | null {
    const bytes = options.retentionBytes ?? 0;
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > MAX_RETAINED_RUN_BYTES) return null;
    if (this.#retainedBytes() + bytes > MAX_RETAINED_RECOVERY_BYTES) return null;
    return bytes;
  }

  #retainRecent(key: string, options: RunRecoveryOptions): void {
    this.#deleteRecent(key);
    this.#prune();
    const bytes = this.#retentionBytes(options);
    if (bytes === null) return;
    const expiresAt = Date.now() + RECENT_RECOVERY_TTL_MS;
    const timer = setTimeout(() => this.#recent.delete(key), RECENT_RECOVERY_TTL_MS);
    this.#recent.set(key, {
      options: options.allowInterruptedToolReplay ? { ...options, allowInterruptedToolReplay: false } : options,
      bytes,
      expiresAt,
      timer,
    });
  }

  #retainAccepted(key: string, options: RunRecoveryOptions): void {
    this.#deleteAccepted(key);
    this.#prune();
    const bytes = this.#retentionBytes(options);
    if (bytes === null) return;
    const expiresAt = Date.now() + ACCEPTED_RECOVERY_TTL_MS;
    const timer = setTimeout(() => this.#accepted.delete(key), ACCEPTED_RECOVERY_TTL_MS);
    this.#accepted.set(key, {
      options: options.allowInterruptedToolReplay ? { ...options, allowInterruptedToolReplay: false } : options,
      bytes,
      expiresAt,
      timer,
    });
  }

  #prune(now = Date.now()): void {
    for (const [key, value] of this.#latest) {
      if (value.expiresAt <= now) this.#latest.delete(key);
    }
    for (const [key, value] of this.#recent) {
      if (value.expiresAt <= now) this.#deleteRecent(key);
    }
    for (const [key, value] of this.#accepted) {
      if (value.expiresAt <= now) this.#deleteAccepted(key);
    }
    for (const [key, value] of this.#completed) {
      if (value.expiresAt <= now) this.#deleteCompleted(key);
    }
    for (const key of this.#modelRetryAttempts.keys()) {
      if (
        !this.#pending.has(key)
        && !this.#recent.has(key)
        && !this.#accepted.has(key)
        && !this.#latest.has(key)
      ) {
        this.#clearModelRecovery(key);
      }
    }
  }

  subscribe(listener: RunRecoveryProgressListener): () => void {
    this.#prune();
    this.#listeners.add(listener);
    for (const value of this.#latest.values()) {
      try {
        listener(value.progress);
      } catch {
        // A presentation subscriber cannot block future recovery attempts.
      }
    }
    return () => this.#listeners.delete(listener);
  }

  /** Includes accepted prompts before the engine has emitted its first busy event. */
  async hasActiveRuns(workspaceIds?: ReadonlySet<string>): Promise<boolean> {
    const belongs = (key: string) => {
      const context = this.#pendingContexts.get(key) ?? this.#accepted.get(key)?.options.context ?? this.#recent.get(key)?.options.context;
      return !workspaceIds || !context || workspaceIds.has(context.workspaceId);
    };
    if ([...this.#pending.keys(), ...this.#modelRetryTimers.keys()].some(belongs)) return true;
    for (const [key, retained] of this.#accepted) {
      if (!belongs(key)) continue;
      const snapshot = await inspectSafely(retained.options.inspect, retained.options.inspectionTimeoutMs);
      // 引擎已空闲、没有在跑的步骤、也没有待应答 —— 这三条共同说明这一轮没有继续的可能。
      const engineIdle = snapshot.sessionStatus === "idle"
        && !snapshot.activeTool && !snapshot.pendingPermission && !snapshot.pendingQuestion;
      const failedIdle = snapshot.assistantErrored && engineIdle;
      // 零产出的空白助手消息（无 parts、无 completed/error/finish）是 prompt 阶段就被
      // 打断、引擎没写终态的残影：现场是插件在 prompt 阶段抛错，opencode 直接关流，
      // 助手消息永久空白、既不会补完成也不会补 error。这种 run 永远不会自行收口，
      // 继续算活跃会把 accepted 顶满 TTL，期间技能应用与引擎 reload 全被「会话进行中」挡住。
      const orphanedIdle = snapshot.incompleteAssistant && !snapshot.assistantProducedOutput && engineIdle;
      if (!snapshot.trustworthy || (!snapshot.messageCompleted && !failedIdle && !orphanedIdle)) return true;
      this.#deleteAccepted(key);
    }
    return false;
  }

  /** 某 run key 的上下文（与 hasActiveRuns 的 belongs 同一读取路径）。 */
  #contextFor(key: string): RunRecoveryContext | undefined {
    return this.#pendingContexts.get(key)
      ?? this.#accepted.get(key)?.options.context
      ?? this.#recent.get(key)?.options.context;
  }

  /**
   * 放弃某工作区**全部在途 run**（供「立即终止并生效」的强制重载调用）。
   *
   * 引擎实例已释放，旧 run 不能继续恢复：停掉重试控制，清掉 pending/recent/accepted
   * 与模型重试条目，并按 `stopped` 上报。技能发布与配置重载的忙闲判断不再读取
   * `hasActiveRuns`，此处负责运行生命周期收尾。
   *
   * 返回被放弃的 run key（诊断与测试用）。
   */
  abandonWorkspace(workspaceId: string): string[] {
    const id = workspaceId.trim();
    if (!id) return [];
    return this.#abandon((context) => context?.workspaceId === id);
  }

  /**
   * 放弃某会话**全部在途 run**（供会话删除调用）。
   *
   * 与 `abandonWorkspace` 共用清理逻辑，以删除成功为依据结束恢复与重试，
   * 不依赖随后必然失败的会话快照读取。只清该会话的 run，同工作区其它会话照常保留。
   *
   * 返回被放弃的 run key（诊断与测试用）。
   */
  abandonSession(workspaceId: string, sessionId: string): string[] {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return [];
    return this.#abandon(
      (context) => context?.workspaceId === workspace && context.sessionId === session,
    );
  }

  #abandon(matches: (context: RunRecoveryContext | undefined) => boolean): string[] {
    this.#prune();
    const candidates = new Set<string>([
      ...this.#pending.keys(),
      ...this.#accepted.keys(),
      ...this.#recent.keys(),
      ...this.#controls.keys(),
      ...this.#modelRetryTimers.keys(),
      ...this.#pendingContexts.keys(),
    ]);
    const abandoned: string[] = [];
    for (const key of candidates) {
      const context = this.#contextFor(key);
      if (!context || !matches(context)) continue;
      this.#controls.get(key)?.stop();
      this.#clearModelRecovery(key);
      this.#deleteRecent(key);
      this.#deleteAccepted(key);
      // 在途 promise 也摘掉：留着它（context 已删）会被 `hasActiveRuns` 的
      // 「无上下文也计入」判据继续算作活跃；它在 finally 里按身份自清理，不会误删新条目。
      this.#pending.delete(key);
      this.#pendingContexts.delete(key);
      // 被放弃的 run 稍后结算（成功或失败）时不得再登记 accepted/recent，
      // 避免已结束的会话重新进入恢复流程。
      this.#markCompleted(key);
      abandoned.push(key);
      this.#emitControlledPhase(context, "stopped");
    }
    return abandoned;
  }

  __listenerCountForTest(): number {
    return this.#listeners.size;
  }

  #emit(progress: RunRecoveryProgress): void {
    const terminal = progress.phase === "reconnected"
      || progress.phase === "exhausted"
      || progress.phase === "fatal"
      || progress.phase === "stopped";
    const key = runRecoveryKey(progress);
    this.#prune();
    if (progress.phase === "fatal" || progress.phase === "stopped") {
      this.#deleteAccepted(key);
    }
    this.#latest.set(key, {
      progress,
      expiresAt: Date.now() + (terminal ? 10_000 : 5 * 60_000),
    });
    for (const listener of this.#listeners) {
      try {
        listener(progress);
      } catch {
        // Status presentation must never interrupt the recovery transaction.
      }
    }
  }

  #emitControlledPhase(context: RunRecoveryContext, phase: "reconnecting" | "reconnected" | "exhausted" | "fatal" | "stopped", errorCategory: RunRecoveryProgress["errorCategory"] = "network"): void {
    const previous = this.#latest.get(runRecoveryKey(context))?.progress;
    this.#emit({
      ...context,
      phase,
      failedAttempts: previous?.failedAttempts ?? 0,
      nextAttempt: previous?.nextAttempt ?? 1,
      nextRetryAt: null,
      maxAttempts: previous?.maxAttempts ?? DEFAULT_RETRY_DELAYS_MS.length,
      errorCategory,
    });
  }

  async #reportManualRetryResult(context: RunRecoveryContext, response: Response): Promise<void> {
    const reason = response.headers.get("x-openwork-run-recovery");
    if (reason === "stopped" || reason?.startsWith("paused-")) return;
    const latest = this.#latest.get(runRecoveryKey(context))?.progress;
    // A 2xx from prompt_async only acknowledges delivery. The assistant's
    // terminal event is the sole proof that the run actually reconnected.
    if (response.ok) return;
    if (!isRecoverablePromptStatus(response.status) && latest?.phase !== "fatal") {
      this.#emitControlledPhase(context, "fatal", await fatalCategory(response));
    }
  }

  #restartRetained(
    context: RunRecoveryContext,
    retained: RetainedRecoveryOptions,
    allowInterruptedToolReplay: boolean,
  ): void {
    const key = runRecoveryKey(context);
    if (allowInterruptedToolReplay) this.#forceRetries.add(key);
    this.#emitControlledPhase(context, "reconnecting");
    void this.run({
      ...retained.options,
      allowInterruptedToolReplay,
    })
      .then((response) => this.#reportManualRetryResult(context, response))
      .catch(() => {
        this.#emitControlledPhase(context, "exhausted", "unknown");
      })
      .finally(() => {
        if (allowInterruptedToolReplay) this.#forceRetries.delete(key);
      });
  }

  #replayModelRecovery(
    context: RunRecoveryContext,
    retained: RetainedRecoveryOptions,
    attempt: number,
  ): void {
    const key = runRecoveryKey(context);
    const timer = this.#modelRetryTimers.get(key);
    if (timer) clearTimeout(timer);
    this.#modelRetryTimers.delete(key);
    this.#emit({
      ...context,
      phase: "reconnecting",
      failedAttempts: Math.max(0, attempt - 1),
      nextAttempt: attempt,
      nextRetryAt: null,
      maxAttempts: (retained.options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS).length,
      errorCategory: "network",
    });
    void this.run(retained.options).catch(() => {
      this.#emitControlledPhase(context, "exhausted", "unknown");
    });
  }

  #scheduleModelRecovery(failure: ModelRunFailure): void {
    const key = runRecoveryKey(failure.context);
    if (this.#completed.has(key)) return;
    const retained = this.#accepted.get(key) ?? this.#recent.get(key);
    if (!retained) return;

    const observed = this.#observedModelErrors.get(key) ?? new Set<string>();
    if (observed.has(failure.failureId)) return;
    observed.add(failure.failureId);
    this.#observedModelErrors.set(key, observed);
    if (this.#modelRetryTimers.has(key)) return;

    const delays = retained.options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    const failedAttempts = this.#modelRetryAttempts.get(key) ?? 0;
    if (failedAttempts >= delays.length) {
      this.#emit({
        ...failure.context,
        phase: "exhausted",
        failedAttempts,
        nextAttempt: failedAttempts,
        nextRetryAt: null,
        maxAttempts: delays.length,
        errorCategory: "network",
      });
      return;
    }

    const attempt = failedAttempts + 1;
    const delayMs = delays[failedAttempts]!;
    this.#modelRetryAttempts.set(key, attempt);
    this.#emit({
      ...failure.context,
      phase: "waiting",
      failedAttempts,
      nextAttempt: attempt,
      nextRetryAt: Date.now() + delayMs,
      maxAttempts: delays.length,
      errorCategory: "network",
    });
    const timer = setTimeout(
      () => this.#replayModelRecovery(failure.context, retained, attempt),
      delayMs,
    );
    this.#modelRetryTimers.set(key, timer);
  }

  run(options: RunRecoveryOptions): Promise<Response> {
    const existing = this.#pending.get(options.key);
    if (existing) return existing.then(response => response.clone());
    const launch = () => this.#runAdmitted(options);
    return options.admit ? options.admit(launch).catch(error => {
      if (options.context) this.#emitControlledPhase(options.context, "exhausted", "unknown");
      throw error;
    }) : launch();
  }

  #runAdmitted(options: RunRecoveryOptions): Promise<Response> {
    const existing = this.#pending.get(options.key);
    if (existing) return existing.then((response) => response.clone());
    if (options.context) this.#pendingContexts.set(options.key, options.context);

    this.#prune();
    this.#deleteRecent(options.key);
    this.#deleteAccepted(options.key);
    const control = new ActiveRecoveryControl();
    this.#controls.set(options.key, control);
    const pending = executeRecovery(options, (progress) => this.#emit(progress), control)
      .then((response) => {
        const reason = response.headers.get("x-openwork-run-recovery");
        const completed = this.#completed.has(options.key);
        if (options.context && !completed && response.ok && reason === null) {
          this.#retainAccepted(options.key, options);
        }
        const replayablePause = reason?.startsWith("paused-") === true
          && reason !== "paused-interrupted";
        if (
          options.context
          && !completed
          && !control.stopped
          && (isRecoverablePromptStatus(response.status) || replayablePause)
        ) {
          this.#retainRecent(options.key, options);
        } else {
          this.#deleteRecent(options.key);
        }
        return response;
      })
      .finally(() => {
        if (this.#pending.get(options.key) === pending) {
          this.#pending.delete(options.key);
          this.#pendingContexts.delete(options.key);
        }
        if (this.#controls.get(options.key) === control) this.#controls.delete(options.key);
      });
    this.#pending.set(options.key, pending);
    return pending.then((response) => response.clone());
  }

  async resumeQueuedPromptOnSessionIdle(
    context: RunRecoveryContext,
    timeoutMs = RECENT_RECOVERY_TTL_MS,
  ): Promise<Response | null> {
    this.#prune();
    const key = runRecoveryKey(context);
    const retained = this.#recent.get(key);
    const progress = this.#latest.get(key)?.progress;
    if (
      !retained
      || progress?.phase !== "paused"
      || (
        progress.pauseReason !== "active-run"
        && progress.pauseReason !== "tool"
      )
    ) return null;

    const idleWait = this.#createSessionIdleWait(context.workspaceId, context.sessionId, timeoutMs);
    const snapshot = await inspectSafely(retained.options.inspect, retained.options.inspectionTimeoutMs);
    if (
      snapshot.messageExists
      || snapshot.pendingPermission
      || snapshot.pendingQuestion
      || !snapshot.trustworthy
    ) {
      idleWait.cancel();
      return null;
    }
    if (!canReplayForOptions(snapshot, retained.options) && !await idleWait.promise) return null;
    idleWait.cancel();

    const queued = this.#recent.get(key);
    if (!queued) return null;
    this.#deleteRecent(key);
    return this.run(queued.options);
  }

  complete(context: RunRecoveryContext): void {
    const key = runRecoveryKey(context);
    if (
      !this.#pending.has(key)
      && !this.#recent.has(key)
      && !this.#accepted.has(key)
      && !this.#latest.has(key)
    ) return;
    this.#clearModelRecovery(key);
    this.#markCompleted(key);
    this.#deleteRecent(key);
    this.#deleteAccepted(key);
    const latest = this.#latest.get(key)?.progress;
    if (
      latest
      && latest.phase !== "reconnected"
      && latest.phase !== "fatal"
      && latest.phase !== "stopped"
    ) {
      this.#emitControlledPhase(context, "reconnected");
    }
  }

  observeEvent(workspaceId: string, event: unknown): void {
    const idleSessionId = sessionIdleId(event);
    if (idleSessionId) this.#observeSessionIdle(workspaceId, idleSessionId);
    const context = completedRunContext(workspaceId, event);
    if (context) {
      this.complete(context);
      return;
    }
    const failure = modelRunFailure(workspaceId, event);
    if (failure) this.#scheduleModelRecovery(failure);
  }

  control(context: RunRecoveryContext, action: RunRecoveryControlAction): RunRecoveryControlResult {
    this.#prune();
    const key = runRecoveryKey(context);
    if (this.#completed.has(key)) return { status: "not-found" };
    const active = this.#controls.get(key);
    const modelRetryTimer = this.#modelRetryTimers.get(key);
    const modelRetryAttempts = this.#modelRetryAttempts.get(key);
    const modelRetained = this.#accepted.get(key) ?? this.#recent.get(key);
    if (modelRetryAttempts !== undefined && action === "stop") {
      active?.stop();
      this.#clearModelRecovery(key);
      this.#deleteRecent(key);
      this.#deleteAccepted(key);
      this.#emitControlledPhase(context, "stopped");
      return { status: "accepted", source: active ? "active" : "accepted" };
    }
    if (modelRetryAttempts !== undefined && action === "retry-now") {
      if (modelRetained && (modelRetryTimer || this.#latest.get(key)?.progress.phase === "exhausted")) {
        if (!modelRetryTimer) this.#modelRetryAttempts.set(key, 1);
        this.#replayModelRecovery(context, modelRetained, modelRetryTimer ? modelRetryAttempts : 1);
      }
      if (modelRetained || active) {
        return { status: "accepted", source: active ? "active" : "accepted" };
      }
    }
    if (action === "force-retry") {
      if (this.#forceRetries.has(key)) {
        return { status: "accepted", source: active ? "active" : "retained" };
      }
      const latest = this.#latest.get(key)?.progress;
      if (latest?.phase !== "paused" || latest.pauseReason !== "tool") {
        return { status: "not-found" };
      }
      this.#forceRetries.add(key);
    }
    if (active) {
      if (action === "retry-now") {
        active.retryNow();
      } else if (action === "stop") {
        active.stop();
        this.#deleteRecent(key);
        this.#deleteAccepted(key);
        this.#emitControlledPhase(context, "stopped");
      } else {
        const pending = this.#pending.get(key);
        this.#emitControlledPhase(context, "reconnecting");
        void pending?.then(
          () => {
            const retained = this.#recent.get(key) ?? this.#accepted.get(key);
            if (retained) this.#restartRetained(context, retained, true);
            else {
              this.#forceRetries.delete(key);
              this.#emitControlledPhase(context, "exhausted", "unknown");
            }
          },
          () => {
            this.#forceRetries.delete(key);
            this.#emitControlledPhase(context, "exhausted", "unknown");
          },
        );
      }
      return { status: "accepted", source: "active" };
    }

    const recent = this.#recent.get(key);
    if (recent) {
      this.#deleteRecent(key);
      if (action === "stop") {
        this.#emitControlledPhase(context, "stopped");
        return { status: "accepted", source: "retained" };
      }

      this.#restartRetained(context, recent, action === "force-retry");
      return { status: "accepted", source: "retained" };
    }

    const accepted = this.#accepted.get(key);
    if (!accepted) {
      if (action === "force-retry") this.#forceRetries.delete(key);
      return { status: "not-found" };
    }
    if (action === "stop") {
      this.#deleteAccepted(key);
      this.#emitControlledPhase(context, "stopped");
    } else {
      this.#restartRetained(context, accepted, action === "force-retry");
    }
    return { status: "accepted", source: "accepted" };
  }
}

export function mergeRunRecoverySse(
  upstream: ReadableStream<Uint8Array>,
  workspaceId: string,
  coordinator: RunRecoveryCoordinator,
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let closed = false;
  let buffer = "";

  return new ReadableStream<Uint8Array>({
    start(controller) {
      unsubscribe = coordinator.subscribe((progress) => {
        if (closed || progress.workspaceId !== workspaceId) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          type: "openwork.run.recovery",
          properties: progress,
        })}\n\n`));
      });

      const pump = async () => {
        try {
          while (!closed) {
            const item = await reader.read();
            if (item.done) break;
            buffer += decoder.decode(item.value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              coordinator.observeEvent(workspaceId, parseSseEvent(frame));
              controller.enqueue(encoder.encode(`${frame}\n\n`));
            }
          }
          buffer += decoder.decode();
          if (buffer) {
            coordinator.observeEvent(workspaceId, parseSseEvent(buffer));
            controller.enqueue(encoder.encode(buffer));
          }
          closed = true;
          unsubscribe();
          controller.close();
        } catch (error) {
          if (closed) return;
          closed = true;
          unsubscribe();
          controller.error(error);
        }
      };
      void pump();
    },
    async cancel(reason) {
      closed = true;
      unsubscribe();
      await reader.cancel(reason);
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSseEvent(frame: string): unknown {
  const payload = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart())
    .join("\n")
    .trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function sessionIdleId(event: unknown): string | null {
  if (!isRecord(event)) return null;
  const properties = event.properties;
  if (!isRecord(properties)) return null;
  const sessionId = typeof properties.sessionID === "string" ? properties.sessionID : "";
  if (!sessionId) return null;
  if (event.type === "session.idle") return sessionId;
  if (event.type !== "session.status") return null;
  const status = properties.status;
  return isRecord(status) && status.type === "idle" ? sessionId : null;
}

function completedRunContext(workspaceId: string, event: unknown): RunRecoveryContext | null {
  if (!isRecord(event) || event.type !== "message.updated") return null;
  const properties = event.properties;
  if (!isRecord(properties)) return null;
  const info = properties.info;
  if (!isRecord(info) || info.role !== "assistant") return null;
  const sessionId = typeof info.sessionID === "string" ? info.sessionID : "";
  const messageId = typeof info.parentID === "string" ? info.parentID : "";
  const time = info.time;
  const completed = isRecord(time) && typeof time.completed === "number";
  const finish = typeof info.finish === "string" ? info.finish : "";
  // finish=length settles the delivery transaction as well: the prompt reached
  // the engine and produced output. The truncation outcome belongs to the
  // output-length coordinator; a transport transaction must not linger to TTL.
  if (
    !sessionId
    || !/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)
    || !completed
    || !finish
    || finish === "tool-calls"
    || info.error !== undefined
  ) return null;
  return { workspaceId, sessionId, messageId };
}

type ModelRunFailure = {
  context: RunRecoveryContext;
  failureId: string;
};

const RECOVERABLE_MODEL_ERROR_SIGNALS = [
  "certificate verification",
  "fetch failed",
  "failed to fetch",
  "bad gateway",
  "econnrefused",
  "econnreset",
  "enotfound",
  "network error",
  "socket hang up",
  "tls handshake",
] as const;

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return "";
  return Object.values(value).map(errorText).filter(Boolean).join(" ");
}

function modelRunFailure(workspaceId: string, event: unknown): ModelRunFailure | null {
  if (!isRecord(event) || event.type !== "message.updated") return null;
  const properties = event.properties;
  if (!isRecord(properties)) return null;
  const info = properties.info;
  if (!isRecord(info) || info.role !== "assistant" || info.error === undefined) return null;
  const sessionId = typeof info.sessionID === "string" ? info.sessionID : "";
  const messageId = typeof info.parentID === "string" ? info.parentID : "";
  const failureId = typeof info.id === "string" ? info.id : "";
  if (
    !sessionId
    || !failureId
    || !/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)
  ) return null;
  const normalized = errorText(info.error).toLowerCase();
  if (!RECOVERABLE_MODEL_ERROR_SIGNALS.some((signal) => normalized.includes(signal))) return null;
  return {
    context: { workspaceId, sessionId, messageId },
    failureId,
  };
}

export function parsePromptRecoveryIdentity(body: ArrayBuffer | undefined): PromptRecoveryIdentity | null {
  if (!body?.byteLength) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  // `noReply` only persists a user message and deliberately never starts a model run.
  // Registering it for recovery creates an impossible completion condition: the
  // reconciler keeps replaying the request because no assistant message can appear.
  if (parsed.noReply === true) return null;
  const messageId = typeof parsed.messageID === "string" ? parsed.messageID.trim() : "";
  if (!/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)) return null;
  if (!Array.isArray(parsed.parts) || parsed.parts.length === 0) return null;

  const partIds: string[] = [];
  for (const part of parsed.parts) {
    if (!isRecord(part)) return null;
    const partId = typeof part.id === "string" ? part.id.trim() : "";
    if (!/^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(partId)) return null;
    partIds.push(partId);
  }
  return { messageId, partIds };
}
