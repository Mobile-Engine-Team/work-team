import { OpencodeRequestError } from "@/app/lib/opencode";
import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import { classifyCompactionSummaryOutcome } from "@openwork/types/turn-completion";

type Result = {
  status: "completed" | "running" | "unconfirmed";
  snapshot?: OpenworkSessionSnapshot;
};

/** 请求回执丢失时只读一次权威快照，不重发压缩；后续继续消费现有同步事件。 */
export async function runManualCompaction(input: {
  startedAt: number;
  send: () => Promise<void>;
  readSnapshot: () => Promise<OpenworkSessionSnapshot>;
}): Promise<Result> {
  try {
    await input.send();
    return { status: "completed" };
  } catch (error) {
    // 明确的请求拒绝不属于回执丢失，保留原始错误身份。
    if (error instanceof OpencodeRequestError && error.status >= 400 && error.status < 500
      && error.status !== 408) throw error;
    console.warn("[manual-compaction] response unavailable; checking engine state", {
      status: error instanceof OpencodeRequestError ? error.status : undefined,
    });
    let snapshot: OpenworkSessionSnapshot;
    try {
      snapshot = await input.readSnapshot();
    } catch {
      console.warn("[manual-compaction] engine state unavailable; awaiting session sync");
      return { status: "unconfirmed" };
    }
    // 与快照同步的归属口径一致：历史摘要不能证明本次请求已受理或完成。
    const summary = snapshot.messages
      .filter(({ info }) => info.role === "assistant" && info.summary === true
        && info.time.created >= input.startedAt)
      .sort((a, b) => b.info.time.created - a.info.time.created)[0];
    if (summary?.info.role === "assistant") {
      const outcome = classifyCompactionSummaryOutcome(summary.info);
      if (outcome === "failed") throw error;
      if (outcome === "completed") return { status: "completed", snapshot };
      if (!summary.info.time.completed && snapshot.status.type !== "idle") {
        return { status: "running", snapshot };
      }
    }
    throw error;
  }
}

/** 快照同步失败不改变已经确认的压缩结果；后续仍由原同步链对账。 */
export async function seedManualCompactionSnapshot(seed: () => Promise<void>): Promise<void> {
  try { await seed(); } catch {
    console.warn("[manual-compaction] snapshot synchronization failed; retaining confirmed compaction state");
  }
}
