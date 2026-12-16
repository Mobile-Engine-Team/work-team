import * as React from "react"
import { Toaster as Sonner, toast as sonnerToast, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon, type LucideIcon, XIcon } from "lucide-react"
import { cva, type VariantProps } from "class-variance-authority"
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

function useTheme() {
  return React.useSyncExternalStore(
    subscribeToTheme,
    getResolvedThemeMode,
    getResolvedThemeMode,
  )
}

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useTheme()

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={{
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--border-radius": "var(--radius)",
      }}
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

type ToastType = "default" | "success" | "info" | "warning" | "error"

interface ToastAction {
  label: React.ReactNode
  onClick: () => void
  disabled?: boolean
  /** 异步恢复操作可保留提示，待调用方确认成功后关闭。 */
  dismissOnClick?: boolean
}

interface ToastOptions {
  id?: string | number
  description?: React.ReactNode
  action?: ToastAction
  cancel?: ToastAction
  /**
   * 与文案同行的轻量动作（如「取消发送」）。与 `action`/`cancel` 不同：它**保持顶部
   * Message 药丸样式**，不会把 toast 变成右下角的操作卡片——需要「就在这句话后面接一个
   * 按钮」时用它。
   */
  inlineAction?: ToastAction
  duration?: number
  dismissible?: boolean
  /** Defaults: simple notifications top-center; action toasts bottom-right. */
  position?: ToasterProps["position"]
}

const TOAST_ICONS: Record<Exclude<ToastType, "default">, LucideIcon> = {
  success: CircleCheckIcon,
  info: InfoIcon,
  warning: TriangleAlertIcon,
  error: OctagonXIcon,
}

/**
 * MasterGo「Message 全局提示」success 图标（layer 488:17368 check-circle-filled）。
 * 工具连接成功 / 断开等 notification toast 与设计稿对齐，不用彩色底砖。
 */
function MessageSuccessIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14Zm3.016-8.752a.75.75 0 1 0-1.061-1.06L7.363 8.959 5.925 7.521a.75.75 0 1 0-1.061 1.06l1.909 1.91a.75.75 0 0 0 1.061 0l3.182-3.182Z"
      />
    </svg>
  )
}

/** MasterGo「Message 全局提示」warning 图标（#F8B02D 圆形感叹号，20×20）。 */
function MessageWarningIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="10" r="8.75" fill="currentColor" />
      <path d="M10 5.4v6" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="10" cy="14.35" r="0.95" fill="#fff" />
    </svg>
  )
}

const toastTile = cva(
  "flex shrink-0 items-center justify-center",
  {
    variants: {
      type: {
        default: "text-sky-11",
        success: "text-emerald-11",
        info: "text-sky-11",
        warning: "text-amber-11",
        error: "text-red-11",
      },
      size: {
        // mt-0.5 optically aligns the large tile with multi-line title rows (items-start).
        default: "mt-0.5 size-10 rounded-2xl border",
        sm: "size-4",
      },
    },
    compoundVariants: [
      { size: "default", type: "default", className: "border-sky-6/40 bg-sky-4/80" },
      { size: "default", type: "success", className: "border-emerald-6/40 bg-emerald-4/80" },
      { size: "default", type: "info", className: "border-sky-6/40 bg-sky-4/80" },
      { size: "default", type: "warning", className: "border-amber-6/40 bg-amber-4/80" },
      { size: "default", type: "error", className: "border-red-6/40 bg-red-4/80" },
    ],
    defaultVariants: { type: "default", size: "default" },
  },
)

interface ToastIconProps extends VariantProps<typeof toastTile> {
  className?: string
  /** MasterGo Message 全局提示：success 用设计稿 check-circle。 */
  messageChrome?: boolean
}

function ToastIcon({ className, type, size, messageChrome }: ToastIconProps) {
  if (!type || type === "default") {
    return null;
  }

  if (messageChrome && type === "success") {
    return <MessageSuccessIcon className={cn("size-5 shrink-0 text-[var(--mw-success)]", className)} />
  }

  if (messageChrome && type === "warning") {
    return <MessageWarningIcon className={cn("size-5 shrink-0 text-[var(--mw-notice)]", className)} />
  }

  const Icon = TOAST_ICONS[type]

  return (
    <div className={cn(toastTile({ type, size, className }), messageChrome && "size-5 text-[var(--mw-gray-1)]")}>
      <Icon className={messageChrome ? "size-5" : "size-4"} />
    </div>
  )
}

function ToastCloseButton({
  id,
  className,
}: {
  id: string | number
  className?: string
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Close"
      className={cn(
        "shrink-0 rounded-full text-muted-foreground hover:text-foreground",
        className,
      )}
      onClick={() => sonnerToast.dismiss(id)}
    >
      <XIcon className="size-4" />
    </Button>
  )
}

