/** @jsxImportSource react */
import type * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { MwButton } from "../kit";

/** MasterGo Dialog 危险确认图标（与登出确认同源：圆形感叹号，color/error）。 */
export function MwDialogWarningIcon() {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center text-[var(--mw-error)]" aria-hidden>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" className="size-[21px]" fill="none">
        <path
          d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024Z M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
          fill="currentColor"
          fillRule="evenodd"
        />
      </svg>
    </span>
  );
}

/** MasterGo basic_close：实心 X。lg 默认 8×8；md 关闭钮用 10×10。 */
export function MwDialogCloseIcon(props: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="4 4 7.99 7.99" className={cn("size-2", props.className)} fill="none" aria-hidden>
      <path
        d="M7.99998827734375,8.919226677343751C7.99998827734375,8.919226677343751,11.07588957734375,11.99512817734375,11.07588957734375,11.99512817734375C11.07588957734375,11.99512817734375,11.99512817734375,11.07588957734375,11.99512817734375,11.07588957734375C11.99512817734375,11.99512817734375,8.919226677343751,7.99998827734375,8.919226677343751,7.99998827734375C8.919226677343751,7.99998827734375,11.99512817734375,4.92408698734375,11.99512817734375,4.92408698734375C11.99512817734375,4.92408698734375,11.07588957734375,4.00484841415175,11.07588957734375,4.00484841415175C11.07588957734375,4.00484841415175,7.99998827734375,7.08074977734375,7.99998827734375,7.08074977734375C7.99998827734375,7.08074977734375,4.92406040734375,4.00482177734375,4.92406040734375,4.00482177734375C4.92406040734375,4.00482177734375,4.00482177734375,4.92406040734375,4.00482177734375,4.92406040734375C4.00482177734375,4.92406040734375,7.08074977734375,7.99998827734375,7.08074977734375,7.99998827734375C7.08074977734375,7.99998827734375,4.00482177734375,11.075916277343751,4.00482177734375,11.075916277343751C4.00482177734375,11.075916277343751,4.92406040734375,11.99515487734375,4.92406040734375,11.99515487734375C4.92406040734375,11.99515487734375,7.99998827734375,8.919226677343751,7.99998827734375,8.919226677343751Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * 通用二次确认弹窗(中移信息设计规范 Dialog)。
 * MasterGo 429:19930（默认 md）：下限 330/392 宽（根级/嵌套），标题 20/28 PingFang SC 单行不换行，仅标题过长时弹窗撑开；提醒 icon 上垫 2px；描述 14 PingFang SC Gray2 不撑宽、过长换行且居中，底栏 88×36 双按钮 gap 16。
 * size="lg" 走 MasterGo 791:56171 Dialog 规格：384 宽、无描边、阴影 组件shadow-2、
 * 标题 20/28 中黑体居中、右上 8px 实心关闭钮、底栏 132×34 双按钮 gap 16、遮罩 50% 黑。
 * 确认按钮可切 brand / danger（danger 走 --mw-error）。
 */
export function MwConfirmDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "brand" | "danger";
  busy?: boolean;
  icon?: React.ReactNode;
  showClose?: boolean;
  confirmFirst?: boolean;
  /** 嵌在设置弹窗内时需要更高 z-index 与强制遮罩；侧栏等根级确认传 false。 */
  nested?: boolean;
  /** lg = MasterGo 791:56171 Dialog 规格（见上），取消授权确认使用。
   *  xl = 486×232 删除确认规格（自动化批量删除）。 */
  size?: "md" | "lg" | "xl";
  onConfirm: () => void;
}) {
  const tone = props.tone ?? "brand";
  const nested = props.nested ?? true;
  const size = props.size ?? "md";
  const lg = size === "lg";
  const xl = size === "xl";
  // xl（486×232 删除确认）标题是纯文字、靠 pe-8 让出关闭钮后居中，设计稿没有危险图标。
  const icon =
    props.icon ?? (tone === "danger" && !xl ? <MwDialogWarningIcon /> : null);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        {/* nested：Base UI 默认「嵌套 dialog 不渲染 backdrop」。z-[55] 夹在设置弹窗
            (z-50)与本弹窗(z-[60])之间，让遮罩罩住设置页。 */}
        <DialogOverlay
          forceRender={nested || undefined}
          className={
            nested
              ? "z-[55] bg-[var(--mw-settings-overlay)] backdrop-blur-sm"
              : lg
                ? "bg-black/50"
                : undefined
          }
        />
        <DialogPrimitive.Popup
          aria-label={typeof props.title === "string" ? props.title : t("mw_settings.common.confirm")}
          className={cn(
            "fixed start-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col rounded-[8px] bg-[var(--mw-dialog-surface)] px-6 py-6 outline-none",
            lg
              ? "z-50 w-[min(384px,calc(100%-2rem))] shadow-[0_5px_12px_rgba(59,64,80,0.1)] dark:shadow-[var(--mw-account-dialog-shadow)]"
              : xl
                ? "z-50 min-h-[232px] w-[min(486px,calc(100%-2rem))] justify-between border border-[var(--mw-gray-6)] shadow-[var(--mw-account-dialog-shadow)]"
                : cn(
                  "w-max max-w-[calc(100%-2rem)] border border-[var(--mw-gray-6)] shadow-[var(--mw-account-dialog-shadow)]",
                  nested
                    ? "z-[60] min-w-[min(392px,calc(100%-2rem))]"
                    : "z-50 min-w-[min(330px,calc(100%-2rem))]",
                ),
          )}
        >
          {props.showClose ? (
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="absolute end-6 top-6 z-10 flex size-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              {lg ? (
                <span className="flex items-center justify-center text-[var(--mw-gray-1)]">
                  <MwDialogCloseIcon />
                </span>
              ) : xl ? (
                /* 486×232 规格：× 可视尺寸 12×12，距右/距顶各 30。lucide 的 × 只占图标框一半，
                   所以用 size-6 的框才画得出 12px；描边按设计稿收细到 1.5。 */
                <X className="size-6" strokeWidth={1.5} />
              ) : (
                <span className="pt-1.5">
                  <MwDialogCloseIcon className="size-2.5" />
                </span>
              )}
            </DialogPrimitive.Close>
          ) : null}
          <div className="flex flex-col">
            {/* showClose 只垫右侧，给绝对定位关闭钮留空；左边沿用弹窗外边距。
                md 标题 20/28 PingFang SC、whitespace-nowrap，仅标题撑开弹窗宽。
                lg 规格标题在整行严格居中（MasterGo 791:56180），不垫右侧。 */}
            <span
              className={cn(
                "flex items-center justify-center gap-2 text-center",
                lg
                  ? "min-w-0 text-[20px] font-medium leading-[28px] text-[var(--mw-gray-1)]"
                  : "whitespace-nowrap text-[20px] font-medium leading-[28px] text-[var(--mw-gray-1)] [font-family:var(--mw-font-family-cn)]",
                props.showClose && !lg && "pe-8",
              )}
            >
              {icon ? <span className={cn(!lg && !xl && "pt-0.5")}>{icon}</span> : null}
              <span className={lg ? "min-w-0 break-words" : "whitespace-nowrap"}>{props.title}</span>
            </span>
            {props.description ? (
              <span
                className={cn(
                  "pb-8 text-center text-[14px] font-normal text-[var(--mw-gray-2)] [font-family:var(--mw-font-family-cn)]",
                  /* xl 按删除确认设计稿：描述首行距标题 34、行距 26（两行 → 232 高，三行 → 258 高）；
                     md/lg 保持原规格。 */
                  xl ? "pt-[34px] leading-[26px]" : "pt-6 leading-[22px]",
                  // md：w-0 min-w-full 让描述不参与弹窗固有宽度，只按标题定宽后换行；换行仍居中。
                  !lg && !xl && "w-0 min-w-full",
                )}
              >
                {props.description}
              </span>
            ) : null}
          </div>
          {/* 底栏间距：md/lg 为 16，xl 按删除确认设计稿取 24（两枚 88 宽按钮合计 200，正好居中）。 */}
          <div className={cn("flex justify-center", xl ? "gap-6" : "gap-4")}>
            {props.confirmFirst ? (
              <>
                <ConfirmButton {...props} tone={tone} actionClass={ACTION_CLASS[size]} />
                <CancelButton {...props} actionClass={ACTION_CLASS[size]} />
              </>
            ) : (
              <>
                <CancelButton {...props} actionClass={ACTION_CLASS[size]} />
                <ConfirmButton {...props} tone={tone} actionClass={ACTION_CLASS[size]} />
              </>
            )}
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/** 底栏按钮尺寸：md = 429:19930（88×36），lg = 791:56171（132×34），
 *  xl = 删除确认（88×40，高度即 MwButton 默认值，只补最小宽度）。 */
