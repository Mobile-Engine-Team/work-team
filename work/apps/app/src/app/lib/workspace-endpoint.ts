/**
 * Single source of truth for "where does a workspace's server live?".
 *
 * Every workspace-scoped API call in the app must route to the OpenWork server
 * that actually owns that workspace. For local workspaces that's the user's
 * local OpenWork server. Remote workspace metadata is authoritative regardless
 * of whether its local record id uses the legacy `rem_` prefix or the current
 * `ws_*` shape. Remote OpenWork records use their saved host/token and server
 * workspace id; direct OpenCode records use their saved SDK endpoint and Basic
 * auth metadata.
 *
 * Always go through {@link resolveWorkspaceEndpoint} when you need:
 *   - an `OpenworkServerClient` for a workspace
 *   - a mounted `/workspace/<id>` URL prefix
 *   - the `/opencode` URL for the OpenCode SDK
 *
 * Don't compose `<baseUrl>/workspace/<id>` by hand — that pattern is what
 * caused this whole class of "remote workspace API calls hit the local
 * server" bugs.
 */

import type { WorkspaceInfo } from "./desktop";
import { captureWorkspaceRegistration } from "./workspace-registration";
import {
  buildOpenworkWorkspaceBaseUrl,
  createOpenworkServerClient,
  type OpenworkServerClient,
} from "./openwork-server";

export type WorkspaceOpencodeAuth =
  | { token: string; mode: "openwork" }
  | { username: string; password: string; mode: "basic" };

export type ResolvedWorkspaceEndpoint = {
  /** 本机登记编号，用于会话缓存、审批和业务租约。 */
  localWorkspaceId: string;
  assertCurrent: () => void;
  /** Routing shape. Direct OpenCode workers use a local OpenWork management client but a remote SDK URL. */
  kind: "local-openwork" | "remote-openwork" | "remote-opencode";
  /** Host URL of the OpenWork server that owns this workspace (no `/workspace` mount). */
  baseUrl: string;
  /** Auth token for the OpenWork management server. */
  token: string;
  /** Complete auth for the OpenCode SDK endpoint, including custom Basic usernames. */
  opencodeAuth?: WorkspaceOpencodeAuth;
  /** Workspace id as the owning server expects it in URL paths. No `rem_` prefix. */
  workspaceId: string;
  /** True when the workspace lives on a remote OpenWork worker, not the user's local server. */
  isRemote: boolean;
  /** OpenworkServerClient bound to {@link baseUrl}/{@link token}. */
  client: OpenworkServerClient;
  /** Mounted base url: `<baseUrl>/workspace/<workspaceId>`. No trailing slash. */
  mountedBaseUrl: string;
  /** OpenCode SDK base url: `<mountedBaseUrl>/opencode`. */
  opencodeBaseUrl: string;
  /** Directory sent to the OpenCode SDK. Remote workspaces must never borrow a local path. */
  opencodeDirectory: string;
};

export type LocalServerHandle = {
  baseUrl: string | null | undefined;
  token: string | null | undefined;
};

export function workspaceOpencodeAuth(
  endpoint: Pick<ResolvedWorkspaceEndpoint, "opencodeAuth">,
): WorkspaceOpencodeAuth | undefined {
  return endpoint.opencodeAuth;
}

type WorkspaceEndpointInput = Pick<
  WorkspaceInfo,
  | "id"
  | "workspaceType"
  | "remoteType"
  | "path"
  | "directory"
  | "baseUrl"
  | "openworkHostUrl"
  | "openworkToken"
  | "openworkClientToken"
  | "openworkHostToken"
  | "openworkWorkspaceId"
  | "opencode"
> | null | undefined;

/**
 * Cheap predicate. Workspace metadata is authoritative; both local and remote
 * records use `ws_*` ids in current Electron builds.
 */
export function isRemoteWorkspace(workspace: WorkspaceEndpointInput): boolean {
  if (!workspace) return false;
  return workspace.workspaceType === "remote";
}

/**
 * Returns the server-side workspace id (no `rem_` prefix) for any workspace.
 * For local workspaces, returns the id as-is.
 */
export function workspaceServerId(workspace: WorkspaceEndpointInput): string {
  if (!workspace) return "";
  const id = workspace.id.trim();
  if (!isRemoteWorkspace(workspace)) return id;
  const explicit = workspace.openworkWorkspaceId?.trim();
  if (explicit) return explicit;
  return id.startsWith("rem_") ? id.slice("rem_".length) : id;
}

function firstNonEmpty(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    const normalized = value?.trim() ?? "";
    if (normalized) return normalized;
  }
  return "";
}

function pickRemoteBaseUrl(workspace: WorkspaceEndpointInput): string {
  if (!workspace) return "";
  if (workspace.remoteType === "opencode") {
    return firstNonEmpty(
      workspace.opencode?.baseUrl,
      workspace.baseUrl,
      workspace.openworkHostUrl,
    );
  }
  return firstNonEmpty(
    workspace.baseUrl,
    workspace.openworkHostUrl,
  );
}

