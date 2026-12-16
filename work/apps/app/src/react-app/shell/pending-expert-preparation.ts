import {
  activeLeadForPendingExpert,
  consumePendingExpertPreset,
  peekPendingExpertPreset,
  setActiveLeadAgent,
  type PendingExpert,
} from "@/react-app/domains/experts/expert-handoff";

export type PendingExpertPreparationResult = {
  agentId: string;
  accepted: boolean;
};

export const MY_EXPERT_SOURCE_NOT_FOUND_MESSAGE =
  "该专家已删除，已清除当前选择，请重新选择专家后发送。";

export class MyExpertSourceNotFoundError extends Error {
  constructor() {
    super(MY_EXPERT_SOURCE_NOT_FOUND_MESSAGE);
    this.name = "MyExpertSourceNotFoundError";
  }
}

export function myExpertSourceNotFoundError(
  result: { ok: boolean; errorCode?: string },
): MyExpertSourceNotFoundError | null {
  return !result.ok && result.errorCode === "not-found"
    ? new MyExpertSourceNotFoundError()
    : null;
}

export function pendingExpertSelectionKey(pending: PendingExpert): string {
  return [
    pending.selectionId ?? "",
    pending.scope?.kind ?? "draft",
    pending.scope?.kind === "session" ? pending.scope.workspaceId : "",
    pending.scope?.kind === "session" ? pending.scope.sessionId : "",
    pending.kind,
    pending.id,
    pending.agentId,
    pending.packageSource ?? "preset",
    pending.packageRevision ?? "",
    pending.assetId ?? "",
    pending.packageInstalled ? "1" : "0",
    pending.expertSlug ?? "",
    pending.teamSlug ?? "",
    pending.videoMode ?? "",
  ].join(":");
}

export function isSamePendingExpertSelection(
  expected: PendingExpert,
  current: PendingExpert | null,
): boolean {
  return current !== null && pendingExpertSelectionKey(current) === pendingExpertSelectionKey(expected);
}

/** Recheck after the last await, then commit toolbar identity and execution together. */
export async function finalizePendingExpertPreparation(args: {
  pending: PendingExpert;
  agentId: string;
  name?: string;
  revision?: string;
  beforeCommit: () => Promise<void>;
  isCurrentScope: () => boolean;
  selectAgent: (agentId: string) => void;
}): Promise<PendingExpertPreparationResult> {
  const isCurrent = () => args.isCurrentScope()
    && isSamePendingExpertSelection(args.pending, peekPendingExpertPreset());
  if (!isCurrent()) return { agentId: args.agentId, accepted: false };
  await args.beforeCommit();
  if (!isCurrent()) return { agentId: args.agentId, accepted: false };

  setActiveLeadAgent({
    ...activeLeadForPendingExpert(args.pending),
    agentId: args.agentId,
    primaryAgentId: args.agentId,
    ...(args.name ? { name: args.name } : {}),
    ...(args.revision ? { revision: args.revision } : {}),
  });
  args.selectAgent(args.agentId);
  consumePendingExpertPreset();
  return { agentId: args.agentId, accepted: true };
}

export type PendingExpertPreparationCoordinator = {
  run: (key: string, prepare: () => Promise<PendingExpertPreparationResult>) => Promise<PendingExpertPreparationResult>;
};

export function createPendingExpertPreparationCoordinator(): PendingExpertPreparationCoordinator {
  const inFlight = new Map<string, Promise<PendingExpertPreparationResult>>();
  return {
    run(key, prepare) {
      const existing = inFlight.get(key);
      if (existing) return existing;

      const promise = prepare().finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      });
      inFlight.set(key, promise);
      return promise;
    },
  };
}
