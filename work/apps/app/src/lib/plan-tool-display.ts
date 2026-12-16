/**
 * 引擎计划模式切换工具（plan_exit / plan_enter）在对话工具卡片行里的产品化展示名。
 *
 * 这两个工具名是引擎内部协议标识（随包 @mobile-coder/engine 0.1.2）；不注册展示元信息时
 * 通用动态工具兜底会直接把 `plan_exit` / `plan_enter` 显示给用户。展示名唯一来源放这里，
 * 由 `components/chat/message-list.tsx` 的 TOOL_KINDS 消费。
 */
const PLAN_TOOL_NAMES = ["plan_exit", "plan_enter"] as const;

export type PlanToolName = (typeof PLAN_TOOL_NAMES)[number];

export const PLAN_TOOL_DISPLAY_LABELS: Record<PlanToolName, string> = {
  plan_exit: "切换到执行模式",
  plan_enter: "进入计划模式",
};

export function isPlanToolName(name: string): name is PlanToolName {
  return (PLAN_TOOL_NAMES as readonly string[]).includes(name);
}

/** 展示名；非计划切换工具返回 undefined（保持通用兜底行为）。 */
export function planToolDisplayLabel(name: string): string | undefined {
  return isPlanToolName(name) ? PLAN_TOOL_DISPLAY_LABELS[name] : undefined;
}
