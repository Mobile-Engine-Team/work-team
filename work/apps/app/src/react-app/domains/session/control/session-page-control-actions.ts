/** @jsxImportSource react */
import { useMemo } from "react";

import { isElectronRuntime } from "../../../../app/utils";
import {
  useControlAction,
  type OpenworkControlAction,
} from "../../../shell/control/control-provider";
import type { SidePanelItem } from "../../../shell/ui-state-store";
import { resolveBrowserDisplayScope } from "../panel/browser-display-scope";
import {
  sameBrowserPanelScope,
  type BrowserPanelScope,
  usePanelTabStore,
} from "../panel/panel-tab-store";
import { readBrowserScopeState } from "../panel/use-side-panel-tabs";
import { openWorkbenchInnerBrowser, useWorkbenchStore } from "../panel/workbench-store";

function controlObjectArg(args: unknown) {
  return args && typeof args === "object" && !Array.isArray(args) ? args : null;
}

function controlStringArg(args: unknown, key: string) {
  const object = controlObjectArg(args);
  const value = object ? Reflect.get(object, key) : null;
  return typeof value === "string" ? value.trim() : "";
}

type UseSessionPageControlActionsInput = {
  browserPanelScope: BrowserPanelScope | null;
  runtimeWorkspaceId: string | null;
  selectedSessionId: string | null;
  voiceExtensionEnabled: boolean;
  activeSidePanel: SidePanelItem | null;
  setCurrentSidePanel: (panel: SidePanelItem | null) => void;
};

/**
 * SessionPage 的 control actions：内置浏览器 open_url（bridge-only）与
 * Voice Mode 面板的 open/close。定义与注册（useControlAction）一起下沉，
 * 页面只传路由/侧栏派生态。
 */
export function useSessionPageControlActions({
  browserPanelScope,
  runtimeWorkspaceId,
  selectedSessionId,
  voiceExtensionEnabled,
  activeSidePanel,
  setCurrentSidePanel,
}: UseSessionPageControlActionsInput) {
  const openInnerBrowserUrlControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "inner_browser.open_url",
    label: "Open URL in inner browser",
    description: "Open the session-scoped inner browser sidebar and optionally navigate to a URL.",
    sideEffect: "navigation",
    bridgeOnly: true,
    bridgeExecution: "background",
    requiresArgs: false,
    args: [
      { name: "url", type: "string", description: "The optional http(s) URL to open." },
      { name: "sourceSessionId", type: "string", description: "Legacy caller session; must match the visible task." },
    ],
    disabled: !isElectronRuntime(),
    execute: async (args) => {
      const url = controlStringArg(args, "url");
      const sourceSessionId = controlStringArg(args, "sourceSessionId");
      const frontendSessionId = selectedSessionId?.trim() ?? "";
      if (!frontendSessionId) return { ok: false, error: "No session is open in the UI." };
      // Legacy callers must not silently navigate a different task's browser.
      if (sourceSessionId && sourceSessionId !== frontendSessionId) {
        return { ok: false, error: "The tool session does not match the visible UI session." };
      }

      // This action serves desktop menu gestures. Tools route by session in main.
      const windowId = frontendSessionId;
      const browserApi = window.electronAPIBrower;
      if (!browserApi) return { ok: false, error: "Inner browser desktop bridge is unavailable." };
      if (url) {
        if (!browserApi.openUrl) return { ok: false, error: "Inner browser desktop bridge is unavailable." };
        const result = await browserApi.openUrl(windowId, url);
        if (result.ok) {
          openWorkbenchInnerBrowser(windowId);
        }
        return result;
      }
      await browserApi.createInnerBrowser(windowId);
      openWorkbenchInnerBrowser(windowId);
      return { ok: true, windowId, url: "about:blank" };
    },
  }), [selectedSessionId]);
  useControlAction(openInnerBrowserUrlControlAction);

  const openBrowserUrlControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "browser.open_url",
    label: "Open URL in built-in browser",
    description: "Open a MobileWork built-in browser tab, navigate it to a URL, and bring it to the foreground.",
    sideEffect: "navigation",
    bridgeOnly: true,
    bridgeExecution: "background",
    requiresArgs: true,
    args: [
      { name: "url", type: "string", required: true, description: "The website URL to open." },
      { name: "provider", type: "string", description: "Browser provider. Use builtin or auto. External is reserved for future support." },
    ],
    previewArgs: { url: "https://example.com", provider: "builtin" },
    disabled: !isElectronRuntime(),
    execute: async (args) => {
      const url = controlStringArg(args, "url");
      if (!url) return { ok: false, error: "Missing URL." };
      const provider = controlStringArg(args, "provider") || "builtin";
      if (provider !== "auto" && provider !== "builtin") {
        return { ok: false, error: `Browser provider is not available yet: ${provider}` };
      }

      const runtimeWorkspaceIdTrimmed = runtimeWorkspaceId?.trim() ?? "";
      const selectedSessionIdTrimmed = selectedSessionId?.trim() ?? "";
      const displayScope = resolveBrowserDisplayScope({
        scopeProjectId: browserPanelScope?.projectId ?? "",
        ownerSessionId: browserPanelScope?.displayRootSessionId ?? "",
        runtimeWorkspaceId: runtimeWorkspaceIdTrimmed,
        selectedSessionId: selectedSessionIdTrimmed,
      });
      if (!displayScope) {
        return { ok: false, error: "Browser display scope is unavailable." };
      }
      const foreground = sameBrowserPanelScope(displayScope, browserPanelScope);
      const result = await window.__MOBILEWORK_ELECTRON__?.browser?.openUrl?.(
        url,
        provider,
        {
          scopeProjectId: displayScope.projectId,
          scopeSessionId: displayScope.displayRootSessionId,
        },
      );
      if (result) {
        const stillForeground = foreground && sameBrowserPanelScope(
          usePanelTabStore.getState().desiredBrowserScope,
          displayScope,
        );
        if (stillForeground && selectedSessionId) {
          useWorkbenchStore.getState().setMode(selectedSessionId, "browser");
          setCurrentSidePanel("workbench");
        }
        void readBrowserScopeState(displayScope, {
          followElectronActive: stillForeground,
        });
      }
      return result;
    },
  }), [browserPanelScope, runtimeWorkspaceId, selectedSessionId, setCurrentSidePanel]);
  useControlAction(openBrowserUrlControlAction);

  const openVoicePanelControlAction = useMemo<OpenworkControlAction | null>(() => (
    voiceExtensionEnabled ? {
      id: "voice.panel.open",
      label: "Open Voice Mode",
      description: "Open the sticky Voice Mode right-side panel.",
      sideEffect: "none",
      execute: () => {
        setCurrentSidePanel("voice");
        return { open: true };
      },
    } : null
  ), [setCurrentSidePanel, voiceExtensionEnabled]);
  useControlAction(openVoicePanelControlAction);

  const closeVoicePanelControlAction = useMemo<OpenworkControlAction | null>(() => (
    voiceExtensionEnabled && activeSidePanel === "voice" ? {
      id: "voice.panel.close",
      label: "Close Voice Mode",
      description: "Close the Voice Mode right-side panel.",
      sideEffect: "none",
      execute: () => {
        setCurrentSidePanel(null);
        return { open: false };
      },
    } : null
  ), [activeSidePanel, setCurrentSidePanel, voiceExtensionEnabled]);
  useControlAction(closeVoicePanelControlAction);
}
