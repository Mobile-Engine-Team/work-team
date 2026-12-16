import { beforeEach, describe, expect, test } from "bun:test";

import {
  browserPanelScopeKey,
  type BrowserPanelScope,
  type BrowserStateSnapshot,
  usePanelTabStore,
} from "./panel-tab-store";

const scopeA: BrowserPanelScope = {
  projectId: "project-a",
  displayRootSessionId: "session-shared",
};
const scopeB: BrowserPanelScope = {
  projectId: "project-b",
  displayRootSessionId: "session-shared",
};

function snapshot(
  scope: BrowserPanelScope,
  activationRevision: number,
  stateRevision: number,
  tabId: string,
): BrowserStateSnapshot {
  return {
    scopeProjectId: scope.projectId,
    scopeSessionId: scope.displayRootSessionId,
    activationRevision,
    stateRevision,
    activeTabId: tabId,
    tabs: [{
      id: tabId,
      type: "browser",
      label: tabId,
      url: `https://${tabId}.example/`,
      favicon: null,
      status: "ready",
      canGoBack: false,
      canGoForward: false,
    }],
  };
}

beforeEach(() => {
  usePanelTabStore.setState({
    browserScopes: {},
    desiredBrowserScope: null,
    activeBrowserProjection: null,
    browserActivationBarrierRevision: -1,
    pendingBrowserPushes: {},
    transcriptArtifactTargets: {},
  });
});

describe("browser panel display scopes", () => {
  test("partitions identical session ids by project", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeA);
    expect(store.commitBrowserActivation(scopeA, snapshot(scopeA, 1, 1, "tab-a"))).toBe(true);

    usePanelTabStore.getState().beginBrowserActivation(scopeB);
    expect(
      usePanelTabStore.getState().commitBrowserActivation(
        scopeB,
        snapshot(scopeB, 2, 2, "tab-b"),
      ),
    ).toBe(true);

    const state = usePanelTabStore.getState();
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.tabs[0]?.id).toBe("tab-a");
    expect(state.browserScopes[browserPanelScopeKey(scopeB)]?.tabs[0]?.id).toBe("tab-b");
  });

  test("uses a newer push that arrives before the activation response", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeA);
    expect(store.receiveBrowserStatePush(snapshot(scopeA, 7, 12, "tab-push"))).toBe(true);
    expect(
      usePanelTabStore.getState().commitBrowserActivation(
        scopeA,
        snapshot(scopeA, 7, 11, "tab-response"),
      ),
    ).toBe(true);

    const state = usePanelTabStore.getState();
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.stateRevision).toBe(12);
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.tabs[0]?.id).toBe("tab-push");
    expect(state.pendingBrowserPushes).toEqual({});
  });

  test("rejects an activation response after the desired route changes", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeA);
    store.beginBrowserActivation(scopeB);

    expect(
      usePanelTabStore.getState().commitBrowserActivation(
        scopeA,
        snapshot(scopeA, 3, 1, "tab-stale"),
      ),
    ).toBe(false);
    expect(usePanelTabStore.getState().browserScopes[browserPanelScopeKey(scopeA)]).toBeUndefined();

    expect(
      usePanelTabStore.getState().commitBrowserActivation(
        scopeB,
        snapshot(scopeB, 4, 1, "tab-current"),
      ),
    ).toBe(true);
    expect(usePanelTabStore.getState().activeBrowserProjection).toMatchObject(scopeB);
  });

  test("does not regress an active scope with old state or activation revisions", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeA);
    store.commitBrowserActivation(scopeA, snapshot(scopeA, 10, 20, "tab-current"));

    expect(
      usePanelTabStore.getState().receiveBrowserStatePush(
        snapshot(scopeA, 10, 19, "tab-old-state"),
      ),
    ).toBe(false);
    expect(
      usePanelTabStore.getState().receiveBrowserStatePush(
        snapshot(scopeA, 9, 30, "tab-old-activation"),
      ),
    ).toBe(true);

    const state = usePanelTabStore.getState();
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.tabs[0]?.id).toBe("tab-current");
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.stateRevision).toBe(20);
  });

  test("background reads update only their exact composite scope", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeB);
    store.commitBrowserActivation(scopeB, snapshot(scopeB, 5, 5, "tab-b"));

    expect(
      usePanelTabStore.getState().applyBrowserScopeRead(
        scopeA,
        snapshot(scopeA, 2, 9, "tab-a-background"),
      ),
    ).toBe(true);
    expect(
      usePanelTabStore.getState().applyBrowserScopeRead(
        scopeB,
        snapshot(scopeB, 4, 10, "tab-b-wrong-activation"),
      ),
    ).toBe(false);

    const state = usePanelTabStore.getState();
    expect(state.browserScopes[browserPanelScopeKey(scopeA)]?.tabs[0]?.id).toBe("tab-a-background");
    expect(state.browserScopes[browserPanelScopeKey(scopeB)]?.tabs[0]?.id).toBe("tab-b");
  });

  test("a null-scope push clears the active projection and pending pushes", () => {
    const store = usePanelTabStore.getState();
    store.beginBrowserActivation(scopeA);
    store.commitBrowserActivation(scopeA, snapshot(scopeA, 11, 20, "tab-current"));
    store.receiveBrowserStatePush(snapshot(scopeB, 12, 21, "tab-buffered"));

    expect(usePanelTabStore.getState().receiveBrowserStatePush({
      scopeProjectId: null,
      scopeSessionId: null,
      activationRevision: 12,
      stateRevision: 0,
      activeTabId: null,
      tabs: [],
    })).toBe(true);

    const state = usePanelTabStore.getState();
    expect(state.activeBrowserProjection).toBeNull();
    expect(state.pendingBrowserPushes).toEqual({});

    state.beginBrowserActivation(scopeA);
    expect(state.commitBrowserActivation(scopeA, snapshot(scopeA, 12, 30, "tab-late"))).toBe(false);
    expect(state.commitBrowserActivation(scopeA, snapshot(scopeA, 13, 31, "tab-new"))).toBe(true);
  });
});
