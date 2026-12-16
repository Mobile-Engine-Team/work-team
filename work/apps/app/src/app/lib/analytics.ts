/**
 * Product analytics for the OpenWork desktop app (PostHog, zero-dependency).
 *
 * Principles:
 * - Never send message content, file paths, code, or prompts. Only event
 *   names, counts, lengths, durations, and coarse context (workspace type,
 *   provider/model id).
 * - Fire-and-forget: analytics must never break or slow the app.
 * - Respect the user: a single `analyticsEnabled` preference (Settings ->
 *   Preferences) turns everything off; no key baked in means no network.
 * - Every capture is mirrored into the local app inspector
 *   (`window.__openwork.record("analytics.<event>")`) so coded evals can
 *   assert instrumentation without any analytics backend.
 */
import { recordInspectorEvent } from "../../react-app/shell/app-inspector";

const ENV_APP_VERSION = String(import.meta.env.VITE_MOBILEWORK_APP_VERSION ?? "").trim();

// White-label (MobileWork): external product analytics are DISABLED. The
// upstream OpenWork PostHog integration must never phone home from this fork, so
// the key is hardcoded empty regardless of any VITE_MOBILEWORK_POSTHOG_* env — an
// empty key short-circuits every network path below (queue/flush/identify).
// The local inspector mirror (window.__openwork.record) still works for evals
// because it is purely local and never leaves the machine.
const POSTHOG_KEY = "";

const PREFS_STORAGE_KEY = "openwork.preferences";
const DISTINCT_ID_STORAGE_KEY = "openwork.analytics.distinctId";
const FLUSH_INTERVAL_MS = 10_000;
const MAX_BATCH = 50;

export type AnalyticsProperties = Record<string, string | number | boolean | null>;

type QueuedEvent = {
  event: string;
  properties: AnalyticsProperties;
  timestamp: string;
};

let queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let initialized = false;

export function isAnalyticsEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return true;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "analyticsEnabled" in parsed) {
      return (parsed as { analyticsEnabled?: unknown }).analyticsEnabled !== false;
    }
    return true;
  } catch {
    return true;
  }
}

export function getAnalyticsDistinctId(): string {
  if (typeof window === "undefined") return "server";
  try {
    const existing = window.localStorage.getItem(DISTINCT_ID_STORAGE_KEY)?.trim();
    if (existing) return existing;
    const next = crypto.randomUUID();
    window.localStorage.setItem(DISTINCT_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return "unknown";
  }
}

function baseProperties(): AnalyticsProperties {
  return {
    app_version: ENV_APP_VERSION || null,
    platform: typeof navigator === "undefined" ? null : navigator.platform || null,
  };
}

/**
 * Queue an analytics event. Always mirrored to the local inspector;
 * only sent over the network when enabled and a key is configured.
 */
export function captureAnalyticsEvent(event: string, properties: AnalyticsProperties = {}) {
  try {
    recordInspectorEvent(`analytics.${event}`, properties);
  } catch {
    // Inspector unavailable (non-browser context).
  }

  if (!POSTHOG_KEY || !isAnalyticsEnabled()) return;

  queue.push({
    event,
    properties: { ...baseProperties(), ...properties },
    timestamp: new Date().toISOString(),
  });
  if (queue.length >= MAX_BATCH) {
    void flushAnalytics();
  }
}

export async function flushAnalytics(): Promise<void> {
  // White-label: no external analytics. Hard no-op — never opens a network
  // connection. Kept so existing callers (unload/visibility flush) stay valid.
  queue = [];
  return;
}

// Task run duration tracking: sendDraft marks the start, the session.idle
// sync event takes it. Also acts as a dedupe guard so idle events that do
// not correspond to an instrumented run (or arrive from a second workspace
// sync) emit nothing.
const taskRunStarts = new Map<string, number>();

export function markTaskRunStart(sessionId: string) {
  if (sessionId.trim()) taskRunStarts.set(sessionId, Date.now());
}

export function takeTaskRunStart(sessionId: string): number | null {
  const startedAt = taskRunStarts.get(sessionId);
  if (startedAt === undefined) return null;
  taskRunStarts.delete(sessionId);
  return startedAt;
}

/**
 * One-time setup: flush loop and unload flush.
 * Mounted from AppRoot.
 */
export function initAnalytics() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  flushTimer = setInterval(() => void flushAnalytics(), FLUSH_INTERVAL_MS);

  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushAnalytics();
  });
}

export function disposeAnalytics() {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  initialized = false;
  queue = [];
}
