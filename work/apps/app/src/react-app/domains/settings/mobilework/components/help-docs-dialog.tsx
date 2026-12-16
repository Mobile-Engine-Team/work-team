/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { Markdown } from "@/components/ui/markdown";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { MOBILEWORK_HELP_DOCS } from "../content/help-docs";

export function HelpDocsDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label="帮助文档"
          className="fixed start-1/2 top-1/2 z-[60] flex max-h-[min(560px,calc(100%-2rem))] w-[min(560px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.18)] outline-none"
        >
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
            <span className="text-[16px] font-medium text-[var(--mw-gray-1)]">帮助文档</span>
            <DialogPrimitive.Close
              aria-label="关闭"
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-[14px] text-[var(--mw-gray-2)]">
            <Markdown>{MOBILEWORK_HELP_DOCS}</Markdown>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
