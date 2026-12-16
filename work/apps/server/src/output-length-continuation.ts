import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { createPromptMessageId, createPromptPartId } from "@openwork/types/prompt-request-id";
import { MAX_OUTPUT_LENGTH_CONTINUATIONS, OUTPUT_LENGTH_CONTINUATION_TEXT } from "@openwork/types/output-length-recovery";
import type { OutputLengthRecovery } from "@openwork/types/output-length-recovery";

type Client = ReturnType<typeof createOpencodeClient>;
type Scope = { workspaceId: string; sessionId: string };
type Decision = OutputLengthRecovery & { info: Record<string, unknown> };
const decisionSchema = z.object({
  state: z.enum(["pending", "continued", "failed", "cancelled"]),
  rootMessageId: z.string(), continuationMessageId: z.string().optional(), reason: z.string().optional(),
  info: z.record(z.string(), z.unknown()),
});
const ledgerSchema = z.record(z.string(), decisionSchema);
type Chain = Scope & {
  root: string; anchor: string; used: number; phase: "running" | "pending" | "dispatching" | "terminal";
  client: Client; controller: AbortController; deadline?: ReturnType<typeof setTimeout>; expired: boolean;
  truncated?: string; work?: Promise<void>; ready: Promise<void>; dirty: boolean; abortReason?: string;
  engineIdle: boolean; stopAttempts: number; cleanupAbort?: (signal: AbortSignal) => Promise<boolean>;
};
const MAX_STOP_ATTEMPTS = 2;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function key(scope: Scope) { return `${scope.workspaceId}\0${scope.sessionId}`; }

/**
 * Owns bounded continuation outside the unmodified engine. Engine finish/status
 * stay intact; projections add application disposition and expose logical busy.
 * Decision files contain no prompt text/credentials. Restarted pending work is
 * failed only after the engine is idle or accepts abort; it is never replayed.
 */
export class OutputLengthContinuationCoordinator {
  private readonly chains = new Map<string, Chain>();
  private readonly ledgers = new Map<string, Record<string, Decision>>();
  private readonly listeners = new Set<(workspaceId: string, event: unknown) => void>();
  private readonly gates = new Map<string, Promise<unknown>>();
  private readonly restartPendingScopes = new Set<string>();
  private readonly restartStopAttempts = new Map<string, number>();
  private phase: "accepting" | "disposing" | "disposed" = "accepting";
  private disposal: Promise<void> | null = null;
  private readonly lifetime = new AbortController();
  private assertAccepting() {
    if (this.phase !== "accepting") throw new Error("服务已停止接收本轮续跑操作");
  }
  constructor(private readonly directory?: string, private readonly budgetMs = 45 * 60_000) {}

