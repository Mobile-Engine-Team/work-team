/**
 * Driver for the Seedance video flow. `sendSeedanceDraft` is called by the
 * session-route send pipeline INSTEAD of opencode promptAsync when the session
 * is in Seedance video mode. It seeds the user bubble, starts the A2A task in the
 * main process, and routes streamed events into the transcript cache as cards.
 *
 * A single global subscription to main-process events (installed lazily) fans
 * each event out to the right (workspaceId, sessionId) via a task registry.
 */
import { onSeedanceEvent, seedanceStart, seedanceCancel, type SeedanceEventEnvelope } from "./seedance-client";
import { applySeedanceEvent } from "./seedance-transcript";
import { readSeedanceConfig } from "./seedance-config";
import { getSeedanceModeParams, getSeedancePanelParams } from "./seedance-mode-store";import { seedOptimisticUserMessage } from "@/react-app/domains/session/sync/session-sync";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { toast } from "@/components/ui/sonner";
import { captureIdentityGuard, executionIdentitySignal, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

type TaskTarget = { workspaceId: string; sessionId: string; baseUrl: string; identitySignal: AbortSignal };
const taskRegistry = new Map<string, TaskTarget>();
let unsubscribe: (() => void) | null = null;

/** Install the global event subscription once. */
function ensureSubscribed(): void {
  if (unsubscribe) return;
  unsubscribe = onSeedanceEvent((envelope: SeedanceEventEnvelope) => {
    const target = taskRegistry.get(envelope.taskId);
    if (!target || target.identitySignal.aborted) return;
    const terminal = applySeedanceEvent(
      target.workspaceId,
      target.sessionId,
      envelope.taskId,
      envelope.event,
    );
    if (terminal) taskRegistry.delete(envelope.taskId);
  });
}

/** Generate a unique task id (caller-generated per A2A spec). */
function newTaskId(): string {
  const rnd =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `seedance-${rnd}`;
}

/**
 * Reference-image upload previously routed through a shared GitLab assets repo,
 * which has been removed from the desktop build. Seedance now generates without
 * reference images; surface a toast so the user knows the images were skipped.
 */
async function buildReferenceAssets(
  images: Array<{ name: string; file: File }>,
): Promise<Array<{ id: string; type: string; url: string; role: string; name: string }>> {
  if (images.length > 0) {
    toast.error("参考图上传暂不可用，将不带参考图继续生成。");
  }
  return [];
}

/**
 * Divert a send into the Seedance A2A flow. Returns when the task has been
 * started (the stream continues in the background and updates cards). Errors
 * surface as a failed card via the event stream.
 */
export async function sendSeedanceDraft(opts: {
  accountId: string;
  workspaceId: string;
  sessionId: string;
  text: string;
  images?: Array<{ name: string; file: File }>;
}): Promise<void> {
  const assertCurrent = captureIdentityGuard();
  const identitySignal = executionIdentitySignal();
  ensureSubscribed();
  const { accountId, workspaceId, sessionId, text } = opts;

  // User bubble + busy spinner (same mechanism as a normal send).
  seedOptimisticUserMessage(workspaceId, sessionId, text);

  const cfg = await readSeedanceConfig(accountId);
  assertCurrent();
  const modeParams = getSeedanceModeParams(sessionId);
  const panel = getSeedancePanelParams(sessionId);
  const referenceAssets =
    opts.images && opts.images.length > 0 ? await buildReferenceAssets(opts.images) : [];
  assertCurrent();
  // Precedence: in-composer panel override > per-session mode > scoped config.
  const params = {
    ratio: panel?.ratio ?? modeParams?.ratio ?? cfg.ratio,
    duration: panel?.duration ?? modeParams?.duration ?? cfg.duration,
    style: panel?.style ?? modeParams?.style ?? cfg.style,
    resolution: panel?.resolution ?? modeParams?.resolution ?? cfg.resolution,
    ...(referenceAssets.length > 0 ? { reference_assets: referenceAssets } : {}),
  };

  const taskId = newTaskId();
  taskRegistry.set(taskId, { workspaceId, sessionId, baseUrl: cfg.baseUrl, identitySignal });
  // 合成 run 登记进 run 状态机：taskId 即 generation，busy 展示态随之进入
  // 「正在思考…」，终局由 applySeedanceEvent 的 settleSeedanceRun 结算
  // （seedance 任务是外部 A2A 轮询任务，引擎不会为这一轮发任何 status 事件，
  // 不走引擎 idle 观察的 external run 退出路径）。
  useSessionActivityStore.getState().beginRun(workspaceId, sessionId, taskId);

  // Fire-and-forget: the promise resolves when the SSE stream ends; cards stream
  // in via the global subscription meanwhile.
  void seedanceStart({ baseUrl: cfg.baseUrl, taskId, sessionId, text, params }).then((res) => {
    if (identitySignal.aborted) return;
    if (!res.ok && !res.aborted) {
      // The main client also pushes a failed event; this is a belt-and-suspenders
      // guard in case start() rejected before streaming.
      applySeedanceEvent(workspaceId, sessionId, taskId, {
        kind: "seedance_failed",
        error: { message: res.error ?? "短剧视频生成启动失败。" },
      });
      taskRegistry.delete(taskId);
    }
  }).catch((error: unknown) => {
    if (identitySignal.aborted) return;
    applySeedanceEvent(workspaceId, sessionId, taskId, {
      kind: "seedance_failed", error: { message: error instanceof Error ? error.message : String(error) },
    });
    taskRegistry.delete(taskId);
  });
}

/** Look up the base URL + ids for a running task (for cancel UI later). */
export function seedanceTaskTarget(taskId: string): TaskTarget | null {
  return taskRegistry.get(taskId) ?? null;
}

/** Cancel a running task by id (called from the status card). */
export async function cancelSeedanceTask(taskId: string): Promise<void> {
  const target = taskRegistry.get(taskId);
  if (!target || target.identitySignal.aborted) return;
  await seedanceCancel(target.baseUrl, taskId);
  // The main client pushes a failed("已取消") event which removes the status
  // card; nothing else to do here.
}

subscribeIdentityRevocation(() => taskRegistry.clear());
