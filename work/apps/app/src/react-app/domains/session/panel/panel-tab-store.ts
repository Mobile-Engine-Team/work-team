import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { OpenTarget } from "../artifacts/open-target";

export const PERSISTED_PANEL_TAB_STORE_KEY = "openwork:panel-tabs:v2";

const MAX_PENDING_BROWSER_PUSHES = 8;

export type PanelTabType = "browser";

export type BrowserPanelTab = {
  id: string;
  type: "browser";
  label: string;
  url: string;
  favicon: string | null;
  status: "loading" | "ready";
  canGoBack: boolean;
  canGoForward: boolean;
};

export type PanelTab = BrowserPanelTab;

/**
 * Renderer display ownership. This is deliberately distinct from the gateway's
 * authorization scope even though both IPC shapes currently use scope* names.
 */
export type BrowserPanelScope = Readonly<{
  projectId: string;
  displayRootSessionId: string;
}>;

export type SessionPanelState = {
  tabs: PanelTab[];
  activeTabId: string | null;
};

export type BrowserScopedPanelState = SessionPanelState & {
  projectId: string;
  displayRootSessionId: string;
  stateRevision: number;
};

export type BrowserActiveProjection = BrowserPanelScope & {
  activationRevision: number;
};

/** Structural copy of BrowserStatePayload to avoid a type cycle through desktop.ts. */
export type BrowserStateSnapshot = {
  activeTabId: string | null;
  tabs: BrowserPanelTab[];
  scopeProjectId: string | null;
  scopeSessionId: string | null;
  activationRevision: number;
  stateRevision: number;
};

type NormalizedBrowserStateSnapshot = {
  scope: BrowserPanelScope | null;
  activationRevision: number;
  stateRevision: number;
  tabs: BrowserPanelTab[];
  activeTabId: string | null;
};

type PersistedPanelTabRef = {
  id: string;
  type: PanelTabType;
};

type PersistedBrowserScopeState = {
  projectId: string;
  displayRootSessionId: string;
  tabs: PersistedPanelTabRef[];
  activeTabId: string | null;
};

type PersistedPanelTabStore = {
  browserScopes?: Record<string, PersistedBrowserScopeState>;
};

export type SyncBrowserTabsOptions = {
  /** Force Electron's active browser tab to become the panel active tab. */
  followElectronActive?: boolean;
};

export type PanelTabStore = {
  browserScopes: Record<string, BrowserScopedPanelState>;
  transcriptArtifactTargets: Record<string, OpenTarget[]>;
  desiredBrowserScope: BrowserPanelScope | null;
  activeBrowserProjection: BrowserActiveProjection | null;
  browserActivationBarrierRevision: number;
  pendingBrowserPushes: Record<string, NormalizedBrowserStateSnapshot>;
  beginBrowserActivation: (scope: BrowserPanelScope | null) => void;
  commitBrowserActivation: (
    scope: BrowserPanelScope | null,
    snapshot: BrowserStateSnapshot,
    options?: SyncBrowserTabsOptions,
  ) => boolean;
  receiveBrowserStatePush: (snapshot: BrowserStateSnapshot) => boolean;
  applyBrowserScopeRead: (
    scope: BrowserPanelScope,
    snapshot: BrowserStateSnapshot,
    options?: SyncBrowserTabsOptions,
  ) => boolean;
  openTab: (scope: BrowserPanelScope, tab: PanelTab) => void;
  closeTab: (scope: BrowserPanelScope, tabId: string) => void;
  selectTab: (scope: BrowserPanelScope, tabId: string) => void;
  reorderTabs: (scope: BrowserPanelScope, tabIds: string[]) => void;
  syncTranscriptArtifacts: (sessionId: string, targets: OpenTarget[]) => void;
  clearSession: (sessionId: string, projectId?: string) => void;
  resetBrowserRuntimeState: () => void;
};

const EMPTY_SESSION: SessionPanelState = Object.freeze({
  tabs: [],
  activeTabId: null,
});

