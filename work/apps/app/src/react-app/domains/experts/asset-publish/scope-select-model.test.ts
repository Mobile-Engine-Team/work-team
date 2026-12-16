/**
 * 指定范围选择纯模型 + 接口容错解析单测。
 * 运行：pnpm --filter @mobilework/app test:asset-publish-scope
 */

import { describe, expect, test } from "bun:test";

import {
  parseScopeOrgNodes,
  parseScopeUserPage,
} from "../../shared/asset-publish-api";
import {
  EMPTY_SCOPE_SELECTION,
  hasMoreScopeUsers,
  removeScopeOrg,
  removeScopeUser,
  toggleScopeOrg,
  toggleScopeUser,
  type ScopeSelection,
  type SelectedScopeOrg,
  type SelectedScopeUser,
} from "./scope-select-model";

// 树结构：一级组织 A(root-a) → 子组织 B(b) → B1(b1)；B 的兄弟 C(c)；另一棵一级组织 R(root-r)。
const ORG_A: SelectedScopeOrg = { orgId: "root-a", orgName: "一级组织A", ancestorIds: [] };
const ORG_B: SelectedScopeOrg = { orgId: "b", orgName: "A的子公司B", ancestorIds: ["root-a"] };
const ORG_C: SelectedScopeOrg = { orgId: "c", orgName: "A的子公司C", ancestorIds: ["root-a"] };
const ORG_B1: SelectedScopeOrg = { orgId: "b1", orgName: "B的子公司B1", ancestorIds: ["root-a", "b"] };
const ORG_R: SelectedScopeOrg = { orgId: "root-r", orgName: "一级组织R", ancestorIds: [] };
// 人员组织链 = 一级组织 → 直属组织。
const USER_OF_B: SelectedScopeUser = { userId: "u1", userName: "张三", orgId: "b", orgChain: ["root-a", "b"] };
const USER_OF_R: SelectedScopeUser = { userId: "u2", userName: "李四", orgId: "root-r", orgChain: ["root-r"] };
// 退化口径 fixture：无祖先链组织 + 纯人员搜索人员（orgChain 置空，互斥走 orgId 精确项）。
const ORG_BJ: SelectedScopeOrg = { orgId: "bj", orgName: "北京公司", ancestorIds: [] };
const ORG_SH: SelectedScopeOrg = { orgId: "sh", orgName: "上海公司", ancestorIds: [] };
const USER_OF_BJ: SelectedScopeUser = { userId: "u1", userName: "张三", orgId: "bj", orgChain: ["bj"] };
const USER_OF_SH: SelectedScopeUser = { userId: "u2", userName: "李四", orgId: "sh", orgChain: ["sh"] };

describe("toggleScopeOrg（组织↔人员同链互斥）", () => {
  test("勾选一级组织 A 清掉 A 全子树覆盖的已选人员，跨链人员保留", () => {
    const current: ScopeSelection = { orgs: [], users: [USER_OF_B, USER_OF_R] };
    const next = toggleScopeOrg(current, ORG_A);
    expect(next.users).toEqual([USER_OF_R]);
  });

  test("勾选子组织 B 清掉 B 覆盖的已选人员（链含 b），跨链人员与组织保留", () => {
    const current: ScopeSelection = { orgs: [ORG_R], users: [USER_OF_B, USER_OF_R] };
    const next = toggleScopeOrg(current, ORG_B);
    expect(next.orgs).toEqual([ORG_R, ORG_B]);
    expect(next.users).toEqual([USER_OF_R]);
  });

  test("勾选组织清掉 orgId 精确匹配的树外人员（orgChain 置空兜底）", () => {
    const current: ScopeSelection = { orgs: [], users: [{ userId: "u1", userName: "张三", orgId: "b", orgChain: [] }] };
    const next = toggleScopeOrg(current, ORG_B);
    expect(next.users).toEqual([]);
  });

  test("取消勾选组织仅移除自身，不影响人员", () => {
    const current: ScopeSelection = { orgs: [ORG_BJ, ORG_SH], users: [USER_OF_SH] };
    const next = toggleScopeOrg(current, ORG_BJ);
    expect(next.orgs).toEqual([ORG_SH]);
    expect(next.users).toEqual([USER_OF_SH]);
  });

  test("空选择起步可勾选", () => {
    const next = toggleScopeOrg(EMPTY_SCOPE_SELECTION, ORG_BJ);
    expect(next.orgs).toEqual([ORG_BJ]);
    expect(next.users).toEqual([]);
  });
});