  private ledger(scope: Scope, cleanup = false): Record<string, Decision> {
    const id = key(scope);
    const cached = this.ledgers.get(id);
    if (cached) return cached;
    if (this.phase !== "accepting" && !cleanup) return {};
    const path = this.path(scope);
    let data: Record<string, Decision> = {};
    if (path && existsSync(path)) {
      try {
        data = ledgerSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      } catch (error) {
        const quarantinePath = `${path}.corrupt-${process.pid}-${randomUUID()}`;
        console.error("[output-length] invalid recovery ledger; starting with an empty ledger", { path, error });
        try { renameSync(path, quarantinePath); }
        catch (quarantineError) {
          console.error("[output-length] unable to quarantine invalid recovery ledger", { path, quarantineError });
        }
      }
    }
    if (Object.values(data).some((decision) => decision.state === "pending")) {
      this.restartPendingScopes.add(id);
    }
    this.ledgers.set(id, data);
    return data;
  }
  private path(scope: Scope) {
    return this.directory ? join(this.directory, `${createHash("sha256").update(key(scope)).digest("hex")}.json`) : undefined;
  }
  private save(scope: Scope, cleanup = false, candidate?: Record<string, Decision>) {
    if (this.phase !== "accepting" && !cleanup) return;
    const path = this.path(scope);
    if (!path || !this.directory) return;
    mkdirSync(this.directory, { recursive: true });
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporaryPath, JSON.stringify(candidate ?? this.ledger(scope, cleanup)));
      renameSync(temporaryPath, path);
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  }
  subscribe(listener: (workspaceId: string, event: unknown) => void) {
    this.assertAccepting();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private serialize<T>(scope: Scope, action: () => Promise<T>): Promise<T> {
    this.assertAccepting();
    const id = key(scope);
    const task = (this.gates.get(id) ?? Promise.resolve()).catch(() => {}).then(() => { this.assertAccepting(); return action(); });
    this.gates.set(id, task);
    void task.finally(() => { if (this.gates.get(id) === task) this.gates.delete(id); }).catch(() => {});
    return task;
  }
  async sendPrompt(scope: Scope, messageId: string, client: Client, send: () => Promise<Response>, cleanupAbort?: Chain["cleanupAbort"]) {
    this.assertAccepting();
    const previous = this.chains.get(key(scope));
    if (previous && previous.root !== messageId) this.finish(previous, "cancelled", "superseded");
    return this.serialize(scope, async () => {
      // The continuation listener is an auxiliary capability: a failed /event
      // subscription must not block the prompt itself. A degraded chain is
      // already terminal and inert; the turn simply runs without recovery.
      try { await this.begin(scope, messageId, client, cleanupAbort); }
      catch (error) { console.warn("[output-length] continuation listener unavailable; sending without recovery", error); }
      try {
        this.assertAccepting();
        const response = await send();
        if (!response.ok) await this.cancel(scope, "prompt-rejected");
        return response;
      } catch (error) {
        await this.cancel(scope, "prompt-transport-error");
        throw error;
      }
    });
  }
  async stop(scope: Scope, send: () => Promise<Response>) {
    this.assertAccepting();
    const chain = this.chains.get(key(scope));
    if (chain) this.finish(chain, "cancelled", "user-stopped");
    return this.serialize(scope, async () => {
      await this.cancel(scope);
      this.assertAccepting();
      return send();
    });
  }
  private emit(scope: Scope, event: unknown) {
    for (const listener of this.listeners) {
      try { listener(scope.workspaceId, event); }
      catch (error) { console.warn("[output-length] presentation subscriber failed", error); }
    }
  }
  private publish(scope: Scope, decision: Decision, cleanup = false) {
    if (this.phase !== "accepting" && !cleanup) return;
    this.save(scope, cleanup);
    this.notify(scope, decision);
  }
  private notify(scope: Scope, decision: Decision) {
    console.info("[output-length]", { workspaceId: scope.workspaceId, sessionId: scope.sessionId,
      state: decision.state, reason: decision.reason });
    this.emit(scope, { type: "message.updated", properties: { info: this.projectInfo(scope, decision.info) } });
  }
  projectInfo<T extends object>(scope: Scope, info: T): T {
    const id = Reflect.get(info, "id");
    const ledger = this.ledger(scope);
    const decision = typeof id === "string" ? ledger[id] : undefined;
    const continuation = Object.values(ledger).some((item) => item.continuationMessageId === id);
    return { ...info, ...(decision ? { outputLengthRecovery: {
      state: decision.state, rootMessageId: decision.rootMessageId,
      continuationMessageId: decision.continuationMessageId, reason: decision.reason,
    } } : {}), ...(continuation ? { outputLengthContinuation: true } : {}) };
  }
  projectMessages<T extends { info: object }>(scope: Scope, messages: T[]): T[] {
    for (const message of messages) this.observe(scope.workspaceId, { type: "message.updated", properties: { info: message.info } });
    return messages.map((message) => ({ ...message, info: this.projectInfo(scope, message.info) }));
  }
  projectMessageResponse(scope: Scope, value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item: unknown) => this.projectMessageResponse(scope, item));
    if (!record(value) || !record(value.info)) return value;
    this.observe(scope.workspaceId, { type: "message.updated", properties: { info: value.info } });
    return { ...value, info: this.projectInfo(scope, value.info) };
  }
  projectStatusResponse(workspaceId: string, value: unknown): unknown {
    if (!record(value)) return value;
    const result = { ...value };
    for (const chain of this.chains.values()) {
      if (chain.workspaceId === workspaceId && this.busy(chain)) result[chain.sessionId] = { type: "busy" };
    }
    return result;
  }
  busy(scope: Scope) {
    const chain = this.chains.get(key(scope));
    return !!chain && (chain.phase === "pending" || chain.phase === "dispatching" || (chain.used > 0 && chain.phase === "running"));
  }
  projectStatuses<T extends { type: string }>(workspaceId: string, statuses: Record<string, T>): Record<string, T | { type: "busy" }> {
    const result: Record<string, T | { type: "busy" }> = { ...statuses };
    for (const chain of this.chains.values()) {
      if (chain.workspaceId === workspaceId && this.busy(chain)) result[chain.sessionId] = { type: "busy" };
    }
    return result;
  }
  /** Same hook is used by owned SSE and presentation SSE; observations are idempotent. */
  projectEvent(workspaceId: string, event: unknown): unknown {
    this.observe(workspaceId, event);
    if (!record(event) || !record(event.properties)) return event;
    const props = event.properties;
    if (event.type === "message.updated" && record(props.info) && typeof props.info.sessionID === "string") {
      return { ...event, properties: { ...props, info: this.projectInfo({ workspaceId, sessionId: props.info.sessionID }, props.info) } };
    }
    if (typeof props.sessionID === "string" && this.busy({ workspaceId, sessionId: props.sessionID })
      && (event.type === "session.idle" || (event.type === "session.status" && record(props.status) && props.status.type === "idle"))) {
      return { type: "session.status", properties: { sessionID: props.sessionID, status: { type: "busy" } } };
    }
    return event;
  }

  /** Called before upstream dispatch, including ordinary prompts and stops. */
  async cancel(scope: Scope, reason = "user-stopped") {
    const chain = this.chains.get(key(scope));
    if (!chain) return;
    this.finish(chain, "cancelled", reason);
    // Stop/new user requests must reach the engine after an already dispatched
    // continuation. Aborting fetch alone cannot recall a request it accepted.
  }
  async begin(scope: Scope, messageId: string, client: Client, cleanupAbort?: Chain["cleanupAbort"]) {
    this.assertAccepting();
    const previous = this.chains.get(key(scope));
    if (previous?.root === messageId) return previous.ready;
    await this.cancel(scope, "superseded");
    this.assertAccepting();
    const controller = new AbortController();
    const chain: Chain = { ...scope, root: messageId, anchor: messageId, used: 0, phase: "running", client, cleanupAbort,
      controller, expired: false, ready: Promise.resolve(), dirty: false, engineIdle: false, stopAttempts: 0 };
    this.chains.set(key(scope), chain);
    chain.ready = this.listen(chain);
    return chain.ready;
  }
  private async listen(chain: Chain): Promise<void> {
    let ready!: () => void;
    let rejectReady!: (error: unknown) => void;
    const readyPromise = new Promise<void>((resolve, reject) => { ready = resolve; rejectReady = reject; });
    const timeout = setTimeout(() => rejectReady(new Error("Output recovery event subscription timed out")), 10_000);
    let connected = false;
    const pump = async () => {
      const subscription = await chain.client.event.subscribe({}, {
        signal: chain.controller.signal, sseMaxRetryAttempts: 3,
        onSseError: (error) => console.warn("[output-length] event transport", error),
      });
      for await (const event of subscription.stream) {
        ready(); clearTimeout(timeout);
        if (chain.phase === "terminal") break;
        // The engine emits heartbeat frames that the SDK's Event union omits.
        if (String(event.type) === "server.heartbeat" && this.needsHeartbeatReconcile(chain)) this.schedule(chain);
        this.observe(chain.workspaceId, event);
        // The first server.connected only proves the listener is ready; no run
        // event can have been missed because the prompt is sent afterwards.
        // Later connected frames are reconnects and require one snapshot repair.
        if (event.type === "server.connected") {
          if (connected) this.schedule(chain);
          connected = true;
        }
      }
      if (chain.phase !== "terminal") throw new Error("Output recovery event stream ended");
    };
    void pump().catch(async (error: unknown) => {
      rejectReady(error);
      if (chain.phase !== "terminal") {
        console.error("[output-length] subscription failed", error);
        chain.abortReason ??= "event-stream-unavailable";
        await this.stopFailedChain(chain, chain.abortReason);
      }
    }).finally(() => clearTimeout(timeout));
    try { await readyPromise; } catch (error) {
      this.finish(chain, "failed", "event-stream-unavailable");
      throw error;
    }
  }
  private observe(workspaceId: string, event: unknown) {
    if (this.phase !== "accepting") return;
    if (!record(event) || !record(event.properties)) return;
    const props = event.properties;
    if (event.type === "message.updated" && record(props.info)) {
      const info = props.info;
      if (typeof info.sessionID !== "string" || typeof info.id !== "string") return;
      const chain = this.chains.get(key({ workspaceId, sessionId: info.sessionID }));
      if (!chain || chain.phase === "terminal") return;
      if (chain.abortReason) return;
      if (info.role === "user" && info.id > chain.anchor) {
        // Ordinary prompts are cancelled at the proxy entrance; remaining user
        // advances are engine compaction. Never migrate backwards on replay.
        chain.anchor = info.id;
      }
      if (info.role !== "assistant" || info.summary === true || info.parentID !== chain.anchor) return;
      if (chain.truncated && info.id > chain.truncated) {
        const previous = this.ledger(chain)[chain.truncated];
        if (previous.state === "pending" && !previous.continuationMessageId) {
          // Official engines can keep looping after a truncated tool call.
          // Count that progress in the same budget; never inject a competing prompt.
          previous.state = "continued"; previous.reason = "engine-progress";
          chain.used += 1; chain.truncated = undefined; chain.phase = "running";
          this.publish(chain, previous);
        }
      }
      if (info.error !== undefined) {
        this.finish(chain, chain.abortReason ? "failed" : "cancelled", chain.abortReason ?? "assistant-error"); return;
      }
      if (info.finish === "length") {
        const ledger = this.ledger(chain);
        if (!ledger[info.id]) {
          chain.truncated = info.id;
          chain.phase = "pending";
          ledger[info.id] = { state: "pending", rootMessageId: chain.root, info };
          if (!chain.deadline) {
            chain.deadline = setTimeout(() => {
              chain.expired = true;
              // A running segment may still finish successfully. Expiry only
              // forbids further dispatch; it does not fabricate engine idle.
              if (chain.phase === "pending") {
                chain.abortReason = "deadline";
                this.schedule(chain);
              }
            }, this.budgetMs);
            chain.deadline.unref?.();
          }
          this.save(chain);
        } else ledger[info.id].info = info;
        if (record(info.time) && info.time.completed !== undefined && (chain.expired || chain.used >= MAX_OUTPUT_LENGTH_CONTINUATIONS)) {
          chain.abortReason = chain.expired ? "deadline" : "budget-exhausted";
          this.schedule(chain);
        } else if (chain.engineIdle && !chain.work) this.schedule(chain);
      }
      // Completion is reconciled against idle + full transcript, never finish
      // alone: a stop/tool-calls message may be an intermediate tool round.
    }
    if (typeof props.sessionID === "string" && (event.type === "session.idle" || event.type === "session.status")) {
      const chain = this.chains.get(key({ workspaceId, sessionId: props.sessionID }));
      if (chain) {
        chain.engineIdle = event.type === "session.idle" || (record(props.status) && props.status.type === "idle");
        if (chain.engineIdle) this.schedule(chain);
      }
    }
  }
  private schedule(chain: Chain) {
    if (!this.isCurrent(chain)) return;
    if (chain.work) { chain.dirty = true; return; }
    chain.work = this.serialize(chain, () => this.reconcile(chain)).catch(async (error: unknown) => {
      console.error("[output-length] reconciliation failed", error);
      chain.abortReason ??= "recovery-unavailable";
      await this.stopFailedChain(chain, chain.abortReason);
    }).finally(() => {
      chain.work = undefined;
      if (chain.dirty) { chain.dirty = false; this.schedule(chain); }
    });
  }
  async settleRestarted(scope: Scope, client: Client) {
    await this.serialize(scope, async () => {
      const scopeKey = key(scope);
      const ledger = this.ledger(scope);
      if (!this.restartPendingScopes.has(scopeKey)) return;
      try {
        const statusResult = await client.session.status({}, { signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15_000)]) });
        if (this.phase !== "accepting") return;
        if (!statusResult.data) throw new Error("Unable to inspect restarted output recovery");
        const engineIdle = !statusResult.data[scope.sessionId] || statusResult.data[scope.sessionId].type === "idle";
        if (!engineIdle) {
          while ((this.restartStopAttempts.get(scopeKey) ?? 0) < MAX_STOP_ATTEMPTS) {
            const attempts = this.restartStopAttempts.get(scopeKey) ?? 0;
            this.restartStopAttempts.set(scopeKey, attempts + 1);
            try {
              const aborted = await client.session.abort(
                { sessionID: scope.sessionId },
                { signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15_000)]) },
              );
              if (this.phase !== "accepting") return;
              if (aborted.error !== undefined || aborted.data !== true) {
                throw new Error("Unable to stop restarted output recovery");
              }
              break;
            } catch (error) {
              if (this.phase !== "accepting") return;
              console.warn("[output-length] restarted recovery engine stop failed", error);
            }
          }
          if ((this.restartStopAttempts.get(scopeKey) ?? 0) >= MAX_STOP_ATTEMPTS) {
            const lastStatus = await client.session.status({}, { signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15_000)]) });
            if (this.phase !== "accepting") return;
            if (!lastStatus.data || (lastStatus.data[scope.sessionId] && lastStatus.data[scope.sessionId].type !== "idle")) return;
          }
        }
        const pending = Object.values(ledger).filter((decision) => decision.state === "pending");
        for (const decision of pending) {
          decision.state = "failed";
          decision.reason = "server-restarted";
        }
        this.restartPendingScopes.delete(scopeKey);
        this.restartStopAttempts.delete(scopeKey);
        for (const decision of pending) this.publish(scope, decision);
      } catch (error) {
        console.warn("[output-length] restarted recovery remains pending until engine stop is confirmed", error);
      }
    });
  }
  private needsHeartbeatReconcile(chain: Chain) {
    return chain.phase === "pending" || chain.phase === "dispatching" || chain.abortReason !== undefined;
  }
  private async stopFailedChain(chain: Chain, reason: string, cleanup = false): Promise<boolean> {
    if (!this.isCurrent(chain, cleanup)) return true;
    if (chain.used > 0 && !chain.engineIdle) {
      while (this.isCurrent(chain, cleanup) && chain.stopAttempts < MAX_STOP_ATTEMPTS && !chain.engineIdle) {
        chain.stopAttempts += 1;
        try {
          const signal = AbortSignal.timeout(15_000);
          const stopped = cleanup && chain.cleanupAbort
            ? await chain.cleanupAbort(signal)
            : await chain.client.session.abort({ sessionID: chain.sessionId }, { signal })
              .then(result => result.error === undefined && result.data === true);
          if (!this.isCurrent(chain, cleanup)) return true;
          if (!stopped) {
            throw new Error("Unable to stop failed output recovery");
          }
          chain.engineIdle = true;
        } catch (error) {
          console.warn("[output-length] failed recovery remains tracked until engine stop is confirmed", error);
        }
      }
      if (!chain.engineIdle) return false;
    }
    this.finish(chain, "failed", reason, cleanup);
    return true;
  }
  private async reconcile(chain: Chain) {
    if (!this.isCurrent(chain)) return;
    const signal = AbortSignal.any([chain.controller.signal, AbortSignal.timeout(15_000)]);
    const [messagesResult, statusResult] = await Promise.all([
      chain.client.session.messages({ sessionID: chain.sessionId }, { signal }),
      chain.client.session.status({}, { signal }),
    ]);
    if (!this.isCurrent(chain)) return;
    if (!messagesResult.data || !statusResult.data) throw new Error("Incomplete recovery snapshot");
    chain.engineIdle = !statusResult.data[chain.sessionId] || statusResult.data[chain.sessionId].type === "idle";
    if (chain.abortReason) {
      await this.stopFailedChain(chain, chain.abortReason); return;
    }
    const messages = messagesResult.data;
    const user = messages.filter((m) => m.info.role === "user").at(-1);
    if (!user || user.info.role !== "user") return;
    if (user.info.id < chain.anchor) {
      if (chain.engineIdle) this.finish(chain, "cancelled", "history-reverted");
      return;
    }
    chain.anchor = user.info.id;
    const last = messages.filter((m) => m.info.role === "assistant" && m.info.summary !== true && m.info.parentID === chain.anchor).at(-1);
    if (!last || last.info.role !== "assistant") return;
    this.observe(chain.workspaceId, { type: "message.updated", properties: { info: last.info } });
    if (!this.isCurrent(chain)) return;
    if (chain.abortReason) { chain.dirty = true; return; }
    if (statusResult.data[chain.sessionId]?.type && statusResult.data[chain.sessionId].type !== "idle") return;
    if (last.info.time.completed === undefined) return;
    if (last.info.finish !== "length") {
      if (last.info.finish !== "tool-calls") this.finish(chain, "cancelled", "completed");
      return;
    }
    const [permissions, questions] = await Promise.all([
      chain.client.permission.list({}, { signal }),
      chain.client.question.list({}, { signal }),
    ]);
    if (!this.isCurrent(chain)) return;
    if (!permissions.data || !questions.data) throw new Error("Incomplete recovery interaction snapshot");
    if (permissions.data.some((p) => p.sessionID === chain.sessionId) || questions.data.some((q) => q.sessionID === chain.sessionId)) return;
    if (chain.expired) { this.finish(chain, "failed", "deadline"); return; }
    if (user.info.format?.type === "json_schema" || last.info.tokens.output <= 0) {
      this.finish(chain, "failed", user.info.format?.type === "json_schema" ? "structured-output" : "no-output"); return;
    }
    const id = createPromptMessageId();
    const decision = this.ledger(chain)[last.info.id];
    decision.continuationMessageId = id;
    // Reserve identity AND budget before sending. HTTP acknowledgement and SSE
    // may arrive in either order. A transport failure is not blindly retried.
    chain.anchor = id; chain.used += 1; chain.phase = "dispatching"; chain.engineIdle = false;
    this.save(chain);
    try {
      const response = await chain.client.session.promptAsync({
        sessionID: chain.sessionId, messageID: id, agent: user.info.agent,
        model: user.info.model, variant: user.info.model.variant, system: user.info.system,
        parts: [{ id: createPromptPartId(), type: "text", synthetic: true, text: OUTPUT_LENGTH_CONTINUATION_TEXT }],
      }, { signal: AbortSignal.any([chain.controller.signal, AbortSignal.timeout(15_000)]) });
      if (response.error !== undefined) throw new Error("Continuation dispatch rejected");
    } catch (error) {
      if (!this.isCurrent(chain)) return;
      // A lost HTTP response is not proof of rejection. Query the preassigned
      // identity once; never send a fresh id or replay a potentially active run.
      const accepted = await chain.client.session.message({ sessionID: chain.sessionId, messageID: id }, { signal: AbortSignal.any([chain.controller.signal, AbortSignal.timeout(15_000)]) });
      if (accepted.data?.info.id !== id) throw error;
    }
    if (!this.isCurrent(chain)) return;
    decision.state = "continued";
    if (chain.truncated === last.info.id) { chain.phase = "running"; chain.truncated = undefined; }
    this.publish(chain, decision);
  }
  private isCurrent(chain: Chain, cleanup = false) { return (this.phase === "accepting" || (cleanup && this.phase === "disposing")) && this.chains.get(key(chain)) === chain && chain.phase !== "terminal"; }
  private finish(chain: Chain, state: "failed" | "cancelled", reason: string, cleanup = false) {
    if (!this.isCurrent(chain, cleanup)) return;
    if (chain.deadline) clearTimeout(chain.deadline);
    chain.controller.abort();
    const changed: Decision[] = [];
    const candidate = { ...this.ledger(chain, cleanup) };
    for (const [id, decision] of Object.entries(candidate)) {
      if (decision.rootMessageId === chain.root && decision.state === "pending") {
        const updated = { ...decision, state, reason };
        candidate[id] = updated;
        changed.push(updated);
      }
    }
    // 候选持久化成功后才发布并释放归属；失败仍保留 pending 供重试。
    // 没有续跑决策的普通会话不写账本，磁盘故障不能挡住其停止请求。
    if (changed.length) {
      this.save(chain, cleanup, candidate);
      this.ledgers.set(key(chain), candidate);
    }
    chain.phase = "terminal";
    if (this.chains.get(key(chain)) === chain) this.chains.delete(key(chain));
    for (const decision of changed) this.notify(chain, decision);
    if (chain.engineIdle) {
      this.emit(chain, { type: "session.status", properties: { sessionID: chain.sessionId, status: { type: "idle" } } });
    }
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    if (this.phase === "disposed") return Promise.resolve();
    this.phase = "disposing";
    this.lifetime.abort();
    const chains = [...this.chains.values()];
    for (const chain of chains) {
      if (chain.deadline) clearTimeout(chain.deadline);
      chain.controller.abort();
    }
    const pending = (async () => {
      const results = await Promise.allSettled(chains.map(async (chain) => {
        const settled = chain.used > 0 && !chain.engineIdle
          ? await this.stopFailedChain(chain, "server-stopped", true)
          : false;
        if (!settled && this.isCurrent(chain, true) && (chain.used === 0 || chain.engineIdle)) {
          this.finish(chain, "failed", "server-stopped", true);
        }
        if (this.isCurrent(chain, true)) {
          // 未确认引擎停止时只释放观察，不伪造业务终态；固定旧账本保留原记录。
          chain.phase = "terminal";
          this.chains.delete(key(chain));
        }
      }));
      const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, "续跑收尾未完成");
      this.listeners.clear();
      this.phase = "disposed";
    })().finally(() => { this.disposal = null; });
    this.disposal = pending;
    return pending;
  }
}

