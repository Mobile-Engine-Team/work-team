import { useSyncExternalStore } from "react";
import { getReactQueryClient } from "@/react-app/infra/query-client";

// 这里只发布失效通知；请求、授权和处理结果仍由各自的权威源持有。
let version = 0;
const listeners = new Set<() => void>();
let unsubscribeCache: (() => void) | undefined;

export function notifyHitlPresentation(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    unsubscribeCache = getReactQueryClient().getQueryCache().subscribe(event => {
      if (event.type !== "removed" && !(event.type === "updated" && event.action.type === "success")) return;
      const kind = event.query.queryKey[0];
      if (kind === "react-session-permissions" || kind === "react-session-questions" || kind === "sandbox-pending") {
        notifyHitlPresentation();
      }
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribeCache?.();
      unsubscribeCache = undefined;
    }
  };
}

export function useHitlPresentationVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}