interface ToastCardProps {
  id: string | number
  type: ToastType
  title: React.ReactNode
  description?: React.ReactNode
  action?: ToastAction
  cancel?: ToastAction
  inlineAction?: ToastAction
  notification?: boolean
  dismissible?: boolean
}

function ToastCard({ id, type, title, description, action, cancel, inlineAction, notification, dismissible }: ToastCardProps) {
  // 无 action 的轻量提示 → MasterGo「Message 全局提示」(488:17348)：白底、6px 圆角、
  // Gray6 描边、Shadow-3、icon+文案 8px；成功态绿色勾、无关闭钮（对齐 closeBtn:false）。
  if (notification) {
    return (
      <div
        className="flex w-max max-w-[min(582px,92vw)] items-center gap-2 rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-message-surface)] px-6 py-[13px] shadow-[var(--mw-message-shadow)]"
        role="status"
      >
        <ToastIcon type={type} size="sm" messageChrome />
        <div className="flex min-w-0 flex-col justify-center">
          <p className="min-w-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)]">{title}</p>
          {description ? (
            <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{description}</p>
          ) : null}
        </div>
        {inlineAction ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-1 h-6 shrink-0 px-2 text-[13px] font-normal text-[var(--mw-brand)] hover:bg-[var(--mw-gray-8)]"
            disabled={inlineAction.disabled}
            onClick={() => {
              inlineAction.onClick()
              if (inlineAction.dismissOnClick !== false) sonnerToast.dismiss(id)
            }}
          >
            {inlineAction.label}
          </Button>
        ) : null}
      </div>
    )
  }

  return (
    <div className={cn("flex w-full items-start gap-3 rounded-2xl border border-border bg-popover/95 backdrop-blur-sm p-4 text-popover-foreground shadow-md md:max-w-sm ring-1 ring-popover-border/20")}>
      <ToastIcon type={type} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
         <p className="min-w-0 text-sm font-medium">{title}</p>
         {dismissible !== false ? <ToastCloseButton id={id} className="-mr-1.5 -mt-1" /> : null}
        </div>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        {action || cancel ? (
          <div className="mt-2 flex gap-2">
            {action ? (
              <Button
                size="sm"
                disabled={action.disabled}
                onClick={() => {
                  action.onClick()
                  if (action.dismissOnClick !== false) sonnerToast.dismiss(id)
                }}
              >
                {action.label}
              </Button>
            ) : null}
            {cancel ? (
              <Button
                size="sm"
                variant="outline"
                disabled={cancel.disabled}
                onClick={() => {
                  cancel.onClick()
                  if (cancel.dismissOnClick !== false) sonnerToast.dismiss(id)
                }}
              >
                {cancel.label}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function showToast(type: ToastType, message: React.ReactNode, options?: ToastOptions) {
  const notification = options?.action === undefined && options?.cancel === undefined;

  return sonnerToast.custom(
    (id) => (
      <ToastCard
        id={id}
        type={type}
        title={message}
        description={options?.description}
        action={options?.action}
        cancel={options?.cancel}
        inlineAction={options?.inlineAction}
        notification={notification}
        dismissible={options?.dismissible}
      />
    ),
    {
      // NOTE: do NOT pass `id: undefined` here. sonner's `toast.custom` reads
      // `data.id || counter++` to build the id handed to the render fn (which
      // our × button uses for `dismiss`), then spreads `...data` over it — so an
      // explicit `id: undefined` overwrites that id back to undefined and makes
      // `create` mint a *different* id (counter++ again). The result is the
      // rendered toast and the close button disagree on the id, so dismiss/×
      // (and the returned id) silently no-op. Only set `id` when defined.
      ...(options?.id !== undefined ? { id: options.id } : {}),
      duration: options?.duration,
      dismissible: options?.dismissible,
      description: undefined,
      action: undefined,
      cancel: undefined,
      position:
        options?.position ?? (notification ? "top-center" : "bottom-right"),
    },
  )
}

const toast = Object.assign(
  (message: React.ReactNode, options?: ToastOptions) => showToast("default", message, options),
  {
    success: (message: React.ReactNode, options?: ToastOptions) => showToast("success", message, options),
    info: (message: React.ReactNode, options?: ToastOptions) => showToast("info", message, options),
    warning: (message: React.ReactNode, options?: ToastOptions) => showToast("warning", message, options),
    error: (message: React.ReactNode, options?: ToastOptions) => showToast("error", message, options),
    dismiss: (id?: string | number) => sonnerToast.dismiss(id),
    /**
     * 完全自定义内容的 escape hatch。项目 ToastCard 无法覆盖的视觉（如中移信息
     * 设计规范 Message 全局提示）走此入口；消费方需自行保证明暗主题适配与可访问性。
     */
    custom: sonnerToast.custom,
  },
)

export { Toaster, toast }
