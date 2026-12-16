import { useCallback, useEffect } from "react";
import { reconcileUserSkills, type ReconcileClient } from "./reconcile-user-skills";
import { loadBundledExpertSkillOrigins } from "./skill-origin-marking";
import { invalidateSessionSkillDisplayState } from "./skill-display-query";
import { invalidateSkillApplicationState } from "./skill-application-query";
import { startSkillReconcileLifecycle } from "./skill-reconcile-triggers";
import { reconcileRequiredSystemSkillUpdatesFromBridge } from "../experts/required-system-skill-update";

export function useWorkspaceSkillReconciliation(options: {
  accountId: string;
  workspaceId: string;
  serverWorkspaceId?: string;
  client: ReconcileClient | null;
}): () => Promise<void> {
  const reconcile = useCallback(async () => {
    const client = options.client;
    if (!options.accountId || !options.workspaceId || !client) return;
    void reconcileRequiredSystemSkillUpdatesFromBridge();
    try {
      await reconcileUserSkills({
        accountId: options.accountId,
        workspaceId: options.serverWorkspaceId ?? options.workspaceId,
        client,
        expertSkillOrigin: await loadBundledExpertSkillOrigins(),
      });
    } finally {
      void invalidateSkillApplicationState();
      void invalidateSessionSkillDisplayState();
    }
  }, [options.accountId, options.client, options.workspaceId, options.serverWorkspaceId]);

  useEffect(() => {
    if (!options.accountId || !options.workspaceId || !options.client) return;
    return startSkillReconcileLifecycle({ accountId: options.accountId, workspaceId: options.workspaceId, reconcile });
  }, [options.accountId, options.client, options.workspaceId, reconcile]);
  return reconcile;
}