function normalizeScopePart(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeBrowserPanelScope(
  value: BrowserPanelScope | null | undefined,
): BrowserPanelScope | null {
  if (!value) return null;
  const projectId = normalizeScopePart(value.projectId);
  const displayRootSessionId = normalizeScopePart(value.displayRootSessionId);
  return projectId && displayRootSessionId
    ? Object.freeze({ projectId, displayRootSessionId })
    : null;
}

export function browserPanelScopeKey(scope: BrowserPanelScope): string {
  return JSON.stringify([scope.projectId, scope.displayRootSessionId]);
}

export function sameBrowserPanelScope(
  left: BrowserPanelScope | null | undefined,
  right: BrowserPanelScope | null | undefined,
) {
  return left === right || Boolean(
    left &&
    right &&
    left.projectId === right.projectId &&
    left.displayRootSessionId === right.displayRootSessionId,
  );
}

export function browserPanelScopeToIpc(scope: BrowserPanelScope) {
  return {
    scopeProjectId: scope.projectId,
    scopeSessionId: scope.displayRootSessionId,
  };
}

function isSafeRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function normalizeBrowserStateSnapshot(
  snapshot: BrowserStateSnapshot,
): NormalizedBrowserStateSnapshot | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  if (!isSafeRevision(snapshot.activationRevision) || !isSafeRevision(snapshot.stateRevision)) {
    return null;
  }

  const projectId = normalizeScopePart(snapshot.scopeProjectId);
  const displayRootSessionId = normalizeScopePart(snapshot.scopeSessionId);
  const hasProject = projectId.length > 0;
  const hasSession = displayRootSessionId.length > 0;
  if (hasProject !== hasSession) return null;

  const scope = hasProject
    ? Object.freeze({ projectId, displayRootSessionId })
    : null;
  if (!scope && (snapshot.scopeProjectId !== null || snapshot.scopeSessionId !== null)) {
    return null;
  }

  if (!Array.isArray(snapshot.tabs)) return null;
  if (snapshot.activeTabId !== null && typeof snapshot.activeTabId !== "string") return null;
  const tabs = snapshot.tabs;
  const requestedActiveTabId = snapshot.activeTabId;
  const activeTabId = requestedActiveTabId && tabs.some((tab) => tab.id === requestedActiveTabId)
    ? requestedActiveTabId
    : tabs[0]?.id ?? null;

  return {
    scope,
    activationRevision: snapshot.activationRevision,
    stateRevision: snapshot.stateRevision,
    tabs,
    activeTabId,
  };
}

function getWritableScope(
  state: Pick<PanelTabStore, "browserScopes">,
  scope: BrowserPanelScope,
): BrowserScopedPanelState {
  return state.browserScopes[browserPanelScopeKey(scope)] ?? {
    projectId: scope.projectId,
    displayRootSessionId: scope.displayRootSessionId,
    stateRevision: -1,
    tabs: [],
    activeTabId: null,
  };
}

function updateBrowserScope(
  state: Pick<PanelTabStore, "browserScopes">,
  scope: BrowserPanelScope,
  scopedState: BrowserScopedPanelState,
) {
  return {
    browserScopes: {
      ...state.browserScopes,
      [browserPanelScopeKey(scope)]: scopedState,
    },
  };
}

function isSameTranscriptArtifactTargets(left: OpenTarget[], right: OpenTarget[]) {
  return (
    left.length === right.length &&
    left.every((target, index) => target.id === right[index]?.id)
  );
}

function resolveActiveTabId<Tab extends { id: string }>(
  tabs: Tab[],
  preferredActiveTabId: string | null,
): string | null {
  if (preferredActiveTabId && tabs.some((tab) => tab.id === preferredActiveTabId)) {
    return preferredActiveTabId;
  }

  return tabs[0]?.id ?? null;
}

/** Decide whether Electron's active browser tab should take over panel selection. */
export function resolveBrowserActiveTabId(
  session: SessionPanelState,
  mergedTabs: PanelTab[],
  activeBrowserTabId: string | null,
  options?: SyncBrowserTabsOptions,
): string | null {
  const currentActiveTab = session.tabs.find((tab) => tab.id === session.activeTabId);
  const previousBrowserTabIds = new Set(session.tabs.map((tab) => tab.id));
  const addedBrowserTabIds = mergedTabs
    .map((tab) => tab.id)
    .filter((id) => !previousBrowserTabIds.has(id));

  const shouldSyncActiveFromElectron =
    options?.followElectronActive === true ||
    !session.activeTabId ||
    currentActiveTab?.type === "browser" ||
    addedBrowserTabIds.length > 0;

  return shouldSyncActiveFromElectron
    ? resolveActiveTabId(mergedTabs, activeBrowserTabId)
    : resolveActiveTabId(mergedTabs, session.activeTabId);
}

