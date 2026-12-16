/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import closeIcon from "../assets/icon-close.png";
import warningIcon from "../assets/warning-icon.png";

/**
 * 通用确认弹窗：标题、文案、按钮文字均可由调用方传入。
 * 样式基准：宽 300px、圆角 8px、白底、0 5px 12px rgba(59,64,80,0.1) 阴影；
 * 高度由内容撑开。标题（带 warning 图标）与文案居中，按钮居中排列（返回=白底描边，确认=红底）。
 * 叉号 / 返回仅关闭本弹窗，确认按钮同时触发 onConfirm。
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  cancelText = "返回",
  confirmText = "确认",
  onCancel,
  onConfirm,
  overlayClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 弹窗标题。 */
  title: string;
  /** 弹窗文案。 */
  description: string;
  /** 返回按钮文字，默认「返回」。 */
  cancelText?: string;
  /** 确认按钮文字，默认「确认」。 */
  confirmText?: string;
  /** 点击返回。 */
  onCancel?: () => void;
  /** 点击确认。 */
  onConfirm?: () => void;
  /** 蒙版额外类名（如让蒙版顶部让出标题栏、与所在抽屉蒙版高度一致）。 */
  overlayClassName?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <div
          aria-hidden="true"
          className={cn("fixed inset-0 z-[60] bg-black/30", overlayClassName)}
          onClick={() => onOpenChange(false)}
        />
        <DialogPrimitive.Popup
          data-slot="staff-confirm-dialog"
          className={cn(
            "fixed top-1/2 start-1/2 z-[60] flex w-[300px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] bg-[#FFFFFF] shadow-[0px_5px_12px_0px_rgba(59,64,80,0.1)] outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          {/* 右上角叉号：仅关闭确认弹窗 */}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="absolute right-3 top-3 flex size-6 items-center justify-center rounded-[4px]"
            aria-label="关闭"
          >
            <img src={closeIcon} alt="" className="size-3" />
          </button>

          {/* 标题（带 warning 图标） + 文案 + 按钮：内边距 14px，标题距顶 10px、距文案 10px、文案距按钮 10px，按钮紧贴底部内边距 */}
          <div className="flex flex-col p-[14px]">
            <DialogPrimitive.Title className="mt-[10px] flex shrink-0 items-center justify-center gap-2 text-[16px] font-semibold text-[#121314] dark:text-[#FFFFFF]">
              <img src={warningIcon} alt="" className="size-5 shrink-0" />
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="mt-[24px] text-center text-[14px] font-normal text-[#383C40] dark:text-[#F9FAFC]">
              {description}
            </DialogPrimitive.Description>
            <div className="mt-[24px] flex shrink-0 items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => {
                  onCancel?.();
                  onOpenChange(false);
                }}
                className="flex h-9 w-[88px] items-center justify-center rounded-[4px] border border-[#DCE1E6] bg-[#FFFFFF] text-[16px] font-normal text-[#383C40] transition-colors hover:bg-[var(--mw-hover)] dark:border-[#444548] dark:bg-[#3A3B3F] dark:text-[#F9FAFC]"
              >
                {cancelText}
              </button>
              <button
                type="button"
                onClick={() => {
                  onConfirm?.();
                  onOpenChange(false);
                }}
                className="flex h-9 w-[88px] items-center justify-center rounded-[4px] bg-[#E5616E] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:opacity-90"
              >
                {confirmText}
              </button>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
