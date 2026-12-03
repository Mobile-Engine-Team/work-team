import { z } from "zod";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "./client";
import { readTeamDaemon, teamDesktopBridge } from "./desktop";

const PathSchema = z.object({ path: z.string() });

async function operation(op: "get" | "set", args: { projectId: string; path?: string }) {
  const response = await fetch("/api/workbench/operation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ operation: "projectWorkdir." + op, args }),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "无法读写本机工作目录");
  return PathSchema.parse(data);
}

export function useProjectWorkdir(projectId?: string) {
  const { user } = useTeam();
  return useTeamQuery(
    ["project-workdir", user.id, projectId || ""],
    () => operation("get", { projectId: projectId || "" }),
    !!projectId,
  );
}

export function useSaveProjectWorkdir(projectId?: string) {
  const { user } = useTeam();
  const current = useProjectWorkdir(projectId);
  return useTeamAction(async (path: string) => {
    if (!projectId) throw Error("请先创建项目");
    const next = path.trim();
    await operation("set", { projectId, path: next });
    await syncLocalDirectoryResource(projectId, next);
    await current.refetch();
    return next;
  });
}

export async function pickProjectDirectory() {
  const desktop = teamDesktopBridge();
  if (!desktop) throw new Error("请在本机应用中选择目录");
  const result = await desktop.invoke("team:pickDirectory", {});
  if (!result || typeof result !== "object" || result.ok === false) {
    throw new Error(
      result && typeof result === "object" && typeof result.error === "string"
        ? result.error
        : "未能打开目录选择器",
    );
  }
  return typeof result.path === "string" ? result.path : "";
}

async function syncLocalDirectoryResource(projectId: string, path: string) {
  const daemon = await readTeamDaemon(true).catch(() => null);
  const daemonId = daemon?.daemonId;
  if (!daemonId) return;
  const listed = await teamApi.listProjectResources(projectId).catch(() => null);
  const existing = listed?.resources.find((resource) => {
    if (resource.resource_type !== "local_directory") return false;
    const ref = resource.resource_ref as { daemon_id?: string };
    return ref?.daemon_id === daemonId;
  });
  if (!path) {
    if (existing) await teamApi.deleteProjectResource(projectId, existing.id).catch(() => undefined);
    return;
  }
  const resource_ref = {
    local_path: path,
    daemon_id: daemonId,
    execution_mode: "in_place" as const,
  };
  if (existing) {
    await teamApi.updateProjectResource(projectId, existing.id, { resource_ref }).catch(() => undefined);
  } else {
    await teamApi
      .createProjectResource(projectId, {
        resource_type: "local_directory",
        resource_ref,
        label: "本机工作目录",
      })
      .catch(() => undefined);
  }
}
