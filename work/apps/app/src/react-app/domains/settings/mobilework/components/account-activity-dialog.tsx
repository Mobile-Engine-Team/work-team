/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import type { LoginAuditEntry } from "../lib/account-storage";

export function AccountActivityDialog(props: {
  open: boolean;
  entries: LoginAuditEntry[];
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label="登录记录"
          className="fixed start-1/2 top-1/2 z-[60] flex max-h-[min(480px,calc(100%-2rem))] w-[min(480px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.18)] outline-none"
        >
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
            <span className="text-[16px] font-medium text-[var(--mw-gray-1)]">最近登录</span>
            <DialogPrimitive.Close
              aria-label="关闭"
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {props.entries.length === 0 ? (
              <p className="py-6 text-center text-[14px] text-[var(--mw-gray-3)]">暂无登录记录</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {props.entries.map((entry) => (
                  <li
                    key={entry.at}
                    className="rounded-[8px] border border-[var(--mw-gray-6)] px-3 py-2"
                  >
                    <div className="text-[14px] font-medium text-[var(--mw-gray-1)]">{entry.device}</div>
                    <div className="text-[13px] text-[var(--mw-gray-3)]">{entry.detail}</div>
                    <div className="text-[12px] text-[var(--mw-gray-4)]">
                      {new Date(entry.at).toLocaleString()}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
