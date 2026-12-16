import * as React from "react";

import type { BrowserPanelScope } from "../panel/panel-tab-store";
import { isCollectibleArtifactTarget, isLocalhostBrowserTarget, type OpenTarget } from "./open-target";

export function isTrackableAccessibleTarget(target: OpenTarget) {
  return isCollectibleArtifactTarget(target) || isLocalhostBrowserTarget(target);
}

export function hiddenAccessibleTargetsStorageKey(workspaceId: string | null | undefined, sessionId: string | null | undefined) {
  if (!workspaceId || !sessionId) return null;
  return `openwork.session.hiddenAccessibleTargets.v1:${workspaceId}:${sessionId}`;
}

export function readHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined): Set<string> {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  } catch {
    return new Set();
  }
}

export function writeHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined, ids: Set<string>) {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore storage failures
  }
}

type UseHiddenAccessibleTargetsInput = {
  workspaceId: string;
  sessionId: string | null;
  browserPanelScope: BrowserPanelScope | null;
  closeTab: (scope: BrowserPanelScope, tabId: string) => void;
};

/**
 * 「隐藏的可访问产物」集合：按 workspace+session 持久化到 localStorage，
 * 组件通过 revision 自增触发重读；隐藏时顺带关掉对应的浏览器 tab。
 */
export function useHiddenAccessibleTargets({
  workspaceId,
  sessionId,
  browserPanelScope,
  closeTab,
}: UseHiddenAccessibleTargetsInput) {
  const [hiddenTargetRevision, setHiddenTargetRevision] = React.useState(0);
  const hiddenAccessibleTargetIds = React.useMemo(
    () => readHiddenAccessibleTargetIds(workspaceId, sessionId),
    [sessionId, workspaceId, hiddenTargetRevision],
  );
  const removeAccessibleTarget = React.useCallback((target: OpenTarget) => {
    const nextHiddenIds = new Set(hiddenAccessibleTargetIds);
    nextHiddenIds.add(target.id);
    writeHiddenAccessibleTargetIds(workspaceId, sessionId, nextHiddenIds);
    setHiddenTargetRevision((value) => value + 1);
    if (browserPanelScope) {
      closeTab(browserPanelScope, target.id);
    }
  }, [browserPanelScope, closeTab, hiddenAccessibleTargetIds, sessionId, workspaceId]);
  return { hiddenAccessibleTargetIds, removeAccessibleTarget };
}