describe("toggleScopeUser（组织↔人员同链互斥）", () => {
  test("勾选 B 下人员取消组织链上已勾的一级组织 A 与 B，兄弟 C 保留（不连坐）", () => {
    const current: ScopeSelection = { orgs: [ORG_A, ORG_B, ORG_C], users: [] };
    const next = toggleScopeUser(current, USER_OF_B);
    expect(next.orgs).toEqual([ORG_C]);
    expect(next.users).toEqual([USER_OF_B]);
  });

  test("跨链组织勾选保留", () => {
    const current: ScopeSelection = { orgs: [ORG_R], users: [] };
    const next = toggleScopeUser(current, USER_OF_B);
    expect(next.orgs).toEqual([ORG_R]);
    expect(next.users).toEqual([USER_OF_B]);
  });

  test("勾选人员时自动取消其所属组织的组织勾选，其他组织保留", () => {
    const current: ScopeSelection = { orgs: [ORG_BJ, ORG_SH], users: [] };
    const next = toggleScopeUser(current, USER_OF_BJ);
    expect(next.orgs).toEqual([ORG_SH]);
    expect(next.users).toEqual([USER_OF_BJ]);
  });

  test("纯人员搜索人员（orgChain 置空）仍按 orgId 精确取消树内同组织勾选", () => {
    const current: ScopeSelection = { orgs: [ORG_B], users: [] };
    const next = toggleScopeUser(current, { userId: "u1", userName: "张三", orgId: "b", orgChain: [] });
    expect(next.orgs).toEqual([]);
    expect(next.users).toEqual([{ userId: "u1", userName: "张三", orgId: "b", orgChain: [] }]);
  });

  test("缺失归属（orgId/orgChain 空串与空数组）不影响任何组织勾选", () => {
    const current: ScopeSelection = { orgs: [ORG_BJ], users: [] };
    const next = toggleScopeUser(current, { userId: "u9", userName: "王五", orgId: "", orgChain: [] });
    expect(next.orgs).toEqual([ORG_BJ]);
    expect(next.users).toEqual([{ userId: "u9", userName: "王五", orgId: "", orgChain: [] }]);
  });

  test("取消勾选人员仅移除该人员", () => {
    const current: ScopeSelection = { orgs: [], users: [USER_OF_BJ, USER_OF_SH] };
    const next = toggleScopeUser(current, USER_OF_BJ);
    expect(next.users).toEqual([USER_OF_SH]);
  });
});

describe("toggleScopeOrg（组织↔组织同链互斥：祖先-后代，兄弟共存）", () => {
  test("勾选一级组织 A 移除已勾的后代（B 与 B1），跨链组织 R 保留", () => {
    const current: ScopeSelection = { orgs: [ORG_B, ORG_B1, ORG_R], users: [] };
    const next = toggleScopeOrg(current, ORG_A);
    expect(next.orgs).toEqual([ORG_R, ORG_A]);
  });

  test("勾选二级 B 移除已勾的祖先 A 与后代 B1，兄弟 C 保留", () => {
    const current: ScopeSelection = { orgs: [ORG_A, ORG_B1, ORG_C], users: [] };
    const next = toggleScopeOrg(current, ORG_B);
    expect(next.orgs).toEqual([ORG_C, ORG_B]);
  });

  test("取消勾选不做链路清理，仅移除自身", () => {
    const current: ScopeSelection = { orgs: [ORG_A, ORG_B], users: [] };
    const next = toggleScopeOrg(current, ORG_B);
    expect(next.orgs).toEqual([ORG_A]);
  });
});

describe("chip 单项移除", () => {
  test("removeScopeOrg / removeScopeUser 不触发互斥", () => {
    const current: ScopeSelection = { orgs: [ORG_BJ, ORG_SH], users: [USER_OF_SH] };
    expect(removeScopeOrg(current, "bj").orgs).toEqual([ORG_SH]);
    expect(removeScopeUser(current, "u2").users).toEqual([]);
  });
});

describe("hasMoreScopeUsers", () => {
  test("total 已知：按页数学判定", () => {
    expect(hasMoreScopeUsers({ pageNum: 1, pageSize: 50, total: 120, fetchedUsers: [] })).toBe(true);
    expect(hasMoreScopeUsers({ pageNum: 3, pageSize: 50, total: 120, fetchedUsers: [] })).toBe(false);
  });

  test("total 未知：整页返回视为可能还有下一页", () => {
    expect(hasMoreScopeUsers({ pageNum: 1, pageSize: 50, total: null, fetchedUsers: new Array(50) })).toBe(true);
    expect(hasMoreScopeUsers({ pageNum: 2, pageSize: 50, total: null, fetchedUsers: new Array(80) })).toBe(false);
    expect(hasMoreScopeUsers({ pageNum: 1, pageSize: 50, total: null, fetchedUsers: [] })).toBe(false);
  });
});

