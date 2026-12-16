/** @jsxImportSource react */
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { MwDialogWarningIcon } from "@/react-app/domains/settings/mobilework/components/mw-confirm-dialog";

/**
 * 「完全访问权限」使用须知：沙箱生效时多一条黑名单豁免说明（PRD 4.4）。
 * tooltip 与确认弹窗共用这份列表；tooltip 另追加「可随时切回」。
 */
export function fullAccessNotes(sandboxActive: boolean): string[] {
  return [
    t("composer.permission_note_reduce_confirm"),
    t("composer.permission_note_sensitive_ops"),
    t("composer.permission_note_trust_only"),
    ...(sandboxActive ? [t("composer.permission_note_blacklist_exempt")] : []),
  ];
}

/**
 * 悬浮「使用须知」白卡的内容（hi-fi 19:12013 / PRD 4.4）：档位选择器与沙箱审批面板共用，
 * 比确认弹窗多一条「可随时切回」。
 */
export function FullAccessNotesCard({ sandboxActive }: { sandboxActive: boolean }) {
  return (
    <>
      <p className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
        {t("composer.permission_notes_title")}
      </p>
      <ul className="mt-2 text-[12px] leading-5 text-[var(--mw-gray-2)]">
        {fullAccessNotes(sandboxActive).map((note) => (
          <li key={note}>· {note}</li>
        ))}
        <li>· {t("composer.permission_note_switch_back")}</li>
      </ul>
    </>
  );
}

/** 开启「完全访问权限」前的危险确认（hi-fi 19:11706）。权限弹窗与沙箱审批面板复用本弹窗。 */
export function FullAccessConfirmDialog(props: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onConfirm: () => void;
  sandboxActive: boolean;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex max-w-[482px] flex-col items-center gap-6 rounded-lg px-6 py-8 shadow-[0_5px_12px_rgba(59,64,80,0.1)] ring-0 sm:max-w-[482px]"
      >
        <div className="flex flex-col items-center gap-4">
          <div className="flex items-center justify-center gap-2">
            <MwDialogWarningIcon />
            <h2 className="text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">
              {t("composer.permission_confirm_title")}
            </h2>
          </div>
          <p className="text-center text-[14px] leading-[22px] text-[color:var(--mw-gray-3)]">
            {t("composer.permission_confirm_desc")}
          </p>
        </div>

        <ul className="w-full rounded-md bg-[color:var(--mw-error-surface)] p-4 text-[14px] leading-[22px] text-[color:var(--mw-error)]">
          {fullAccessNotes(props.sandboxActive).map((note) => (
            <li key={note}>· {note}</li>
          ))}
        </ul>

        <div className="flex w-full items-center justify-center gap-4">
          <button
            type="button"
            onClick={() => props.onOpenChange(false)}
            className="h-10 flex-1 rounded-[4px] border border-[color:var(--mw-gray-6)] text-[16px] leading-6 text-[color:var(--mw-gray-2)] transition-colors hover:bg-[color:var(--mw-hover)]"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={props.onConfirm}
            className="h-10 flex-1 rounded-[4px] bg-[color:var(--mw-error)] text-[16px] leading-6 text-white transition-colors hover:bg-[color:var(--mw-error-hover)]"
          >
            {t("composer.permission_confirm_ok")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