const ACTION_CLASS = {
  md: "h-9 min-w-[88px] px-4 text-[16px] leading-6",
  lg: "h-[34px] min-w-[132px] px-4 text-[16px] leading-6",
  xl: "min-w-[88px]",
} as const;

function CancelButton(
  props: Pick<Parameters<typeof MwConfirmDialog>[0], "busy" | "cancelLabel" | "onOpenChange"> & {
    actionClass: string;
  },
) {
  return (
    <MwButton
      variant="secondary"
      size="md"
      className={props.actionClass}
      disabled={props.busy}
      onClick={() => props.onOpenChange(false)}
    >
      {props.cancelLabel ?? t("mw_settings.common.cancel")}
    </MwButton>
  );
}

function ConfirmButton(
  props: Pick<Parameters<typeof MwConfirmDialog>[0], "busy" | "confirmLabel" | "onConfirm"> & {
    tone: "brand" | "danger";
    actionClass: string;
  },
) {
  return (
    <MwButton
      variant={props.tone === "danger" ? "danger" : "primary"}
      size="md"
      className={cn(
        props.actionClass,
        props.tone === "danger" && "bg-[var(--mw-error)] hover:bg-[var(--mw-error-hover)] hover:opacity-100",
      )}
      disabled={props.busy}
      onClick={props.onConfirm}
    >
      {props.busy ? t("mw_settings.common.processing") : (props.confirmLabel ?? t("mw_settings.common.confirm"))}
    </MwButton>
  );
}
