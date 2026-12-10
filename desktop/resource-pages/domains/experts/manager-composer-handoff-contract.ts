export const MANAGER_HANDOFF_NAVIGATION_STATE_KEY = "mobileworkManagerHandoffRequestId";

export const MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY =
  "mobilework.pendingManagerComposerHandoff";

const LEGACY_STORAGE_KEYS: readonly string[] = [
  "mobilework.pendingExpertManagerDraft",
  "mobilework.pendingMobileWorkSkillCreatorDraft",
  "mobilework.pendingSkillManagerDraft",
  "mobilework.pendingSkillCreatorDraft",
];

export type ManagerComposerHandoffAction =
  | "create-automation"
  | "create-skill"
  | "create-expert"
  | "create-team"
  | "edit-expert"
  | "edit-team";

export type ManagerComposerHandoff = {
  requestId: string;
  workspaceId: string;
  action: ManagerComposerHandoffAction;
  skillId: "mobilework-skill-creator" | "mobilework-expert-manager" | null;
  prompt: string;
};

export type ManagerHandoffRouteContext = {
  workspaceId: string;
  sessionId: string | null;
  navigationState: unknown;
};

function isManagerComposerHandoffAction(
  value: unknown,
): value is ManagerComposerHandoffAction {
  return value === "create-automation" || value === "create-skill"
    || value === "create-expert"
    || value === "create-team"
    || value === "edit-expert"
    || value === "edit-team";
}

export function parseManagerComposerHandoff(value: unknown): ManagerComposerHandoff | null {
  if (!value || typeof value !== "object") return null;
  const requestId = Reflect.get(value, "requestId");
  const workspaceId = Reflect.get(value, "workspaceId");
  const action = Reflect.get(value, "action");
  const skillId = Reflect.get(value, "skillId");
  const prompt = Reflect.get(value, "prompt");
  if (typeof requestId !== "string" || !requestId.trim()) return null;
  if (typeof workspaceId !== "string" || !workspaceId.trim()) return null;
  if (!isManagerComposerHandoffAction(action)) return null;
  if (
    !(action === "create-automation" && skillId === null)
    && skillId !== "mobilework-skill-creator"
    && skillId !== "mobilework-expert-manager"
  ) {
    return null;
  }
  if (typeof prompt !== "string" || !prompt.trim()) return null;
  return {
    requestId: requestId.trim(),
    workspaceId: workspaceId.trim(),
    action,
    skillId,
    prompt,
  };
}

function clearStorageKey(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function clearManagerComposerHandoffStorage(storage: Storage): void {
  clearStorageKey(storage, MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY);
  for (const key of LEGACY_STORAGE_KEYS) clearStorageKey(storage, key);
}

export function stageManagerComposerHandoffInStorage(
  storage: Storage,
  handoff: ManagerComposerHandoff,
): ManagerComposerHandoff {
  const parsed = parseManagerComposerHandoff(handoff);
  if (!parsed) throw new Error("Invalid manager composer handoff");
  clearManagerComposerHandoffStorage(storage);
  storage.setItem(
    MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY,
    JSON.stringify(parsed),
  );
  return parsed;
}

export function peekManagerComposerHandoffInStorage(
  storage: Storage,
): ManagerComposerHandoff | null {
  try {
    const raw = storage.getItem(MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY);
    if (!raw) {
      for (const key of LEGACY_STORAGE_KEYS) clearStorageKey(storage, key);
      return null;
    }
    const parsed = parseManagerComposerHandoff(JSON.parse(raw));
    if (parsed) return parsed;
  } catch {
    /* clear malformed handoff below */
  }
  clearManagerComposerHandoffStorage(storage);
  return null;
}

export function consumeManagerComposerHandoffInStorage(
  storage: Storage,
  requestId: string,
): ManagerComposerHandoff | null {
  const pending = peekManagerComposerHandoffInStorage(storage);
  if (!pending || pending.requestId !== requestId) return null;
  clearManagerComposerHandoffStorage(storage);
  return pending;
}

export function createManagerHandoffRequestIdWith(
  randomUuid: () => string,
): string {
  return randomUuid();
}

export function managerHandoffNavigationState(
  handoff: ManagerComposerHandoff,
): Record<typeof MANAGER_HANDOFF_NAVIGATION_STATE_KEY, string> {
  return {
    [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: handoff.requestId,
  };
}

export function managerHandoffNavigationRequestId(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const value = Reflect.get(state, MANAGER_HANDOFF_NAVIGATION_STATE_KEY);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function managerHandoffMatchesRoute(
  handoff: ManagerComposerHandoff,
  context: ManagerHandoffRouteContext,
): boolean {
  return handoff.requestId === managerHandoffNavigationRequestId(context.navigationState)
    && handoff.workspaceId === context.workspaceId.trim()
    && context.sessionId === null;
}

export function formatManagerComposerHandoff(
  handoff: ManagerComposerHandoff,
): string {
  return handoff.skillId ? `[skill ${handoff.skillId}] ${handoff.prompt}` : handoff.prompt;
}
