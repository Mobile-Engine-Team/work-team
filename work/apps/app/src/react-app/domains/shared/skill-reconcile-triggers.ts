import type { ReloadReason, ReloadTrigger } from "../../../app/types";
import type { EngineReloadResult } from "@/react-app/kernel/engine-reload";
import {
  notifySkillRegistryChanged,
  subscribeSkillRegistryChanged,
} from "./skill-registry-events";
import {
  isSelfReloadEventSuppressed,
  type SelfReloadSuppression,
} from "./session-skill-reconciliation";

type VisibilityDocument = {
  visibilityState: string;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener: (type: "visibilitychange", listener: () => void) => void;
};

type ReloadEvent = {
  reason: ReloadReason;
  trigger?: ReloadTrigger;
  /** 服务端事件 store 的全局 seq;自 reload ack 判据(见 session-skill-reconciliation)。 */
  seq?: number;
};

export function startSkillReconcileLifecycle(options: {
  accountId: string;
  workspaceId: string;
  reconcile: () => Promise<unknown>;
  documentTarget?: VisibilityDocument;
}): () => void {
  const documentTarget = options.documentTarget ?? document;
  const run = options.reconcile;
  const onVisibilityChange = () => {
    if (documentTarget.visibilityState === "visible") void run().catch(() => undefined);
  };

  void run().catch(() => undefined);
  documentTarget.addEventListener("visibilitychange", onVisibilityChange);
  const unsubscribe = subscribeSkillRegistryChanged((change) => {
    if (change.accountId !== options.accountId) return;
    return run();
  });

  return () => {
    documentTarget.removeEventListener("visibilitychange", onVisibilityChange);
    unsubscribe();
  };
}

export async function handleWorkspaceReloadEvents(options: {
  workspaceId: string;
  events: ReloadEvent[];
  suppression: SelfReloadSuppression;
  markReloadRequired: (reason: ReloadReason, trigger?: ReloadTrigger) => void;
}): Promise<void> {
  // 按事件 seq 逐个 ack:只跳过 app 自写入(reload 时已记录)的事件,同批次里
  // seq 更新的真实外部变更仍正常上抛——旧实现按批次整体跳过会误吞。
  for (const event of options.events) {
    if (isSelfReloadEventSuppressed(options.suppression, options.workspaceId, event.seq)) continue;
    options.markReloadRequired(event.reason, event.trigger);
  }
}

export async function runSkillMutationAndNotify<T>(
  accountId: string,
  mutation: () => Promise<T>,
): Promise<T> {
  const result = await mutation();
  await notifySkillRegistryChanged({ accountId });
  return result;
}

export async function reloadWorkspaceAndReconcile(
  reload: () => Promise<EngineReloadResult>,
  reconcile: () => Promise<unknown>,
): Promise<EngineReloadResult> {
  const result = await reload();
  if (result.reloaded) await reconcile();
  return result;
}
