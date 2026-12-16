"use client"

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

import { cn } from "@/lib/utils"

function TooltipProvider({
  delay = 0,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delay={delay}
      {...props}
    />
  )
}

function Tooltip({ ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/**
 * MobileWork chrome tip — 会话框 / 步骤 / 侧栏菜单 / 历史等共用：
 * 浅色 Gray1 黑底 + Gray10 白字，深色 --mw-tooltip-surface；
 * 4×12 padding、圆角 4、软阴影；可选菱形箭头（与气泡同色）。
 *
 * 层级：z-[300]，必须高于所有内容浮层——批注输入浮层 z-[100]、
 * 各域模态 z-[120]、asset-did-badge 弹层 z-[200]（tooltip 可能从这些
 * 浮层内部触发，z-50 会被压在下面）；低于启动遮罩 z-[1000] / 调试浮层
 * z-[1100] / 新手引导聚光 z-[9998]。
 */
function TooltipContent({
  className,
  arrowClassName,
  side = "top",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  showArrow = false,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  > & {
    /** MasterGo diamond arrow (default off; sidebar chrome tips pass true). */
    showArrow?: boolean
    /** Arrow fill follows the bubble by default; override when tip surface is customized. */
    arrowClassName?: string
  }) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-[300]"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "z-[300] inline-flex w-fit max-w-xs origin-(--transform-origin) items-center",
            // 黑底白字：padding 4×12、圆角 4、12/20。
            "rounded-[4px] bg-[var(--mw-gray-1)] px-3 py-1 text-xs leading-5 font-normal text-[var(--mw-gray-10)]",
            "shadow-[0_0_12px_rgba(0,0,0,0.12)]",
            "dark:bg-[var(--mw-tooltip-surface)] dark:text-white dark:shadow-[0_0_12px_rgba(0,0,0,0.4)]",
            "data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-start-2 data-[side=inline-start]:slide-in-from-end-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
            "data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            "**:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm has-data-[slot=kbd]:pe-1.5",
            className,
          )}
          {...props}
        >
          {children}
          {showArrow ? (
            <TooltipPrimitive.Arrow
              data-slot="tooltip-arrow"
              className={cn(
                // 菱形箭头与气泡同色。
                "z-40 size-[8.69px] rotate-45 rounded-tr-[2px] bg-[var(--mw-gray-1)] dark:bg-[var(--mw-tooltip-surface)]",
                "data-[side=bottom]:-top-[4.3px] data-[side=top]:-bottom-[4.3px]",
                "data-[side=left]:-right-[4.3px] data-[side=right]:-left-[4.3px]",
                arrowClassName,
              )}
            />
          ) : null}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
