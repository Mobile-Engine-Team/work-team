import type { ReactNode } from "react";

import { TooltipContent } from "@/components/ui/tooltip";

/** 模型能力说明 tip：与技能/专家 PickerHoverTip 同形（右侧 + 左侧箭头）。 */
export function ModelFeatureTooltipContent({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <TooltipContent
      side="right"
      sideOffset={6}
      showArrow
      className="block w-36 max-w-36 whitespace-normal text-left text-pretty"
    >
      {children}
    </TooltipContent>
  );
}
