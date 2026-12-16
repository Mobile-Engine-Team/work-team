/**
 * 数智员工 domain 公共出口。只对外暴露 tab 内容组件，其余类型/数据/钩子留在
 * 模块内部，保持与 专家工作区 集成层的最小耦合面。
 */
export { StaffTabContent } from "./staff-tab-content";
export type { StaffMember } from "./staff-types";
