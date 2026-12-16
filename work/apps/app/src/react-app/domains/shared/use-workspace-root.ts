/** @jsxImportSource react */
import { useEffect, useState } from "react";

import { readActiveWorkspaceId } from "../../shell/session-memory";
import { useOpenworkStore } from "../../kernel/store";
import { selectActiveWorkspace } from "../../kernel/selectors";
import { workspaceBootstrap } from "@/app/lib/desktop";
import { requestEngineReload, type EngineReloadMode } from "../../kernel/engine-reload";

/**
 * Reload the active workspace's engine so newly written SKILL.md / mcp.json /
 * provider config become visible to the running session (slash menu, skill
 * picker, model list). No-op when no local workspace / server is available.
 *
 * Routes through the unified reload coordinator (see kernel/engine-reload.ts):
 * when the active workspace has a session running, a reload would interrupt it,
 * so `mode` controls the behavior — "prompt" (default) asks the user, "defer"
 * silently waits for idle, "force" reloads immediately.
 */
export async function reloadActiveWorkspaceEngine(opts?: { mode?: EngineReloadMode }): Promise<void> {
  try {
    const state = useOpenworkStore.getState();
    const active = selectActiveWorkspace(state) ?? state.workspaces.find((w) => (w.path ?? "").trim());
    const workspaceId = active?.id?.trim();
    if (!workspaceId) return;
    await requestEngineReload(workspaceId, opts);
  } catch {
    /* best-effort */
  }
}

type WorkspaceLike = { id?: string; path?: string; workspaceType?: "local" | "remote" };

export function localWorkspaceRoot(
  active: WorkspaceLike | null | undefined,
  workspaces: WorkspaceLike[],
): string {
  if (active) {
    return active.workspaceType === "local" ? active.path?.trim() ?? "" : "";
  }
  const firstLocal = workspaces.find(
    (workspace) => workspace.workspaceType !== "remote" && workspace.path?.trim(),
  );
  return firstLocal?.path?.trim() ?? "";
}

function pathFromStore(): string {
  const state = useOpenworkStore.getState();
  const active = selectActiveWorkspace(state);
  return localWorkspaceRoot(active, state.workspaces);
}

/**
 * Non-hook resolver for the active workspace local path. Usable at call time
 * (e.g. on submit). Prefers the global store (populated by the session route);
 * falls back to the desktop workspaceBootstrap() list. Returns "" when no local
 * workspace is available.
 */
export async function resolveActiveWorkspaceRoot(): Promise<string> {
  const fromStore = pathFromStore();
  if (fromStore) return fromStore;
  try {
    const result = (await workspaceBootstrap()) as { workspaces?: WorkspaceLike[]; activeId?: string | null } | null;
    const workspaces = Array.isArray(result?.workspaces) ? result.workspaces : [];
    const activeId = readActiveWorkspaceId() || result?.activeId || "";
    const byId = activeId ? workspaces.find((w) => w.id === activeId) : null;
    return localWorkspaceRoot(byId, workspaces);
  } catch {
    return "";
  }
}

/**
 * Resolve the active workspace's local directory for engine writes (SKILL.md,
 * mcp.json, providers) from the module pages, which live OUTSIDE the session
 * route. Reads the global store first (kept in sync by the session route), then
 * falls back to the desktop workspace list.
 */
export function useActiveWorkspaceRoot(): string {
  // Reactively track the store so the value appears as soon as the session
  // route publishes it.
  const storeWorkspace = useOpenworkStore(selectActiveWorkspace);
  const storeWorkspaces = useOpenworkStore((s) => s.workspaces);
  const [root, setRoot] = useState("");

  useEffect(() => {
    let active = true;
    const immediate = pathFromStore();
    if (immediate) {
      setRoot(immediate);
      return;
    }
    void resolveActiveWorkspaceRoot().then((value) => {
      if (active) setRoot(value);
    });
    return () => {
      active = false;
    };
  }, [storeWorkspace?.id, storeWorkspaces]);

  return root;
}
