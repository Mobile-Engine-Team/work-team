import { resolveRootSessionId } from "../../../../app/lib/session-parent-registry";
import { BROWSER_AUTOMATION_ID_PATTERN } from "@openwork/types/browser-automation-contract";

import type { BrowserPanelScope } from "./panel-tab-store";

export type BrowserDisplayScopeInput = Readonly<{
  scopeProjectId: string;
  ownerSessionId: string;
  runtimeWorkspaceId?: string | null;
  selectedSessionId?: string | null;
}>;

function validBrowserAutomationId(value: string | null | undefined) {
  const normalized = value?.trim() ?? "";
  return BROWSER_AUTOMATION_ID_PATTERN.test(normalized) ? normalized : "";
}

export function resolveBrowserDisplayScope({
  scopeProjectId,
  ownerSessionId,
  runtimeWorkspaceId,
  selectedSessionId,
}: BrowserDisplayScopeInput): BrowserPanelScope | null {
  const authorizationProjectId = validBrowserAutomationId(scopeProjectId);
  const owner = validBrowserAutomationId(ownerSessionId);
  if (!authorizationProjectId || !owner) return null;

  const resolvedRoot = validBrowserAutomationId(
    resolveRootSessionId(authorizationProjectId, owner),
  );
  if (resolvedRoot && resolvedRoot !== owner) {
    return Object.freeze({
      projectId: authorizationProjectId,
      displayRootSessionId: resolvedRoot,
    });
  }

  const routeProjectId = validBrowserAutomationId(runtimeWorkspaceId);
  const routeSessionId = validBrowserAutomationId(selectedSessionId);
  if (routeProjectId && routeSessionId) {
    return Object.freeze({
      projectId: routeProjectId,
      displayRootSessionId: routeSessionId,
    });
  }

  return Object.freeze({
    projectId: authorizationProjectId,
    displayRootSessionId: owner,
  });
}
