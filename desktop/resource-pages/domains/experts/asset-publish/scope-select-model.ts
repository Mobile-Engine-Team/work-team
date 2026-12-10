/**
 * 指定范围选择（资产发布）纯模型：组织/人员互斥变更（默认树按一级组织归组）、
 * 人员分页「加载更多」判定。无 React / 网络依赖，便于 bun test 覆盖。
 */

import type { PublishScopeOrg, PublishScopeUser } from "../../shared/asset-publish-api";

/**
 * ancestorIds：组织祖先链（从一级组织到直接父级的 id 序列，根节点为空数组）；
 * 搜索平铺的命中节点间真实祖先关系客户端不可知，记空数组（不参与同链互斥）。
 */
export type SelectedScopeOrg = PublishScopeOrg & { ancestorIds: string[] };

/** 已选人员：orgId 强制携带（纯人员搜索结果缺失时记空串）；
 * orgChain = 所属组织链（一级组织 → 直属组织的 id 序列，纯人员搜索置空数组，互斥由 orgId 精确项兜底）。 */
export type SelectedScopeUser = PublishScopeUser & { orgId: string; orgChain: string[] };

/** 发布范围选中值：组织↔人员、组织↔组织均按同链（祖先-后代）互斥，
 * 兄弟组织与跨链可共存。 */
export type ScopeSelection = { orgs: SelectedScopeOrg[]; users: SelectedScopeUser[] };

export const EMPTY_SCOPE_SELECTION: ScopeSelection = { orgs: [], users: [] };

/** 勾选/取消组织：勾选时①移除组织链覆盖该组织（orgChain 含其 id）或 orgId 精确匹配的已选人员；
 * ②取消同链组织——已勾的祖先与已勾的后代；兄弟组织与跨链组织不互斥。 */
export function toggleScopeOrg(current: ScopeSelection, org: SelectedScopeOrg): ScopeSelection {
  if (current.orgs.some((item) => item.orgId === org.orgId)) {
    return { ...current, orgs: current.orgs.filter((item) => item.orgId !== org.orgId) };
  }
  return {
    orgs: [...current.orgs.filter((item) => !item.ancestorIds.includes(org.orgId) && !org.ancestorIds.includes(item.orgId)), org],
    users: current.users.filter((user) => !user.orgChain.includes(org.orgId) && user.orgId !== org.orgId),
  };
}

/** 勾选/取消人员：勾选时取消其组织链上（一级组织 → 直属组织）已勾的组织；
 * orgId 精确项保证树外人员（orgChain 置空）取消同组织勾选的能力不回退。 */
export function toggleScopeUser(current: ScopeSelection, user: SelectedScopeUser): ScopeSelection {
  if (current.users.some((item) => item.userId === user.userId)) {
    return { ...current, users: current.users.filter((item) => item.userId !== user.userId) };
  }
  return {
    orgs: current.orgs.filter((item) => !user.orgChain.includes(item.orgId) && item.orgId !== user.orgId),
    users: [...current.users, user],
  };
}

/** 右侧「已选择」chip 单项移除，不触发互斥。 */
export function removeScopeOrg(current: ScopeSelection, orgId: string): ScopeSelection {
  return { ...current, orgs: current.orgs.filter((item) => item.orgId !== orgId) };
}

/** 右侧「已选择」chip 单项移除，不触发互斥。 */
export function removeScopeUser(current: ScopeSelection, userId: string): ScopeSelection {
  return { ...current, users: current.users.filter((item) => item.userId !== userId) };
}

/** 「加载更多」可用判定：total 已知按页数学计算；未知时按「整页返回」启发式兜底
 * （累计条数是 pageSize 整数倍则认为可能还有下一页）。 */
export function hasMoreScopeUsers(input: {
  pageNum: number;
  pageSize: number;
  total: number | null;
  fetchedUsers: readonly PublishScopeUser[];
}): boolean {
  if (input.total != null) return input.pageNum * input.pageSize < input.total;
  return input.fetchedUsers.length > 0 && input.fetchedUsers.length % input.pageSize === 0;
}
