/**
 * MobileWork top-level module routes. The six-module IA from
 * mobilework-todo-list §5.4: 任务 / 技能 / 连接器 / 专家 / 自动化 / 管理者视图,
 * plus 设置. "任务" reuses the existing session experience at /session.
 */

export const MODULE_ROUTES = {
  tasks: "/session",
  files: "/files",
  // 技能 / 连接器 now live as tabs inside the unified 专家工作区.
  skills: "/experts/skills",
  connectors: "/experts/connectors",
  experts: "/experts",
  knowledge: "/knowledge",
  automation: "/automation",
  console: "/console",
  models: "/settings/ai",
  settings: "/settings/general",
} as const;

export type ModuleKey = keyof typeof MODULE_ROUTES;

/** New module base paths registered as standalone routes in app-root. */
export const MODULE_BASE_PATHS = {
  files: "/files",
  experts: "/experts",
  knowledge: "/knowledge",
  automation: "/automation",
  console: "/console",
} as const;
