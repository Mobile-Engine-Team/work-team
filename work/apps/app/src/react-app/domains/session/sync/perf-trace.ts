/**
 * Renderer send diagnostics only; engine tool callID joins through the original
 * user messageID and assistant parentID, never through prompt content. Capture
 * t0 before preparation; binding a first-send session later keeps that clock.
 */
import { logDebug } from "@/react-app/domains/settings/mobilework/debug-log/debug-log-store";

const SEND_STAGES = {
  "send-entered": true, "send-preparing": true, "updating-resources": true,
  "preparing-workspace": true, "creating-session": true, "initializing-session": true,
  "finalizing-session": true, "sending-message": true, "attachments-ready": true,
  "system-ready": true, "prompt-dispatch-entered": true, "prompt-dispatch-accepted": true,
  "first-output-updated": true, "first-output-delta": true,
};
type SendStage = keyof typeof SEND_STAGES;
type SendPoint = { stage: SendStage; at: number; elapsedMs: number };
export type SendTiming = {
  startedAt: number;
  monotonicStartedAt: number;
  pending: SendPoint[];
  firstOutputMarked: boolean;
  context?: { workspaceId?: string; sessionId?: string; messageID?: string };
};

// Active traces retain the existing one-per-session lifecycle. Queue traces are
// bounded like the debug log and remain separate until consumed by the sender.
const active = new Map<string, SendTiming>();
const queued = new Map<string, SendTiming>();
const MAX_QUEUED_TRACES = 500;
const identifier = (value?: string) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value) ? value : undefined;
const key = (workspaceId: string, sessionId: string) => `${workspaceId}:${sessionId}`;

function emit(timing: SendTiming, point: SendPoint): void {
  if (!Object.hasOwn(SEND_STAGES, point.stage)) return;
  try {
    logDebug("perf", "info", `[send] t+${Math.round(point.elapsedMs)}ms ${point.stage}`,
      JSON.stringify({ ...point, startedAt: timing.startedAt, ...timing.context }));
  } catch { /* Diagnostics cannot interrupt sending or event delivery. */ }
}

export function perfSendBegin(messageID?: string, entryStage: "send-entered" | "send-preparing" = "send-entered"): SendTiming | null {
  try {
    const existing = messageID ? queued.get(messageID) : undefined;
    if (existing) return existing;
    const startedAt = Date.now();
    const monotonicStartedAt = performance.now();
    if (!Number.isFinite(startedAt) || !Number.isFinite(monotonicStartedAt)) return null;
    return { startedAt, monotonicStartedAt, firstOutputMarked: false,
      pending: [{ stage: entryStage, at: startedAt, elapsedMs: 0 }] };
  } catch { return null; }
}

export function perfSendPhase(timing: SendTiming | null | undefined, stage: SendStage): void {
  if (!timing || !Object.hasOwn(SEND_STAGES, stage)) return;
  try {
    const point = { stage, at: Date.now(), elapsedMs: Math.max(0, performance.now() - timing.monotonicStartedAt) };
    if (!Number.isFinite(point.at) || !Number.isFinite(point.elapsedMs)) return;
    if (timing.context) emit(timing, point);
    else timing.pending.push(point);
  } catch { /* A failed clock must not stop sending. */ }
}

function bind(timing: SendTiming, workspaceId: string, sessionId: string, messageID?: string): void {
  timing.context = { workspaceId: identifier(workspaceId), sessionId: identifier(sessionId), messageID: identifier(messageID) };
  for (const point of timing.pending.splice(0)) emit(timing, point);
}

export function perfSendQueued(workspaceId: string, sessionId: string, messageID: string,
  timing = perfSendBegin(messageID)): void {
  if (!timing) return;
  bind(timing, workspaceId, sessionId, messageID);
  queued.set(messageID, timing);
  if (queued.size > MAX_QUEUED_TRACES) {
    const oldest = queued.keys().next().value;
    if (oldest !== undefined) queued.delete(oldest);
  }
}

export function perfSendStart(workspaceId: string, sessionId: string, messageID?: string,
  timing = perfSendBegin(messageID)): void {
  if (!timing) return;
  bind(timing, workspaceId, sessionId, messageID);
  active.set(key(workspaceId, sessionId), timing);
}

export function perfMark(workspaceId: string, sessionId: string, stage: SendStage): void {
  perfSendPhase(active.get(key(workspaceId, sessionId)), stage);
}

/** First output is an observation, not a replacement for the send-entry t0. */
export function perfFirstOutput(workspaceId: string, sessionId: string, via: string): void {
  const timing = active.get(key(workspaceId, sessionId));
  if (!timing || timing.firstOutputMarked || (via !== "part.updated" && via !== "part.delta")) return;
  timing.firstOutputMarked = true;
  perfSendPhase(timing, via === "part.updated" ? "first-output-updated" : "first-output-delta");
}
