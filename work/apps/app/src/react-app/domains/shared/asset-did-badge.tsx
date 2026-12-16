/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";

import securityCertifiedMark from "@/assets/shared/security-certified.png";
import { t } from "@/i18n";

import { visibleDidValue } from "./did";

const CLOSE_MS = 120;

/** MasterGo 7:59864 / 7:5036 `basic_check-circle-filled` — 14px, success green. */
function SecurityCertifiedCheckIcon({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" className={className} fill="currentColor" aria-hidden>
      <path
        fillRule="evenodd"
        d="M8 15c3.866 0 7-3.134 7-7s-3.134-7-7-7-7 3.134-7 7 3.134 7 7 7ZM4.5 8.207 5.207 7.5 7 9.293 10.792 5.5 11.5 6.208 7 10.707z"
      />
    </svg>
  );
}

/**
 * MasterGo 7:58517 — 标题后 18px 认证标（IMG_5587）+ tooltip 7:59849。
 * Hover 或点击图标显示；无 didContent 时不渲染。
 *
 * Popover portals to document.body. z-[200] sits above ExpertDetailModal (z-120).
 * Card fill uses `--mw-surface` (no `dark:` utilities).
 */
export function AssetDidBadge({ did }: { did: unknown }) {
  const visible = visibleDidValue(did);
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  if (!visible) return null;

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    if (pinned.current) return;
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_MS);
  };
  const show = () => {
    cancelClose();
    setOpen(true);
  };

  return (
    <span className="ml-1 inline-flex shrink-0">
      <PopoverPrimitive.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) pinned.current = false;
          setOpen(next);
        }}
      >
        <PopoverPrimitive.Trigger
          nativeButton
          aria-label={t("assets.security_certified")}
          className="inline-flex size-[18px] shrink-0 items-center justify-center"
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            pinned.current = true;
            show();
          }}
          onMouseEnter={show}
          onMouseLeave={scheduleClose}
        >
          <img
            src={securityCertifiedMark}
            alt=""
            className="size-[18px] shrink-0 object-contain"
            aria-hidden
          />
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Positioner
            side="top"
            align="center"
            sideOffset={8}
            className="isolate z-[200]"
          >
            <PopoverPrimitive.Popup
              className="relative w-[213px] rounded-[4px] bg-[var(--mw-surface)] p-2 px-3 font-[var(--mw-font-family-cn)] shadow-[var(--mw-shadow-12)] outline-none after:absolute after:top-full after:left-1/2 after:-translate-x-1/2 after:border-4 after:border-transparent after:border-t-[var(--mw-surface)]"
              onClick={(event) => event.stopPropagation()}
              onMouseEnter={show}
              onMouseLeave={scheduleClose}
            >
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <span className="inline-flex size-[14px] shrink-0 items-center justify-center text-[var(--mw-success-normal)]">
                    <SecurityCertifiedCheckIcon className="size-[12.25px]" />
                  </span>
                  <span className="text-[12px] leading-5 font-medium text-[var(--mw-success-normal)]">
                    {t("assets.security_certified")}
                  </span>
                </div>
                <p className="break-all text-[12px] leading-5 font-normal text-[var(--mw-gray-1)]">
                  {t("assets.did_value", { did: visible })}
                </p>
              </div>
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </span>
  );
}
