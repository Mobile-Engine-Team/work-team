import { SEARCH_NATIVE_DENY_RULE } from "./search-contract.mjs";
import { credentialReadPatterns } from "./permission-paths.mjs";

/**
 * 会话权限规则集的共享定义（SSOT）。
 *
 * 两条与旧版不同的口径（SRS v1.1 4.1.6/4.1.7）：
 * 1. **档位不再由规则集表达。** 引擎规则只有 permission/pattern/action 三态，没有
 *    等级与影响类别，无法承载「完全访问下 L2/L3 都不弹卡」「会话授权限于同等级
 *    同类别」。因此交互会话的规则集与档位无关，恒为「放行打底 + 需判定项显式
 *    ask」；档位与授权由客户端策略层（`permission-policy.ts`）决定。
 * 2. **规则集只写一次。** 引擎 `session.update` 是追加语义且无法删除，重复写同一组
 *    规则会让 ruleset 无限增长（旧版已知债）。打开存量会话时按
 *    `missingSessionAskRules` 只补缺的规则。
 *
 * 自动化作业的完全访问（`sessionFullAccessRuleset`）是例外：无人值守，不能依赖
 * 渲染层后台代答，仍用引擎侧整类放行。
 */

/**
 * 交互会话必须显式 ask 的整类操作：只有它们会产生可判定的请求。
 *
 * `write` 与 `edit` 是引擎里两个独立权限（新建/覆盖文件走 `write`，改已有文件走
 * `edit`）。不写 `write` 时，新建文件会被通配规则静默放行，工作区外的新建就绕过了
 * 客户端的 L3 判定（Win/Linux 有沙箱兜底，macOS 没有）。
 */
const ASK_ALL_PERMISSIONS = Object.freeze(["bash", "edit", "write"]);

/** 凭据读取的 ask 规则（读普通文件仍完全放行，不产生请求）。 */
export function credentialAskRules() {
  return credentialReadPatterns().map((pattern) => ({
    permission: "read",
    pattern,
    action: "ask",
  }));
}

/**
 * `.env.example` 是模板不是凭据：必须排在 通配形态（斜杠 + 点 env 点任意） 之后才能生效
 * （引擎 findLast + 末尾者胜）。
 */
const ENV_EXAMPLE_ALLOW_RULE = Object.freeze({
  permission: "read",
  pattern: "*/.env.example",
  action: "allow",
});

/** 交互会话的固定规则集（与默认/完全访问档无关）。 */
export function sessionBaseRuleset() {
  return [
    { permission: "*", pattern: "*", action: "allow" },
    ...ASK_ALL_PERMISSIONS.map((permission) => ({ permission, pattern: "*", action: "ask" })),
    ...credentialAskRules(),
    { ...ENV_EXAMPLE_ALLOW_RULE },
    SEARCH_NATIVE_DENY_RULE,
  ];
}

/** 自动化作业的完全访问规则集（无人值守，红线不在覆盖范围内）。 */
export function sessionFullAccessRuleset() {
  return [{ permission: "*", pattern: "*", action: "allow" }, SEARCH_NATIVE_DENY_RULE];
}

/**
 * 解析某个工具在 ruleset 下的实际 action —— 从后往前取第一条匹配的规则
 * （后追加者优先），`*` 视为匹配任意工具。仅考虑全量 pattern（`*`），带具体
 * 路径的规则不参与判定（保守：宁可多弹一次确认，也不误判为已放行）。
 */
export function sessionPermissionActionFor(ruleset, permission) {
  if (!Array.isArray(ruleset)) return null;
  for (let index = ruleset.length - 1; index >= 0; index -= 1) {
    const entry = ruleset[index];
    if (!entry || entry.pattern !== "*") continue;
    if (entry.permission === permission || entry.permission === "*") return entry.action;
  }
  return null;
}

/**
 * 打开存量会话时还缺哪些 ask 规则（幂等追加用）。
 *
 * - bash/edit：以「最后一条 pattern=* 的匹配规则」为准 —— 旧版「在会话期间允许」曾把
 *   `bash: allow` 追加到末尾，必须再追加 ask 收回。
 * - 凭据 read：按三元组判重（这些 pattern 只有本模块写）。
 * 返回空数组表示无需写引擎。
 */
export function missingSessionAskRules(existingRuleset) {
  const rules = Array.isArray(existingRuleset) ? existingRuleset : [];
  const missing = [];
  for (const permission of ASK_ALL_PERMISSIONS) {
    if (sessionPermissionActionFor(rules, permission) !== "ask") {
      missing.push({ permission, pattern: "*", action: "ask" });
    }
  }
  const requiredCredentialRules = credentialAskRules();
  const missingCredentialRules = requiredCredentialRules.filter(
    (rule) =>
      !rules.some(
        (entry) =>
          entry.permission === rule.permission &&
          entry.pattern === rule.pattern &&
          entry.action === "ask",
      ),
  );
  if (missingCredentialRules.length > 0) {
    missing.push(...missingCredentialRules);
  }
  // 只要凭据 ask 规则在位，模板放行就必须排在它后面（`.env.example` 不应被问住）。
  // 单独判断，覆盖「ask 规则已补齐、模板放行缺失」的中间状态。
  const hasCredentialAsk =
    missingCredentialRules.length > 0 ||
    requiredCredentialRules.some((rule) =>
      rules.some(
        (entry) =>
          entry.permission === rule.permission &&
          entry.pattern === rule.pattern &&
          entry.action === "ask",
      ),
    );
  const hasEnvExampleAllow = rules.some(
    (entry) =>
      entry.permission === ENV_EXAMPLE_ALLOW_RULE.permission &&
      entry.pattern === ENV_EXAMPLE_ALLOW_RULE.pattern &&
      entry.action === ENV_EXAMPLE_ALLOW_RULE.action,
  );
  if (hasCredentialAsk && !hasEnvExampleAllow) {
    missing.push({ ...ENV_EXAMPLE_ALLOW_RULE });
  }
  return missing;
}
