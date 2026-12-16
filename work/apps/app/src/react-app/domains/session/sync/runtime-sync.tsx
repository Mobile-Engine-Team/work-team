/** @jsxImportSource react */
import { useEffect } from "react";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { OpencodeAuth } from "@/app/lib/opencode";

import { ensureWorkspaceSessionSync, trackWorkspaceSessionsSync } from "./session-sync";

type ReactSessionRuntimeProps = {
  workspaceId: string;
  serverWorkspaceId: string;
  assertCurrent: () => void;
  sessionId: string | null;
  activeSessionIds?: string[];
  opencodeBaseUrl: string;
  opencodeAuth?: OpencodeAuth;
  onSessionUpdated?: (update: { sessionId: string; info: Record<string, unknown> }) => void;
  onSessionStatus?: (update: { sessionId: string; status: SessionStatus }) => void;
};

export function ReactSessionRuntime(props: ReactSessionRuntimeProps) {
  useEffect(() => {
    try { props.assertCurrent(); } catch { return; }
    const input = {
      workspaceId: props.workspaceId,
      serverWorkspaceId: props.serverWorkspaceId,
      assertCurrent: props.assertCurrent,
      baseUrl: props.opencodeBaseUrl,
      opencodeAuth: props.opencodeAuth,
      onSessionUpdated: props.onSessionUpdated,
      onSessionStatus: props.onSessionStatus,
    };
    const releaseWorkspace = ensureWorkspaceSessionSync(input);
    const releaseSessions = trackWorkspaceSessionsSync(input, [props.sessionId, ...(props.activeSessionIds ?? [])]);
    return () => {
      releaseSessions();
      releaseWorkspace();
    };
  }, [props.workspaceId, props.serverWorkspaceId, props.assertCurrent, props.sessionId, props.activeSessionIds, props.opencodeBaseUrl, props.opencodeAuth, props.onSessionUpdated, props.onSessionStatus]);

  return null;
}
