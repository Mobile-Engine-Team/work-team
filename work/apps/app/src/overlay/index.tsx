/** @jsxImportSource react */
import * as React from "react";
import ReactDOM from "react-dom/client";

import { bootstrapTheme } from "../app/theme";
import { cn } from "../lib/utils";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut } from "./context-menu";
import "../app/index.css";

type ContextMenuItem = {
  id: string;
  label: string;
  iconName?: "copy" | "external" | "close";
  disabled?: boolean;
  active?: boolean;
  shortcut?: string;
  separatorBefore?: boolean;
};

type ContextMenuRequest = {
  id: string;
  source: string;
  variant?: "default" | "workbench";
  /** 主窗口已解析主题；有值时覆盖 overlay 本地 bootstrap，避免浅色主窗弹出深色面板。 */
  theme?: "light" | "dark";
  items: ContextMenuItem[];
};

function applyOverlayTheme(theme: "light" | "dark" | undefined) {
  if (theme !== "light" && theme !== "dark") return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

type MenuOverlayApi = {
  ready: () => void;
  onShow: (callback: (request: ContextMenuRequest) => void) => () => void;
  choose: (requestId: string, itemId: string) => void;
  close: (requestId?: string) => void;
};

const MENU_ITEM_SELECTOR = "button[data-slot='context-menu-item']:not(:disabled), button[data-slot='workbench-menu-item']:not(:disabled)";

declare global {
  interface Window {
    __MOBILEWORK_MENU_OVERLAY__?: MenuOverlayApi;
  }
}

function WorkbenchMenuSurface({
  request,
  onChoose,
  onClose,
}: {
  request: ContextMenuRequest;
  onChoose: (itemId: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      // p-2 给 shadow 留边，避免 WebContentsView 裁切阴影（对齐原先 Dropdown 视觉）
      className="box-border flex h-dvh w-full items-start justify-start overflow-hidden bg-transparent p-2 text-[var(--mw-gray-1)]"
      onKeyDown={(event) => {
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR));
        const currentIndex = Math.max(buttons.indexOf(document.activeElement as HTMLButtonElement), 0);
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          buttons[(currentIndex + 1) % buttons.length]?.focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          buttons[(currentIndex - 1 + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      <div
        role="menu"
        aria-label={request.source}
        className="flex min-w-[128px] flex-col gap-2 rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
      >
        {request.items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-slot="workbench-menu-item"
            disabled={item.disabled}
            onClick={() => onChoose(item.id)}
            className={cn(
              "cursor-pointer whitespace-nowrap rounded-[3px] px-2 py-0.5 text-left text-[14px] leading-[22px] outline-none",
              item.active
                ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]"
                : "text-[var(--mw-gray-1)] hover:bg-[var(--mw-gray-9)] focus:bg-[var(--mw-gray-9)]",
              item.disabled && "pointer-events-none opacity-50",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ContextMenuSurface({
  request,
  onChoose,
  onClose,
}: {
  request: ContextMenuRequest;
  onChoose: (itemId: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="dark h-dvh overflow-hidden bg-transparent p-px text-popover-foreground"
      onKeyDown={(event) => {
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR));
        const currentIndex = Math.max(buttons.indexOf(document.activeElement as HTMLButtonElement), 0);
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          buttons[(currentIndex + 1) % buttons.length]?.focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          buttons[(currentIndex - 1 + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      <ContextMenuContent
        role="menu"
        aria-label={`${request.source} context menu`}
        className="w-full"
      >
        {request.items.map((item) => {
          return (
            <React.Fragment key={item.id}>
              {item.separatorBefore ? <ContextMenuSeparator /> : null}
              <ContextMenuItem
                role="menuitem"
                disabled={item.disabled}
                onClick={() => onChoose(item.id)}
              >
                <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                {item.shortcut ? <ContextMenuShortcut>{item.shortcut}</ContextMenuShortcut> : null}
              </ContextMenuItem>
            </React.Fragment>
          );
        })}
      </ContextMenuContent>
    </div>
  );
}

function OverlayApp() {
  const [request, setRequest] = React.useState<ContextMenuRequest | null>(null);
  const api = window.__MOBILEWORK_MENU_OVERLAY__;

  React.useEffect(() => {
    if (!api) return;
    const unsubscribe = api.onShow((nextRequest) => {
      applyOverlayTheme(nextRequest.theme);
      setRequest(nextRequest);
    });
    api.ready();
    return unsubscribe;
  }, [api]);

  if (!api || !request) return null;

  if (request.variant === "workbench") {
    return (
      <WorkbenchMenuSurface
        request={request}
        onChoose={(itemId) => api.choose(request.id, itemId)}
        onClose={() => api.close(request.id)}
      />
    );
  }

  return (
    <ContextMenuSurface
      request={request}
      onChoose={(itemId) => api.choose(request.id, itemId)}
      onClose={() => api.close(request.id)}
    />
  );
}

bootstrapTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Overlay root element not found");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <OverlayApp />
  </React.StrictMode>,
);
