/** @jsxImportSource react */
import type { ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

const DEFAULT_FOOTER_CLASS = "flex shrink-0 justify-end gap-2 border-t border-dls-border px-5 py-3";

/** Centered modal overlay matching the prototype dialog style. */
export function ModalShell({
  title,
  onClose,
  children,
  footer,
  footerClassName,
  shellClassName,
  headerClassName,
  titleClassName,
  bodyClassName,
  width = 560,
  closeOnBackdropClick = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  footerClassName?: string;
  shellClassName?: string;
  headerClassName?: string;
  titleClassName?: string;
  bodyClassName?: string;
  width?: number;
  /** When true (default), clicking the backdrop overlay dismisses the modal. */
  closeOnBackdropClick?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--mw-dialog-overlay)] p-4"
      onClick={closeOnBackdropClick ? onClose : undefined}
    >
      <div
        className={cn(
          "flex max-h-[85vh] w-full flex-col overflow-hidden rounded-2xl bg-[var(--mw-dialog-surface)] shadow-2xl [font-family:var(--mw-font-family-cn)]",
          shellClassName,
        )}
        style={{ maxWidth: width }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={cn(
            "flex shrink-0 items-center justify-between border-b border-dls-border px-5 py-3.5",
            headerClassName,
          )}
        >
          <h2 className={cn("text-[18px] leading-[26px] font-medium text-[var(--mw-gray-1)]", titleClassName)}>
            {title}
          </h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-dls-text-secondary hover:bg-dls-hover">
            <X className="size-4" />
          </button>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-auto p-5", bodyClassName)}>{children}</div>
        {footer ? <div className={cn(DEFAULT_FOOTER_CLASS, footerClassName)}>{footer}</div> : null}
      </div>
    </div>
  );
}

/** Labeled form field wrapper. */
export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: string }) {
  return (
    <div className="mb-4 flex flex-col gap-1.5">
      <label className="text-base text-[var(--mw-gray-2)]">{label}</label>
      {children}
      {hint ? <span className="text-xs text-dls-text-secondary">{hint}</span> : null}
    </div>
  );
}

export const fieldInputClass =
  "w-full rounded-md border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 py-1 text-sm text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]";
