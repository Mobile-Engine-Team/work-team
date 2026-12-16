import { useEffect, useState, useSyncExternalStore } from "react";

import { getRuntimeConnectionSnapshot, subscribeRuntimeConnectionSnapshot, getIdentitySnapshot, subscribeIdentitySnapshot, assertExecutionIdentityCurrent } from "@/app/lib/execution-identity";
import { createClient } from "../../../app/lib/opencode";
import {
  resolveWorkspaceEndpoint,
  workspaceOpencodeAuth,
  type ResolvedWorkspaceEndpoint,
  type WorkspaceOpencodeAuth,
} from "../../../app/lib/workspace-endpoint";
import type { Client } from "../../../app/types";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { useOpenworkStore } from "../../kernel/store";
import { resolveOpenworkConnection } from "../../shell/openwork-connection";

/**
 * `createClient` 入参:鉴权与目录同 session-route —— remote-opencode 走直连 Basic,
 * 远程工作区不借本地路径。endpoint 不可用时返回 null。
 */
export function engineClientInput(endpoint: ResolvedWorkspaceEndpoint | null): {
  baseUrl: string;
  directory: string | undefined;
  auth: WorkspaceOpencodeAuth | undefined;
  assertCurrent: () => void;
} | null {
  if (!endpoint || !endpoint.opencodeBaseUrl) return null;
  return {
    baseUrl: endpoint.opencodeBaseUrl,
    directory: endpoint.opencodeDirectory || undefined,
    auth: workspaceOpencodeAuth(endpoint),
    assertCurrent: endpoint.assertCurrent,
  };
}

/**
 * Per-workspace engine SDK client for MODULE pages (专家/技能/连接器…) and the
 * 设置弹窗, which render OUTSIDE the session route and therefore have no
 * GlobalSDKProvider.
 * Resolves the live desktop runtime connection (ephemeral loopback port + token)
 * via `resolveOpenworkConnection`, mounts the workspace endpoint the same way the
 * session route does, and builds a `createClient`. Returns null until resolved /
 * when no usable local connection or workspace exists.
 *
 * Use for SDK calls that the IPC bridge can't serve (e.g. `client.mcp.status`,
 * `client.mcp.auth.*`). Config writes still go through the `engine:*` IPC.
 */
export function useEngineClient(): Client | null {
  const runtime = useSyncExternalStore(subscribeRuntimeConnectionSnapshot, getRuntimeConnectionSnapshot);
  const identity = useSyncExternalStore(subscribeIdentitySnapshot, getIdentitySnapshot).identity;
  const activeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const workspaceId = activeWorkspace?.id ?? "";
  const directory = activeWorkspace?.path?.trim() ?? "";
  const [client, setClient] = useState<Client | null>(null);

  useEffect(() => {
    let cancelled = false;
    setClient(null);
    if (!activeWorkspace) {
      setClient(null);
      return;
    }
    void (async () => {
      try {
        const conn = await resolveOpenworkConnection(identity ? { expectedIdentity: identity } : undefined);
        if (identity) assertExecutionIdentityCurrent(identity);
        if (cancelled) return;
        const input = engineClientInput(
          resolveWorkspaceEndpoint(activeWorkspace, {
            baseUrl: conn.normalizedBaseUrl,
            token: conn.resolvedToken,
          }),
        );
        setClient(input ? createClient(input.baseUrl, input.directory, input.auth, { assertCurrent: input.assertCurrent }) : null);
      } catch {
        if (!cancelled) setClient(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-resolve on workspace switch (id or path change).
  }, [activeWorkspace, workspaceId, directory, runtime.serverRevision, runtime.engineRevision, identity]);

  return client;
}
