// Pure OIDC helpers (no Electron dependencies).
// Safe to import under plain `node:test`. Imported by oidc.mjs and tested by
// oidc-pure.test.mjs.
//
// These helpers are deliberately separated from oidc.mjs so they remain
// testable without pulling in Electron runtime APIs.

import { createHash, randomBytes } from "node:crypto";
import { accountId } from "./store.mjs";

// ---------------------------------------------------------------------------
// PKCE helpers (S256)
// ---------------------------------------------------------------------------

/** Encode a buffer as URL-safe base64 (no padding). */
export function base64Url(buffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Generate a cryptographically random URL-safe base64 string. */
export function randomBase64Url(bytes = 32) {
  return base64Url(randomBytes(bytes));
}

/** SHA-256 hash → URL-safe base64. */
export function sha256Base64Url(input) {
  const hash = createHash("sha256").update(input).digest();
  return base64Url(hash);
}

/**
 * Attach a placeholder rejection handler so a Promise can fail before the real
 * consumer chain is wired without tripping Node's unhandled-rejection guard.
 * The original Promise instance is returned unchanged.
 *
 * @template T
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
export function suppressUnhandledRejection(promise) {
  void promise.catch(() => {});
  return promise;
}

// ---------------------------------------------------------------------------
// Callback URL detection (pure — no Electron dependency)
// ---------------------------------------------------------------------------

/**
 * Check whether a deep-link URL matches the given OIDC redirect URI.
 * The wrapper in oidc.mjs calls this with the configured redirectUri.
 *
 * @param {string} value         — candidate URL (e.g. "openwork://oidc/callback?code=…")
 * @param {string} redirectUri   — the configured OIDC redirect URI
 * @returns {boolean}
 */
export function isOidcCallbackUrl(value, redirectUri) {
  try {
    const candidate = new URL(String(value || ""));
    const redirect = new URL(redirectUri);
    return (
      candidate.protocol === redirect.protocol &&
      candidate.host === redirect.host &&
      candidate.pathname === redirect.pathname
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// External-account links (pure — no network or Electron APIs)
// ---------------------------------------------------------------------------

/**
 * Append `access_token` to a URL for browser handoff (personal console /
 * usage details). Hash-router portals (e.g. `http://host/#/p/admin`) expect
 * the token inside the hash query: `http://host/#/p/admin?access_token=…`.
 *
 * @param {string} url          — target URL (may or may not contain `#`/`?`).
 * @param {string} accessToken  — OIDC access token; empty → URL returned as-is.
 * @returns {string}
 */
export function withAccessToken(url, accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) return url;
  const param = `access_token=${encodeURIComponent(token)}`;
  const hashIndex = url.indexOf("#");
  if (hashIndex === -1) {
    return `${url}${url.includes("?") ? "&" : "?"}${param}`;
  }
  const base = url.slice(0, hashIndex);
  const hash = url.slice(hashIndex + 1);
  return `${base}#${hash}${hash.includes("?") ? "&" : "?"}${param}`;
}

// ---------------------------------------------------------------------------
// Session building (pure — no network or Electron APIs)
// ---------------------------------------------------------------------------

/**
 * Build a normalized OIDC session object from token response + userinfo.
 *
 * The userinfo parameter now comes from the merged `/gm/user/mw/info` endpoint
 * (replaces both the old OIDC userinfo and CMCC reportIdentity calls).
 * Fields not returned by the new API (email, phoneNumber, mobile) are set to null.
 *
 * @param {object} token      — token endpoint JSON response (already unwrapped from ResponseResult).
 * @param {object} userinfo   — `/gm/user/mw/info` response `data` field.
 * @returns {object}
 */
export function buildSession(token, userinfo) {
  const sub = String(userinfo.id ?? "").trim();
  const realName = String(userinfo.realName ?? "").trim();
  return {
    type: "oidc",
    accessToken: token.access_token,
    refreshToken: null,
    idToken: token.id_token || null,
    accessTokenExpiresAt: Date.now() + Number(token.expires_in || 0) * 1000,
    claims: {
      sub: sub || realName,
      username: realName || sub,
      displayName: realName || sub,
      email: null,
      phoneNumber: null,
      mobile: null,
      enterpriseId: userinfo.enterpriseId || null,
      deputyAccountNumber: userinfo.deputyAccountNumber || null,
      roleNames: userinfo.roleNames || null,
    },
    updatedAt: Date.now(),
  };
}

/**
 * 判断响应体 JSON 是否为「token 过期/未登录」失效信封。
 *
 * 单一判定源（SSOT）：登录探活（validateOidcAccessToken）与资产网关
 * （isTokenExpiredResponse）共用，避免两处口径漂移。
 * 兼容两种网关风格：旧 CMCC OpenAPI 统一 code:2；云溪返回 code:401
 * （message 为「暂未登录或token已经过期」）。code 命中即判失效、不依赖文案；
 * 其余 code 再按 message 文案兜底，避免文案变化漏判。
 *
 * @param {unknown} body — 已 JSON 解析的响应体（可能是任意类型）。
 * @returns {boolean}
 */
export function isTokenExpiredPayload(body) {
  if (!body || typeof body !== "object" || !("code" in body) || typeof body.code !== "number") return false;
  if (body.code === 2 || body.code === 401) return true;
  const message = String(("message" in body ? body.message : null) || ("msg" in body ? body.msg : null) || "");
  return /未登录|token已过期|token已经过期|token expired/i.test(message);
}

/**
 * Convert an OIDC session to a MobileWork account object (renderer-safe).
 * Tokens are deliberately stripped — only non-sensitive identity fields are
 * exposed to the renderer.
 *
 * @param {object} session — OIDC session from handleOidcCallback / buildSession.
 * @returns {{ id: string, username: string, displayName: string, role: string, email?: string, phoneNumber?: string, authType: string }}
 */
export function oidcSessionToAccount(session) {
  // `sub` is the canonical user id from /gm/user/mw/info (Integer → String).
  // Falls back to realName (username) only when `id` is missing (non-compliant API).
  const sub = String(session?.claims?.sub || "").trim();
  const username = String(
    session?.claims?.username || session?.claims?.sub || "",
  )
    .trim()
    .toLowerCase();
  const phoneNumber = session.claims?.phoneNumber || session.claims?.mobile || null;

  // Role detection: check roleNames from /gm/user/mw/info for admin marker.
  // The backend returns roleNames either as a comma-separated string
  // (e.g. "mobilework管理员,业务人员") or as a string array. Normalize to
  // a trimmed array and check for the exact marker to avoid false substrings.
  const rawRoleNames = session?.claims?.roleNames;
  const roleList = Array.isArray(rawRoleNames)
    ? rawRoleNames.map((r) => String(r).trim())
    : String(rawRoleNames || "").split(",").map((r) => r.trim()).filter(Boolean);
  const role = roleList.includes("mobilework管理员") ? "admin" : "user";

  return {
    id: accountId(sub || username),
    username,
    displayName: session?.claims?.displayName || username,
    role,
    email: session?.claims?.email || undefined,
    phoneNumber: phoneNumber || undefined,
    authType: "oidc",
  };
}

// ---------------------------------------------------------------------------
// SMS token normalization (pure — no network or Electron APIs)
// ---------------------------------------------------------------------------

/**
 * token 无法解析出有效期时的兜底 TTL（秒）。仅用于异常边角（opaque token、
 * 载荷损坏、时钟严重偏移），不能为一个提示信息阻断登录或冲过落盘硬门。
 * 后端若在登录响应直接返回有效期，应优先使用后端字段并删除本兜底。
 */
const SMS_TOKEN_TTL_FALLBACK_SECONDS = 3600 * 24;

/**
 * 从 JWT 的 exp 声明解析剩余有效期（秒）。
 *
 * 不验签：本值仅作渲染层提示（getOidcAccessToken 的 expiresAt）与身份文件
 * 元数据，会话有效性的唯一判定源是在线探活 /gm/client/ping，解析被篡改的
 * token 不会产生任何授权后果。
 *
 * @param {string} token
 * @param {number} [nowSeconds] 注入当前时间（测试用），默认取本机时间。
 * @returns {number | null} 剩余秒数（可能为负，表示已过期）；非 JWT、载荷
 *   损坏或缺少 exp 时返回 null。
 */
export function jwtTtlSeconds(token, nowSeconds = Math.floor(Date.now() / 1000)) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const exp = Number(payload?.exp);
    if (!Number.isFinite(exp)) return null;
    return exp - nowSeconds;
  } catch {
    return null;
  }
}

/**
 * Convert an SMS login response token to the OIDC token shape expected by
 * buildSession / finalizeWithAccessToken.
 *
 * The rbacmgr `/www/auth/login/authCode` endpoint returns
 * `{ token: "Bearer <jwt>", tokenHead: "Bearer ", user: {...} }`.
 * The OIDC token exchange path (and buildSession downstream) expects
 * `{ access_token, id_token?, expires_in? }`. This function strips the
 * "Bearer " prefix (case-insensitive, requires whitespace separation to
 * avoid clobbering opaque tokens that happen to start with "Bearer") and
 * returns the normalized shape.
 *
 * expires_in 优先级：后端显式字段（若后续提供）> JWT exp 解析
 * （jwtTtlSeconds，不验签）> {@link SMS_TOKEN_TTL_FALLBACK_SECONDS} 兜底。
 * 必须返回正数：store 的 oidcReportTokenMetadata 对非正过期时间直接抛错。
 *
 * @param {{ token?: string, tokenHead?: string, expires_in?: number, user?: unknown } | null | undefined} data
 * @returns {{ access_token: string, id_token: null, expires_in: number } | null}
 */
export function normalizeSmsTokenToOidc(data) {
  if (!data || typeof data !== "object" || typeof data.token !== "string") return null;
  const raw = data.token.trim();
  if (!raw) return null;
  // Strip an optional "Bearer " prefix (case-insensitive). Require whitespace
  // after the prefix so opaque tokens like "Bearertok" are left intact.
  const match = /^bearer\s+(.+)$/i.exec(raw);
  const accessToken = match ? match[1].trim() : raw;
  if (!accessToken) return null;
  const backendTtl = Number(data.expires_in);
  const jwtTtl = jwtTtlSeconds(accessToken);
  const ttl = Number.isFinite(backendTtl) && backendTtl > 0
    ? backendTtl
    : jwtTtl != null && jwtTtl > 0
      ? jwtTtl
      : SMS_TOKEN_TTL_FALLBACK_SECONDS;
  return {
    access_token: accessToken,
    id_token: null,
    expires_in: ttl,
  };
}
