/**
 * Renderer client for the Seedance A2A flow. The actual HTTP/SSE runs in the
 * Electron main process (apps/desktop/electron/mobilework/seedance.mjs); here we
 * just call its dedicated IPC channels and subscribe to streamed events.
 */
import { captureExecutionIdentity, type ExecutionIdentity } from "@/app/lib/execution-identity";
import { isDesktopRuntime } from "@/app/utils";

/** One normalized Seedance event pushed from the main process. */
export type SeedanceEvent =
  | { kind: "status"; state: string; metadata?: Record<string, unknown> | null }
  | { kind: "expert_card"; expert_card: SeedanceExpertCard }
  | { kind: "agent_lifecycle"; lifecycle: { event: SeedanceLifecycleEvent } }
  | { kind: "seedance_result"; result: Record<string, unknown>; finalVideoUrl: string }
  | { kind: "seedance_failed"; error: { code?: number; message?: string; detail?: string } };

export type SeedanceExpertCard = {
  id?: string;
  name?: string;
  description?: string;
  team_intro?: string;
  icon?: string;
  agent_count?: number;
  available?: boolean;
  agents?: Array<{ id: string; name: string; role?: string; description?: string; expertise?: string }>;
};

export type SeedanceLifecycleArtifact = {
  id?: string;
  logical_id?: string;
  agent_id?: string;
  kind?: string;
  type?: string;
  title?: string;
  url?: string;
  preview_url?: string;
  mime_type?: string;
};

export type SeedanceLifecycleEvent = {
  event_type?: string;
  agent_id?: string;
  agent_name?: string;
  agent_role?: string;
  status?: string;
  message?: string;
  progress?: number;
  progress_text?: string;
  artifacts?: SeedanceLifecycleArtifact[];
  timestamp?: number;
};

/** Envelope delivered to onSeedanceEvent subscribers. */
export type SeedanceEventEnvelope = {
  taskId: string;
  sessionId: string;
  event: SeedanceEvent;
};

type SeedanceParams = {
  ratio?: string;
  duration?: number;
  style?: string;
  resolution?: string;
  source_script?: string;
  reference_assets?: Array<{ id: string; type: string; url: string; role?: string; name?: string }>;
};

type SeedanceBridge = {
  seedanceDiscover?: (payload: { baseUrl: string }) => Promise<{ ok: boolean; hasSeedance?: boolean; error?: string }>;
  seedanceStart?: (payload: {
    expectedIdentity?: ExecutionIdentity;
    baseUrl: string;
    taskId: string;
    sessionId: string;
    text: string;
    params: SeedanceParams;
  }) => Promise<{ ok: boolean; error?: string; aborted?: boolean }>;
  seedanceCancel?: (payload: { baseUrl: string; taskId: string; expectedIdentity?: ExecutionIdentity }) => Promise<{ ok: boolean }>;
  onSeedanceEvent?: (cb: (payload: SeedanceEventEnvelope) => void) => () => void;
};

function bridge(): SeedanceBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK__?: SeedanceBridge }).__MOBILEWORK__;
  return b ?? null;
}

export async function seedanceDiscover(baseUrl: string): Promise<{ ok: boolean; hasSeedance?: boolean; error?: string }> {
  const b = bridge();
  if (!b?.seedanceDiscover) return { ok: false, error: "短剧视频功能仅桌面端可用" };
  return b.seedanceDiscover({ baseUrl });
}

export async function seedanceStart(payload: {
  baseUrl: string;
  taskId: string;
  sessionId: string;
  text: string;
  params: SeedanceParams;
}): Promise<{ ok: boolean; error?: string; aborted?: boolean }> {
  const b = bridge();
  if (!b?.seedanceStart) return { ok: false, error: "短剧视频功能仅桌面端可用" };
  return b.seedanceStart({ ...payload, ...(isDesktopRuntime() ? { expectedIdentity: captureExecutionIdentity() } : {}) });
}

export async function seedanceCancel(baseUrl: string, taskId: string): Promise<{ ok: boolean }> {
  const b = bridge();
  if (!b?.seedanceCancel) return { ok: true };
  return b.seedanceCancel({ baseUrl, taskId, ...(isDesktopRuntime() ? { expectedIdentity: captureExecutionIdentity() } : {}) });
}

/** Subscribe to streamed Seedance events. Returns an unsubscribe function. */
export function onSeedanceEvent(cb: (payload: SeedanceEventEnvelope) => void): () => void {
  const b = bridge();
  if (!b?.onSeedanceEvent) return () => undefined;
  return b.onSeedanceEvent(cb);
}
