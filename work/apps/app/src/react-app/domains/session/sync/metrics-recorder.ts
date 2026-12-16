/**
 * Bridges opencode session activity into MobileWork ops metrics (管理者视图).
 *
 * Records one metric event per *completed* assistant message turn, deduped by
 * message id. Token usage + duration come straight off the SDK AssistantMessage
 * (`tokens`, `time.created/completed`). The active account id is read from a
 * module-level setter wired by the auth provider so this module stays free of
 * React context.
 */

import { recordMetric } from "../../auth/mobilework-client";

let activeAccountId = "default";
const recorded = new Set<string>();

export function setMetricsAccountId(accountId: string) {
  activeAccountId = accountId || "default";
}

type AssistantInfo = {
  id?: string;
  role?: string;
  sessionID?: string;
  error?: unknown;
  tokens?: { input?: number; output?: number };
  time?: { created?: number; completed?: number };
};

/**
 * Called from session-sync on every `message.updated`. Only completed assistant
 * turns produce a metric. Safe to call repeatedly — dedupe guards re-emits.
 */
export function recordAssistantTurn(info: AssistantInfo | undefined) {
  if (!info?.id || info.role !== "assistant") return;
  // Only record once the turn has finished (completed timestamp present).
  const completed = info.time?.completed;
  if (typeof completed !== "number") return;
  if (recorded.has(info.id)) return;
  recorded.add(info.id);

  const created = info.time?.created ?? completed;
  const durationMs = Math.max(0, completed - created);
  const status = info.error ? "failed" : "completed";

  void recordMetric(activeAccountId, {
    type: "task",
    name: info.sessionID ? `任务 ${info.sessionID.slice(0, 8)}` : "任务",
    instanceId: info.sessionID,
    status,
    tokensInput: info.tokens?.input ?? 0,
    tokensOutput: info.tokens?.output ?? 0,
    durationMs,
    ts: completed,
  }).catch(() => {
    // Metrics are best-effort and must never interfere with transcript/run
    // finalization (for example when storage is unavailable or full).
  });

  // Bound the dedupe set so a long-lived session doesn't grow unbounded.
  if (recorded.size > 2000) {
    recorded.clear();
  }
}
