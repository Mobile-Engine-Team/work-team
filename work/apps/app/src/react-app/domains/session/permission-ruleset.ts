/**
 * 会话权限规则集的渲染层入口（SSOT 在 `@openwork/types/session-permission`）。
 *
 * SRS v1.1 起，交互会话的规则集**与档位无关**：`*: allow` 打底 + `bash`/`edit` 显式
 * ask + 凭据类 `read` 显式 ask。档位（默认/完全访问）与会话级授权改由客户端策略层
 * `permission-policy` 表达 —— 引擎规则没有等级与影响类别，承载不了「红线常问」
 * 「授权限于同等级同类别」这两条。
 *
 * 规则集只能追加（引擎 `session.update` 无删除语义），所以打开存量会话时用
 * `missingSessionAskPermissionRules` 只补缺的规则，避免 ruleset 无限增长。
 */

import {
  missingSessionAskRules,
  sessionBaseRuleset,
  sessionPermissionActionFor,
} from "@openwork/types/session-permission";
import type { SessionPermissionRule as SharedSessionPermissionRule } from "@openwork/types/session-permission";

/** 单条规则 —— 与共享包同一份定义。 */
export type SessionPermissionRule = SharedSessionPermissionRule;

export type SessionPermissionRuleset = SessionPermissionRule[];

/** 交互会话的固定规则集（与档位无关）。 */
export function sessionBasePermissionRuleset(): SessionPermissionRuleset {
  return sessionBaseRuleset();
}

/** 打开存量会话时还缺哪些 ask 规则（空数组表示无需写引擎）。 */
export function missingSessionAskPermissionRules(
  existingRuleset: SessionPermissionRuleset | null | undefined,
): SessionPermissionRuleset {
  return missingSessionAskRules(existingRuleset);
}

/**
 * 某个 permission 类型是否被现有会话规则明确拒绝。
 *
 * 自动白名单只能把 `ask` 降为免询问，绝不能越过上游/工具选择已写入的硬 `deny`。
 */
export function sessionRulesetDenies(
  ruleset: SessionPermissionRuleset | null | undefined,
  permission: string,
): boolean {
  if (!ruleset || ruleset.length === 0) return false;
  return sessionPermissionActionFor(ruleset, permission) === "deny";
}
