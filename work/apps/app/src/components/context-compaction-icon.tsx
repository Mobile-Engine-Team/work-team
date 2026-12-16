import { cn } from "@/lib/utils";

// 保留设计稿原始矢量；菜单与输入标签共用紫色压缩图标，状态分隔线保留独立状态图标。
const inlineIconUrl = new URL("../assets/compaction/inline.svg", import.meta.url).href;
export const COMPACTION_COMMAND_ICON_URL = new URL("../assets/compaction/command.svg", import.meta.url).href;
const completedIconUrl = new URL("../assets/compaction/completed.svg", import.meta.url).href;

export function ContextCompactionIcon({ className, variant = "command" }: {
  className?: string;
  variant?: "command" | "inline" | "completed";
}) {
  const src = variant === "command" ? COMPACTION_COMMAND_ICON_URL : variant === "completed" ? completedIconUrl : inlineIconUrl;
  return <img alt="" aria-hidden="true" draggable={false} src={src} className={cn("size-4 shrink-0 object-contain", className)} />;
}
