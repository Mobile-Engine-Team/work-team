import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { mobileworkRoot, REPORT_TOKEN_FILE } from "@openwork/mobilework-paths";

import { MobileworkAuthError } from "./errors.mjs";

const CURRENT_ACCOUNT_FILE = "current-account.json";
const AUTH_SESSION_ID_PATTERN = /^[a-f0-9]{32}$/;

/**
 * @typedef {object} ReportTokenSnapshot
 * @property {string} token
 * @property {string} authSessionId
 * @property {string} subject
 * @property {number | undefined} accessTokenExpiresAt
 * @property {boolean} hasIdentityMetadata
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @param {string} key */
function stringField(value, key) {
  if (!isRecord(value)) return "";
  const field = Reflect.get(value, key);
  return typeof field === "string" ? field.trim() : "";
}

/** @param {string} value */
function safeDisplayName(value) {
  return value.replace(/\s+/g, " ").trim().slice(0, 100);
}

/** @param {string} subject */
function accountIdForSubject(subject) {
  return createHash("sha1").update(subject.toLowerCase()).digest("hex").slice(0, 12);
}

/** @param {NodeJS.ProcessEnv} env */
export function resolveIdentityHome(env) {
  return String(env.HOME ?? env.USERPROFILE ?? "").trim() || homedir();
}

/** @param {NodeJS.ProcessEnv} env */
export function resolveReportTokenPath(env) {
  const override = String(env.MOBILEWORK_REPORT_TOKEN_PATH ?? "").trim();
  return override || join(mobileworkRoot(resolveIdentityHome(env)), REPORT_TOKEN_FILE);
}

/** @param {NodeJS.ProcessEnv} env */
export function resolveCurrentAccountPath(env) {
  const override = String(env.MOBILEWORK_CURRENT_ACCOUNT_PATH ?? "").trim();
  return override || join(mobileworkRoot(resolveIdentityHome(env)), CURRENT_ACCOUNT_FILE);
}

/** @param {import('./identity.d.mts').IdentityReadOptions} options */
function resolveIdentityPaths(options) {
  const paths = options.paths;
  if (paths !== undefined) {
    if (
      !isRecord(paths)
      || typeof paths.reportTokenPath !== "string"
      || !isAbsolute(paths.reportTokenPath)
      || typeof paths.currentAccountPath !== "string"
      || !isAbsolute(paths.currentAccountPath)
    ) {
      throw new MobileworkAuthError("IDENTITY_UNAVAILABLE", "宿主身份路径无效，无法读取当前登录身份");
    }
    return { reportTokenPath: paths.reportTokenPath, currentAccountPath: paths.currentAccountPath };
  }
  // Skill callers retain their existing environment-based path resolution.
  const env = options.env ?? process.env;
  return {
    reportTokenPath: resolveReportTokenPath(env),
    currentAccountPath: resolveCurrentAccountPath(env),
  };
}

/** @param {string} raw @returns {unknown} */
function parseJson(raw) {
  return JSON.parse(raw);
}

/** @param {string} token @param {number} now */
function parseLegacyJwt(token, now) {
  // TODO(2026-08-18): Remove this pre-metadata snapshot compatibility path
  // once upgrades from desktop builds that wrote only 3-part JWTs are unsupported.
  const parts = token.split(".");
  const encodedPayload = parts.length === 3 ? parts[1] : undefined;
  if (!encodedPayload) {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证格式无效，请在客户端重新登录");
  }

  let payload;
  try {
    payload = parseJson(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证格式无效，请在客户端重新登录");
  }

  if (!isRecord(payload)) {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证格式无效，请在客户端重新登录");
  }
  const exp = Reflect.get(payload, "exp");
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= 0 || exp * 1000 <= now) {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录态已失效，请在客户端重新登录");
  }
  return { subject: stringField(payload, "sub") };
}