/** Per-response stream only projects/forwards; it never owns recovery lifetime. */
export function mergeOutputLengthSse(upstream: ReadableStream<Uint8Array>, workspaceId: string, coordinator: OutputLengthContinuationCoordinator) {
  const reader = upstream.getReader(); const encoder = new TextEncoder(); const decoder = new TextDecoder();
  let unsubscribe = () => {}; let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: unknown) => { if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); };
      const emitRaw = (text: string) => { if (!closed) controller.enqueue(encoder.encode(`${text}\n\n`)); };
      unsubscribe = coordinator.subscribe((id, event) => { if (id === workspaceId) emit(event); });
      const frame = (text: string) => {
        const data = text.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        // The upstream contract passes keep-alive, [DONE] and malformed frames
        // through verbatim (see transformGlobalEventFrame). Parsing them here
        // must never kill the client stream: unparseable frames forward as-is.
        if (!data) { emitRaw(text); return; }
        let event: unknown;
        try { event = JSON.parse(data); } catch { emitRaw(text); return; }
        emit(coordinator.projectEvent(workspaceId, event));
      };
      void (async () => {
        let buffer = "";
        while (!closed) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop() ?? "";
          for (const value of frames) frame(value);
        }
        if (buffer.trim()) frame(buffer);
        if (!closed) { closed = true; controller.close(); }
      })().catch((error: unknown) => { if (!closed) { closed = true; controller.error(error); } }).finally(() => unsubscribe());
    },
    async cancel(reason) { closed = true; unsubscribe(); await reader.cancel(reason); },
  });
}
