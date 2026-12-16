import { t } from "@/i18n";
import { normalizeDirectoryPath } from "@/app/utils";
import type { WorkspaceDisplay, WorkspaceSessionGroup } from "@/app/types";
import type { WorkspaceInfo } from "@/app/lib/desktop";
import type { OpenworkWorkspaceInfo } from "@/app/lib/openwork-server";
import { isHiddenMemorySession } from "../domains/settings/mobilework/lib/conversation-memory";

// session-route 的工作区工具簇:RouteWorkspace 类型、桌面/服务器工作区列表的
// 合并与排序、会话分组、展示名/导出文件名。从 session-route.tsx 逐字搬出
// (零行为变化)。
export type RouteWorkspace = OpenworkWorkspaceInfo & {
  displayNameResolved: string;
};
export function mapDesktopWorkspace(workspace: WorkspaceInfo): RouteWorkspace {
  return {
    ...workspace,
    displayNameResolved:
      workspace.displayName?.trim() ||
      workspace.name?.trim() ||
      workspace.path?.trim() ||
      t("session.workspace_fallback"),
  };
}
// SSOT:名称提取收敛到 domains/workspace 的 workspaceNameFromPath,
// 此处保留 folderNameFromPath 别名(既有 import 不动)。
export { workspaceNameFromPath as folderNameFromPath } from "../domains/workspace/workspace-name-validator";
export function workspaceLabel(workspace: OpenworkWorkspaceInfo) {
  return (
    workspace.displayName?.trim() ||
    workspace.openworkWorkspaceName?.trim() ||
    workspace.name?.trim() ||
    workspace.path?.trim() ||
    t("session.workspace_fallback")
  );
}