describe("parseScopeOrgNodes（接口A容错解析）", () => {
  test("数组直返，数字 id 收敛为字符串", () => {
    expect(parseScopeOrgNodes([
      { id: 1, orgName: "中国移动" },
      { id: "2", orgName: "北京公司" },
    ])).toEqual([
      { id: "1", orgName: "中国移动" },
      { id: "2", orgName: "北京公司" },
    ]);
  });

  test("「父节点自身 + children」包裹形态按 expectedParentId 解包", () => {
    const wrapped = [{ id: "0", orgName: "中国移动集团", children: [{ id: "1", orgName: "北京公司" }] }];
    expect(parseScopeOrgNodes(wrapped, "0")).toEqual([{ id: "1", orgName: "北京公司" }]);
  });

  test("唯一元素 id 与 expectedParentId 不一致时不解包（避免误伤真实子组织）", () => {
    const wrapped = [{ id: "1", orgName: "北京公司", children: [{ id: "11", orgName: "研发部" }] }];
    expect(parseScopeOrgNodes(wrapped, "0")).toEqual([{ id: "1", orgName: "北京公司" }]);
  });

  test("搜索请求（无 expectedParentId）不解包包裹形态", () => {
    const wrapped = [{ id: "1", orgName: "北京公司", children: [{ id: "11", orgName: "研发部" }] }];
    expect(parseScopeOrgNodes(wrapped)).toEqual([{ id: "1", orgName: "北京公司" }]);
  });

  test("分页对象形态与无效行过滤", () => {
    expect(parseScopeOrgNodes({ list: [{ id: "1", orgName: "北京公司" }, null, { id: "", orgName: "x" }] }))
      .toEqual([{ id: "1", orgName: "北京公司" }]);
    expect(parseScopeOrgNodes(null)).toEqual([]);
    expect(parseScopeOrgNodes([{ id: 1, orgName: "北京公司", orgPath: "0/100/1" }]))
      .toEqual([{ id: "1", orgName: "北京公司", orgPath: "0/100/1" }]);
    expect(parseScopeOrgNodes([{ id: "2", orgName: "无路径" }, { id: "3", orgName: "空路径", orgPath: "  " }]))
      .toEqual([{ id: "2", orgName: "无路径" }, { id: "3", orgName: "空路径" }]);
  });
});

describe("parseScopeUserPage（接口B容错解析）", () => {
  test("分页对象：list/records/rows + total（数字与字符串）", () => {
    expect(parseScopeUserPage({ list: [{ userId: "u1", userName: "张三", orgId: "bj" }], total: 1 }))
      .toEqual({ users: [{ userId: "u1", userName: "张三", orgId: "bj" }], total: 1 });
    expect(parseScopeUserPage({ records: [{ id: "u2", name: "李四" }], total: "2" }))
      .toEqual({ users: [{ userId: "u2", userName: "李四" }], total: 2 });
  });

  test("数组形态与无效行过滤（realName 优先，userName/name 兜底）", () => {
    expect(parseScopeUserPage([{ userId: "u1", userName: "张三" }]))
      .toEqual({ users: [{ userId: "u1", userName: "张三" }], total: null });
    expect(parseScopeUserPage([{ userId: "u3", realName: "旧字段" }]))
      .toEqual({ users: [{ userId: "u3", userName: "旧字段", realName: "旧字段" }], total: null });
    expect(parseScopeUserPage({ rows: [null, { name: "无名" }] })).toEqual({ users: [], total: null });
  });

  test("orgName 缺失不产出字段，空串/非字符串过滤", () => {
    expect(parseScopeUserPage([{ userId: "u1", userName: "张三", orgName: "北京公司" }]))
      .toEqual({ users: [{ userId: "u1", userName: "张三", orgName: "北京公司" }], total: null });
    expect(parseScopeUserPage([{ userId: "u2", userName: "李四", orgName: "  " }]))
      .toEqual({ users: [{ userId: "u2", userName: "李四" }], total: null });
  });

  test("realName 优先透传为提交 userName（register.userName 语义为姓名）", () => {
    expect(parseScopeUserPage([{ userId: "u4", userName: "账号名", realName: "姓名" }]))
      .toEqual({ users: [{ userId: "u4", userName: "姓名", realName: "姓名" }], total: null });
    expect(parseScopeUserPage([{ userId: "u5", realName: "仅姓名" }]))
      .toEqual({ users: [{ userId: "u5", userName: "仅姓名", realName: "仅姓名" }], total: null });
  });
});
