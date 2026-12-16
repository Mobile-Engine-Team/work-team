/** @jsxImportSource react */

import type { ReactElement } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** 工具栏按钮 hover：顶部单行，带箭头。 */
export function ComposerHoverTip(props: {
  label: string;
  children: ReactElement;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Tooltip open={props.open} onOpenChange={props.onOpenChange}>
      <TooltipTrigger
        closeOnClick={!props.disabled}
        render={props.disabled ? (triggerProps) => (
          // 禁用按钮由外层接收点击，只打开提示，按钮自身保持原生禁用。
          <span
            {...triggerProps}
            className="inline-flex [&>button]:pointer-events-none"
            tabIndex={0}
            aria-label={props.label}
            onClick={() => props.onOpenChange?.(true)}
          >
            {props.children}
          </span>
        ) : props.children}
      />
      <TooltipContent side="top" sideOffset={6} showArrow>
        {props.label}
      </TooltipContent>
    </Tooltip>
  );
}

/** 技能 / 专家 / 工具列表面板共用：右侧标题 + 描述，左对齐。 */
export function PickerHoverTip(props: {
  title: string;
  description?: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={props.children} />
      <TooltipContent
        side="right"
        sideOffset={6}
        showArrow
        className="max-w-[360px] flex-col items-stretch gap-0.5 whitespace-normal py-1.5"
      >
        <span className="w-full text-[12px] leading-5 text-[var(--mw-picker-hover-text)]">{props.title}</span>
        {props.description ? (
          <span className="w-full text-[12px] leading-5 text-[var(--mw-picker-hover-text)]">{props.description}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

/** 专家/数智员工最近召唤行：只展示能力介绍；没有介绍时完全不弹悬浮窗。 */
export function DescriptionHoverTip(props: {
  description?: string;
  children: ReactElement;
}) {
  const description = props.description?.trim();
  if (!description) return props.children;
  return (
    <Tooltip>
      <TooltipTrigger render={props.children} />
      <TooltipContent
        side="right"
        sideOffset={6}
        showArrow
        className="max-w-[360px] whitespace-normal py-1.5"
      >
        <span className="text-[12px] leading-5 text-[var(--mw-gray-10)]">{description}</span>
      </TooltipContent>
    </Tooltip>
  );
}
