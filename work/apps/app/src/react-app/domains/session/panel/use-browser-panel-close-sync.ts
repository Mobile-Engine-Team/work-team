import * as React from "react";

import {
  browserPanelScopeKey,
  browserScopeIsActive,
  type BrowserPanelScope,
  usePanelTabStore,
} from "./panel-tab-store";
import { readBrowserScopeState } from "./use-side-panel-tabs";
import { getElectronBrowser } from "./utils";

/**
 * Closing the last native tab closes the browser workbench. Foreground
 * automation opens the panel in its handler after the two-phase commit, where
 * the display scope is still available for validation.
 */
export function useBrowserPanelCloseSync(
  scope: BrowserPanelScope | null,
  onClose: (panel: null) => void,
) {
  React.useEffect(() => {
    const browser = getElectronBrowser();
    if (!browser || !scope) return;
    const unsubClose = browser.onPanelClosed?.(() => {
      const closingScope = scope;
      void readBrowserScopeState(closingScope).then(() => {
        const state = usePanelTabStore.getState();
        if (!browserScopeIsActive(state, closingScope)) return;
        const tabs = state.browserScopes[browserPanelScopeKey(closingScope)]?.tabs ?? [];
        if (tabs.length === 0) onClose(null);
      });
    });
    return () => { unsubClose?.(); };
  }, [scope, onClose]);
}