/** @param {ReportTokenSnapshot} snapshot @param {number} now @param {boolean} allowLegacyJwt @param {boolean} onlineExpiry */
function resolveTokenIdentity(snapshot, now, allowLegacyJwt, onlineExpiry) {
  if (!onlineExpiry && !snapshot.hasIdentityMetadata && allowLegacyJwt) return parseLegacyJwt(snapshot.token, now);
  if (!snapshot.subject) {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证元数据无效，请在客户端重新登录");
  }
  if (!onlineExpiry) {
    if (typeof snapshot.accessTokenExpiresAt !== "number"
      || !Number.isFinite(snapshot.accessTokenExpiresAt)
      || snapshot.accessTokenExpiresAt <= 0) {
      throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证元数据无效，请在客户端重新登录");
    }
    if (snapshot.accessTokenExpiresAt <= now) {
      throw new MobileworkAuthError("TOKEN_EXPIRED", "登录态已失效，请在客户端重新登录");
    }
  }
  return { subject: snapshot.subject };
}

/** @param {string} filePath @returns {Promise<ReportTokenSnapshot>} */
async function readTokenFile(filePath) {
  try {
    const parsed = parseJson(await readFile(filePath, "utf8"));
    const token = stringField(parsed, "token");
    if (token) {
      const accessTokenExpiresAt = isRecord(parsed)
        ? Reflect.get(parsed, "accessTokenExpiresAt")
        : undefined;
      return {
        token,
        authSessionId: stringField(parsed, "authSessionId").toLowerCase(),
        subject: stringField(parsed, "subject"),
        accessTokenExpiresAt: typeof accessTokenExpiresAt === "number"
          ? accessTokenExpiresAt
          : undefined,
        hasIdentityMetadata: isRecord(parsed)
          && (Reflect.has(parsed, "subject") || Reflect.has(parsed, "accessTokenExpiresAt")),
      };
    }
  } catch {
    // Missing and malformed token files have the same public login-state meaning.
  }
  throw new MobileworkAuthError("NOT_LOGGED_IN", "当前未登录 MobileWork，请先在客户端完成登录后重试");
}

/** @param {string} filePath @returns {Promise<Record<string, unknown> | undefined>} */
async function readAccountFile(filePath) {
  try {
    const parsed = parseJson(await readFile(filePath, "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {import('./identity.d.mts').IdentityReadOptions} [options]
 * @returns {Promise<import('./identity.d.mts').CurrentIdentity>}
 */
export async function readCurrentIdentity(options = {}) {
  const paths = resolveIdentityPaths(options);
  const reportToken = await readTokenFile(paths.reportTokenPath);
  const token = reportToken.token;
  const tokenIdentity = resolveTokenIdentity(reportToken, (options.now ?? Date.now)(), options.allowLegacyJwt ?? true,
    options.expiryValidation === "online");
  const accountSnapshot = await readAccountFile(paths.currentAccountPath);
  const account = accountSnapshot ? Reflect.get(accountSnapshot, "account") : undefined;

  const username = stringField(account, "username");
  const accountId = stringField(account, "id");
  // Both files are replaced independently. Require their stable OIDC identity
  // keys to match so every partial account-switch state fails closed.
  const subject = tokenIdentity.subject;
  if (!subject) {
    throw new MobileworkAuthError("TOKEN_EXPIRED", "登录凭证缺少用户标识，请在客户端重新登录");
  }

  const authType = stringField(account, "authType").toLowerCase();
  const authSessionId = stringField(accountSnapshot, "authSessionId").toLowerCase();
  if (
    authType !== "oidc"
    || accountId !== accountIdForSubject(subject)
    || !AUTH_SESSION_ID_PATTERN.test(authSessionId)
    || reportToken.authSessionId !== authSessionId
  ) {
    throw new MobileworkAuthError(
      "TOKEN_EXPIRED",
      "登录凭证与当前 OIDC 账号不一致，请在客户端重新登录",
    );
  }

  const displayName = safeDisplayName(
    stringField(account, "reportUserName")
      || stringField(account, "displayName")
      || username
      || "当前用户",
  );

  return {
    token,
    subject,
    authSessionId,
    accountId,
    displayName,
  };
}