function isSameTab(left: PanelTab, right: PanelTab) {
  return (
    left.id === right.id &&
    left.label === right.label &&
    left.url === right.url &&
    left.favicon === right.favicon &&
    left.status === right.status &&
    left.canGoBack === right.canGoBack &&
    left.canGoForward === right.canGoForward
  );
}

function isSameSessionPanelState(
  session: SessionPanelState,
  tabs: PanelTab[],
  activeTabId: string | null,
) {
  return (
    session.tabs.length === tabs.length &&
    session.activeTabId === activeTabId &&
    session.tabs.every((tab, index) => isSameTab(tab, tabs[index]))
  );
}

function snapshotUpdate(
  state: PanelTabStore,
  scope: BrowserPanelScope,
  snapshot: NormalizedBrowserStateSnapshot,
  options?: SyncBrowserTabsOptions,
): Partial<PanelTabStore> | null {
  const current = getWritableScope(state, scope);
  if (snapshot.stateRevision < current.stateRevision) return null;
  if (snapshot.stateRevision === current.stateRevision && current.stateRevision >= 0) return null;

  const activeTabId = resolveBrowserActiveTabId(
    current,
    snapshot.tabs,
    snapshot.activeTabId,
    options,
  );
  return updateBrowserScope(state, scope, {
    projectId: scope.projectId,
    displayRootSessionId: scope.displayRootSessionId,
    stateRevision: snapshot.stateRevision,
    tabs: snapshot.tabs,
    activeTabId,
  });
}

function pendingPushesAfterCommit(
  pending: Record<string, NormalizedBrowserStateSnapshot>,
  activationRevision: number,
) {
  return Object.fromEntries(
    Object.entries(pending).filter(([revision]) => Number(revision) > activationRevision),
  );
}

function addPendingPush(
  pending: Record<string, NormalizedBrowserStateSnapshot>,
  snapshot: NormalizedBrowserStateSnapshot,
) {
  const key = String(snapshot.activationRevision);
  const current = pending[key];
  const next = {
    ...pending,
    ...(current && current.stateRevision > snapshot.stateRevision ? {} : { [key]: snapshot }),
  };
  const keys = Object.keys(next)
    .map(Number)
    .sort((left, right) => right - left)
    .slice(0, MAX_PENDING_BROWSER_PUSHES)
    .map(String);
  return Object.fromEntries(keys.map((entry) => [entry, next[entry]]));
}

function mergePersistedBrowserScopes(
  persistedState: unknown,
  currentState: PanelTabStore,
): PanelTabStore {
  const persisted = persistedState as PersistedPanelTabStore | undefined;
  if (!persisted?.browserScopes) return currentState;

  const browserScopes: Record<string, BrowserScopedPanelState> = {};
  for (const persistedScope of Object.values(persisted.browserScopes)) {
    const scope = normalizeBrowserPanelScope(persistedScope);
    if (!scope || !Array.isArray(persistedScope.tabs)) continue;
    const tabs = persistedScope.tabs
      .filter(({ type }) => type === "browser")
      .map(({ id }): PanelTab => ({
        id,
        type: "browser",
        label: "New tab",
        url: "",
        favicon: null,
        status: "ready",
        canGoBack: false,
        canGoForward: false,
      }));
    browserScopes[browserPanelScopeKey(scope)] = {
      ...scope,
      stateRevision: -1,
      tabs,
      activeTabId: resolveActiveTabId(tabs, persistedScope.activeTabId),
    };
  }

  return {
    ...currentState,
    browserScopes,
  };
}

