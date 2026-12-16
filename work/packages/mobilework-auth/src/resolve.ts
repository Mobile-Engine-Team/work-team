import { DEFAULT_ENVIRONMENT_VARIABLES, skillAuthEnvNameError } from "./constants";
import type { MobileworkEnvironment } from "./environment";
import { MobileworkAuthError } from "./errors";
import type { CurrentIdentity } from "./identity";
import { isIdentityVariableName, requireIdentityVariable } from "./providers/identity";
import type { SkillAuthDeclaration } from "./skill-declaration";

export type VariableAvailability = Readonly<Partial<Record<string, MobileworkAuthError | null>>>;

export function validateRequestedVariable(name: string): string {
  const code = skillAuthEnvNameError(name);
  if (code) {
    const publicName = name.replace(/[^A-Za-z0-9_]/g, "").slice(0, 100) || "<empty>";
    const message = code === "ENV_NAME_RETIRED"
      ? name === "MOBILEWORK_STAFF_UID"
        ? `${publicName} 已退役，请改用 MOBILEWORK_DEPUTY_NUMBER`
        : `${publicName} 已退役，请从 Skill 声明中移除`
      : `技能请求了无效或受保护的环境变量 ${publicName}，已拒绝`;
    throw new MobileworkAuthError(code, message);
  }
  return name;
}

export function resolveRequestedVariables(
  declaration: SkillAuthDeclaration | null,
  requested?: readonly string[],
  availability: VariableAvailability = {},
): string[] {
  if (requested === undefined && !declaration) {
    throw new MobileworkAuthError("SKILL_AUTH_NOT_DECLARED", "未找到 Skill 的环境变量声明，请通过 env 指定所需变量");
  }
  const selected = new Set<string>();
  if (requested !== undefined) {
    for (const rawName of requested) selected.add(validateRequestedVariable(rawName.trim()));
  } else if (declaration) {
    for (const name of declaration.requiresEnv) validateRequestedVariable(name);
    for (const name of declaration.requiredAll) selected.add(validateRequestedVariable(name));
    for (const group of declaration.requiredAny) {
      const candidates = group.map(validateRequestedVariable);
      const first = candidates[0];
      if (!first) throw new MobileworkAuthError("SKILL_AUTH_DECLARATION_INVALID", "requiredAny 不能包含空的变量组");
      selected.add(candidates.find((name) => !Object.hasOwn(availability, name) || !availability[name]) ?? first);
    }
  }
  const aliases = new Set<string>();
  for (const name of selected) {
    // 同一请求不得携带 Windows 下会互相覆盖的两个拼写；云端键保持原样。
    const alias = name.toUpperCase();
    if (aliases.has(alias)) throw new MobileworkAuthError("ENV_NOT_ALLOWED", "环境变量名存在大小写冲突");
    aliases.add(alias);
    const error = Object.hasOwn(availability, name) ? availability[name] : undefined;
    if (error) throw error;
  }
  return [...new Set([
    ...(selected.has("JWT") ? ["JWT"] : []),
    ...DEFAULT_ENVIRONMENT_VARIABLES,
    ...selected,
  ])];
}

export function resolveVariableValues(
  variables: readonly string[],
  identity: CurrentIdentity,
  environment: MobileworkEnvironment,
  providerValues: Readonly<Partial<Record<string, string>>> = {},
): Partial<Record<string, string>> {
  const values: Partial<Record<string, string>> = {};
  for (const name of variables) {
    validateRequestedVariable(name);
    if (name === "JWT") values.JWT = identity.token;
    else if (name === "MOBILEWORK_ENV_NAME") values[name] = environment.name;
    else if (name === "MOBILEWORK_GATEWAY_BASE") values[name] = environment.gatewayBase;
    else if (isIdentityVariableName(name)) values[name] = requireIdentityVariable(providerValues, name);
    else if (Object.hasOwn(providerValues, name)) values[name] = providerValues[name];
    if (!Object.hasOwn(values, name) || values[name] === undefined) {
      throw new MobileworkAuthError("ENV_UNRESOLVED", `已授权变量 ${name} 未能解析，未注入任何受管环境变量`);
    }
  }
  return values;
}
