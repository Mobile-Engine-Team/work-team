/** @jsxImportSource react */
import type * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { MwButton } from "../kit";

export function AccountLogoutDialogBody(props: {
  title: React.ReactNode;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  closeLabel: string;
  processingLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      aria-busy={props.busy}
      className="relative flex h-[192px] w-full flex-col overflow-hidden bg-[var(--mw-dialog-surface)] p-6"
    >
      <header className="relative flex h-[30px] shrink-0 items-center justify-center">
        <div className="flex items-center gap-2">
          <span className="flex size-6 items-center justify-center text-[var(--mw-account-danger)]" aria-hidden="true">
            <span className="block size-[21px] [&>svg]:block [&>svg]:size-full"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0.9999978581429 0.9999978581429 14.0000031418571 14.0000031418571" width="24" height="24"><path d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024Z
M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z
M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z" fill="currentColor"/></svg></span>
          </span>
          <h2 id="account-logout-dialog-title"
            className="text-center text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]"
          >
            {props.title}
          </h2>
        </div>
        <button
          type="button"
          aria-label={props.closeLabel}
          className="absolute right-0 top-[3px] flex size-6 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)] disabled:cursor-not-allowed disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          <span className="block size-3 [&>svg]:block [&>svg]:size-full" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="4.00482177734375 4.00482177734375 7.9903064 7.990333100000001" width="24" height="24"><path d="M7.99998827734375,8.919226677343751C7.99998827734375,8.919226677343751,11.07588957734375,11.99512817734375,11.07588957734375,11.99512817734375C11.07588957734375,11.99512817734375,11.99512817734375,11.07588957734375,11.99512817734375,11.07588957734375C11.99512817734375,11.07588957734375,8.919226677343751,7.99998827734375,8.919226677343751,7.99998827734375C8.919226677343751,7.99998827734375,11.99512817734375,4.92408698734375,11.99512817734375,4.92408698734375C11.99512817734375,4.92408698734375,11.07588957734375,4.00484841415175,11.07588957734375,4.00484841415175C11.07588957734375,4.00484841415175,7.99998827734375,7.08074977734375,7.99998827734375,7.08074977734375C7.99998827734375,7.08074977734375,4.92406040734375,4.00482177734375,4.92406040734375,4.00482177734375C4.92406040734375,4.00482177734375,4.00482177734375,4.92406040734375,4.00482177734375,4.92406040734375C4.00482177734375,4.92406040734375,7.08074977734375,7.99998827734375,7.08074977734375,7.99998827734375C7.08074977734375,7.99998827734375,4.00482177734375,11.075916277343751,4.00482177734375,11.075916277343751C4.00482177734375,11.075916277343751,4.92406040734375,11.99515487734375,4.92406040734375,11.99515487734375C4.92406040734375,11.99515487734375,7.99998827734375,8.919226677343751,7.99998827734375,8.919226677343751Z" fill="currentColor"/></svg>
          </span>
        </button>
      </header>

      <div className="flex h-[78px] shrink-0 items-start justify-center pt-6">
        <p id="account-logout-dialog-description"
          className="text-center text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)]"
        >
          {props.description}
        </p>
      </div>

      <footer className="flex h-9 shrink-0 items-center justify-center gap-4">
        <MwButton
          variant="secondary"
          className="h-9 w-[88px] rounded-[4px] px-4 text-[16px] font-normal !border-[var(--mw-dialog-cancel-border)] !bg-[var(--mw-dialog-cancel-bg)] !text-[var(--mw-dialog-cancel-fg)] hover:!bg-[var(--mw-hover)] dark:hover:!bg-[var(--mw-settings-nav-active)]"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          {props.cancelLabel}
        </MwButton>
        <MwButton
          variant="danger"
          className="h-9 w-[88px] rounded-[4px] px-3 text-[16px] font-normal !bg-[var(--mw-account-danger)] hover:!bg-[var(--mw-account-danger-hover)]"
          disabled={props.busy}
          onClick={props.onConfirm}
        >
          <span
            role={props.busy ? "status" : undefined}
            aria-live={props.busy ? "polite" : undefined}
          >
            {props.busy ? props.processingLabel : props.confirmLabel}
          </span>
        </MwButton>
      </footer>
    </div>
  );
}

export function AccountLogoutDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  closeLabel: string;
  processingLabel: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const cancel = () => props.onOpenChange(false);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-[var(--mw-account-dialog-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-labelledby="account-logout-dialog-title"
          aria-describedby="account-logout-dialog-description"
          className="fixed start-1/2 top-1/2 z-[60] h-[192px] w-[min(356px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <AccountLogoutDialogBody
            title={props.title}
            description={props.description}
            confirmLabel={props.confirmLabel}
            cancelLabel={props.cancelLabel}
            closeLabel={props.closeLabel}
            processingLabel={props.processingLabel}
            busy={props.busy}
            onCancel={cancel}
            onConfirm={props.onConfirm}
          />
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
