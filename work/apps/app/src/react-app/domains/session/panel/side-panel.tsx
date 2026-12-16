/** @jsxImportSource react */
import * as React from "react";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Loader2,
  RotateCw,
} from "lucide-react";

import { t } from "@/i18n";
import { openDesktopUrl } from "@/app/lib/desktop";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FilesEmptyIllustration } from "./files-empty-illustration";

import {
  type BrowserPanelTab,
  type BrowserPanelScope,
  useActivePanelTab,
} from "./panel-tab-store";
import { useSidePanelTabs } from "./use-side-panel-tabs";
import {
  computeBounds,
  getElectronBrowser,
  hasNativeBrowserOccluder,
  sameBounds,
} from "./utils";

type SidePanelProps = {
  projectId: string;
  sessionId: string;
  onClose: () => void;
  /** 全屏时为固定 16px，与稿面内容左右边距一致。 */
  insetClassName?: string;
};

// HMR can remount this module without unmounting BrowserPanelContent, leaving
// the native Electron browser overlay visible — hide it before the module reloads.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    getElectronBrowser()?.hide?.();
  });
}

/** 产物本地 HTML（file://）预览时地址栏只读，不可改址导航。 */
function isLocalFileBrowserUrl(url: string): boolean {
  return /^file:/i.test(url.trim());
}

function isExternalOpenableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function isBlankBrowserUrl(url: string | undefined): boolean {
  const trimmed = (url ?? "").trim();
  return !trimmed || trimmed === "about:blank";
}

function BrowserToolbarButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            className={cn(
              "flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-1)] transition-colors",
              "hover:text-[var(--mw-brand)] disabled:pointer-events-none disabled:opacity-35",
            )}
          >
            {children}
          </button>
        )}
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function BrowserEmptyState() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 pb-16">
      <FilesEmptyIllustration />
      <p className="text-center text-[13px] leading-[22px] text-[var(--mw-gray-3)]">
        {t("workbench.files_no_data")}
      </p>
    </div>
  );
}

type BrowserChromeProps = {
  tab: BrowserPanelTab | null;
  createTab: (url?: string) => void;
  insetClassName: string;
};

/**
 * 浏览器工具栏始终展示；空白页时内容区显示空状态，有真实 URL 时挂载原生 WebContentsView。
 */
