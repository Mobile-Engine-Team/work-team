/**
 * 问题报告的后台会话消息采集。
 *
 * Pulls a session's raw `{ info, parts }` messages straight from the server
 * read model (`session.messages`), and — for the whole session tree — walks
 * child/subagent sessions. This is a pure in-memory data pull: it does NOT feed
 * the rendered transcript, so the user perceives no scrolling (only whatever
 * progress affordance the caller wires onto `onProgress`).
 */

import type { Message, Part } from "@opencode-ai/sdk/v2/client";

import type { createClient } from "@/app/lib/opencode";
import { isSubagentToolName } from "../subagent/subagent-tool-name";

type OpencodeClient = ReturnType<typeof createClient>;

/** A message as returned by `session.messages`: projected info + its parts. */
export interface RawMessage {
  info: Message;
  parts: Part[];
}

/** One session's raw messages, keyed by its id. */
export interface RawSessionMessages {
  sessionId: string;
  messages: RawMessage[];
}

export interface PullOptions {
  /** Best-effort cancellation, checked between sessions. */
  signal?: AbortSignal;
  /** Progress for long pulls (e.g. button label). */
  onProgress?: (progress: { sessions: number; messages: number }) => void;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

/**
 * All messages of a single session. `session.messages` returns the full set in
 * chronological order in one call (the v2 cursor endpoint exists for UIs that
 * page; bundle export wants everything), so this is a single round-trip.
 */
export async function pullAllMessages(
  client: OpencodeClient,
  sessionId: string,
  opts: PullOptions = {},
): Promise<RawMessage[]> {
  throwIfAborted(opts.signal);
  const result = await client.session.messages({ sessionID: sessionId });
  return result.data ?? [];
}

/** Pull a subagent tool part's child session id, if it carries one. */
function readTaskChildSessionId(part: Part): string | null {
  if (part.type !== "tool" || !isSubagentToolName(part.tool)) return null;
  const state: unknown = part.state;
  if (!state || typeof state !== "object") return null;
  const metadata: unknown = (state as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const sessionId: unknown = (metadata as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" ? sessionId : null;
}

/**
 * Child session ids of `sessionId`: union of the explicit `session.children`
 * API and any subagent tool parts' (`subagent`/`task`) `metadata.sessionId`
 * （子智能体关联）. Either source alone can
 * miss cases, so we merge.
 */
async function collectChildSessionIds(
  client: OpencodeClient,
  sessionId: string,
  messages: RawMessage[],
): Promise<string[]> {
  const ids = new Set<string>();

  try {
    const children = await client.session.children({ sessionID: sessionId });
    for (const child of children.data ?? []) {
      if (child?.id) ids.add(child.id);
    }
  } catch {
    // children API is best-effort; task-part scan below still covers subagents.
  }

  for (const message of messages) {
    for (const part of message.parts) {
      const childId = readTaskChildSessionId(part);
      if (childId) ids.add(childId);
    }
  }

  ids.delete(sessionId);
  return [...ids];
}

/**
 * Pull `rootSessionId` plus its full child/subagent session tree (breadth-first,
 * cycle-safe). Returns one entry per session in discovery order (root first).
 */
export async function pullSessionTree(
  client: OpencodeClient,
  rootSessionId: string,
  opts: PullOptions = {},
): Promise<RawSessionMessages[]> {
  const out: RawSessionMessages[] = [];
  const visited = new Set<string>();
  const queue: string[] = [rootSessionId];
  let messageCount = 0;

  while (queue.length > 0) {
    const sessionId = queue.shift();
    if (!sessionId || visited.has(sessionId)) continue;
    visited.add(sessionId);
    throwIfAborted(opts.signal);

    const messages = await pullAllMessages(client, sessionId, opts);
    out.push({ sessionId, messages });
    messageCount += messages.length;
    opts.onProgress?.({ sessions: out.length, messages: messageCount });

    for (const childId of await collectChildSessionIds(client, sessionId, messages)) {
      if (!visited.has(childId)) queue.push(childId);
    }
  }

  return out;
}
