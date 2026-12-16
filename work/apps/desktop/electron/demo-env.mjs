// 运行时 env 文件（dev: `.env.<prod|uat>` / 打包: `<resources>/.env.demo.local`）
// 的解析与加载。
//
// 单独成模块，是为了打破 runtime.mjs ↔ mobilework/maf.mjs 的循环 import：
// runtime.mjs 需要 maf.mjs 的 resolveMafUsername/resolveClientIp，而 maf.mjs
// 也需要读这个文件。同目录其余消费方（oidc.mjs / network-check.mjs /
// store.mjs）经 runtime.mjs 的 re-export 引用，无需改动。
//
// 应用文件与用户 env.json 是不同来源：这里只放行明确登记的应用业务配置；
// 身份凭据与其余宿主/引擎变量仍受保护。用户 env.json 不使用该放行清单。

import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AUTH_BOOTSTRAP_SCRUB_NAMES, INTERNAL_AUTH_ENV_NAMES } from "@openwork/types/skill-auth-env";

const __demoEnvDir = path.dirname(fileURLToPath(import.meta.url));

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RUNTIME_ENV_RESERVED_PREFIXES = ["MOBILEWORK_", "OPENCODE_", "MOBILE_CODER_"];

// 应用文件中可配置的 MOBILEWORK_* 业务键。
// 不包含环境身份、账号路径、凭据或引擎控制变量，不能供用户 env.json 放行。
const APPLICATION_CONFIG_ENV_KEYS = Object.freeze([
  "MOBILEWORK_DOMAIN_NAME",
  "MOBILEWORK_CLOUD_WEB_ORIGIN",
  "MOBILEWORK_UPDATE_DOWNLOAD_HOSTS",
  "MOBILEWORK_ASSETS_API_BASE",
  "MOBILEWORK_UPDATE_API_BASE",
  "MOBILEWORK_UPDATE_PRELOGIN_CHECK_URL",
  "MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL",
  "MOBILEWORK_FEEDBACK_SUBMIT_URL",
  "MOBILEWORK_CLOUD_CONFIG_API_BASE",
  "MOBILEWORK_VENUSGUARD_API_BASE",
  "MOBILEWORK_OFFICIAL_MODELS_URL",
  "MOBILEWORK_ENABLE_CUSTOM_MODELS",
  "MOBILEWORK_KNOWLEDGE_SYNC_ENABLED",
  "MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS",
  "MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS",
]);
const APPLICATION_CONFIG_ENV_KEY_SET = new Set(APPLICATION_CONFIG_ENV_KEYS);

// 与服务端、认证插件共用历史启动环境清理规则，不作为业务变量白名单。
export const MOBILEWORK_AUTH_MANAGED_ENV_KEYS = AUTH_BOOTSTRAP_SCRUB_NAMES;

// 引擎内技能身份 env 的写入端（store.mjs）与回填端（apps/server/src/
// managed-opencode.ts）共用的变量名清单。MOBILEWORK_AUTH_IDENTITY_GENERATION
// 是登录代次标记（内部键）：技能不可声明、env.json 拒绝写入、shell 注入前剥除。
export const MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY = "MOBILEWORK_AUTH_IDENTITY_GENERATION";
export const MOBILEWORK_SKILL_IDENTITY_ENV_KEYS = Object.freeze([
  "MOBILEWORK_DEPUTY_NUMBER",
  "MOBILEWORK_STAFF_CODE",
  "MOBILEWORK_LOGIN_EMAIL",
  "MOBILEWORK_PHONE_NUMBER",
  "MOBILEWORK_DIGITAL_EMPLOYEE_DID",
  MOBILEWORK_AUTH_IDENTITY_GENERATION_KEY,
]);

// 退役的本地资源、密钥与开关仍需过滤，防止旧启动环境泄漏给 Skill。
export const MOBILEWORK_AUTH_INTERNAL_ENV_KEYS = INTERNAL_AUTH_ENV_NAMES;

const MOBILEWORK_AUTH_MANAGED_ENV_KEY_SET = new Set(
  [...MOBILEWORK_AUTH_MANAGED_ENV_KEYS, ...MOBILEWORK_AUTH_INTERNAL_ENV_KEYS]
    .map((key) => key.toUpperCase()),
);

export function isMobileworkAuthManagedEnvKey(key) {
  return MOBILEWORK_AUTH_MANAGED_ENV_KEY_SET.has(String(key).toUpperCase());
}

export function stripMobileworkAuthManagedEnv(env) {
  for (const key of Object.keys(env ?? {})) {
    if (isMobileworkAuthManagedEnvKey(key)) delete env[key];
  }
  return env;
}

/** @param {string} raw @returns {Record<string, string>} */
export function parseDemoEnv(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!ENV_KEY_PATTERN.test(key)) continue;
    const normalizedKey = key.toUpperCase();
    if (isMobileworkAuthManagedEnvKey(normalizedKey)) continue;
    if (RUNTIME_ENV_RESERVED_PREFIXES.some((p) => normalizedKey.startsWith(p))
      && !APPLICATION_CONFIG_ENV_KEY_SET.has(key)) continue;
    if (!value) continue;
    out[key] = value;
  }
  return out;
}

/**
 * dev 分支的候选源文件，与 scripts/desktop-env-file.cjs 的优先级一一对应
 * （那边给构建脚本用，这里给 Electron 主进程用；改一处记得同步另一处）：
 *   MOBILEWORK_ENV=uat（缺省） → .env.uat.local  → .env.uat
 *   MOBILEWORK_ENV=prod         → .env.prod.local → .env.prod → .env.demo.local
 * 非法值一律按缺省 uat 处理——运行时读配置不该因为一个环境变量拼错就崩。
 */
function devEnvFileNames() {
  const env = String(process.env.MOBILEWORK_ENV ?? "").trim().toLowerCase();
  if (env === "prod") return [".env.prod.local", ".env.prod", ".env.demo.local"];
  return [".env.uat.local", ".env.uat"];
}

function demoEnvCandidates() {
  return [
    ...devEnvFileNames().map((name) => path.join(__demoEnvDir, "..", name)),
    ...(process.resourcesPath ? [path.join(process.resourcesPath, ".env.demo.local")] : []),
  ];
}

/** @returns {Record<string, string>} */
export function loadDemoEnvFile() {
  for (const demoPath of demoEnvCandidates()) {
    try {
      const raw = readFileSync(demoPath, "utf8");
      return parseDemoEnv(raw);
    } catch {
      // try next candidate
    }
  }
  return {};
}

/**
 * Read only the build-selected environment name from the application-owned
 * runtime env file. The name is intentionally not exposed by parseDemoEnv(),
 * because it is a MobileWork-managed auth context value rather than a user
 * credential. Desktop runtime code uses this narrow accessor to choose the
 * matching package-owned defaults payload before injecting child variables.
 */
export function loadDemoEnvironmentName() {
  for (const demoPath of demoEnvCandidates()) {
    try {
      const raw = readFileSync(demoPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim().toUpperCase();
        if (key !== "MOBILEWORK_ENV_NAME") continue;
        const value = trimmed.slice(eq + 1).trim().replace(/^("|')(.*)\1$/, "$2").toLowerCase();
        if (value === "uat" || value === "prod") return value;
      }
    } catch {
      // try next application-owned candidate
    }
  }
  return "";
}
