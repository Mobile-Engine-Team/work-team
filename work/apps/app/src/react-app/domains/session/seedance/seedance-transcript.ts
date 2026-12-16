/**
 * Turns streamed Seedance A2A events into synthetic assistant messages injected
 * into the session transcript cache, so the cards render inline in the chat
 * thread (same mechanism as deliverable-cards, but written to the TanStack cache
 * because the Seedance flow produces no engine messages to derive from). Stable
 * message ids per card kind mean later events UPDATE in place.
 */
import type { UIMessage } from "ai";

import { getReactQueryClient } from "@/react-app/infra/query-client";
import { transcriptKey, statusKey } from "@/react-app/domains/session/sync/session-sync";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import type {
  SeedanceEvent,
  SeedanceExpertCard,
  SeedanceLifecycleEvent,
} from "./seedance-client";

const PREFIX = "seedance:";

/** A per-expert lifecycle card payload accumulated across events. */
export type SeedanceLifecycleCardInput = {
  expertId: string;
  expertName: string;
  status: string;
  message?: string;
  progress?: number;
  progressText?: string;
  thumbnails: Array<{ type: string; url: string; title?: string }>;
};

function syntheticMessage(id: string, toolName: string, input: Record<string, unknown>): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName,
        toolCallId: `${id}:${toolName}`,
        state: "output-available",
        input,
        output: "",
        callProviderMetadata: { opencode: { partId: `${id}:${toolName}` } },
      },
    ],
  } as UIMessage;
}

/**
 * 结算一个 seedance 任务的合成 run（busy 展示态的唯一权威是 run 状态机）。
 *
 * generation 守卫：只有当前 run 仍属于本任务才结算——过期的终端事件不得熄灭
 * 新一轮（新 seedance 任务或切回引擎发送后的引擎 run）的忙碌态。
 *
 * statusKey 缓存的 idle 回写不是伪造引擎状态，而是回收 seedOptimisticUserMessage
 * 的乐观 busy：seedance 改道后引擎不为本会话发任何 status 事件，不复位会让
 * 缓存永久 busy（stale-stream 看门狗据此认为有 live run，队列 drain 也被堵住）。
 */
function settleSeedanceRun(workspaceId: string, sessionId: string, taskId: string): void {
  const activity = useSessionActivityStore.getState();
  if (activity.getRun(workspaceId, sessionId).generation !== taskId) return;
  activity.completeRun(workspaceId, sessionId, taskId);
  getReactQueryClient().setQueryData(statusKey(workspaceId, sessionId), { type: "idle" });
}

/** Upsert a message by id: replace if present, append otherwise (stable order). */
function upsert(workspaceId: string, sessionId: string, message: UIMessage): void {
  const qc = getReactQueryClient();
  qc.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
    const idx = current.findIndex((m) => m.id === message.id);
    if (idx < 0) return [...current, message];
    const next = current.slice();
    next[idx] = message;
    return next;
  });
}

/** Remove a synthetic message by id (e.g. the transient status card). */
function removeMessage(workspaceId: string, sessionId: string, id: string): void {
  const qc = getReactQueryClient();
  qc.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
    current.filter((m) => m.id !== id),
  );
}

function expertCardInput(card: SeedanceExpertCard) {
  return {
    label: card.name || "Seedance AI 短剧专家团",
    description: card.description ?? card.team_intro ?? "",
    icon: card.icon ?? "🎥",
    agentCount: card.agent_count ?? (card.agents?.length ?? 0),
    experts: (card.agents ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role ?? "",
      description: a.description ?? a.expertise ?? "",
    })),
  };
}

function lifecycleInput(event: SeedanceLifecycleEvent): SeedanceLifecycleCardInput {
  const thumbnails = (event.artifacts ?? [])
    .filter((a) => a.url && (a.type === "image" || a.type === "video"))
    .map((a) => ({ type: a.type || "image", url: a.url || "", title: a.title }));
  return {
    expertId: event.agent_id || "agent",
    expertName: event.agent_name || event.agent_id || "专家",
    status: event.status || event.event_type || "",
    message: event.message,
    progress: event.progress,
    progressText: event.progress_text,
    thumbnails,
  };
}

/**
 * Apply one A2A event to the transcript. Returns true when the event is terminal
 * (result/failed); terminal events also settle the synthetic run
 * (settleSeedanceRun), so the caller can unsubscribe.
 */
export function applySeedanceEvent(
  workspaceId: string,
  sessionId: string,
  taskId: string,
  event: SeedanceEvent,
): boolean {
  const base = `${PREFIX}${taskId}`;
  switch (event.kind) {
    case "status": {
      // working/submitted → show a transient "生成中" card with cancel; terminal
      // states are handled by result/failed (which also remove this card).
      const queued = String(event.metadata?.["cluster_status"] ?? "") === "queued";
      upsert(
        workspaceId,
        sessionId,
        syntheticMessage(`${base}:status`, "seedance_status", { taskId, state: event.state, queued }),
      );
      return false;
    }
    case "expert_card":
      upsert(
        workspaceId,
        sessionId,
        syntheticMessage(`${base}:expert_card`, "seedance_expert_card", expertCardInput(event.expert_card)),
      );
      return false;
    case "agent_lifecycle": {
      const input = lifecycleInput(event.lifecycle.event);
      upsert(
        workspaceId,
        sessionId,
        syntheticMessage(`${base}:lifecycle:${input.expertId}`, "seedance_lifecycle", { ...input }),
      );
      return false;
    }
    case "seedance_result":
      removeMessage(workspaceId, sessionId, `${base}:status`);
      upsert(
        workspaceId,
        sessionId,
        syntheticMessage(`${base}:result`, "seedance_result", {
          videoUrl: event.finalVideoUrl,
          title: (event.result as { title?: string })?.title ?? "短剧成片",
        }),
      );
      settleSeedanceRun(workspaceId, sessionId, taskId);
      return true;
    case "seedance_failed":
      removeMessage(workspaceId, sessionId, `${base}:status`);
      // Also log to the renderer console so DevTools shows the technical detail
      // (the main-process [seedance] logs only go to the launch terminal).
      // eslint-disable-next-line no-console
      console.warn(`[seedance] failed: ${event.error?.message ?? ""} | ${event.error?.detail ?? ""}`);
      upsert(
        workspaceId,
        sessionId,
        syntheticMessage(`${base}:failed`, "seedance_failed", {
          message: event.error?.message ?? "短剧视频生成失败。",
          code: event.error?.code,
          detail: event.error?.detail,
        }),
      );
      settleSeedanceRun(workspaceId, sessionId, taskId);
      return true;
    default:
      return false;
  }
}
