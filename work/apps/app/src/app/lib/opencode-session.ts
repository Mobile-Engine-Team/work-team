/**
 * Typed helpers for OpenCode session operations.
 *
 * The OpenCode SDK (v2) exposes `session.abort`, `session.revert`,
 * `session.unrevert`, `session.shell`, and `command.list` as typed methods.
 * This module provides thin wrappers that avoid `as any` casts by using the
 * SDK types directly, and adds feature-detection for newer API surface
 * (e.g. `shellAsync`) that may not be present in older SDK versions.
 */
import type { Session } from "@opencode-ai/sdk/v2/client";
import type { Client, ModelRef } from "../types";
import { unwrap } from "./opencode";

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------

/**
 * Abort an active session. Silently succeeds if the session is already idle.
 */
export async function abortSession(client: Client, sessionID: string): Promise<void> {
  unwrap(await client.session.abort({ sessionID }));
}

/**
 * Abort an active session, swallowing errors (useful before revert/undo).
 */
export async function abortSessionSafe(client: Client, sessionID: string): Promise<void> {
  try {
    await client.session.abort({ sessionID });
  } catch {
    // intentional: abort may fail if session is already idle
  }
}

/**
 * Revert a session to a specific message boundary.
 */
export async function revertSession(
  client: Client,
  sessionID: string,
  messageID: string,
): Promise<Session> {
  return unwrap(await client.session.revert({ sessionID, messageID })) as Session;
}

/**
 * Fork a session at a specific message, creating a new session branch.
 */
export async function forkSession(
  client: Client,
  sessionID: string,
  messageID?: string,
): Promise<Session> {
  return unwrap(await client.session.fork({ sessionID, messageID })) as Session;
}

/**
 * Restore all previously reverted messages in a session.
 */
export async function unrevertSession(
  client: Client,
  sessionID: string,
): Promise<Session> {
  return unwrap(await client.session.unrevert({ sessionID })) as Session;
}

/**
 * Archive or unarchive a session via OpenCode's native `time.archived` field.
 *
 * Passing `archived: true` stamps the current time; `false` clears it (sends
 * `0`, which the server treats as "not archived"). Archiving is a non-destructive
 * primitive — the session and its context are preserved, which matters for orgs
 * with audit/retention policies that forbid deletion.
 */
export async function setSessionArchived(
  client: Client,
  sessionID: string,
  archived: boolean,
  directory?: string,
): Promise<void> {
  unwrap(
    await client.session.update({
      sessionID,
      directory,
      time: { archived: archived ? Date.now() : 0 },
    }),
  );
}

export type SessionCommandInput = {
  sessionID: string;
  messageID?: string;
  command: string;
  arguments: string;
  agent?: string | null;
  model?: ModelRef | null;
  variant?: string | null;
};

type SessionCommandRequest = {
  sessionID: string;
  messageID?: string;
  command: string;
  arguments: string;
  agent?: string;
  model?: string;
  variant?: string;
};

export type SessionCommandClient = {
  session: {
    command: (request: SessionCommandRequest) => Promise<unknown>;
  };
};

/** Build the OpenCode command payload from the selection used for this turn. */
export function buildSessionCommandRequest(input: SessionCommandInput): SessionCommandRequest {
  const agent = input.agent?.trim();
  const providerID = input.model?.providerID.trim();
  const modelID = input.model?.modelID.trim();
  const variant = input.variant?.trim();
  return {
    sessionID: input.sessionID,
    ...(input.messageID ? { messageID: input.messageID } : {}),
    command: input.command,
    arguments: input.arguments,
    ...(agent ? { agent } : {}),
    ...(providerID && modelID ? { model: `${providerID}/${modelID}` } : {}),
    ...(variant ? { variant } : {}),
  };
}

/** Execute a native slash command with the current turn's Agent/Model selection. */
export async function runSessionCommand(
  client: SessionCommandClient,
  input: SessionCommandInput,
): Promise<void> {
  const result = await client.session.command(buildSessionCommandRequest(input));
  assertNoClientError(result);
}

/**
 * Compact/summarize a long session to reduce context size.
 * Uses `session.summarize` when available and falls back to `/compact` command.
 */
export async function compactSession(
  // 只用到 session.summarize，收窄入参让只读客户端（如测试里的原生 SDK client）也能调用。
  client: Pick<Client, "session">,
  sessionID: string,
  model: ModelRef,
  options?: { directory?: string },
): Promise<void> {
  const session = client.session as { summarize?: (input: {
    sessionID: string;
    directory?: string;
    providerID: string;
    modelID: string;
    auto?: boolean;
  }) => Promise<unknown> };

  if (typeof session.summarize === "function") {
    const result = await client.session.summarize({
      sessionID,
      directory: options?.directory,
      providerID: model.providerID,
      modelID: model.modelID,
      auto: false,
    });
    unwrap(result);
    return;
  }

  const modelString = `${model.providerID}/${model.modelID}`;
  const result = await client.session.command({
    sessionID,
    command: "compact",
    arguments: "",
    model: modelString,
    directory: options?.directory,
  });
  assertNoClientError(result);
}

// ---------------------------------------------------------------------------
// Shell execution
// ---------------------------------------------------------------------------

/**
 * 转发本次命令的角色与模型；返回引擎实际创建的用户消息身份，用于确认模式选择已发送。
 */
export async function shellInSession(
  client: Pick<Client, "session">,
  sessionID: string,
  command: string,
  options: { model?: ModelRef; agent: string },
): Promise<string | undefined> {
  const result = await client.session.shell({ sessionID, command, agent: options.agent, model: options.model });
  assertNoClientError(result);
  const info = result.data?.info;
  return info?.role === "assistant" ? info.parentID : info?.id;
}

// ---------------------------------------------------------------------------
// Command listing
// ---------------------------------------------------------------------------

export type CommandListItem = {
  id: string;
  name: string;
  description?: string;
  source?: "command" | "mcp" | "skill";
};

/**
 * List available slash commands for a workspace.
 */
export async function listCommands(
  client: Client,
  directory?: string,
): Promise<CommandListItem[]> {
  try {
    const result = await client.command.list({ directory });
    const list = result?.data ?? [];
    if (!Array.isArray(list)) return [];
    return list.map((cmd: Record<string, unknown>) => ({
      id: `cmd:${cmd.name}`,
      name: String(cmd.name ?? ""),
      description: cmd.description ? String(cmd.description) : undefined,
      source: cmd.source as CommandListItem["source"],
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

function assertNoClientError(result: unknown): void {
  const maybe = result as { error?: unknown } | null | undefined;
  if (!maybe || maybe.error === undefined) return;
  const message =
    maybe.error instanceof Error
      ? maybe.error.message
      : typeof maybe.error === "string"
        ? maybe.error
        : JSON.stringify(maybe.error);
  throw new Error(message || "Unknown error");
}
