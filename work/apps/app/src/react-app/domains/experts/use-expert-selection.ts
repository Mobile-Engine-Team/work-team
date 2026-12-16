import { useEffect, useState } from "react";

import {
  ACTIVE_LEAD_AGENT_EVENT,
  EXPERT_SELECTED_EVENT,
  getDraftActiveLeadAgent,
  getSessionActiveLeadAgent,
  peekPendingExpertPreset,
} from "./expert-handoff";

/** The composer reads the same persisted selection before and after navigation. */
export function useExpertSelection(
  workspaceId: string | null,
  sessionId: string | null,
  selectedAgent: string | null,
) {
  const read = () => workspaceId && sessionId
    ? getSessionActiveLeadAgent(workspaceId, sessionId)
    : getDraftActiveLeadAgent();
  const [activeLead, setActiveLead] = useState(read);

  useEffect(() => {
    const refresh = () => setActiveLead(workspaceId && sessionId
      ? getSessionActiveLeadAgent(workspaceId, sessionId)
      : getDraftActiveLeadAgent());
    refresh();
    window.addEventListener(ACTIVE_LEAD_AGENT_EVENT, refresh);
    window.addEventListener(EXPERT_SELECTED_EVENT, refresh);
    return () => {
      window.removeEventListener(ACTIVE_LEAD_AGENT_EVENT, refresh);
      window.removeEventListener(EXPERT_SELECTED_EVENT, refresh);
    };
  }, [workspaceId, sessionId]);

  const pending = peekPendingExpertPreset(workspaceId && sessionId
    ? { kind: "session", workspaceId, sessionId }
    : { kind: "draft" });
  const expertSelected = activeLead !== null && (
    selectedAgent === null
    || selectedAgent === activeLead.agentId
    || pending?.agentId === activeLead.agentId
  );
  return { activeLead, expertSelected };
}
