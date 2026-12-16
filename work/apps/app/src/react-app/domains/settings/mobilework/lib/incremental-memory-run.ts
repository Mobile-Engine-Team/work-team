import type { IncrementalUserTranscript } from "./conversation-memory-transcript";

export type IncrementalMemoryUpdateResult = "unchanged" | "checkpointed" | "updated" | "failed";

export async function runIncrementalMemoryUpdate(options: {
  loadCheckpoint: () => Promise<string | null>;
  loadBatch: (afterMessageId: string | null) => Promise<IncrementalUserTranscript>;
  generate: (batch: IncrementalUserTranscript) => Promise<{ ok: boolean }>;
  saveCheckpoint: (messageId: string) => Promise<void>;
}): Promise<IncrementalMemoryUpdateResult> {
  const checkpoint = await options.loadCheckpoint();
  const batch = await options.loadBatch(checkpoint);
  if (!batch.lastMessageId || batch.lastMessageId === checkpoint) return "unchanged";
  if (!batch.transcript.trim()) {
    await options.saveCheckpoint(batch.lastMessageId);
    return "checkpointed";
  }

  const result = await options.generate(batch);
  if (!result.ok) return "failed";
  await options.saveCheckpoint(batch.lastMessageId);
  return "updated";
}