function pickRemoteToken(workspace: WorkspaceEndpointInput): string {
  if (!workspace) return "";
  return firstNonEmpty(
    workspace.openworkToken,
    workspace.openworkClientToken,
    workspace.openworkHostToken,
  );
}

function pickDirectOpencodeAuth(
  workspace: WorkspaceEndpointInput,
): WorkspaceOpencodeAuth | undefined {
  if (!workspace) return undefined;
  const username = firstNonEmpty(workspace.opencode?.username);
  const password = firstNonEmpty(workspace.opencode?.password);
  if (password) {
    return { username: username || "opencode", password, mode: "basic" };
  }

  // Migration path for Electron records created before direct OpenCode auth
  // gained explicit username/password fields. Those records stored the server
  // password in `openworkToken` and relied on OpenCode's default username.
  const legacyPassword = pickRemoteToken(workspace);
  if (!legacyPassword) return undefined;
  return {
    username: username || "opencode",
    password: legacyPassword,
    mode: "basic",
  };
}

/**
 * Resolve the right server endpoint for a workspace. Returns null when the
 * workspace can't be reached (remote with no baseUrl, or local with no local
 * server connected yet). The returned object's `client`, `mountedBaseUrl`, and
 * `opencodeBaseUrl` are ready to use for any workspace-scoped API call.
 */
function resolveWorkspaceEndpointTarget(
  workspace: WorkspaceEndpointInput,
  localServer: LocalServerHandle,
  assertCurrent: () => void,
): Omit<ResolvedWorkspaceEndpoint, "localWorkspaceId" | "assertCurrent"> | null {
  if (!workspace) return null;

  if (isRemoteWorkspace(workspace)) {
    const baseUrl = pickRemoteBaseUrl(workspace);
    if (!baseUrl) return null;
    const token = pickRemoteToken(workspace);

    if (workspace.remoteType === "opencode") {
      const localBaseUrl = (localServer.baseUrl ?? "").trim();
      if (!localBaseUrl) return null;
      const managementToken = (localServer.token ?? "").trim();
      const workspaceId = workspace.id.trim();
      const client = createOpenworkServerClient({
        assertCurrent,
        baseUrl: localBaseUrl,
        token: managementToken || undefined,
      });
      const mountedBaseUrl = (
        buildOpenworkWorkspaceBaseUrl(localBaseUrl, workspaceId) ?? localBaseUrl
      ).replace(/\/+$/, "");
      return {
        kind: "remote-opencode",
        baseUrl: localBaseUrl,
        token: managementToken,
        opencodeAuth: pickDirectOpencodeAuth(workspace),
        workspaceId,
        isRemote: true,
        client,
        mountedBaseUrl,
        opencodeBaseUrl: baseUrl.replace(/\/+$/, ""),
        opencodeDirectory: firstNonEmpty(
          workspace.opencode?.directory,
          workspace.directory,
          workspace.path,
        ),
      };
    }

    const workspaceId = workspaceServerId(workspace);
    const client = createOpenworkServerClient({
      assertCurrent,
      baseUrl,
      token: token || undefined,
    });
    const mountedBaseUrl = (
      buildOpenworkWorkspaceBaseUrl(baseUrl, workspaceId) ?? baseUrl
    ).replace(/\/+$/, "");
    return {
      kind: "remote-openwork",
      baseUrl,
      token,
      ...(token
        ? { opencodeAuth: { token, mode: "openwork" } satisfies WorkspaceOpencodeAuth }
        : {}),
      workspaceId,
      isRemote: true,
      client,
      mountedBaseUrl,
      opencodeBaseUrl: `${mountedBaseUrl}/opencode`,
      opencodeDirectory: (workspace.directory ?? workspace.path ?? "").trim(),
    };
  }

  const localBaseUrl = (localServer.baseUrl ?? "").trim();
  if (!localBaseUrl) return null;
  const localToken = (localServer.token ?? "").trim();
  const workspaceId = workspace.id.trim();
  const client = createOpenworkServerClient({
    assertCurrent,
    baseUrl: localBaseUrl,
    token: localToken || undefined,
  });
  const mountedBaseUrl = (
    buildOpenworkWorkspaceBaseUrl(localBaseUrl, workspaceId) ?? localBaseUrl
  ).replace(/\/+$/, "");
  return {
    kind: "local-openwork",
    baseUrl: localBaseUrl,
    token: localToken,
    ...(localToken
      ? { opencodeAuth: { token: localToken, mode: "openwork" } satisfies WorkspaceOpencodeAuth }
      : {}),
    workspaceId,
    isRemote: false,
    client,
    mountedBaseUrl,
    opencodeBaseUrl: `${mountedBaseUrl}/opencode`,
    opencodeDirectory: workspace.path.trim(),
  };
}

export function resolveWorkspaceEndpoint(workspace: WorkspaceEndpointInput, localServer: LocalServerHandle): ResolvedWorkspaceEndpoint | null {
  if (!workspace) return null;
  const assertCurrent = captureWorkspaceRegistration(workspace);
  const endpoint = resolveWorkspaceEndpointTarget(workspace, localServer, assertCurrent);
  if (!endpoint) return null;
  return { ...endpoint, localWorkspaceId: workspace.id, assertCurrent, client: endpoint.client };
}
