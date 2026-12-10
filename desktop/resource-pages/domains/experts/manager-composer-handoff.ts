import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import {
  clearManagerComposerHandoffStorage,
  consumeManagerComposerHandoffInStorage,
  createManagerHandoffRequestIdWith,
  peekManagerComposerHandoffInStorage,
  stageManagerComposerHandoffInStorage,
  type ManagerComposerHandoff,
} from "./manager-composer-handoff-contract";

export {
  MANAGER_HANDOFF_NAVIGATION_STATE_KEY,
  MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY,
  formatManagerComposerHandoff,
  managerHandoffMatchesRoute,
  managerHandoffNavigationRequestId,
  managerHandoffNavigationState,
  type ManagerComposerHandoff,
  type ManagerComposerHandoffAction,
  type ManagerHandoffRouteContext,
} from "./manager-composer-handoff-contract";

export function clearPendingManagerComposerHandoff(): void {
  clearManagerComposerHandoffStorage(localStorage);
}

export function createManagerHandoffRequestId(): string {
  return createManagerHandoffRequestIdWith(() => crypto.randomUUID());
}

export function stageManagerComposerHandoff(
  handoff: ManagerComposerHandoff,
): ManagerComposerHandoff {
  return stageManagerComposerHandoffInStorage(localStorage, handoff);
}

export function peekPendingManagerComposerHandoff(): ManagerComposerHandoff | null {
  return peekManagerComposerHandoffInStorage(localStorage);
}

export function consumePendingManagerComposerHandoff(
  requestId: string,
): ManagerComposerHandoff | null {
  return consumeManagerComposerHandoffInStorage(localStorage, requestId);
}

subscribeIdentityRevocation(() => {
  try { clearPendingManagerComposerHandoff(); } catch { /* 无浏览器存储时无需清理。 */ }
});
