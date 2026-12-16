// 这里只描述客户端实际实现的取值方式；云端业务变量无需登记。
export const BUILTIN_AUTH_VARIABLES = Object.freeze([
  { name: "JWT", provider: "session", sensitivity: "credential" },
  { name: "MOBILEWORK_ENV_NAME", provider: "context", sensitivity: "public" },
  { name: "MOBILEWORK_GATEWAY_BASE", provider: "context", sensitivity: "public" },
  { name: "MOBILEWORK_DEPUTY_NUMBER", provider: "identity", sensitivity: "identity" },
  { name: "MOBILEWORK_STAFF_CODE", provider: "identity", sensitivity: "identity" },
  { name: "MOBILEWORK_LOGIN_EMAIL", provider: "identity", sensitivity: "identity" },
  { name: "MOBILEWORK_PHONE_NUMBER", provider: "identity", sensitivity: "identity" },
  { name: "MOBILEWORK_DIGITAL_EMPLOYEE_DID", provider: "identity", sensitivity: "identity" },
  { name: "MOBILEWORK_MAIL_TICKET", provider: "exchange", sensitivity: "credential" },
  { name: "MOBILEWORK_SEARCH_TICKET", provider: "exchange", sensitivity: "credential" },
  { name: "MOBILEWORK_ZX_TICKET", provider: "exchange", sensitivity: "credential" },
  { name: "TRAVEL_B2B_UNITICKET", provider: "exchange", sensitivity: "credential" },
]);

export const DEFAULT_AUTH_ENV_NAMES = Object.freeze(
  BUILTIN_AUTH_VARIABLES.filter(({ provider }) => provider === "context").map(({ name }) => name),
);
export const RETIRED_AUTH_ENV_NAMES = Object.freeze(["MOBILEWORK_STAFF_UID", "CALL_ASSISTANT_PID"]);
export const INTERNAL_AUTH_ENV_NAMES = Object.freeze([
  "MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH",
  "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX",
  "MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED",
  "MOBILEWORK_AUTH_IDENTITY_GENERATION",
]);

// 旧版本允许这些键进入启动环境。仅用于清除历史残留，不参与取值、授权或技能检查。
// TODO(2026-10-01): 由桌面配置迁移任务在停止支持旧版 env.json/启动配置时重新评估删除。
// 新增云端变量只按运行时请求集合清理，不追加到此历史列表。
export const LEGACY_CLOUD_ENV_NAMES = Object.freeze([
  "MOBILEWORK_TODO_APP_TOKEN", "CALL_ASSISTANT_API_KEY", "CALL_ASSISTANT_USERID",
  "CALL_ASSISTANT_AES_KEY", "MOBILEWORK_TODO_RSA_PUBKEY", "MAIL139_AES_KEY",
  "MKT_RCMD_TOKEN", "MKT_QA_APP_ID", "MKT_QA_API_KEY", "OCR_APPID", "OCR_APPKEY", "OCR_URL",
  "BOCHA_API_KEY", "CM_CLOUD_APPLICATION_NAME", "CM_CLOUD_APP_ID", "CM_CLOUD_APP_KEY",
  "CM_CLOUD_SECRET_KEY", "LXRB_API_KEY", "VLM_API_KEY", "TRANSCRIBE_APPID", "TRANSCRIBE_APPKEY",
  "TRANSCRIBE_BASE_URL", "CMCC_API_URL", "JUZHI_API_URL", "JUZHI_GRAPH_ID",
  "DOC_TRANS_APP_ID", "DOC_TRANS_API_KEY", "TEXT_TRANS_APP_ID", "TEXT_TRANS_API_KEY",
]);

export const AUTH_BOOTSTRAP_SCRUB_NAMES = Object.freeze([
  ...BUILTIN_AUTH_VARIABLES.map(({ name }) => name),
  ...RETIRED_AUTH_ENV_NAMES,
  ...LEGACY_CLOUD_ENV_NAMES,
]);

const protectedNames = new Set([
  ...INTERNAL_AUTH_ENV_NAMES,
  "PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "COMSPEC", "PATHEXT",
  "NODE_OPTIONS", "NODE_PATH", "BUN_OPTIONS", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP",
  "CMCC_BASE", "OIDC_BASE_URL", "MOBILEWORK_REPORT_TOKEN_PATH", "MOBILEWORK_CURRENT_ACCOUNT_PATH",
  "MOBILEWORK_SKILLS_DIR", "MOBILEWORK_DIR_NAME", "MOBILEWORK_SEARCH_API_KEY",
  "__PROTO__", "CONSTRUCTOR", "PROTOTYPE",
]);
const protectedPrefixes = ["MOBILEWORK_", "OPENCODE_", "MOBILE_CODER_", "MOBILEWORK_AUTH_", "LD_", "DYLD_"];

export function builtinAuthVariable(name) {
  return BUILTIN_AUTH_VARIABLES.find((entry) => entry.name === name);
}

export function skillAuthEnvNameError(name) {
  const normalized = name.toUpperCase();
  if (RETIRED_AUTH_ENV_NAMES.includes(normalized)) return "ENV_NAME_RETIRED";
  // 内置变量由客户端自身提供（provider 取值），历史云配置变量也已在协议内登记；
  // 两者不受保留前缀拦截，前缀只拦截未登记的主机变量覆盖。
  if (BUILTIN_AUTH_VARIABLES.some((entry) => entry.name === name)) return null;
  if (LEGACY_CLOUD_ENV_NAMES.includes(name)) return null;
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
    || protectedNames.has(normalized)
    || protectedPrefixes.some((prefix) => normalized.startsWith(prefix))
    || BUILTIN_AUTH_VARIABLES.some((entry) => entry.name === normalized && entry.name !== name)) {
    return "ENV_NOT_ALLOWED";
  }
  return null;
}
