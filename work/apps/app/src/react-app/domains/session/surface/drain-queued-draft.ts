import type { ComposerDraft } from "@/app/types";
import type { QueuedDraftEntry } from "./queued-drafts";

/** 上一轮的执行错误不挡下一条；只有这条草稿自身的提交失败需要用户处理。 */
export function canDrainQueuedDraft(entry: QueuedDraftEntry, errorActive: boolean): boolean {
  return !entry.submissionFailed || !errorActive;
}

/**
 * 处理已取出的队首。返回 true 时可检查下一条。
 * 发送前作废、余额拦截或提交失败才归还草稿；提交后由 run / MAF 恢复流程接管，
 * 无论执行结果、连接暂停或组件卸载，都不能再把已提交消息变成待发送草稿。
 */
export async function drainQueuedDraft(entry: QueuedDraftEntry, deps: {
  isCurrent: () => boolean;
  send: (draft: ComposerDraft) => Promise<"sent" | "blocked">;
  restore: (entry: QueuedDraftEntry) => void;
  waitUntilSettled: () => Promise<void>;
}): Promise<boolean> {
  if (!deps.isCurrent()) {
    deps.restore(entry);
    return false;
  }
  try {
    if (await deps.send(entry.draft) === "blocked") {
      deps.restore(entry);
      return false;
    }
  } catch {
    deps.restore({ ...entry, submissionFailed: true });
    return false;
  }

  await deps.waitUntilSettled();
  return deps.isCurrent();
}
