/** @jsxImportSource react */
import { useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** tooltip 最大宽度：数字为 px；`"80%"` 形式为触发容器宽度的百分比。 */
type ContentMaxWidth = number | `${number}%`;

interface TruncationTooltipProps {
  /** 完整文本；溢出时作为 tooltip 内容展示。 */
  text: string;
  /** 截断行数：1 为单行（`truncate`），>1 为多行截断（line-clamp），默认 1。 */
  lines?: number;
  /** 文本 span 的样式类（与组件自带的 `min-w-0`/截断样式合并，可覆盖）。 */
  className?: string;
  /**
   * 自定义触发器元素（如整个 li）；缺省时以文本 span 自身作为触发器。
   * 组件会自动为其追加 `min-w-0`，使其在 flex 布局中可收缩，无需调用方手动处理。
   */
  trigger?: ReactElement;
  /** 追加在文本之后的触发器内容（如右箭头图标），仅当提供 `trigger` 时渲染。 */
  trailing?: ReactNode;
  /** tooltip 内容容器的额外样式。 */
  contentClassName?: string;
  /**
   * tooltip 最大宽度：数字为 px；百分比字符串（如 `"80%"`）为触发容器宽度的百分比；
   * 缺省取触发容器宽度（等价 100%）。
   */
  contentMaxWidth?: ContentMaxWidth;
  contentSide?: "top" | "bottom" | "left" | "right";
  contentSideOffset?: number;
  contentAlign?: "start" | "center" | "end";
}

/** 解析 `"80%"` 形式的百分比数值；非百分比（数字或未传）返回 null。 */
function percentOf(value: ContentMaxWidth | undefined): number | null {
  if (typeof value !== "string" || !value.endsWith("%")) return null;
  const percent = Number.parseFloat(value);
  return Number.isFinite(percent) ? percent : null;
}

/**
 * 文本截断时展示省略号，hover 显示完整内容的 tooltip。
 *
 * 惰性测量：不在挂载时预计算，而是在 tooltip 即将打开（hover/focus）时读取
 * 文本 span 的尺寸判断是否溢出（单行比 `scrollWidth`，多行比 `scrollHeight`），
 * 未溢出则取消本次打开。因此未 hover 的实例零开销，无 ResizeObserver、无额外渲染。
 *
 * 默认以文本 span 自身作为触发器；传 `trigger`（如整个 li）后，触发器包裹文本与
 * `trailing` 内容，hover 触发器任意位置均会显示 tooltip。
 *
 * 无论触发器是 flex 容器（如 `li.flex`）还是普通块级元素（如 `p`），都能正常截断：
 * 文本 span 固定为块级，触发器补 `min-w-0` 以便在 flex 布局中收缩。
 */
function TruncationTooltip({
  text,
  lines = 1,
  className,
  trigger,
  trailing,
  contentClassName,
  contentMaxWidth,
  contentSide = "top",
  contentSideOffset = 8,
  contentAlign = "start",
}: TruncationTooltipProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [maxWidth, setMaxWidth] = useState<number>();

  // 绝对 px 直接使用；百分比/缺省在打开时按触发容器宽度换算。
  const resolvedMaxWidth =
    typeof contentMaxWidth === "number" ? contentMaxWidth : maxWidth;

  // 单行时用 `block` 保证 span 成为块级盒（非 flex 触发器如 <p> 下也能截断），再配 `truncate`。
  const spanClasses = cn(className, "min-w-0", lines === 1 && "block truncate");
  // 多行截断用 line-clamp（-webkit-box + 钳制行数）；单行沿用 `truncate`。
  const spanStyle: CSSProperties | undefined =
    lines > 1
      ? {
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: lines,
          overflow: "hidden",
        }
      : undefined;

  return (
    <Tooltip
      onOpenChange={(nextOpen, eventDetails) => {
        if (!nextOpen) return;
        const el = ref.current;
        if (!el) {
          eventDetails.cancel();
          return;
        }
        const overflowing =
          lines === 1
            ? el.scrollWidth > el.clientWidth + 1
            : el.scrollHeight > el.clientHeight + 1;
        if (!overflowing) {
          eventDetails.cancel();
          return;
        }
        if (typeof contentMaxWidth === "number") return;
        // 触发容器：提供 `trigger` 时为其包裹后的父元素（如整个 li），否则即文本 span 自身。
        const container = trigger ? el.parentElement : el;
        const width = container?.clientWidth;
        const ratio = percentOf(contentMaxWidth) ?? 100;
        setMaxWidth(width ? (width * ratio) / 100 : undefined);
      }}
    >
      <TooltipTrigger
        className={trigger ? "min-w-0" : undefined}
        render={
          trigger ?? (
            <span ref={ref} className={spanClasses} style={spanStyle} />
          )
        }
      >
        {trigger ? (
          <>
            <span ref={ref} className={spanClasses} style={spanStyle}>
              {text}
            </span>
            {trailing}
          </>
        ) : (
          text
        )}
      </TooltipTrigger>
      <TooltipContent
        side={contentSide}
        sideOffset={contentSideOffset}
        align={contentAlign}
        showArrow
        className={cn("wrap-anywhere", contentClassName)}
        style={resolvedMaxWidth ? { maxWidth: resolvedMaxWidth } : undefined}
      >
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export { TruncationTooltip };
