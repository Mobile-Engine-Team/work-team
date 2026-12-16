/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { t } from "@/i18n";
import { useAuth } from "../domains/auth/auth-provider";
import { ClientVersionMark } from "./sidebar-brand-bar";

/**
 * Windows 自绘窗口按钮。系统 Window Controls Overlay 画在网页之上，弹层盖不住；
 * 按钮改成页面里的普通元素，层级低于弹层，遮罩可以一起盖住。
 * 拖动空白顶栏；双击最大化由 Electron 对 app-region:drag 的默认行为处理。
 */
export function WindowCaptionControls() {
  const auth = useAuth();
  const windows = window.__MOBILEWORK_ELECTRON__?.meta?.platform === "windows";
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!windows) return;
    const control = window.__MOBILEWORK_ELECTRON__?.windowControl;
    if (!control?.getChromeState) return;
    let alive = true;
    void control.getChromeState().then((state) => {
      if (alive && typeof state?.maximized === "boolean") setMaximized(state.maximized);
    }).catch(() => undefined);
    const unsubscribe = control.onChromeState?.((state) => {
      if (typeof state?.maximized === "boolean") setMaximized(state.maximized);
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [windows]);

  if (!windows) {
    return (
      <div className="mw-mac-top-base titlebar-drag pointer-events-auto fixed inset-x-0 top-0 z-[24] hidden h-8 items-center justify-end pe-4 bg-[var(--mw-home-page)] mac:flex">
        {auth.status === "signed-in" ? (
          <ClientVersionMark className="titlebar-no-drag max-w-[40%]" />
        ) : null}
      </div>
    );
  }

  const control = window.__MOBILEWORK_ELECTRON__?.windowControl;
  const applyMaximized = (state: { maximized: boolean } | undefined) => {
    if (typeof state?.maximized === "boolean") setMaximized(state.maximized);
  };

  return createPortal(
    <div
      data-mw-window-caption=""
      className="titlebar-drag pointer-events-auto fixed inset-x-0 top-0 z-[25] flex h-8 items-stretch justify-end bg-[var(--mw-home-page)]"
    >
      <div className="titlebar-no-drag flex h-full">
        <CaptionButton
          label={t("shell.window_minimize")}
          onClick={() => {
            void control?.minimize?.().catch(() => undefined);
          }}
        >
          <MinusIcon />
        </CaptionButton>
        <CaptionButton
          label={maximized ? t("shell.window_restore") : t("shell.window_maximize")}
          onClick={() => {
            void control?.toggleMaximize?.().then(applyMaximized).catch(() => undefined);
          }}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </CaptionButton>
        <CaptionButton
          label={t("shell.window_close")}
          close
          onClick={() => {
            void control?.close?.().catch(() => undefined);
          }}
        >
          <CloseIcon />
        </CaptionButton>
      </div>
    </div>,
    document.body,
  );
}

function CaptionButton({
  label,
  close,
  onClick,
  children,
}: {
  label: string;
  close?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={
        close
          ? "flex h-8 w-[46px] items-center justify-center text-[#a1a4a9] hover:bg-[#E81123] hover:text-white"
          : "flex h-8 w-[46px] items-center justify-center text-[#a1a4a9] hover:bg-black/10 dark:hover:bg-white/10 dark:hover:text-[#F9FAFC]"
      }
    >
      {children}
    </button>
  );
}

function MinusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M1 5h8" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

function MaximizeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 10 10" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M3 2.5h4.5V7" fill="none" stroke="currentColor" strokeWidth="1" />
      <rect x="1.5" y="3.5" width="5" height="5" fill="none" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}