export const usePanelTabStore = create<PanelTabStore>()(
  persist(
    (set) => ({
      browserScopes: {},
      transcriptArtifactTargets: {},
      desiredBrowserScope: null,
      activeBrowserProjection: null,
      browserActivationBarrierRevision: -1,
      pendingBrowserPushes: {},
      beginBrowserActivation: (rawScope) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        set({ desiredBrowserScope: scope });
      },
      commitBrowserActivation: (rawScope, rawSnapshot, options) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        const response = normalizeBrowserStateSnapshot(rawSnapshot);
        let accepted = false;
        set((state) => {
          if (!response || !sameBrowserPanelScope(response.scope, scope)) return state;
          if (!sameBrowserPanelScope(state.desiredBrowserScope, scope)) return state;
          if (scope && response.activationRevision <= state.browserActivationBarrierRevision) {
            return state;
          }

          const buffered = state.pendingBrowserPushes[String(response.activationRevision)];
          const snapshot = buffered &&
            sameBrowserPanelScope(buffered.scope, scope) &&
            buffered.stateRevision >= response.stateRevision
            ? buffered
            : response;
          const activeBrowserProjection = scope
            ? { ...scope, activationRevision: response.activationRevision }
            : null;
          const baseUpdate: Partial<PanelTabStore> = {
            activeBrowserProjection,
            ...(!scope ? {
              browserActivationBarrierRevision: Math.max(
                state.browserActivationBarrierRevision,
                response.activationRevision,
              ),
            } : {}),
            pendingBrowserPushes: pendingPushesAfterCommit(
              state.pendingBrowserPushes,
              response.activationRevision,
            ),
          };
          const stateUpdate = scope ? snapshotUpdate(state, scope, snapshot, options) : null;
          accepted = true;
          return { ...baseUpdate, ...(stateUpdate ?? {}) };
        });
        return accepted;
      },
      receiveBrowserStatePush: (rawSnapshot) => {
        const snapshot = normalizeBrowserStateSnapshot(rawSnapshot);
        let accepted = false;
        set((state) => {
          if (!snapshot) return state;
          if (!snapshot.scope) {
            const activeRevision = state.activeBrowserProjection?.activationRevision ?? -1;
            if (snapshot.activationRevision < activeRevision) return state;
            accepted = true;
            return {
              activeBrowserProjection: null,
              browserActivationBarrierRevision: Math.max(
                state.browserActivationBarrierRevision,
                snapshot.activationRevision,
              ),
              pendingBrowserPushes: {},
            };
          }
          if (snapshot.activationRevision <= state.browserActivationBarrierRevision) return state;
          const active = state.activeBrowserProjection;
          if (
            active &&
            sameBrowserPanelScope(active, snapshot.scope) &&
            active.activationRevision === snapshot.activationRevision
          ) {
            const update = snapshotUpdate(state, snapshot.scope, snapshot);
            accepted = update !== null;
            return update ?? state;
          }

          const pendingBrowserPushes = addPendingPush(state.pendingBrowserPushes, snapshot);
          accepted = true;
          return { pendingBrowserPushes };
        });
        return accepted;
      },
      applyBrowserScopeRead: (rawScope, rawSnapshot, options) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        const snapshot = normalizeBrowserStateSnapshot(rawSnapshot);
        let accepted = false;
        set((state) => {
          if (!scope || !snapshot?.scope || !sameBrowserPanelScope(scope, snapshot.scope)) {
            return state;
          }
          if (snapshot.activationRevision <= state.browserActivationBarrierRevision) return state;

          const isDesiredScope = sameBrowserPanelScope(state.desiredBrowserScope, scope);
          if (isDesiredScope) {
            const active = state.activeBrowserProjection;
            if (
              !active ||
              !sameBrowserPanelScope(active, scope) ||
              active.activationRevision !== snapshot.activationRevision
            ) {
              return state;
            }
          }

          const update = snapshotUpdate(state, scope, snapshot, options);
          accepted = update !== null;
          return update ?? state;
        });
        return accepted;
      },
      openTab: (rawScope, tab) => set((state) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        if (!scope) return state;
        const current = getWritableScope(state, scope);
        const existingIndex = current.tabs.findIndex((entry) => entry.id === tab.id);
        const tabs = [...current.tabs];
        if (existingIndex >= 0) tabs[existingIndex] = tab;
        else tabs.push(tab);
        return updateBrowserScope(state, scope, {
          ...current,
          tabs,
          activeTabId: tab.id,
        });
      }),
      closeTab: (rawScope, tabId) => set((state) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        if (!scope) return state;
        const current = getWritableScope(state, scope);
        const index = current.tabs.findIndex((tab) => tab.id === tabId);
        if (index < 0) return state;
        const tabs = current.tabs.filter((tab) => tab.id !== tabId);
        const activeTabId = current.activeTabId === tabId
          ? resolveActiveTabId(tabs, tabs[index]?.id ?? tabs[index - 1]?.id ?? null)
          : current.activeTabId;
        return updateBrowserScope(state, scope, { ...current, tabs, activeTabId });
      }),
      selectTab: (rawScope, tabId) => set((state) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        if (!scope) return state;
        const current = getWritableScope(state, scope);
        if (!current.tabs.some((tab) => tab.id === tabId) || current.activeTabId === tabId) {
          return state;
        }
        return updateBrowserScope(state, scope, { ...current, activeTabId: tabId });
      }),
      reorderTabs: (rawScope, tabIds) => set((state) => {
        const scope = normalizeBrowserPanelScope(rawScope);
        if (!scope) return state;
        const current = getWritableScope(state, scope);
        const tabsById = new Map(current.tabs.map((tab) => [tab.id, tab]));
        const tabs = tabIds
          .map((tabId) => tabsById.get(tabId))
          .filter((tab): tab is PanelTab => Boolean(tab));
        if (tabs.length !== current.tabs.length) return state;
        return updateBrowserScope(state, scope, { ...current, tabs });
      }),
      syncTranscriptArtifacts: (sessionId, targets) => set((state) => {
        const currentTranscript = state.transcriptArtifactTargets[sessionId] ?? [];
        if (isSameTranscriptArtifactTargets(currentTranscript, targets)) return state;
        return {
          transcriptArtifactTargets: {
            ...state.transcriptArtifactTargets,
            [sessionId]: targets,
          },
        };
      }),
      clearSession: (sessionId, projectId) => set((state) => {
        const browserScopes = Object.fromEntries(
          Object.entries(state.browserScopes).filter(([, scope]) => !(
            scope.displayRootSessionId === sessionId && (!projectId || scope.projectId === projectId)
          )),
        );
        const transcriptArtifactTargets = { ...state.transcriptArtifactTargets };
        delete transcriptArtifactTargets[sessionId];
        if (
          Object.keys(browserScopes).length === Object.keys(state.browserScopes).length &&
          !state.transcriptArtifactTargets[sessionId]
        ) {
          return state;
        }
        return { browserScopes, transcriptArtifactTargets };
      }),
      resetBrowserRuntimeState: () => set({
        desiredBrowserScope: null,
        activeBrowserProjection: null,
        pendingBrowserPushes: {},
      }),
    }),
    {
      name: PERSISTED_PANEL_TAB_STORE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        browserScopes: Object.fromEntries(
          Object.entries(state.browserScopes).map(([key, scope]) => [
            key,
            {
              projectId: scope.projectId,
              displayRootSessionId: scope.displayRootSessionId,
              tabs: scope.tabs.map(({ id, type }) => ({ id, type })),
              activeTabId: resolveActiveTabId(scope.tabs, scope.activeTabId),
            },
          ]),
        ),
      }),
      merge: (persistedState, currentState) => mergePersistedBrowserScopes(
        persistedState,
        currentState,
      ),
    },
  ),
);

