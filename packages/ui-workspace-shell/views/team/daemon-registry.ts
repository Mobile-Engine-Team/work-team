import { ApiError, errorCode } from "@multica/core/api";
import type { AgentRuntime } from "@multica/core/types";
import { teamApi } from "./client";

function machineKey(r: AgentRuntime) {
  return r.daemon_id || r.id;
}

function machineName(rows: AgentRuntime[]) {
  const first = rows[0];
  const shared =
    first.custom_name && rows.every((r) => r.custom_name === first.custom_name);
  return (
    (shared && first.custom_name) ||
    first.name.match(/\(([^)]+)\)$/)?.[1] ||
    first.device_info ||
    first.name
  );
}

export type DaemonRegistrationStatus = "online" | "offline" | "stale";

export type DaemonRegistration = {
  id: string;
  daemonId: string;
  machineName: string;
  deviceInfo: string;
  status: DaemonRegistrationStatus;
  registeredAt: string;
  lastSeenAt: string;
  harnessCount: number;
  runtimeIds: string[];
  note?: string;
  local?: boolean;
};

/** Detect live runtime groups that look like stale re-registrations. */
export function findDuplicateMachineGroups(runtimes: AgentRuntime[]) {
  const groups = new Map<string, AgentRuntime[]>();
  for (const runtime of runtimes) {
    if (runtime.provider === "qoder_cloud") continue;
    const key = machineKey(runtime);
    const list = groups.get(key);
    if (list) list.push(runtime);
    else groups.set(key, [runtime]);
  }
  const byName = new Map<string, { key: string; rows: AgentRuntime[] }[]>();
  for (const [key, rows] of groups) {
    const name = machineName(rows);
    const bucket = byName.get(name) ?? [];
    bucket.push({ key, rows });
    byName.set(name, bucket);
  }
  const duplicates: {
    machineName: string;
    onlineKeys: string[];
    offlineKeys: string[];
    offlineDaemonIds: string[];
    offlineRuntimeIds: string[];
  }[] = [];
  for (const [name, items] of byName) {
    if (items.length < 2) continue;
    const online = items.filter((item) =>
      item.rows.some((r) => r.status === "online"),
    );
    const offline = items.filter(
      (item) => !item.rows.some((r) => r.status === "online"),
    );
    if (!online.length || !offline.length) continue;
    duplicates.push({
      machineName: name,
      onlineKeys: online.map((item) => item.key),
      offlineKeys: offline.map((item) => item.key),
      offlineDaemonIds: offline
        .map((item) => item.rows[0]?.daemon_id)
        .filter((id): id is string => !!id),
      offlineRuntimeIds: offline.flatMap((item) => item.rows.map((r) => r.id)),
    });
  }
  return duplicates;
}

export function buildDaemonRegistrations(
  runtimes: AgentRuntime[],
  currentDaemonId?: string | null,
): DaemonRegistration[] {
  const groups = new Map<string, AgentRuntime[]>();
  for (const runtime of runtimes) {
    if (runtime.provider === "qoder_cloud") continue;
    const key = machineKey(runtime);
    const list = groups.get(key);
    if (list) list.push(runtime);
    else groups.set(key, [runtime]);
  }
  const duplicates = findDuplicateMachineGroups(runtimes);
  const staleKeys = new Set(duplicates.flatMap((item) => item.offlineKeys));
  return [...groups].map(([key, rows]) => {
    const online = rows.some((r) => r.status === "online");
    const daemonId = rows[0].daemon_id || key;
    const local = !!currentDaemonId && daemonId === currentDaemonId;
    const status: DaemonRegistrationStatus = online
      ? "online"
      : staleKeys.has(key)
        ? "stale"
        : "offline";
    const created = rows
      .map((r) => r.created_at)
      .filter(Boolean)
      .sort()[0];
    const seen = rows
      .map((r) => r.last_seen_at || r.updated_at)
      .filter(Boolean)
      .sort()
      .at(-1);
    return {
      id: key,
      daemonId,
      machineName: machineName(rows),
      deviceInfo: rows[0].device_info || "未上报",
      status,
      registeredAt: created || "—",
      lastSeenAt: seen || "—",
      harnessCount: rows.length,
      runtimeIds: rows.map((r) => r.id),
      local,
      note: local
        ? "当前本机守护进程"
        : status === "stale"
          ? "同名机器已有在线注册，此记录可能是拉代码 / 切分支后留下的旧进程"
          : undefined,
    };
  });
}

export function staleRegistrations(rows: DaemonRegistration[]) {
  return rows.filter((row) => row.status === "stale");
}

function activeAgentIdsFromError(error: unknown): string[] | undefined {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object")
    return undefined;
  const agents = (error.body as { active_agents?: unknown }).active_agents;
  if (!Array.isArray(agents)) return undefined;
  return agents
    .map((agent) =>
      agent && typeof agent === "object" && typeof (agent as { id?: unknown }).id === "string"
        ? (agent as { id: string }).id
        : null,
    )
    .filter((id): id is string => !!id);
}

/** Delete one runtime; confirm unbind when agents are still bound. */
export async function deleteRuntimeRegistration(runtimeId: string) {
  try {
    await teamApi.deleteRuntime(runtimeId);
    return { runtimeId, unbound: 0 };
  } catch (error) {
    const code = errorCode(error);
    if (
      code !== "runtime_has_active_agents" &&
      !(error instanceof ApiError && error.status === 409)
    ) {
      throw error;
    }
    const agentIds = activeAgentIdsFromError(error) ?? [];
    const result = await teamApi.unbindAgentsAndDeleteRuntime(runtimeId, agentIds);
    return {
      runtimeId,
      unbound: result.agents_unbound ?? result.agents_archived ?? agentIds.length,
    };
  }
}

export async function unregisterDaemonRuntimes(runtimeIds: string[]) {
  const results = [];
  for (const runtimeId of [...new Set(runtimeIds)]) {
    results.push(await deleteRuntimeRegistration(runtimeId));
  }
  return {
    deleted: results.length,
    unbound: results.reduce((sum, row) => sum + row.unbound, 0),
  };
}

export const daemonStatusLabel: Record<DaemonRegistrationStatus, string> = {
  online: "在线",
  offline: "离线",
  stale: "失效重复",
};