export function workspaceExportFilename(workspace: OpenworkWorkspaceInfo) {
  const slug = workspaceLabel(workspace).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug || "workspace"}-openwork-export.json`;
}

export function downloadWorkspaceJson(filename: string, payload: unknown) {
  if (typeof document === "undefined") return;
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
export const emptyWorkspaceDisplay: WorkspaceDisplay = {
  id: "",
  name: "",
  path: "",
  preset: "default",
  workspaceType: "local",
};
export function mergeRouteWorkspaces(
  serverWorkspaces: OpenworkWorkspaceInfo[],
  desktopWorkspaces: RouteWorkspace[],
): RouteWorkspace[] {
  const desktopById = new Map(desktopWorkspaces.map((workspace) => [workspace.id, workspace]));
  const desktopByPath = new Map(
    desktopWorkspaces.flatMap((workspace) => {
      const path = normalizeDirectoryPath(workspace.path ?? "");
      return path ? [[path, workspace] as const] : [];
    }),
  );

  // If a server workspace's id matches a desktop workspace marked as remote,
  // skip the server's view entirely. The local MobileWork server may have stale
  // registrations from earlier (buggy) activate calls that show up here as
  // `workspaceType: "local"`, which would otherwise clobber the desktop's
  // remote routing fields and send workspace-scoped requests back to the
  // local server.
  const remoteDesktopIds = new Set(
    desktopWorkspaces.flatMap((workspace) => workspace.workspaceType === "remote" ? [workspace.id] : []),
  );
  const filteredServer = serverWorkspaces.filter((workspace) => !remoteDesktopIds.has(workspace.id));

  const mergedServer = filteredServer.map((workspace) => {
    const match =
      desktopById.get(workspace.id) ??
      desktopByPath.get(normalizeDirectoryPath(workspace.path ?? ""));
    // For local workspaces, prefer the server's view (which knows things like
    // `path` and per-workspace runtime fields) and only fall back to the
    // desktop's display name when the server doesn't provide one.
    const merged = match
      ? {
          ...workspace,
          displayName: workspace.displayName?.trim()
            ? workspace.displayName
            : match.displayName,
          name: match.name?.trim() ? match.name : workspace.name,
        }
      : workspace;
    return {
      ...merged,
      displayNameResolved: workspaceLabel(merged),
    };
  });

  const mergedIds = new Set(mergedServer.map((workspace) => workspace.id));
  const mergedPaths = new Set(
    mergedServer.flatMap((workspace) => {
      const path = normalizeDirectoryPath(workspace.path ?? "");
      return path ? [path] : [];
    }),
  );

  const missingDesktop = desktopWorkspaces.filter((workspace) => {
    if (mergedIds.has(workspace.id)) return false;
    const normalizedPath = normalizeDirectoryPath(workspace.path ?? "");
    if (normalizedPath && mergedPaths.has(normalizedPath)) return false;
    return true;
  });

  return [...mergedServer, ...missingDesktop];
}
export function orderRouteWorkspaces(workspaces: RouteWorkspace[], orderIds: string[]): RouteWorkspace[] {
  if (orderIds.length === 0) return workspaces;

  const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const ordered: RouteWorkspace[] = [];
  const usedIds = new Set<string>();

  for (const id of orderIds) {
    const workspace = workspaceById.get(id);
    if (!workspace || usedIds.has(id)) continue;
    ordered.push(workspace);
    usedIds.add(id);
  }

  for (const workspace of workspaces) {
    if (usedIds.has(workspace.id)) continue;
    ordered.push(workspace);
  }

  return ordered;
}
export function toSessionGroups(
  workspaces: RouteWorkspace[],
  sessionsByWorkspaceId: Record<string, any[]>,
  errorsByWorkspaceId: Record<string, string | null>,
  loadingWorkspaceIds: Set<string>,
): WorkspaceSessionGroup[] {
  return workspaces.map((workspace) => ({
    workspace,
    // 记忆生成用的临时会话是实现细节,不该出现在任务列表里。它在生成期间(一次 LLM
    // 调用,可能数秒)真实存在于服务端并经 SSE 推进来;生成结束会被删除,但中途关应用
    // 或删除失败时会残留。引擎自己还会在用户会话下建「会话笔记/跨会话记忆」子会话,
    // 它们是同一类内部实现细节。isHiddenMemorySession 取「服务端 metadata 标记 ∪
    // 持久化 ephemeral id 名单 ∪ 引擎自建记忆子会话(标题+parentID)」的并集(见
    // conversation-memory),覆盖新旧残留与两类来源。
    // 放在这个汇聚点过滤,可同时覆盖「工作任务」与「工作空间」两处列表。
    sessions: (sessionsByWorkspaceId[workspace.id] ?? []).filter(
      (session: any) => !isHiddenMemorySession(session),
    ) as WorkspaceSessionGroup["sessions"],
    status: loadingWorkspaceIds.has(workspace.id)
      ? "loading"
      : errorsByWorkspaceId[workspace.id]
        ? "error"
        : "ready",
    error: errorsByWorkspaceId[workspace.id],
  }));
}

// P2(A3):refreshRouteState 的选中回退链单一口径 —— URL 选中 → localStorage
// 最后活跃 → server activeId → 列表首项。桌面登记表 selectedId 已从链上删除
// (登记表不再是选中事实源;P2 Step 2 停写后它将整体退役)。URL/localStorage
// 两环校验 id 必须仍在列表中;server activeId 与首项保持原语义不做成员校验。
export function resolveRouteSelectedWorkspaceId({
  routeWorkspaceId,
  storedActiveId,
  serverActiveId,
  workspaces,
}: {
  routeWorkspaceId: string | null | undefined;
  storedActiveId: string | null | undefined;
  serverActiveId: string | null | undefined;
  workspaces: ReadonlyArray<{ id: string }>;
}): string {
  if (routeWorkspaceId && workspaces.some((workspace) => workspace.id === routeWorkspaceId)) {
    return routeWorkspaceId;
  }
  if (storedActiveId && workspaces.some((workspace) => workspace.id === storedActiveId)) {
    return storedActiveId;
  }
  return serverActiveId?.trim() || workspaces[0]?.id || "";
}

// P3c(Slice 1):refreshRouteState 的纯数据流段 —— 工作区列表合并 + 会话缓存合并 +
// 已加载记账派生,零 IO(连接解析 / listWorkspaces / localStorage 读写都留在调用方)。
// 输入是 state 快照,输出 next 状态;从 session-route.tsx refreshRouteState 逐字搬出
// (零行为变化),错误剪枝见下方 pruneRouteWorkspaceErrors。
export function buildRouteRefreshSnapshot({
  serverWorkspaces,
  serverActiveId,
  desktopWorkspaces,
  workspaceOrderIds,
  loadedWorkspaceIds,
  sessionsByWorkspaceId,
  routeWorkspaceId,
  storedActiveId,
  selectedSessionId,
}: {
  serverWorkspaces: OpenworkWorkspaceInfo[];
  serverActiveId: string | null | undefined;
  desktopWorkspaces: RouteWorkspace[];
  workspaceOrderIds: string[];
  loadedWorkspaceIds: ReadonlySet<string>;
  sessionsByWorkspaceId: Record<string, any[]>;
  routeWorkspaceId: string | null | undefined;
  storedActiveId: string | null | undefined;
  selectedSessionId: string | null | undefined;
}): {
  nextWorkspaces: RouteWorkspace[];
  nextWorkspaceId: string;
  nextSessionsByWorkspaceId: Record<string, any[]>;
  retryingWorkspaceIds: string[];
  workspacesToLoad: RouteWorkspace[];
} {
  const nextWorkspaces = orderRouteWorkspaces(
    // P2(A3):桌面登记表条目恒空,mergeRouteWorkspaces 在此退化为「server 列表 +
    // displayNameResolved 派生」。保留调用形态,Step 2 停写登记表后再收敛。
    mergeRouteWorkspaces(serverWorkspaces, desktopWorkspaces),
    workspaceOrderIds,
  );

  // Preserve any sessions we already have cached so switching routes
  // doesn't erase the sidebar while we refetch.
  // 「已加载」以 fetchOnce 的成功记账为准(见 loadedWorkspaceIdsRef 声明处注释),
  // 不从 sessionsByWorkspaceIdRef 的 key 派生 —— 失败/未加载的工作区必须留在
  // workspacesToLoad 里,后续 refresh 才能真实重拉。
  const alreadyLoadedWorkspaceIds = new Set(loadedWorkspaceIds);
  const cachedEntries = nextWorkspaces.map((workspace) => ({
    workspaceId: workspace.id,
    sessions: sessionsByWorkspaceId[workspace.id] ?? [],
  }));
  // Prefer, in order: the URL-selected workspace (if it owns the session),
  // the user's last-active workspace from localStorage, the server's
  // activeId, then the first known workspace.(P2 A3:桌面登记表 selectedId
  // 已从回退链删除,登记表不再参与选中判定。)
  let nextWorkspaceId = resolveRouteSelectedWorkspaceId({
    routeWorkspaceId,
    storedActiveId,
    serverActiveId,
    workspaces: nextWorkspaces,
  });
  if (selectedSessionId) {
    const match = cachedEntries.find((entry) =>
      entry.sessions.some((session: any) => session?.id === selectedSessionId),
    );
    if (match?.workspaceId) nextWorkspaceId = match.workspaceId;
  }

  return {
    nextWorkspaces,
    nextWorkspaceId,
    nextSessionsByWorkspaceId: Object.fromEntries(cachedEntries.map((entry) => [entry.workspaceId, entry.sessions])),
    retryingWorkspaceIds: cachedEntries.flatMap((entry) =>
      entry.sessions.length === 0 &&
      (entry.workspaceId === nextWorkspaceId || !alreadyLoadedWorkspaceIds.has(entry.workspaceId))
        ? [entry.workspaceId]
        : [],
    ),
    workspacesToLoad: nextWorkspaces.filter(
      (workspace) => workspace.id === nextWorkspaceId || !alreadyLoadedWorkspaceIds.has(workspace.id),
    ),
  };
}

// errors 记账随新列表剪枝:离开列表的工作区错误一并丢弃,仍在列表的保留旧值。
// 从 refreshRouteState 的 setErrorsByWorkspaceId 函数式更新里逐字提出(零行为变化),
// 调用方仍须在函数式 setter 内调用,以保证读到的是最新 previous。
export function pruneRouteWorkspaceErrors(
  previous: Record<string, string | null>,
  workspaces: ReadonlyArray<{ id: string }>,
): Record<string, string | null> {
  const next: Record<string, string | null> = {};
  for (const workspace of workspaces) {
    next[workspace.id] = previous[workspace.id] ?? null;
  }
  return next;
}
