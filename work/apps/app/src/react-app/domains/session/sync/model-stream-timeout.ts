import type { UIMessage } from "ai";
import {
  MODEL_CONNECT_TIMEOUT_MS,
  MODEL_STREAM_IDLE_TIMEOUT_MS,
} from "@openwork/types/session-failure";

import { abortSessionSafe } from "@/app/lib/opencode-session";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";

import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import { useSessionActivityStore } from "../status/session-activity-store";
import { markSessionAbortPresented } from "../status/session-abort-reason";
import {
  clearModelStreamWatch,
  type ModelStreamTimeoutKind,
} from "../status/model-stream-watchdog";
import { upsertMessageByChronology } from "./message-merge";
import { syncClient } from "./sync-registry";
import { transcriptKey, type SyncEntry } from "./sync-types";
import { createSessionErrorUIMessage } from "./usechat-adapter";

const CONNECT_TIMEOUT_SECONDS = Math.round(MODEL_CONNECT_TIMEOUT_MS / 1_000);
const STREAM_IDLE_MINUTES = Math.round(MODEL_STREAM_IDLE_TIMEOUT_MS / 60_000);

function latestAssistantMessageId(messages: UIMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)) continue;
    if (message.role === "assistant") return message.id;
  }
  return null;
}

/**
 * 模型流看门狗命中后的唯一出口：写终态错误 + 合成卡片 + abort。
 *
 * 与重试耗尽同一套呈现路径（setError + createSessionErrorUIMessage），保证
 * 实时卡片与刷新后的快照卡收敛到同一条消息；abort 幂等、失败静默。
 */
export function emitModelStreamTimeout(
  entry: SyncEntry,
  workspaceId: string,
  sessionId: string,
  generation: string,
  kind: ModelStreamTimeoutKind,
): boolean {
  const activity = useSessionActivityStore.getState();
  if (activity.getRun(workspaceId, sessionId).generation !== generation) return false;
  clearModelStreamWatch(workspaceId, sessionId, generation);

  const presentation = kind === "network-timeout"
    ? resolveMobileWorkError("sessionNetworkTimeout", { seconds: CONNECT_TIMEOUT_SECONDS })
    : resolveMobileWorkError("sessionStreamIdleTimeout", { minutes: STREAM_IDLE_MINUTES });

  activity.setError(workspaceId, sessionId, presentation.description, presentation);

  const queryClient = getReactQueryClient();
  const current = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId));
  if (current) {
    const turnKey = latestAssistantMessageId(current) ?? sessionId;
    queryClient.setQueryData<UIMessage[]>(
      transcriptKey(workspaceId, sessionId),
      (messages = []) => upsertMessageByChronology(
        messages,
        createSessionErrorUIMessage(turnKey, presentation),
      ),
    );
  }

  // abort 会让引擎回一条 AbortError；标记「卡已由客户端写好」，避免被 A1/A4 覆盖。
  markSessionAbortPresented(workspaceId, sessionId);
  void abortSessionSafe(syncClient(entry.input), sessionId);
  return true;
}
