import { MobileworkAuthError } from "../errors";
import type { CurrentIdentity } from "../identity";

const AUTH_SESSION_ID_PATTERN = /^[a-f0-9]{32}$/;
const IDENTITY_VALUE_MAX_LENGTH = 512;

// 登录代次标记：桌面主进程登录后随身份值一起写入引擎 env（值来源：
// session.json 的 SM4 加密信封，见 apps/desktop/electron/mobilework/store.mjs）。
// 内部 wiring 键，技能不可声明、env.json 拒绝、shell 注入前剥除（inject.ts）。
export const MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY = "MOBILEWORK_AUTH_IDENTITY_GENERATION";

export type IdentityVariableName =
  | "MOBILEWORK_DEPUTY_NUMBER"
  | "MOBILEWORK_STAFF_CODE"
  | "MOBILEWORK_LOGIN_EMAIL"
  | "MOBILEWORK_PHONE_NUMBER"
  | "MOBILEWORK_DIGITAL_EMPLOYEE_DID";

export type IdentityVariableValues = Partial<Record<IdentityVariableName, string>>;

export const IDENTITY_VARIABLE_NAMES: readonly IdentityVariableName[] = [
  "MOBILEWORK_DEPUTY_NUMBER",
  "MOBILEWORK_STAFF_CODE",
  "MOBILEWORK_LOGIN_EMAIL",
  "MOBILEWORK_PHONE_NUMBER",
  "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
];

export function isIdentityVariableName(name: string): name is IdentityVariableName {
  return IDENTITY_VARIABLE_NAMES.some((candidate) => candidate === name);
}

export interface IdentityProviderReadOptions {
  env?: NodeJS.ProcessEnv;
  currentIdentity: CurrentIdentity;
}

function identityValue(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (
    !normalized
    || normalized.length > IDENTITY_VALUE_MAX_LENGTH
    || normalized.includes("\0")
    || normalized.includes("\r")
    || normalized.includes("\n")
  ) return undefined;
  return normalized;
}

function unavailable(message: string): MobileworkAuthError {
  return new MobileworkAuthError("IDENTITY_UNAVAILABLE", message);
}

export async function readIdentityVariableValues(
  options: IdentityProviderReadOptions,
): Promise<IdentityVariableValues> {
  const env = options.env ?? process.env;
  // 登录身份值由桌面主进程写入引擎 env，并以代次标记绑定登录代次。标记缺失或
  // 与当前登录代次不一致（引擎尚未随登录/登出/换号重启、或值已过期）一律
  // fail-closed，防止把上一个登录的身份注入新授权。
  const generation = String(env[MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY] ?? "").trim();
  if (
    !AUTH_SESSION_ID_PATTERN.test(generation)
    || generation !== options.currentIdentity.authSessionId
  ) {
    throw unavailable("当前登录用户的扩展身份信息不可用或已过期，请重新登录后重试");
  }

  const deputyNumber = identityValue(env.MOBILEWORK_DEPUTY_NUMBER);
  const staffCode = identityValue(env.MOBILEWORK_STAFF_CODE);
  const email = identityValue(env.MOBILEWORK_LOGIN_EMAIL);
  const phoneNumber = identityValue(env.MOBILEWORK_PHONE_NUMBER);
  const digitalEmployeeDid = identityValue(env.MOBILEWORK_DIGITAL_EMPLOYEE_DID);
  return {
    ...(deputyNumber ? { MOBILEWORK_DEPUTY_NUMBER: deputyNumber } : {}),
    ...(staffCode ? { MOBILEWORK_STAFF_CODE: staffCode } : {}),
    ...(email ? { MOBILEWORK_LOGIN_EMAIL: email } : {}),
    ...(phoneNumber ? { MOBILEWORK_PHONE_NUMBER: phoneNumber } : {}),
    ...(digitalEmployeeDid ? { MOBILEWORK_DIGITAL_EMPLOYEE_DID: digitalEmployeeDid } : {}),
  };
}

export function requireIdentityVariable(
  values: IdentityVariableValues,
  name: IdentityVariableName,
): string {
  const value = values[name];
  if (value) return value;
  throw new MobileworkAuthError(
    "IDENTITY_FIELD_MISSING",
    `当前登录用户缺少身份字段 ${name}，请更新用户资料后重新登录`,
  );
}
