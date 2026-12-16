import { useEffect } from "react";
import { openDesktopUrl } from "@/app/lib/desktop";
import type {} from "../domains/browser/utils/types";
import { openWorkbenchInnerBrowser, useWorkbenchStore } from "../domains/session/panel/workbench-store";
import { openExternalLinkFromSidePanel } from "./inner-browser-external-link";
import { useUiStateStore } from "./ui-state-store";
import { clearBrowserStartup } from "../domains/browser/browser-startup-store";

export function showInnerBrowserPanel(sessionId: string): void {
  // Store only the owning task's panel, including when another route is mounted.
  useUiStateStore.getState().setSidePanelState(sessionId, "workbench");
  openWorkbenchInnerBrowser(sessionId);
}

export function InnerBrowserPanelSync() {
  useEffect(() => {
    const api = window.electronAPIBrower;
    const offOpened = api?.onInnerBrowserOpened?.(showInnerBrowserPanel);
    const offClosed = api?.onCloseInnerBrowserPanel?.(closeInnerBrowserPanel);
    // 预览里的外链被壳导航守卫拦下后，主进程把链接转交这里：打开所属任务侧栏的
    // 内置浏览器新标签；没有可归属的任务或打开失败时退回系统浏览器。
    const offOpenExternalLink = api?.onOpenExternalLink?.((payload) => {
      void openExternalLinkFromSidePanel(payload?.url, {
        currentHash: window.location.hash,
        openUrl: async (sessionId, url) => {
          if (!api.openUrl) return { ok: false };
          return api.openUrl(sessionId, url);
        },
        openExternal: openDesktopUrl,
      });
    });
    return () => {
      offOpened?.();
      offClosed?.();
      offOpenExternalLink?.();
    };
  }, []);
  return null;
}

export function closeInnerBrowserPanel(sessionId: string): void {
  clearBrowserStartup(sessionId);
  if (useWorkbenchStore.getState().sessions[sessionId]?.mode !== "inner-browser") return;
  useWorkbenchStore.getState().setMode(sessionId, "files");
  const ui = useUiStateStore.getState();
  if (ui.sidePanelState[sessionId] === "workbench") ui.setSidePanelState(sessionId, null);
}
