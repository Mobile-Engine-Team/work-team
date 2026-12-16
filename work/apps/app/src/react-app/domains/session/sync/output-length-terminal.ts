import { useSessionActivityStore } from "../status/session-activity-store";
import type { SyncEntry } from "./sync-types";

/** SSE 与快照共用终态封口；空 generation 的迟到快照也不能复活已终止轮次。 */
export function outputLengthTerminationApplies(entry: SyncEntry, sessionId: string, incomingGeneration?: string | null): boolean {
  const terminal = entry.outputLengthTerminations.get(sessionId);
  if (!terminal) return false;
  const run = useSessionActivityStore.getState().getRun(entry.input.workspaceId, sessionId);
  const boundary = terminal.generation ?? terminal.assistantMessageId;
  if ((incomingGeneration && incomingGeneration > boundary)
    || (run.generation && run.generation !== terminal.generation && run.generation > boundary)) {
    entry.outputLengthTerminations.delete(sessionId);
    return false;
  }
  return true;
}