function BrowserChrome({ tab, createTab, insetClassName }: BrowserChromeProps) {
  const isAvailable = Boolean(getElectronBrowser());
  const tabUrl = tab?.url ?? "";
  const addressLocked = Boolean(tab && isLocalFileBrowserUrl(tabUrl));
  const showEmpty = !tab || (isBlankBrowserUrl(tabUrl) && tab.status !== "loading");
  const [urlInput, setUrlInput] = React.useState(isBlankBrowserUrl(tabUrl) ? "" : tabUrl);
  const urlFocusedRef = React.useRef(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const urlInputRef = React.useRef<HTMLInputElement>(null);
  const shownRef = React.useRef(false);
  const boundsFrameRef = React.useRef<number | null>(null);
  const lastBoundsRef = React.useRef<{ x: number; y: number; width: number; height: number } | null>(null);

  React.useEffect(() => {
    if (!urlFocusedRef.current) {
      setUrlInput(isBlankBrowserUrl(tabUrl) ? "" : tabUrl);
    }
  }, [tab?.id, tabUrl]);

  const navigate = React.useCallback(() => {
    if (addressLocked) return;
    const next = urlInput.trim();
    if (!next) return;
    const browser = getElectronBrowser();
    if (!browser) return;
    if (tab) {
      void browser.navigate?.(next);
    } else {
      createTab(next);
    }
  }, [addressLocked, createTab, tab, urlInput]);

  const back = React.useCallback(() => {
    void getElectronBrowser()?.back?.();
  }, []);

  const forward = React.useCallback(() => {
    void getElectronBrowser()?.forward?.();
  }, []);

  const reload = React.useCallback(() => {
    void getElectronBrowser()?.reload?.();
  }, []);

  const openExternal = React.useCallback(() => {
    const target = tabUrl.trim();
    if (!isExternalOpenableUrl(target)) return;
    void openDesktopUrl(target);
  }, [tabUrl]);

  const handleUrlKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (addressLocked) return;
    if (event.key === "Enter") {
      event.preventDefault();
      navigate();
      urlInputRef.current?.blur();
    }
  }, [addressLocked, navigate]);

  // 空状态时隐藏原生视图，避免盖住「暂无数据」插画。
  React.useLayoutEffect(() => {
    if (!isAvailable || showEmpty) {
      getElectronBrowser()?.hide?.();
      shownRef.current = false;
      lastBoundsRef.current = null;
    }
  }, [isAvailable, showEmpty]);

  React.useLayoutEffect(() => {
    const browser = getElectronBrowser();
    const content = contentRef.current;
    if (!browser || !content || !isAvailable || showEmpty) {
      return;
    }

    const bounds = computeBounds(content);
    if (bounds.width < 1 || bounds.height < 1) {
      return;
    }

    browser.setBounds?.(bounds);
    lastBoundsRef.current = bounds;
  });

  React.useLayoutEffect(() => {
    const browser = getElectronBrowser();
    const content = contentRef.current;

    if (!browser || !content || !isAvailable || showEmpty) {
      browser?.hide?.();
      shownRef.current = false;
      lastBoundsRef.current = null;

      if (boundsFrameRef.current != null) {
        window.cancelAnimationFrame(boundsFrameRef.current);
        boundsFrameRef.current = null;
      }

      return;
    }

    let disposed = false;

    const resetNativeView = async () => {
      await browser.hide?.();

      if (disposed) {
        return;
      }

      shownRef.current = false;
      lastBoundsRef.current = null;
      boundsFrameRef.current = window.requestAnimationFrame(watchBounds);
    };

    const syncBounds = () => {
      const bounds = computeBounds(content);

      if (bounds.width < 1 || bounds.height < 1 || hasNativeBrowserOccluder()) {
        if (shownRef.current) {
          browser.hide?.();
          shownRef.current = false;
          lastBoundsRef.current = null;
        }

        return;
      }

      if (!shownRef.current) {
        browser.show?.(bounds);
        shownRef.current = true;
        lastBoundsRef.current = bounds;
        return;
      }

      if (!sameBounds(lastBoundsRef.current, bounds)) {
        browser.setBounds?.(bounds);
        lastBoundsRef.current = bounds;
      }
    };

    const watchBounds = () => {
      syncBounds();
      boundsFrameRef.current = window.requestAnimationFrame(watchBounds);
    };

    void resetNativeView();

    const observer = new ResizeObserver(syncBounds);

    observer.observe(content);
    window.addEventListener("resize", syncBounds);
    window.addEventListener("scroll", syncBounds, true);

    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
      window.removeEventListener("scroll", syncBounds, true);

      if (boundsFrameRef.current != null) {
        window.cancelAnimationFrame(boundsFrameRef.current);
        boundsFrameRef.current = null;
      }

      browser.hide?.();
      shownRef.current = false;
      lastBoundsRef.current = null;
    };
  }, [isAvailable, showEmpty, tab?.id]);

  if (!isAvailable) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 text-center text-[13px] text-[var(--mw-gray-3)]">
        {t("workbench.browser_desktop_only")}
      </div>
    );
  }

  return (
    <>
      {/* MasterGo 工具栏始终展示 */}
      <div className={cn("flex shrink-0 items-center gap-3 pb-2", insetClassName)}>
        <div className="flex items-center gap-3">
          <BrowserToolbarButton
            label={t("workbench.browser_back")}
            onClick={back}
            disabled={!tab?.canGoBack}
          >
            <ArrowLeft className="size-3.5" aria-hidden />
          </BrowserToolbarButton>
          <BrowserToolbarButton
            label={t("workbench.browser_forward")}
            onClick={forward}
            disabled={!tab?.canGoForward}
          >
            <ArrowRight className="size-3.5" aria-hidden />
          </BrowserToolbarButton>
        </div>

        <div
          className={cn(
            "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[4px] bg-[var(--mw-gray-9)] px-2",
            addressLocked && "opacity-90",
          )}
        >
          <Globe className="size-3.5 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
          <input
            ref={urlInputRef}
            type="text"
            className={cn(
              "min-w-0 flex-1 bg-transparent text-[12px] leading-5 text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-3)]",
              addressLocked && "cursor-default",
            )}
            value={urlInput}
            readOnly={addressLocked}
            onChange={(event) => {
              if (addressLocked) return;
              setUrlInput(event.target.value);
            }}
            onKeyDown={handleUrlKeyDown}
            onFocus={() => {
              if (addressLocked) return;
              urlFocusedRef.current = true;
              urlInputRef.current?.select();
            }}
            onBlur={() => {
              urlFocusedRef.current = false;
            }}
            placeholder={t("workbench.browser_url_placeholder")}
            spellCheck={false}
            autoComplete="off"
            aria-label={t("workbench.browser_url_placeholder")}
            title={addressLocked ? t("workbench.browser_address_locked") : undefined}
          />
        </div>

        <BrowserToolbarButton
          label={t("workbench.browser_reload")}
          onClick={reload}
          disabled={!tab || showEmpty}
        >
          {tab?.status === "loading" ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <RotateCw className="size-3.5" aria-hidden />
          )}
        </BrowserToolbarButton>

        <BrowserToolbarButton
          label={t("workbench.browser_open_external")}
          onClick={openExternal}
          disabled={!isExternalOpenableUrl(tabUrl)}
        >
          <Globe className="size-3.5" aria-hidden />
        </BrowserToolbarButton>
      </div>

      {showEmpty ? (
        <BrowserEmptyState />
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <div ref={contentRef} className="h-full overflow-hidden" />
        </div>
      )}
    </>
  );
}

export function SidePanel({
  projectId,
  sessionId,
  insetClassName = "px-4",
}: SidePanelProps) {
  const scope = React.useMemo<BrowserPanelScope>(() => ({
    projectId,
    displayRootSessionId: sessionId,
  }), [projectId, sessionId]);
  const { createTab } = useSidePanelTabs(scope);
  const activeTab = useActivePanelTab(scope);

  return (
    <TooltipProvider delay={1000}>
      <div className="flex h-full min-h-0 flex-col">
        <div className={cn("shrink-0 py-3", insetClassName)}>
          <div className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
            {t("workbench.mode_browser")}
          </div>
        </div>

        <BrowserChrome tab={activeTab} createTab={createTab} insetClassName={insetClassName} />
      </div>
    </TooltipProvider>
  );
}
