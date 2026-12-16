/**
 * 数智员工 (Digital Staff) domain types.
 *
 * Self-contained within `domains/staff/`. The `StaffMember` shape mirrors the
 * raw `saas智能体数智员工` listing returned by the legacy robotList API, with a
 * few UI-only fields (`avatarIcon`, `gradient`) layered on for mock rendering.
 */
import type { LucideIcon } from "lucide-react";

export interface StaffMember {
  /** 智能体 ID，对应 legacy `agentId`。 */
  agentId: number;
  /** 显示名称，对应 legacy `agentName`，如「磐小智」。 */
  agentName: string;
  /** 智能体图标标识，对应 legacy `agentIcon`。 */
  agentIcon: string;
  /** 更新时间，对应 legacy `updateTime`。 */
  updateTime: string;
  /** 一句话简介，对应 legacy `agentDesc`。 */
  agentDesc: string;
  /** 开场白，对应 legacy `prologue`。 */
  prologue: string;
  /** 推荐问题列表，对应 legacy `questions`。 */
  questions: string[];
  /** 是否已删除，对应 legacy `isDelete`。 */
  isDelete: boolean;
  /** 业务领域 ID，对应 legacy `businessTypeId`。 */
  businessTypeId: number;
  /**
   * 在线状态。对齐 legacy robotList 的 status 枚举：
   * 1=在线，2=已下架，3=已删除，4=无权限。
   */
  status: number;
  /** 是否置顶，对应 legacy `top`。 */
  top: boolean;
  /** 创建人/申请人详情，对应 legacy `ownerDetail`。 */
  ownerDetail?: string;
  /** 创建人用户名，对应 legacy `createUserName`。 */
  createUserName: string;
  /** 头像 */
  avatarIcon?: string;
}
