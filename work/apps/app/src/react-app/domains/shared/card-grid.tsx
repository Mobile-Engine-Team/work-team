/** @jsxImportSource react */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 自适应卡片网格（专家 / 专家团 / 技能 / 工具共用）。
 * 列数、卡宽、间距规则由 `.mw-card-grid`（app/index.css）承载：
 * 348/354 双档基准（≥1440 视口切 354）、最少 2 列、单卡上限 420（>1920 随视口档位放大至 504）、余量优先涨卡、超出转列间距。
 */
export function CardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mw-card-grid", className)}>{children}</div>;
}
