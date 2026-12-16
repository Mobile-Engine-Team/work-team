/** @jsxImportSource react */
import { useCallback, useMemo, useState } from "react";

import type { WorkspaceInfo } from "../../../app/lib/desktop";
import {
  buildOpenworkWorkspaceBaseUrl,
  type OpenworkRemoteWorkspacePatch,
} from "../../../app/lib/openwork-server";
import { t } from "../../../i18n";
import {
  resolveMobileWorkBoundaryError,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";
import type { RemoteWorkspaceInput } from "./types";

export function buildRemoteWorkspaceConnectionPatch(
  workspace: Pick<WorkspaceInfo, "remoteType" | "opencode">,
  fields: RemoteWorkspaceInput,
) {
  const remoteType: "openwork" | "opencode" =
    workspace.remoteType === "opencode" ? "opencode" : "openwork";
  const baseUrl = fields.openworkHostUrl?.trim() ?? "";
  const credential = fields.openworkToken?.trim() ?? "";
  const directUsername = workspace.opencode?.username?.trim() || "opencode";
  const directory = fields.directory?.trim() || null;
  return {
    baseUrl,
    openworkHostUrl: remoteType === "openwork" ? baseUrl : null,
    openworkToken: credential,
    openworkClientToken: "",
    openworkHostToken: "",
    ...(remoteType === "opencode"
      ? {
          opencode: {
            baseUrl,
            directory,
            username: directUsername,
            password: credential,
          },
        }
      : {}),
    displayName: fields.displayName?.trim() || null,
    path: directory ?? "",
    directory,
    remoteType,
  };
}

export type RemoteWorkspaceConnectionPatch = ReturnType<
  typeof buildRemoteWorkspaceConnectionPatch
>;

type RemoteWorkspaceServerUpdater = {
  updateRemoteWorkspace: (
    workspaceId: string,
    patch: OpenworkRemoteWorkspacePatch,
  ) => Promise<unknown>;
};

export async function persistRemoteWorkspaceConnection(input: {
  workspaceId: string;
  patch: RemoteWorkspaceConnectionPatch;
  serverUpdater?: RemoteWorkspaceServerUpdater | null;
}): Promise<"server"> {
  // P2 Step2:桌面登记表通道已退役,远程连接编辑只走 server PATCH。
  // 历史「桌面兜底」路径随一次性迁移(legacy 远程条目并入 server.json)失去存在意义。
  if (!input.serverUpdater) {
    throw new Error("Remote workspace connection store is unavailable");
  }
  await input.serverUpdater.updateRemoteWorkspace(
    input.workspaceId,
    input.patch,
  );
  return "server";
}

export function useRemoteWorkspaceConnectionEditor<TWorkspace extends WorkspaceInfo>(input: {
  workspaces: TWorkspace[];
  onSaved: (workspaceId: string) => void | Promise<void>;
  serverUpdater?: RemoteWorkspaceServerUpdater | null;
}) {
  const { onSaved, serverUpdater, workspaces } = input;
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | MobileWorkError | null>(null);

  const workspace = useMemo(
    () =>
      workspaceId
        ? workspaces.find(
            (item) =>
              item.id === workspaceId && item.workspaceType === "remote",
          ) ?? null
        : null,
    [workspaces, workspaceId],
  );

  const initialValues = useMemo(
    () => {
      const hostUrl = workspace?.remoteType === "opencode"
        ? workspace.opencode?.baseUrl?.trim() || workspace.baseUrl?.trim() || ""
        : workspace?.openworkHostUrl ?? workspace?.baseUrl ?? "";
      const mountedUrl = workspace?.remoteType === "openwork"
        ? buildOpenworkWorkspaceBaseUrl(hostUrl, workspace.openworkWorkspaceId) ?? hostUrl
        : hostUrl;
      return {
        openworkHostUrl: mountedUrl,
        openworkToken:
          workspace?.opencode?.password ??
          workspace?.openworkToken ??
          workspace?.openworkClientToken ??
          workspace?.openworkHostToken ??
          "",
        directory:
          workspace?.opencode?.directory ??
          workspace?.directory ??
          workspace?.path ??
          "",
        displayName: workspace?.displayName ?? workspace?.name ?? "",
      };
    },
    [workspace],
  );

  const open = useCallback(
    (nextWorkspaceId: string) => {
      const next = workspaces.find((item) => item.id === nextWorkspaceId);
      if (!next || next.workspaceType !== "remote") return;
      setWorkspaceId(nextWorkspaceId);
      setError(null);
    },
    [workspaces],
  );

  const close = useCallback(() => {
    if (busy) return;
    setWorkspaceId(null);
    setError(null);
  }, [busy]);

  const save = useCallback(
    async (fields: RemoteWorkspaceInput) => {
      const id = workspaceId?.trim() ?? "";
      const baseUrl = fields.openworkHostUrl?.trim() ?? "";
      if (!id || !baseUrl || !workspace) {
        setError(t("dashboard.remote_base_url_required"));
        return;
      }

      setBusy(true);
      setError(null);
      try {
        await persistRemoteWorkspaceConnection({
          workspaceId: id,
          patch: buildRemoteWorkspaceConnectionPatch(workspace, fields),
          serverUpdater,
        });
        await onSaved(id);
        setWorkspaceId(null);
      } catch (nextError) {
        setError(resolveMobileWorkBoundaryError(nextError, "httpRequestFailed", "workspace"));
      } finally {
        setBusy(false);
      }
    },
    [onSaved, serverUpdater, workspace, workspaceId],
  );

  return {
    workspace,
    busy,
    error,
    initialValues,
    open,
    close,
    save,
  };
}
