/** @jsxImportSource react */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import type { SkillEntry } from "../tabs-skills";
import { useSkillOffShelf } from "./use-skill-off-shelf";

/** 下架原因字数上限（接口契约：remark 非必填，≤500 字）。 */
const OFF_SHELF_REMARK_MAX = 500;

/** 已安装技能下架确认弹窗（hi-fi：标题 + 说明三行 + 原因 textarea + 取消/确认）。
 * 确认后走 useSkillOffShelf 管线（offshelf 接口 + registry 回写）；提交中禁用
 * 取消/关闭，失败错误条展示、弹窗不关可重试；成功 toast 后关闭。 */
export function AssetOffShelfDialog({
  skill,
  onClose,
  onOffShelved,
}: {
  skill: SkillEntry;
  onClose: () => void;
  onOffShelved: () => void;
}) {
  const [remark, setRemark] = useState("");
  const { stage, submitError, submit } = useSkillOffShelf({ skillId: skill.id });
  const submitting = stage === "submitting";

  const handleConfirm = () => {
    if (submitting) return;
    void (async () => {
      const ok = await submit(remark);
      if (ok) {
        toast.success(t("skills.off_shelf_success_toast", { name: skill.name }), {
          duration: 3000,
          position: "top-center",
        });
        onOffShelved();
      }
    })();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent className="max-w-[520px] gap-0 rounded-lg p-6 sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-medium leading-7 text-[var(--mw-gray-1)]">
            {t("skills.off_shelf_dialog_title")}
          </DialogTitle>
        </DialogHeader>

        <div className="mt-4 flex flex-col text-sm leading-[22px] text-[var(--mw-gray-2)]">
          <span>{t("skills.off_shelf_dialog_desc_confirm")}</span>
          <span>{t("skills.off_shelf_dialog_desc_installed_keep")}</span>
          <span>{t("skills.off_shelf_dialog_desc_reason")}</span>
        </div>

        {/* 字数计数器叠放在输入框内部右下角（textarea 底部留白避让）。 */}
        <div className="relative mt-4">
          <Textarea
            className="field-sizing-fixed h-[120px] w-full resize-none rounded-[3px] border-[var(--mw-gray-6)] bg-white pb-7 text-sm placeholder:text-[var(--mw-gray-4)] focus-visible:ring-0 dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:placeholder:text-[var(--mw-gray-4)]"
            maxLength={OFF_SHELF_REMARK_MAX}
            placeholder={t("skills.off_shelf_remark_placeholder")}
            value={remark}
            disabled={submitting}
            onChange={(event) => setRemark(event.target.value)}
          />
          {/* 计数器带与输入框同色背景垫底：文本滚动穿过时被遮住，不与文字视觉重叠。 */}
          <div className="pointer-events-none absolute right-3 bottom-1.5 z-10 rounded bg-white px-1 text-xs leading-5 text-[var(--mw-gray-4)] dark:bg-dls-surface">
            {remark.length} / {OFF_SHELF_REMARK_MAX}
          </div>
        </div>

        {submitError ? (
          <div className="mt-4 rounded border border-[var(--mw-error)]/40 px-3 py-2 text-sm text-[var(--mw-error)]">
            {submitError}
          </div>
        ) : null}

        <div className="mt-6 flex items-center justify-end gap-3">
          <Button
            variant="outline"
            className="h-10 w-[108px] rounded border-[var(--mw-gray-6)] bg-white text-sm text-[var(--mw-gray-2)] shadow-none before:shadow-none hover:bg-[var(--mw-gray-9)] dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:hover:bg-dls-canvas"
            disabled={submitting}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className="h-10 w-[108px] rounded bg-[var(--mw-brand)] text-sm text-white shadow-none before:shadow-none hover:bg-[var(--mw-brand-dark)]"
            disabled={submitting}
            onClick={handleConfirm}
          >
            {submitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("skills.off_shelf_submitting")}
              </>
            ) : (
              t("skills.off_shelf_confirm")
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
