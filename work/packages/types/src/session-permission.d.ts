export type SessionPermissionMode = "default" | "full";

export type SessionPermissionAction = "allow" | "deny" | "ask";

export type SessionPermissionRule = {
  permission: string;
  pattern: string;
  action: SessionPermissionAction;
};

/** 凭据读取的 ask 规则（与 `permission-paths` 的清单同源生成）。 */
export function credentialAskRules(): SessionPermissionRule[];

/** 交互会话的固定规则集（与档位无关）。 */
export function sessionBaseRuleset(): SessionPermissionRule[];

/** 自动化作业的完全访问规则集（无人值守，红线不在覆盖范围内）。 */
export function sessionFullAccessRuleset(): SessionPermissionRule[];

export function sessionPermissionActionFor(
  ruleset: readonly SessionPermissionRule[] | null | undefined,
  permission: string,
): SessionPermissionAction | null;

/** 打开存量会话时还缺哪些 ask 规则；空数组表示无需写引擎。 */
export function missingSessionAskRules(
  existingRuleset: readonly SessionPermissionRule[] | null | undefined,
): SessionPermissionRule[];
