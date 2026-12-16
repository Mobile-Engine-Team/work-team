/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";

import { createClient, unwrap } from "@/app/lib/opencode";
import { resolveWorkspaceEndpoint, workspaceOpencodeAuth } from "@/app/lib/workspace-endpoint";
import type { OpenworkWorkspaceInfo, OpenworkServerClient } from "@/app/lib/openwork-server";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { messagesToUIMessages } from "@/react-app/domains/session/sync/usechat-adapter";
import {
  deriveOpenTargets,
  isCollectibleArtifactTarget,
  type OpenTarget,
} from "@/react-app/domains/session/artifacts/open-target";

/**
 * Aggregate every file artifact produced across all sessions, grouped by
 * workspace → session. There is no server "list all files" endpoint, so we
 * iterate workspaces → their sessions → derive file targets from each session's
 * transcript (deriveOpenTargets). Requests are throttled and per-session
 * failures are skipped so one bad session never breaks the page.
 */

export type FileSession = {
  sessionId: string;
  title: string;
  updatedAt: number;
  files: OpenTarget[];
};

export type FileWorkspaceGroup = {
  workspace: OpenworkWorkspaceInfo;
  /** Endpoint info needed to open files (workspace-mounted opencode). */
  workspaceId: string;
  serverWorkspaceId: string;
  workspaceRoot: string;
  /** 保留原登记资格，文件预览不能凭地址重新获取已撤销的连接。 */
  client: OpenworkServerClient;
  isRemote: boolean;
  sessions: FileSession[];
};

export type AllFilesState = {
  groups: FileWorkspaceGroup[];
  loading: boolean;
  reload: () => void;
};

const SESSION_CONCURRENCY = 4;

/** Run async tasks with a bounded concurrency. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function useAllFiles(): AllFilesState {
  const workspaces = useOpenworkStore((s) => s.workspaces);
  const [groups, setGroups] = useState<FileWorkspaceGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    void (async () => {
      const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection().catch(() => ({
        normalizedBaseUrl: "",
        resolvedToken: "",
      }));
      if (!normalizedBaseUrl) {
        if (!cancelled) {
          setGroups([]);
          setLoading(false);
        }
        return;
      }

      const out: FileWorkspaceGroup[] = [];
      for (const ws of workspaces) {
        if (cancelled) return;
        const endpoint = resolveWorkspaceEndpoint(ws, { baseUrl: normalizedBaseUrl, token: resolvedToken });
        if (!endpoint) continue;
        const client = createClient(
          endpoint.opencodeBaseUrl,
          endpoint.opencodeDirectory || undefined,
          workspaceOpencodeAuth(endpoint),
          { assertCurrent: endpoint.assertCurrent },
        );
        let sessions: { id: string; title?: string; time?: { updated?: number; created?: number } }[] = [];
        try {
          sessions = unwrap(await client.session.list()) as typeof sessions;
        } catch {
          continue;
        }

        const fileSessions = await mapWithConcurrency(sessions, SESSION_CONCURRENCY, async (session) => {
          try {
            const result = await client.session.messages({ sessionID: session.id });
            const messages = result.data;
            if (!messages) return null;
            // deriveOpenTargets does NOT set `exists` — that's filled in by the
            // server stat call resolveArtifacts. Derive file candidates first,
            // resolve them against the workspace, then keep the collectible ones.
            const candidates = deriveOpenTargets(messagesToUIMessages(messages)).filter(
              (t) => t.kind === "file",
            );
            if (candidates.length === 0) return null;
            let resolved: OpenTarget[];
            try {
              const response = await endpoint.client.resolveArtifacts(endpoint.workspaceId, candidates);
              resolved = response.items as OpenTarget[];
            } catch {
              resolved = candidates;
            }
            const files = resolved.filter(isCollectibleArtifactTarget);
            if (files.length === 0) return null;
            return {
              sessionId: session.id,
              title: session.title?.trim() || "未命名任务",
              updatedAt: session.time?.updated ?? session.time?.created ?? 0,
              files,
            } satisfies FileSession;
          } catch {
            return null;
          }
        });

        const validSessions = fileSessions.filter((s): s is FileSession => !!s);
        if (validSessions.length === 0) continue;
        validSessions.sort((a, b) => b.updatedAt - a.updatedAt);

        out.push({
          workspace: ws,
          workspaceId: endpoint.localWorkspaceId,
          serverWorkspaceId: endpoint.workspaceId,
          workspaceRoot: (ws.path ?? "").trim(),
          client: endpoint.client,
          isRemote: endpoint.isRemote,
          sessions: validSessions,
        });
        // Progressive: surface workspaces as they finish.
        if (!cancelled) setGroups([...out]);
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [workspaces, reloadKey]);

  return { groups, loading, reload };
}
