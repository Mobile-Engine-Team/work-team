import * as React from "react";

import type { BrowserStatePayload } from "@/app/lib/desktop";

import {
  browserPanelScopeKey,
  browserPanelScopeToIpc,
  browserScopeIsActive,
  normalizeBrowserPanelScope,
  sameBrowserPanelScope,
  type BrowserPanelScope,
  type PanelTab,
  usePanelTabStore,
} from "./panel-tab-store";
import { getElectronBrowser } from "./utils";

let browserScopeReadGeneration = 0;
const browserScopeReadSequences = new Map<string, number>();

function nextBrowserScopeRead(scope: BrowserPanelScope) {
  const key = browserPanelScopeKey(scope);
  const sequence = (browserScopeReadSequences.get(key) ?? 0) + 1;
  browserScopeReadSequences.set(key, sequence);
  return { generation: browserScopeReadGeneration, key, sequence };
}

export function invalidateBrowserScopeReads() {
  browserScopeReadGeneration += 1;
  browserScopeReadSequences.clear();
}

/**
 * Read a display scope without changing Electron's active scope. Per-scope
 * request sequencing and store-level revision checks reject late responses.
 */
export async function readBrowserScopeState(
  rawScope: BrowserPanelScope,
  options?: { followElectronActive?: boolean },
): Promise<boolean> {
  const scope = normalizeBrowserPanelScope(rawScope);
  const browser = getElectronBrowser();
  if (!scope || !browser) return false;

  const request = nextBrowserScopeRead(scope);
  let state: BrowserStatePayload | null | undefined;
  try {
    state = browser.getStateForScope
      ? await browser.getStateForScope(browserPanelScopeToIpc(scope))
      : await browser.getState?.();
  } catch {
    return false;
  }
  if (
    !state ||
    request.generation !== browserScopeReadGeneration ||
    browserScopeReadSequences.get(request.key) !== request.sequence
  ) {
    return false;
  }

  return usePanelTabStore.getState().applyBrowserScopeRead(scope, state, options);
}

/**
 * Owns the selected route's native browser activation and global state push
 * subscription. A push for a new activation may arrive before the IPC response;
 * the store buffers it by activationRevision and merges the newer snapshot.
 */
export function useBrowserScopeActivation(rawScope: BrowserPanelScope | null) {
  const scope = React.useMemo(
    () => normalizeBrowserPanelScope(rawScope),
    [rawScope?.displayRootSessionId, rawScope?.projectId],
  );
  const activationRequestSeq = React.useRef(0);

  React.useEffect(() => {
    const browser = getElectronBrowser();
    if (!browser) return;
    return browser.onStateChange?.((state: BrowserStatePayload) => {
      const accepted = usePanelTabStore.getState().receiveBrowserStatePush(state);
      if (
        accepted &&
        state.scopeProjectId === null &&
        state.scopeSessionId === null
      ) {
        invalidateBrowserScopeReads();
      }
    });
  }, []);

  React.useEffect(() => {
    const browser = getElectronBrowser();
    const requestSeq = ++activationRequestSeq.current;
    usePanelTabStore.getState().beginBrowserActivation(scope);

    const isLatest = () => (
      activationRequestSeq.current === requestSeq &&
      sameBrowserPanelScope(usePanelTabStore.getState().desiredBrowserScope, scope)
    );

    const deactivateLatest = async () => {
      if (!isLatest()) return;
      usePanelTabStore.getState().beginBrowserActivation(null);
      if (!browser?.activateScope) {
        usePanelTabStore.getState().resetBrowserRuntimeState();
        return;
      }
      try {
        const response = await browser.activateScope(null);
        if (activationRequestSeq.current !== requestSeq) return;
        if (!response || !usePanelTabStore.getState().commitBrowserActivation(null, response)) {
          usePanelTabStore.getState().resetBrowserRuntimeState();
        }
      } catch {
        if (activationRequestSeq.current === requestSeq) {
          usePanelTabStore.getState().resetBrowserRuntimeState();
        }
      }
    };

    void (async () => {
      if (!browser?.activateScope) {
        await deactivateLatest();
        return;
      }
      try {
        const response = await browser.activateScope(
          scope ? browserPanelScopeToIpc(scope) : null,
        );
        if (!isLatest()) return;
        if (!response || !usePanelTabStore.getState().commitBrowserActivation(scope, response)) {
          await deactivateLatest();
        }
      } catch {
        await deactivateLatest();
      }
    })();

    return () => {
      const cleanupSeq = ++activationRequestSeq.current;
      invalidateBrowserScopeReads();
      queueMicrotask(() => {
        // A dependency change starts the next activation before this microtask.
        // Only a real unmount leaves cleanupSeq current and deactivates the view.
        if (activationRequestSeq.current !== cleanupSeq) return;
        usePanelTabStore.getState().beginBrowserActivation(null);
        void browser?.activateScope?.(null).then((response) => {
          if (activationRequestSeq.current !== cleanupSeq || !response) return;
          usePanelTabStore.getState().commitBrowserActivation(null, response);
        }).catch(() => undefined);
      });
    };
  }, [scope]);
}

export function useSidePanelTabs(scope: BrowserPanelScope) {
  const createTab = useCreateTab(scope);
  const closeTab = useCloseTab();
  const selectTab = useSelectTab();
  const reorderTabs = useReorderTabs();

  return {
    createTab: (url?: string) => createTab(url),
    closeTab: (tab: PanelTab) => closeTab(scope, tab),
    selectTab: (tabId: string) => selectTab(scope, tabId),
    reorderTabs: (tabIds: string[]) => reorderTabs(scope, tabIds),
  };
}

export function useCreateTab(scope: BrowserPanelScope) {
  return React.useCallback((url?: string) => {
    const state = usePanelTabStore.getState();
    if (!browserScopeIsActive(state, scope)) return;
    void getElectronBrowser()?.createTab?.(url);
  }, [scope]);
}

export function useCloseTab() {
  return React.useCallback((scope: BrowserPanelScope, tab: PanelTab) => {
    if (tab.type !== "browser") return;
    if (!browserScopeIsActive(usePanelTabStore.getState(), scope)) return;
    void getElectronBrowser()?.closeTab?.(tab.id);
  }, []);
}

export function useSelectTab() {
  const selectTab = usePanelTabStore((state) => state.selectTab);

  return React.useCallback((scope: BrowserPanelScope, tabId: string) => {
    const state = usePanelTabStore.getState();
    if (!browserScopeIsActive(state, scope)) return;
    const panel = state.browserScopes[browserPanelScopeKey(scope)];
    const tab = panel?.tabs.find((entry) => entry.id === tabId);
    if (!tab) return;

    selectTab(scope, tabId);
    void getElectronBrowser()?.selectTab?.(tabId);
  }, [selectTab]);
}

export function useReorderTabs() {
  const reorderTabs = usePanelTabStore((state) => state.reorderTabs);

  return React.useCallback((scope: BrowserPanelScope, tabIds: string[]) => {
    const state = usePanelTabStore.getState();
    if (!browserScopeIsActive(state, scope)) return;
    const tabs = state.browserScopes[browserPanelScopeKey(scope)]?.tabs ?? [];
    const knownBrowserTabIds = new Set(tabs.map((tab) => tab.id));
    const browserTabIds = tabIds.filter((tabId) => knownBrowserTabIds.has(tabId));

    reorderTabs(scope, tabIds);
    void getElectronBrowser()?.reorderTabs?.(browserTabIds);
  }, [reorderTabs]);
}
