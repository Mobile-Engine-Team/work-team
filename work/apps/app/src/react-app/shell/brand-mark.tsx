/** @jsxImportSource react */

import { cn } from "@/lib/utils";
import { BRAND_MARK_SRC } from "./brand";

/**
 * 默认使用通用品牌标识，场景可传入品牌配置中的专用资产。
 * 只约束一个尺寸（如 h-6 w-auto），保持原始比例与完整图形。
 */
export function BrandMark({ className, src = BRAND_MARK_SRC }: { className?: string; src?: string }) {
  return (
    <img
      src={src}
      alt="MobileWork"
      className={cn("object-contain", className)}
      decoding="async"
      draggable={false}
    />
  );
}
