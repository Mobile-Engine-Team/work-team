/**
 * Thin localStorage wrapper for the React shell's "remember what the user had
 * open" behavior. Keys mirror those the Solid app used so users don't lose
 * their spot when switching between shells during the port.
 */

const ACTIVE_WORKSPACE_KEY = "openwork.react.activeWorkspace";
const SESSION_BY_WORKSPACE_KEY = "openwork.react.sessionByWorkspace";
const WORKSPACE_ORDER_KEY = "openwork.react.workspaceOrder";
const DEFAULT_WORKSPACE_KEY = "openwork.react.defaultWorkspace";
/** Navigation latch: user is on the new-task homepage. Cleared when opening a session so boot can restore the last task. */
const NEW_TASK_DRAFT_WORKSPACE_KEY = "openwork.react.newTaskDraftWorkspace";
/** Last workspace chosen on the new-task homepage. Survives switching tasks/pages and a successful first send. */
const NEW_TASK_HOMEPAGE_WORKSPACE_KEY = "openwork.react.newTaskHomepageWorkspace";

function safeGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null || value === "") {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors (quota, privacy modes, etc.)
  }
}

export function readActiveWorkspaceId(): string | null {
  const value = safeGet(ACTIVE_WORKSPACE_KEY);
  return value?.trim() || null;
}

export function writeActiveWorkspaceId(id: string | null): void {
  safeSet(ACTIVE_WORKSPACE_KEY, id?.trim() || null);
}

export function readWorkspaceOrderIds(): string[] {
  const raw = safeGet(WORKSPACE_ORDER_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((value) => {
      const trimmed = typeof value === "string" ? value.trim() : "";
      return trimmed ? [trimmed] : [];
    });
  } catch {
    return [];
  }
}

export function writeWorkspaceOrderIds(ids: string[]): void {
  const normalized = ids.flatMap((id) => {
    const trimmed = id.trim();
    return trimmed ? [trimmed] : [];
  });
  safeSet(WORKSPACE_ORDER_KEY, normalized.length ? JSON.stringify(normalized) : null);
}

export function readDefaultWorkspaceId(): string | null {
  const value = safeGet(DEFAULT_WORKSPACE_KEY);
  return value?.trim() || null;
}

export function writeDefaultWorkspaceId(id: string | null): void {
  safeSet(DEFAULT_WORKSPACE_KEY, id?.trim() || null);
}

export function readNewTaskDraftWorkspaceId(): string | null {
  const value = safeGet(NEW_TASK_DRAFT_WORKSPACE_KEY);
  return value?.trim() || null;
}

export function writeNewTaskDraftWorkspaceId(id: string | null): void {
  safeSet(NEW_TASK_DRAFT_WORKSPACE_KEY, id?.trim() || null);
}

export function readNewTaskHomepageWorkspaceId(): string | null {
  const value = safeGet(NEW_TASK_HOMEPAGE_WORKSPACE_KEY);
  return value?.trim() || null;
}

export function writeNewTaskHomepageWorkspaceId(id: string | null): void {
  safeSet(NEW_TASK_HOMEPAGE_WORKSPACE_KEY, id?.trim() || null);
}

type SessionByWorkspace = Record<string, string>;

function readSessionByWorkspaceMap(): SessionByWorkspace {
  const raw = safeGet(SESSION_BY_WORKSPACE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const result: SessionByWorkspace = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof key === "string" && typeof value === "string") {
          result[key] = value;
        }
      }
      return result;
    }
  } catch {
    // ignore malformed payload
  }
  return {};
}

export function readLastSessionFor(workspaceId: string): string | null {
  const id = workspaceId?.trim();
  if (!id) return null;
  return readSessionByWorkspaceMap()[id] ?? null;
}

/**
 * 新建任务页新手指引是否允许改侧栏/窗宽。
 * 与 session-route「无 sessionId 时恢复上次会话」同口径：若即将 restore，
 * 禁止指引把折叠侧栏打开（冷启动会先闪新建任务页再进会话）。
 */
export type NewTaskGuideChromeGate = "pending" | "blocked" | "allowed";

export function resolveNewTaskGuideChromeGate(input: {
  loading: boolean;
  selectedSessionId: string | null | undefined;
  selectedWorkspaceId: string | null | undefined;
  creatingWorkspace: boolean;
  pendingOpenSession: boolean;
  pendingNewTaskDraft: boolean;
  newTaskDraftWorkspaceId: string | null | undefined;
  sessionIds: ReadonlyArray<string>;
  /** 专家/技能 handoff 等：与 restore effect 一样留在新建任务 */
  preferNewTaskDraft: boolean;
}): NewTaskGuideChromeGate {
  if (input.loading || input.creatingWorkspace || input.pendingOpenSession) {
    return "pending";
  }
  if (input.selectedSessionId) {
    return "blocked";
  }
  if (input.pendingNewTaskDraft || input.preferNewTaskDraft) {
    return "allowed";
  }
  const workspaceId = input.selectedWorkspaceId?.trim() || "";
  if (!workspaceId) {
    return "pending";
  }
  if (input.newTaskDraftWorkspaceId === workspaceId) {
    return "allowed";
  }
  const remembered = readLastSessionFor(workspaceId);
  if (!remembered) {
    return "allowed";
  }
  if (!input.sessionIds.includes(remembered)) {
    return "allowed";
  }
  // restore effect 会 navigate 到 remembered —— 指引不得先展开侧栏。
  return "blocked";
}

export function writeLastSessionFor(workspaceId: string, sessionId: string | null): void {
  const wsId = workspaceId?.trim();
  if (!wsId) return;
  const map = readSessionByWorkspaceMap();
  const normalized = sessionId?.trim() || "";
  if (!normalized) {
    if (!(wsId in map)) return;
    delete map[wsId];
  } else {
    if (map[wsId] === normalized) return;
    map[wsId] = normalized;
  }
  safeSet(SESSION_BY_WORKSPACE_KEY, Object.keys(map).length ? JSON.stringify(map) : null);
}

export function forgetWorkspaceMemory(workspaceId: string): void {
  const wsId = workspaceId?.trim();
  if (!wsId) return;
  const map = readSessionByWorkspaceMap();
  if (wsId in map) {
    delete map[wsId];
    safeSet(SESSION_BY_WORKSPACE_KEY, Object.keys(map).length ? JSON.stringify(map) : null);
  }
  const active = readActiveWorkspaceId();
  if (active === wsId) writeActiveWorkspaceId(null);
  if (readNewTaskDraftWorkspaceId() === wsId) writeNewTaskDraftWorkspaceId(null);
  if (readNewTaskHomepageWorkspaceId() === wsId) writeNewTaskHomepageWorkspaceId(null);
  const workspaceOrderIds = readWorkspaceOrderIds();
  if (workspaceOrderIds.includes(wsId)) {
    writeWorkspaceOrderIds(workspaceOrderIds.filter((id) => id !== wsId));
  }
  // If the default workspace is being removed, clear it so the next
  // available workspace becomes the default on the next route refresh.
  const defaultWs = readDefaultWorkspaceId();
  if (defaultWs === wsId) writeDefaultWorkspaceId(null);
}
