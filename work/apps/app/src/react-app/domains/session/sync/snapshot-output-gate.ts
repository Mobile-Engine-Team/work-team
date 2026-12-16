import type { UIMessage } from "ai";

import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import type { MafOutputController } from "../maf/session-output-gate";
import type { SessionRunState } from "../status/session-run-machine";
import { getPartMetadataId } from "./part-mapper";

type SnapshotMessages = OpenworkSessionSnapshot["messages"];

/**
 * Convert an engine snapshot into the same MAF-visible projection used by SSE.
 *
 * Snapshots contain the raw model text. During an active logical run they are
 * an input event, never an authority that may bypass the output gate. Historic
 * turns are already persisted and remain untouched.
 */
export function gateActiveRunSnapshot(input: {
  controller: MafOutputController | null;
  gateRequired?: boolean;
  engineActive?: boolean;
  sessionId: string;
  run: SessionRunState;
  rawMessages: SnapshotMessages;
  uiMessages: UIMessage[];
}): UIMessage[] {
  // After an app restart there is no in-memory local generation yet. A busy
  // engine snapshot can recover the same stable generation from its latest
  // user message, so safety does not depend on having observed promptAsync.
  const generation = input.run.generation ?? (
    input.engineActive
      ? [...input.rawMessages].reverse().find((message) => message.info.role === "user")?.info.id ?? null
      : null
  );
  if (!generation) return input.uiMessages;
  if (!input.controller) {
    if (!input.gateRequired) return input.uiMessages;
    const rawById = new Map(input.rawMessages.map((message) => [message.info.id, message]));
    return input.uiMessages.map((message) => {
      const raw = rawById.get(message.id);
      if (
        message.role !== "assistant"
        || !raw
        || raw.info.role !== "assistant"
        || raw.info.parentID !== generation
      ) return message;
      return {
        ...message,
        parts: message.parts.map((part) => (
          part.type === "text" || part.type === "reasoning" ? { ...part, text: "" } : part
        )),
      };
    });
  }
  if (!input.controller.shouldGate(input.sessionId)) return input.uiMessages;
  const controller = input.controller;

  const rawById = new Map(input.rawMessages.map((message) => [message.info.id, message]));
  return input.uiMessages.map((message) => {
    if (message.role !== "assistant") return message;
    const raw = rawById.get(message.id);
    if (!raw || raw.info.role !== "assistant" || raw.info.parentID !== generation) return message;
    const messageCompleted = raw.info.time.completed !== undefined;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (part.type !== "text" && part.type !== "reasoning") return part;
      const partId = getPartMetadataId(part);
      if (!partId) return part;
      const rawPart = raw.parts.find((candidate) => candidate.id === partId);
      const isFinal = messageCompleted
        || ((rawPart?.type === "text" || rawPart?.type === "reasoning") && rawPart.time?.end !== undefined);
      const text = controller.handleCumulative(
        input.sessionId,
        message.id,
        partId,
        part.type === "reasoning",
        part.text,
        isFinal,
      );
      if (text === part.text) return part;
      changed = true;
      return { ...part, text };
    });
    return changed ? { ...message, parts } : message;
  });
}