export function browserScopeIsActive(
  state: Pick<PanelTabStore, "activeBrowserProjection" | "desiredBrowserScope">,
  scope: BrowserPanelScope,
) {
  return (
    sameBrowserPanelScope(state.desiredBrowserScope, scope) &&
    sameBrowserPanelScope(state.activeBrowserProjection, scope)
  );
}

export function useBrowserScopeIsActive(scope: BrowserPanelScope | null): boolean {
  return usePanelTabStore((state) => Boolean(scope && browserScopeIsActive(state, scope)));
}

export function useSessionPanelState(scope: BrowserPanelScope | null): SessionPanelState {
  return usePanelTabStore((state) => {
    if (!scope || !browserScopeIsActive(state, scope)) return EMPTY_SESSION;
    return state.browserScopes[browserPanelScopeKey(scope)] ?? EMPTY_SESSION;
  });
}

export function useActivePanelTab(scope: BrowserPanelScope): PanelTab | null {
  return usePanelTabStore((state) => {
    if (!browserScopeIsActive(state, scope)) return null;
    const panel = state.browserScopes[browserPanelScopeKey(scope)] ?? EMPTY_SESSION;
    return panel.tabs.find((tab) => tab.id === panel.activeTabId) ?? panel.tabs[0] ?? null;
  });
}
