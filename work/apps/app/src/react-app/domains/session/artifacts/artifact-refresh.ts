import { useEffect, useMemo, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { useQueryCacheState } from "@/react-app/infra/use-query-cache-state";

import { transcriptKey } from "../sync/sync-types";
import { useSessionActivityStore } from "../status/session-activity-store";
import { fileWriteToolPaths, matchFileTargetByPath, type OpenTarget } from "./open-target";

const READ_ONLY_TOOLS = new Set(["read", "glob", "grep", "list", "todoread", "todowrite", "webfetch", "websearch", "mobilework_search", "question", "skill"]);
const EMPTY_MESSAGES: UIMessage[] = [];

export const artifactPanelKey = (workspaceId: string, sessionId: string | undefined, targetId: string) =>
  ["artifact-panel", workspaceId, sessionId ?? "", targetId] as const;

/** Derive from the canonical transcript, including snapshots and failed writes. No second tool lifecycle store. */
export function artifactMutationState(messages: UIMessage[], target: OpenTarget) {
  let writing = false;
  const settled: string[] = [];
  for (const message of messages) {
    if (message.role === "user") writing = false;
    for (const part of message.parts) {
      if (part.type !== "dynamic-tool") continue;
      const name = part.toolName.trim().toLowerCase().replace(/^functions[._-]/, "");
      if (READ_ONLY_TOOLS.has(name)) continue;
      const paths = fileWriteToolPaths(name, part.input);
      if (paths?.length && !paths.some((path) => matchFileTargetByPath(path, [target]))) continue;
      // Shell / MCP / child-agent tools may write files without structured paths.
      // Do not try to infer their effects from command text or assistant prose.
      if (part.state === "output-available" || part.state === "output-error" || part.state === "output-denied") {
        settled.push(`${part.toolCallId}:${part.state}`);
      } else {
        writing = true;
      }
    }
  }
  return { writing, revision: JSON.stringify(settled) };
}

function previewQueries(workspaceId: string, sessionId?: string, target?: OpenTarget) {
  return {
    predicate: (query: { queryKey: readonly unknown[] }) => {
      const [kind, workspace, session, file] = query.queryKey;
      if (workspace !== workspaceId || (kind !== "artifact-panel" && kind !== "workspace-office-pdf")) return false;
      if (!target) return true;
      return session === (sessionId ?? "") && file === (kind === "artifact-panel" ? target.id : target.value);
    },
  };
}

/** File events have absolute paths and no session ID; invalidate only this workspace's preview family. */
export function invalidateWorkspacePreviews(queryClient: QueryClient, workspaceId: string) {
  return queryClient.invalidateQueries(previewQueries(workspaceId));
}

export function useArtifactRefresh(workspaceId: string, sessionId: string | undefined, target: OpenTarget) {
  const queryClient = useQueryClient();
  const key = useMemo(() => sessionId ? transcriptKey(workspaceId, sessionId) : null, [workspaceId, sessionId]);
  const messages = useQueryCacheState(queryClient, key, EMPTY_MESSAGES);
  const runEnded = useSessionActivityStore((state) => {
    if (!sessionId) return false;
    // completeRun resets the outcome to pending. An existing idle record is
    // authoritative even if an interrupted tool never received its final part.
    return state.recordsByWorkspaceId[workspaceId]?.[sessionId]?.run.phase === "idle";
  });
  const mutation = artifactMutationState(messages, target);
  const writing = mutation.writing && !runEnded;
  const identity = JSON.stringify(artifactPanelKey(workspaceId, sessionId, target.id));
  const previous = useRef({ identity, revision: mutation.revision, writing });

  useEffect(() => {
    const before = previous.current;
    previous.current = { identity, revision: mutation.revision, writing };
    const filters = previewQueries(workspaceId, sessionId, target);
    if (writing) {
      // Preserve the last completed read. Cancellation also prevents a late response
      // from a pre-write request replacing a more recent file version.
      void queryClient.cancelQueries(filters);
    } else if (before.identity === identity && (before.writing || before.revision !== mutation.revision)) {
      void queryClient.invalidateQueries(filters);
    }
  }, [identity, mutation.revision, queryClient, sessionId, target.id, target.value, workspaceId, writing]);

  return writing;
}
