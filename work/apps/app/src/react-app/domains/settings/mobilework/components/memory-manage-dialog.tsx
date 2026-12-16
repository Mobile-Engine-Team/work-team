/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { MwButton } from "../kit";
import type { MemoryDoc } from "../lib/conversation-memory";

/**
 * 管理记忆弹窗:查看完整记忆详情,支持手动编辑保存与重置(删除)。
 * 重置走父级二次确认(onRequestReset),文案见 memory 页。
 */
export function MemoryManageDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: MemoryDoc;
  onSave: (content: string) => Promise<void> | void;
  onRequestReset: () => void;
}) {
  const [draft, setDraft] = useState(props.doc.content);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (props.open) setDraft(props.doc.content);
  }, [props.open, props.doc.content]);

  const dirty = draft !== props.doc.content;

  const save = async () => {
    setSaving(true);
    try {
      await props.onSave(draft);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.memory.manage_title")}
          className="fixed start-1/2 top-1/2 z-[60] flex h-[min(587px,calc(100%-2rem))] w-[min(766px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <header className="flex h-[58px] shrink-0 items-center justify-between px-6 pt-2">
            <span className="text-[20px] font-semibold leading-7 text-[var(--mw-gray-1)]">{t("mw_settings.memory.manage_title")}</span>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>

          <div className="flex min-h-0 flex-1 flex-col gap-4 px-6">
            <p className="text-[13px] leading-5 text-[var(--mw-gray-3)]">
              {t("mw_settings.memory.manage_description")}
            </p>
            <textarea
              aria-label={t("mw_settings.memory.content")}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("mw_settings.memory.content_empty")}
              className="min-h-[300px] flex-1 resize-none rounded-[12px] border-0 bg-[var(--mw-gray-9)] p-4 text-[14px] leading-6 text-[var(--mw-gray-2)] outline-none focus:ring-1 focus:ring-[var(--mw-brand)]"
            />
          </div>

          <footer className="flex shrink-0 items-center justify-center gap-8 px-6 py-5">
            <MwButton variant="danger" className="h-10 w-[194px]" onClick={props.onRequestReset}>
              {t("mw_settings.memory.reset_title")}
            </MwButton>
            <MwButton variant="primary" className="h-10 w-[194px]" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? t("mw_settings.common.saving") : t("mw_settings.common.save")}
            </MwButton>
          </footer>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
