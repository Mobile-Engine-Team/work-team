import { resolveRuntimeAppIdentity } from "../runtime-app-identity.mjs";
// MobileWork OIDC engine — PKCE + token exchange + userinfo for desktop SSO.
// All OIDC tokens / secrets stay in the main process. The renderer only
// receives a minimal { ok, account } result payload.
//
// Configuration is environment-driven (OIDC_BASE_URL, OIDC_CLIENT_ID, …).
// No secrets are persisted beyond the in-memory pendingLogins Map (TTL 5 min)
// and ~/.mobilework/session.json. The session store uses Electron safeStorage
// for OIDC tokens and fails closed when secure persistence is unavailable;
// only the renderer-safe account object is kept in plaintext.

import { execFile } from "node:child_process";
import http from "node:http";
import { createRequire } from "node:module";
import { loadDemoEnvFile } from "../runtime.mjs";
import { isDisabledDevOidcVersion } from "./dev-oidc-version.mjs";
import { checkMessageUrl, pointUsedUrl, remainTokenPointUrl } from "./endpoints.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";
import { tracedRequestIntranet } from "./traced-fetch.mjs";
import { verifyPackageLegitimacy } from "./package-legitimacy.mjs";
import { buildOidcSuccessHtml } from "./oidc-success-page.mjs";
import { VAULT_UNAVAILABLE_REASON } from "./secret-vault.mjs";
import * as store from "./store.mjs";
import {
  decryptUserPayload,
  generateEncryptionKeyPair,
} from "./user-info-crypto.mjs";
import {
  base64Url,
  randomBase64Url,
  sha256Base64Url,
  suppressUnhandledRejection,
  isOidcCallbackUrl as _isOidcCallbackUrl,
  buildSession,
  oidcSessionToAccount,
} from "./oidc-pure.mjs";
import { logger } from "./logger.mjs";
import { catalogExceptionDiagnostic, catalogResponseDiagnostic } from "./catalog-request-diagnostics.mjs";

/**
 * 带 OTel 出站追踪的云犀认证/用量请求：span 由主进程 OTel 出口导出；
 * 开关关闭/SDK 未初始化时等价于直接 requestIntranet（零行为差异）。
 * 设计见 docs/designs/mobilework-ops-egress-otel.md。
 */
function oidcRequest(operation, url, init) {
  return tracedRequestIntranet(url, init, { egressClass: "yunxi", operation });
}

const require = createRequire(import.meta.url);

// Lazily resolve Electron `shell` so this module stays importable under plain
// `node:test` (mirrors safe-storage.mjs). In the Electron runtime
// require("electron").shell is available; in plain Node it resolves to the
// binary path string and `shell` is undefined.
function getShell() {
  try {
    return require("electron").shell;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Browser auto-open (with platform fallback)
// ---------------------------------------------------------------------------
//
// `shell.openExternal` is the primary opener. When it fails (typical on
// Windows when the default-browser association is broken — e.g.
// ERROR_NO_ASSOCIATION 0x483), fall back to the platform's native opener
// command (`cmd /c start`, `open`, `xdg-open`). If that also fails, the
// caller keeps the login pending so the user can copy the authorize URL into
// a browser manually (`browserOpenFailed: true`).

/**
 * Try the platform's native opener command as a fallback when
 * `shell.openExternal` fails. Resolves to true when the command exited
 * successfully, false otherwise (never throws).
 *
 * @param {string} url
 * @returns {Promise<boolean>}
 */
function openBrowserWithPlatformCommand(url) {
  return new Promise((resolve) => {
    let command;
    let args;
    if (process.platform === "win32") {
      command = "cmd";
      args = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      command = "open";
      args = [url];
    } else {
      command = "xdg-open";
      args = [url];
    }
    const child = execFile(command, args, { windowsHide: true }, (error) => {
      resolve(error == null);
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 5_000);
    child.on("close", () => clearTimeout(timer));
  });
}

/**
 * Open the authorize URL in the user's browser. Primary path is Electron's
 * `shell.openExternal`; on failure, retry with the platform's native opener.
 *
 * @param {string} authorizeUrl
 * @returns {Promise<{ opened: boolean }>}
 */
async function openBrowserDefault(authorizeUrl) {
  const shell = getShell();
  if (shell?.openExternal) {
    try {
      await shell.openExternal(authorizeUrl);
      return { opened: true };
    } catch (error) {
      console.warn(`[oidc] shell.openExternal failed: ${error?.message || String(error)}`);
    }
  }
  if (await openBrowserWithPlatformCommand(authorizeUrl)) {
    console.info("[oidc] opened via platform fallback command");
    return { opened: true };
  }
  return { opened: false };
}

let openBrowser = openBrowserDefault;

/** Test hook: replace the browser opener (same pattern as setOidcLoginResultHandler). */
export function setOpenBrowserForTest(handler) {
  openBrowser = typeof handler === "function" ? handler : openBrowserDefault;
}

// Re-export pure helpers so existing consumers (main.mjs → oidcSessionToAccount)
// are unaffected.
export { buildSession, oidcSessionToAccount };

// ---------------------------------------------------------------------------
// Configuration (environment-driven)
// ---------------------------------------------------------------------------

let loginResultHandler = null;

export const OIDC_ERROR_ID = Object.freeze({
  fallback: "authOidcLogin",
  configMissing: "authOidcConfigMissing",
  callbackUnavailable: "authOidcCallbackUnavailable",
  callbackInvalid: "authOidcCallbackInvalid",
  authorizationCodeMissing: "authOidcAuthorizationCodeMissing",
  stateMissing: "authOidcStateMissing",
  stateInvalid: "authOidcStateInvalid",
  idpRejected: "authOidcIdpRejected",
  tokenExchange: "authOidcTokenExchange",
  network: "authOidcNetwork",
  userInfo: "authOidcUserInfo",
  accessTokenMissing: "authOidcAccessTokenMissing",
  timeout: "authOidcTimeout",
  browserOpen: "authOidcBrowserOpen",
  callbackStart: "authOidcCallbackStart",
  vaultKeychainLocked: "authVaultKeychainLocked",
  vaultNoKeychain: "authVaultNoKeychain",
  packageBlocked: "authPackageBlocked",
  packageCheckUnavailable: "authPackageCheckUnavailable",
});

function oidcFailure(errorId, error) {
  return { ok: false, errorId, error };
}

class OidcFailureError extends Error {
  constructor(errorId, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.errorId = errorId;
  }
}

function oidcFailureError(errorId, message, cause) {
  return new OidcFailureError(errorId, message, cause);
}

/** True when the vault refused to save because the OS keychain is locked — the
 *  one vault cause the user can fix themselves (unlock, then retry). */
function isVaultKeychainLocked(error) {
  return error?.vaultReason === VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED;
}

/** Linux 上没有可用钥匙串（basic_text / 未识别桌面环境）：同样可由用户自解，
 *  装好或切到真实钥匙串后重试即可，不能让用户以为客户端坏了。 */
function isVaultNoKeychain(error) {
  return error?.vaultReason === VAULT_UNAVAILABLE_REASON.NO_KEYCHAIN;
}

function oidcErrorId(error, fallback) {
  if (typeof error?.errorId === "string") return error.errorId;
  if (isVaultKeychainLocked(error)) return OIDC_ERROR_ID.vaultKeychainLocked;
  if (isVaultNoKeychain(error)) return OIDC_ERROR_ID.vaultNoKeychain;
  return fallback;
}

/**
 * Message for the renderer's diagnostic slot (never the user-facing copy):
 * real errors and thrown strings keep their text, an empty/unstringifiable
 * throw uses the caller's fallback.
 */
function errorDiagnostic(error, fallback) {
  if (typeof error === "string" && error) return error;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Login-failure payload for a thrown login/save error. The single mapping used
 * by both callback paths (loopback here, deep link in main.mjs) so a semantic
 * cause is never downgraded to the generic fallback (§2.8 异常语义化).
 *
 * The raw message always rides along for the diagnostic report; the login page
 * shows the renderer's localized copy instead of it for causes it can explain
 * (see login-page.tsx).
 */
export function oidcFailureFromError(error, fallbackMessage = "OIDC 登录失败") {
  return oidcFailure(
    oidcErrorId(error, OIDC_ERROR_ID.fallback),
    errorDiagnostic(error, fallbackMessage),
  );
}

/** Timeout semantics shared by OIDC and SMS request paths (network vs timeout errorId mapping). */
export function isTimeoutError(error) {
  const name = String(error?.name || "").toLowerCase();
  const code = String(error?.code || "").toLowerCase();
  const message = String(error?.message || "").toLowerCase();
  return name.includes("timeout") || code === "etimedout" || message.includes("timeout");
}

function readOidcConfig() {
  const demoEnv = loadDemoEnvFile();
  return {
    baseUrl: String(process.env.OIDC_BASE_URL || demoEnv.OIDC_BASE_URL || "").replace(/\/+$/, ""),
    clientId: String(process.env.OIDC_CLIENT_ID || demoEnv.OIDC_CLIENT_ID || "").trim(),
    clientSecret: String(process.env.OIDC_CLIENT_SECRET || demoEnv.OIDC_CLIENT_SECRET || "").trim(),
    redirectUri: String(
      process.env.OIDC_REDIRECT_URI || demoEnv.OIDC_REDIRECT_URI || resolveRuntimeAppIdentity().oidcRedirectUri,
    ).trim(),
    scope: String(process.env.OIDC_SCOPE || demoEnv.OIDC_SCOPE || "openid profile email phone").trim(),
  };
}

function isConfigured() {
  const config = readOidcConfig();
  return Boolean(config.baseUrl && config.clientId);
}

/** Current OIDC user-info endpoint, including the configured gateway mount path. */
export function getOidcUserInfoUrl() {
  const config = readOidcConfig();
  return config.baseUrl ? `${config.baseUrl}/gm/user/mw/info` : null;
}

/**
 * 会话探活（心跳）端点：《用户相关接口规范》§5，仅判断登录状态、不返回业务数据。
 * 探活自 2026-10 起从 /gm/user/mw/info 切换到此接口；mw/info 保留给登录建档
 * （finalizeWithAccessToken 双通道）与模型目录 VIP/红名单（resolveOfficialModelsAuth）。
 */
export function getOidcPingUrl() {
  const config = readOidcConfig();
  return config.baseUrl ? `${config.baseUrl}/gm/client/ping` : null;
}

/** Configured OIDC base URL (rbacmgr 网关挂载路径含在内)，未配置返回 null。 */
export function getOidcBaseUrl() {
  const config = readOidcConfig();
  return config.baseUrl || null;
}

function usesLoopbackCallback() {
  const config = readOidcConfig();
  return config.redirectUri.startsWith("http://") || config.redirectUri.startsWith("https://");
}

function isLoopbackHost(hostname) {
  return ["127.0.0.1", "localhost", "::1"].includes(String(hostname || "").toLowerCase());
}

export function setOidcLoginResultHandler(handler) {
  loginResultHandler = typeof handler === "function" ? handler : null;
}

/**
 * 把登录结果交给 main.mjs 注册的统一出口（finalizeLoginSession + queueOidcResult）。
 * SMS 登录与 OIDC 回调链共用同一 handler，未注册时静默忽略。
 */
export async function emitLoginResult(result) {
  if (!loginResultHandler) return;
  await loginResultHandler(result);
}

/**
 * Check whether a deep-link URL matches the configured OIDC redirect URI.
 * Delegates to the pure helper with the configured redirect URI.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isOidcCallbackUrl(value) {
  const config = readOidcConfig();
  return _isOidcCallbackUrl(value, config.redirectUri);
}

// ---------------------------------------------------------------------------
// Pending login store (in-memory only, TTL 5 min)
// ---------------------------------------------------------------------------

/**
 * @typedef {{ state: string, codeVerifier: string, nonce: string, createdAt: number }} PendingLogin
 */

/** @type {Map<string, PendingLogin>} */
const pendingLogins = new Map();
const PENDING_LOGIN_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Active loopback login - holds the `cancel()` handle so `cancelOidcLogin`
// can tear down an in-flight login (close the server, reject the promise,
// free the callback port) when the user retries or explicitly cancels.
let activeOidcLogin = null;

// Resolves when the most recent loopback server has fully released its port.
// `server.close()` is async, so `startOidcLogin` awaits this before binding a
// new listener - otherwise a quick retry hits EADDRINUSE (the delayed grace
// cleanup keeps the old server alive 30s after a successful callback).
let lastServerClose = null;

// Max automatic re-authorize attempts on invalid callbacks (IdP logout
// redirects, stale state) before terminating - prevents infinite 302 loops.
const OIDC_REAUTHORIZE_MAX_RETRIES = 1;

// Grace period (ms) before closing the loopback server after a successful
// callback. The IdP portal frontend fetches the callback URL (not 302
// navigation), reads response.url, then does a second window.location.href
// navigation to display the success page. Closing the server immediately
// after the first callback breaks that second navigation. 30s is a generous
// upper bound - the portal's fetch→read→navigate is normally sub-second -
// covering slow networks and portal JS retries. The cost of the window is
// bounded: during grace the port stays occupied, but a quick re-login
// awaits `cancelOidcLogin()` (which closes the listener) before rebinding,
// and the window's responses contain no sensitive data.
const OIDC_CALLBACK_GRACE_MS = 30_000;

// Shared headers applied to every loopback callback response.
// - Access-Control-Allow-Origin: the IdP portal fetches the callback via
//   XHR/fetch (sec-fetch-mode: cors), so without it the response is opaque
//   and the portal JS cannot read response.url to perform the redirect.
//   Deliberately `*` instead of reflecting the portal origin: the page that
//   issues the fetch may live on a different origin than the authorize URL's
//   host (and that set is not enumerable from config), so a mismatch would
//   silently break cross-origin reads - and thus login itself. The exposure
//   of `*` is negligible: loopback responses carry no credentials, tokens,
//   or sensitive data (static success page / error text), and the window is
//   at most `OIDC_CALLBACK_GRACE_MS` long.
// - Cache-Control: no-store — the success page is a one-shot snapshot of the
//   login that just completed. A cached copy (disk cache or back/forward
//   cache) would replay a stale "登录成功" on later visits to the callback
//   URL, and a cached 302 would replay an authorize redirect whose
//   state/PKCE are already expired.
const LOOPBACK_RESPONSE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

let _pendingCleanupStarted = false;

function ensurePendingLoginCleanup() {
  if (_pendingCleanupStarted) return;
  _pendingCleanupStarted = true;
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [state, entry] of pendingLogins.entries()) {
      if (now - entry.createdAt > PENDING_LOGIN_TTL_MS) {
        pendingLogins.delete(state);
      }
    }
  }, 30_000);
  if (interval.unref) interval.unref();
}

/**
 * Create a fresh PKCE pending-login entry and register it in `pendingLogins`.
 * Shared by `startOidcLogin` (initial) and the loopback server's invalid-callback
 * re-authorize path.
 *
 * @returns {PendingLogin}
 */
function createPendingOidcLogin() {
  const state = randomBase64Url(32);
  const nonce = randomBase64Url(32);
  const codeVerifier = randomBase64Url(64);
  const pending = { state, codeVerifier, nonce, createdAt: Date.now() };
  pendingLogins.set(state, pending);
  ensurePendingLoginCleanup();
  return pending;
}

/**
 * OIDC 请求携带的客户端版本号：authorize 的 `version` 参数 + token 交换的
 * `X-MW-Version` 头，两处必须同源。
 *
 * 单一事实来源：main.mjs 在启动时通过 readProductVersionSync() 注入到
 * process.env.MOBILEWORK_PRODUCT_VERSION。oidc 不自己读 build-info / constants，
 * 防止候选路径列表与 main.mjs 漂移（SSOT）。Fallback 保留 "unknown" 以便
 * 在纯 node test 里使用（不启动 main.mjs 时）。
 *
 * dev 专用覆盖：electron-dev.mjs 默认注入 MOBILEWORK_DEV_OIDC_VERSION
 * （MW-V99.99.99，env 可自定义或 =off 关闭），用于 UAT
 * 强更拦截时顶高登录版本，避免开发期手改版本号（见 scripts/dev-oidc-version.mjs）。
 * 仅 MOBILEWORK_DEV_MODE=1 的 dev 启动链会生效，打包态一律用真实产品版本。
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function oidcClientVersion(env = process.env) {
  if (env.MOBILEWORK_DEV_MODE === "1") {
    const devOverride = env.MOBILEWORK_DEV_OIDC_VERSION?.trim();
    // off/false/0 是关闭语义不是版本号：electron-dev.mjs 关闭时会删掉该 env，
    // 这里兜底挡住非 launcher 路径透传进来的值（如用户 shell 里 export 的 off）。
    if (devOverride && !isDisabledDevOidcVersion(devOverride)) return devOverride;
  }
  return String(env.MOBILEWORK_PRODUCT_VERSION || "unknown").trim() || "unknown";
}

/**
 * Build the IdP authorize URL for a given pending-login entry.
 *
 * @param {PendingLogin} pending
 * @param {{ promptLogin?: boolean }} [options] - `promptLogin=true` appends
 *   `prompt=login` to force the IdP to show its login page (used on
 *   re-authorize after an invalid callback, e.g. post-logout redirect).
 * @returns {string}
 */
function buildAuthorizeUrl(pending, { promptLogin = false } = {}) {
  const config = readOidcConfig();
  const codeChallenge = sha256Base64Url(pending.codeVerifier);
  const version = oidcClientVersion();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    version
  });
  if (promptLogin) {
    params.set("prompt", "login");
  }
  return `${config.baseUrl}/mw/auth/oauth2/authorize?${params.toString()}`;
}

/**
 * Cancel an in-flight OIDC loopback login.
 *
 * Closes the active loopback server, clears the pending state, and rejects
 * the callback promise with `OIDC_LOGIN_CANCELLED` so the `.catch` chain
 * emits a cancel result. No-op when no login is active. Idempotent.
 *
 * @returns {Promise|null} resolves when the loopback listener has fully
 * released its port (`server.close` is async); null when no server was
 * ever started. `startOidcLogin` awaits it before binding a new listener
 * to avoid EADDRINUSE on quick retries.
 */
export function cancelOidcLogin() {
  if (!activeOidcLogin) return lastServerClose;
  const { cancel } = activeOidcLogin;
  activeOidcLogin = null;
  return cancel() ?? lastServerClose;
}

/**
 * @returns {Promise<{ ok: boolean, session?: object, errorId?: string, error?: string }>}
 */
export async function finalizeOidcLogin({ code, codeVerifier, redirectUri }) {
  const tokenResult = await exchangeCodeForToken({ code, codeVerifier, redirectUri });

  if (!tokenResult.ok || !tokenResult.token) {
    return oidcFailure(
      tokenResult.errorId || OIDC_ERROR_ID.tokenExchange,
      tokenResult.error || "令牌交换失败",
    );
  }

  return finalizeWithAccessToken(tokenResult.token, { clientId: readOidcConfig().clientId });
}

/**
 * 用已取得的 access token 完成登录收尾：拉取 /gm/user/mw/info（明文 + 加密
 * 双通道）、构建 session。OIDC 授权码交换与短信登录两个入口在此汇入，
 * token 形状为 OIDC token 响应（{ access_token, id_token, expires_in }），
 * 短信链路先经 normalizeSmsTokenToOidc 归一。
 *
 * @param {{ access_token: string, id_token?: string | null, expires_in?: number }} token
 * @param {{ clientId?: string }} [auth] 本次登录实际使用的 OAuth2 client_id（短信/SIM 传入）
 * @returns {Promise<{ ok: boolean, session?: object, errorId?: string, error?: string }>}
 */
export async function finalizeWithAccessToken(token, { clientId = "" } = {}) {
  // 登录收尾 span 包进门控：双通道用户档案 + 安装包校验的网络窗口内，
  // 旧 token 的自动登出不广播，避免打断正在收尾的登录。
  return withLoginInProgress(async () => {
    const [mwUserInfo, encryptedUser] = await Promise.all([
      fetchMwUserInfo(token.access_token),
      fetchEncryptedUserInfo(token.access_token),
    ]);
    if (!mwUserInfo.ok) {
      // 服务端业务失败（如「暂未登录或token已经过期」）按原文展示（AUTH-19），
      // 其余失败回退到通用文案。
      return oidcFailure(OIDC_ERROR_ID.userInfo, mwUserInfo.error || "获取用户信息失败");
    }

    // 安装包合法性校验（fail-closed）：只有版本号在云端可见版本列表中才放行；
    // 版本不在列表按 authPackageBlocked 阻断，校验服务不可用（地址未配置/网络/
    // 超时/HTTP 错误/业务错误）按 authPackageCheckUnavailable 阻断。
    // 内测用户（/gm/user/mw/info 返回 beta === true）跳过安装包合法性校验，
    // 允许内测包在云端版本列表之外登录。
    logger.info(`内测用户信息：${JSON.stringify(mwUserInfo.userinfo)
      }`, `${JSON.stringify(encryptedUser)}`);
    const isBetaUser = mwUserInfo.userinfo?.beta === true || encryptedUser?.beta === true;
    logger.info(
      `内测用户判定 beta=${isBetaUser}（明文=${mwUserInfo.userinfo?.beta === true}，加密=${encryptedUser?.beta === true}），${isBetaUser ? "跳过" : "执行"}安装包合法性校验`,
    );
    if (!isBetaUser) {
      const packageCheck = await verifyPackageLegitimacy(token.access_token);
      if (!packageCheck.ok) {
        return oidcFailure(packageCheck.errorId, packageCheck.error);
      }
    }

    const session = buildSession(token, mwUserInfo.userinfo);
    // 记录本次登录使用的 OAuth2 client_id：后续 `/gm/oauth/code`（我的用量/管理
    // 控制台）必须与登录凭证同源，否则网关按登录方式校验失败。浏览器 OIDC 登录
    // 不写该字段，读取时回退环境配置的 OIDC_CLIENT_ID。
    const authClientId = String(clientId || "").trim();
    if (authClientId) session.authClientId = authClientId;
    session.reportIdentity = mwUserInfo.reportIdentity;
    if (encryptedUser) {
      session.userInfo = encryptedUser;
      // Encrypted user info carries the authoritative roleNames. Override the
      // plaintext roleNames from buildSession so oidcSessionToAccount reads
      // the most up-to-date role assignment.
      if (encryptedUser.roleNames) {
        session.claims.roleNames = encryptedUser.roleNames;
      }
    } else {
      // Fail-open: the plaintext userinfo already authorizes the login. The
      // encrypted user info is best-effort enrichment; the specific failure
      // reason is logged inside `fetchEncryptedUserInfo`.
      console.warn("[oidc] 加密用户信息不可用，登录身份信封不写入（登录继续）");
    }

    return { ok: true, session };
  });
}

/**
 * Start the loopback HTTP server that receives the IdP authorization callback.
 *
 * On invalid callbacks (state mismatch, missing code - e.g. IdP logout
 * redirects), the server does NOT terminate the flow. Instead it generates a
 * fresh pending-login, updates the expected state, and 302-redirects the
 * browser to a new IdP authorize URL (with `prompt=login`) so the user lands
 * on the IdP login page. This is bounded by `OIDC_REAUTHORIZE_MAX_RETRIES`
 * to prevent infinite redirect loops.
 *
 * @param {PendingLogin} initialPending - the pending entry created by `startOidcLogin`.
 * @returns {Promise<{ callbackPromise: Promise, close: () => void, cancel: () => Promise|null }>}
 */
async function startLoopbackCallbackServer(initialPending) {
  const config = readOidcConfig();
  let redirectUrl;
  try {
    redirectUrl = new URL(config.redirectUri);
  } catch (error) {
    throw oidcFailureError(OIDC_ERROR_ID.callbackInvalid, "回调 URL 格式无效", error);
  }
  if (!isLoopbackHost(redirectUrl.hostname)) {
    throw oidcFailureError(
      OIDC_ERROR_ID.callbackUnavailable,
      "OIDC_REDIRECT_URI 必须使用本机回调地址",
    );
  }

  if (redirectUrl.protocol !== "http:") {
    throw oidcFailureError(
      OIDC_ERROR_ID.callbackUnavailable,
      "当前仅支持 http://127.0.0.1 本地回调地址",
    );
  }

  let resolveResult;
  let rejectResult;
  const callbackPromise = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  suppressUnhandledRejection(callbackPromise);

  // Mutable state - updated when an invalid callback triggers a re-authorize.
  let currentPending = initialPending;
  let retryCount = 0;
  // Whether this server has already received a valid callback. After that
  // the IdP portal reads response.url and navigates the browser tab to the
  // callback URL a second time - every request during the grace window
  // (success or error, with or without state) must get the success page and
  // must NOT tear the server down, otherwise a stray request would break
  // the portal's second navigation.
  let completed = false;

  return await new Promise((resolveStart, rejectStart) => {
    const server = http.createServer((req, res) => {
      // CORS preflight: the IdP portal reaches this loopback endpoint via
      // fetch/XHR, and Chromium (Private Network Access, and its Local
      // Network Access successor while in warning mode) sends an OPTIONS
      // probe first. A preflight must be answered 2xx with CORS headers and
      // must never be treated as a callback - answering it here keeps the
      // pending state and the re-authorize retry untouched.
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          ...LOOPBACK_RESPONSE_HEADERS,
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Private-Network": "true",
        });
        res.end();
        return;
      }

      const requestUrl = new URL(req.url || "/", config.redirectUri);

      if (requestUrl.pathname !== redirectUrl.pathname) {
        res.writeHead(404, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      // Completed login: the IdP portal fetches the callback URL, reads
      // response.url, then navigates the browser tab to it a second time.
      // During the grace window EVERY request gets the success page -
      // including stray error or missing-state requests, which must not
      // close the server early (that would break the portal's second
      // navigation). The server is closed by the grace timer only, never
      // by a single request.
      if (completed) {
        res.writeHead(200, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/html; charset=utf-8" });
        res.end(buildOidcSuccessHtml());
        return;
      }

      const error = requestUrl.searchParams.get("error");
      const errorDescription = requestUrl.searchParams.get("error_description");
      const code = requestUrl.searchParams.get("code");
      const state = requestUrl.searchParams.get("state");

      // IdP explicit error (e.g. access_denied - user denied consent).
      if (error) {
        res.writeHead(400, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
        res.end(errorDescription || error);
        cleanup();
        rejectResult(
          oidcFailureError(
            OIDC_ERROR_ID.idpRejected,
            errorDescription || `IdP 返回错误: ${error}`,
          ),
        );
        return;
      }

      // Check whether the current pending login is still alive (not expired
      // or cleaned up by the TTL sweeper). If expired, terminate - there is
      // no point re-authorizing within the same 5-minute window.
      const currentEntry = pendingLogins.get(currentPending.state);
      if (!currentEntry || Date.now() - currentEntry.createdAt > PENDING_LOGIN_TTL_MS) {
        pendingLogins.delete(currentPending.state);
        res.writeHead(400, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
        res.end("登录状态无效，请重新登录");
        cleanup();
        rejectResult(oidcFailureError(OIDC_ERROR_ID.stateInvalid, "登录状态无效，请重试"));
        return;
      }

      // Valid callback: state matches AND code is present.
      if (state === currentPending.state && code) {
        pendingLogins.delete(state);
        completed = true;
        clearTimeout(timeout);
        res.writeHead(200, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/html; charset=utf-8" });
        res.end(buildOidcSuccessHtml());
        resolveResult({
          code,
          codeVerifier: currentEntry.codeVerifier,
          redirectUri: config.redirectUri,
        });
        // Delay closing the server: the IdP portal frontend fetches the
        // callback, reads response.url, then navigates the browser tab to
        // it. Closing immediately breaks that second navigation.
        graceTimer = setTimeout(() => cleanup(), OIDC_CALLBACK_GRACE_MS);
        graceTimer.unref?.();
        return;
      }

      // Invalid callback (state mismatch, missing code, stale state from an
      // IdP logout redirect). Re-authorize to send the browser to the IdP
      // login page instead of terminating the flow.
      if (retryCount >= OIDC_REAUTHORIZE_MAX_RETRIES) {
        pendingLogins.delete(currentPending.state);
        res.writeHead(400, { ...LOOPBACK_RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
        res.end("登录状态无效，请返回客户端重新登录");
        cleanup();
        const errorId = !state
          ? OIDC_ERROR_ID.stateMissing
          : !code
            ? OIDC_ERROR_ID.authorizationCodeMissing
            : OIDC_ERROR_ID.stateInvalid;
        rejectResult(oidcFailureError(errorId, "登录状态无效，请重试"));
        return;
      }

      // Generate a fresh pending login and 302 the browser to a new authorize
      // URL with prompt=login so the IdP shows its login page.
      pendingLogins.delete(currentPending.state);
      currentPending = createPendingOidcLogin();
      retryCount++;
      const authorizeUrl = buildAuthorizeUrl(currentPending, { promptLogin: true });
      res.writeHead(302, { ...LOOPBACK_RESPONSE_HEADERS, Location: authorizeUrl });
      res.end();
    });

    let closed = false;
    let graceTimer = null;
    const handleCancel = () => {
      if (closed) return undefined;
      pendingLogins.delete(currentPending.state);
      cleanup();
      rejectResult(new Error("OIDC_LOGIN_CANCELLED"));
      return lastServerClose;
    };
    function cleanup() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      if (graceTimer) clearTimeout(graceTimer);
      server.off("error", onServerError);
      // The server is gone - nothing left to cancel. Keep `activeOidcLogin`
      // alive during the grace period so `cancelOidcLogin` can still close
      // the listener (frees the port) when a retry happens.
      if (activeOidcLogin?.cancel === handleCancel) {
        activeOidcLogin = null;
      }
      try {
        server.closeAllConnections?.();
      } catch {
        // closeAllConnections may not exist on older Node versions.
      }
      lastServerClose = new Promise((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          // Server not listening (e.g. listen failed) - nothing to release.
          resolve();
        }
      });
    }

    function onServerError(error) {
      cleanup();
      const callbackError = oidcFailureError(
        OIDC_ERROR_ID.callbackStart,
        error?.message || String(error) || "无法启动本地 OIDC 回调服务",
        error,
      );
      rejectStart(callbackError);
      rejectResult(callbackError);
    }

    const timeout = setTimeout(() => {
      pendingLogins.delete(currentPending.state);
      cleanup();
      rejectResult(oidcFailureError(OIDC_ERROR_ID.timeout, "登录超时，请重试"));
    }, PENDING_LOGIN_TTL_MS);

    if (timeout.unref) timeout.unref();
    server.on("error", onServerError);
    server.listen(Number(redirectUrl.port || 80), redirectUrl.hostname, () => {
      resolveStart({
        callbackPromise,
        close: cleanup,
        cancel: handleCancel,
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Exported API
// ---------------------------------------------------------------------------

/**
 * Start an OIDC login flow.
 * Generates PKCE parameters, builds the authorize URL, and opens the system
 * browser via `shell.openExternal` (falling back to the platform's native
 * opener command). The caller (IPC `auth:oidc:start`) returns
 * `{ ok: true, authorizeUrl }` so the renderer can offer a manual "copy login
 * link" fallback when the browser fails to launch automatically; the actual
 * login result arrives later as a deep-link callback. When auto-open fails
 * entirely, the login is kept pending and `browserOpenFailed: true` is
 * returned so the renderer surfaces the manual-link fallback instead of a
 * dead error state.
 *
 * @returns {Promise<{ ok: boolean, authorizeUrl?: string, errorId?: string, error?: string, browserOpenFailed?: boolean }>}
 */
export async function startOidcLogin() {
  // Cancel any in-flight login first - closes the old loopback server
  // (freeing the callback port) and clears stale pending state. This also resolves
  // the port-conflict issue when the user retries quickly. `server.close()`
  // is async, so wait for the old listener to fully release its port before
  // binding a new one.
  await cancelOidcLogin();

  const config = readOidcConfig();
  if (!isConfigured()) {
    return oidcFailure(
      OIDC_ERROR_ID.configMissing,
      "OIDC 尚未配置，请设置 OIDC_BASE_URL / OIDC_CLIENT_ID 等环境变量",
    );
  }

  const initialPending = createPendingOidcLogin();
  const authorizeUrl = buildAuthorizeUrl(initialPending);
  try {
    const host = new URL(authorizeUrl).host;
    console.info(`[oidc] openExternal authorize host=${host} baseUrl=${config.baseUrl}`);
  } catch {
    console.info(`[oidc] openExternal authorizeUrl=${authorizeUrl}`);
  }

  let loopbackServer = null;
  if (usesLoopbackCallback()) {
    try {
      loopbackServer = await startLoopbackCallbackServer(initialPending);
    } catch (error) {
      pendingLogins.delete(initialPending.state);
      return oidcFailure(
        oidcErrorId(error, OIDC_ERROR_ID.callbackStart),
        error?.message || String(error) || "无法启动本地 OIDC 回调服务",
      );
    }
  }

  const cancelRef = loopbackServer?.cancel;
  if (loopbackServer) {
    activeOidcLogin = { cancel: cancelRef };
  }

  const { opened } = await openBrowser(authorizeUrl);

  // Mount the callback consumer before the auto-open result is inspected —
  // the loopback callback must finalize the login whether the browser opened
  // automatically or the user completed the flow manually from the copy-link
  // fallback. Otherwise a manually completed sign-in would leave the renderer
  // stuck in `oidcWaiting` forever (no result is ever emitted).
  if (loopbackServer) {
    // Do NOT clear `activeOidcLogin` after the chain settles: after a
    // successful callback the loopback server stays alive for
    // `OIDC_CALLBACK_GRACE_MS` so the IdP portal tab can navigate to the
    // success page a second time. Clearing it here would orphan that
    // listener - `cancelOidcLogin` would no longer find it and a quick
    // retry would hit EADDRINUSE. It is cleared in `cleanup()` when the
    // server actually closes.
    void loopbackServer.callbackPromise
      // 整条消费链（finalize + emit）包进门控：回调可能迟到，登录 span 覆盖到
      // 结果发出为止，期间旧 token 的自动登出不广播。
      .then((callback) => withLoginInProgress(() =>
        finalizeOidcLogin(callback)
          .then((result) => emitLoginResult(result))))
      .catch((error) =>
        emitLoginResult(oidcFailureFromError(error)),
      );
  }

  if (!opened) {
    // 浏览器自动打开失败（典型：Windows 默认浏览器关联损坏，0x483）。
    // 不清除 pending 状态、不关闭 loopback 回调服务器——用户复制
    // authorizeUrl 到浏览器手动完成登录后回调仍能接住并完成登录。
    // 渲染进程借 browserOpenFailed 展示「复制登录链接」兜底而非失败态。
    console.warn("[oidc] browser auto-open failed; manual link fallback active");
    return { ok: true, authorizeUrl, browserOpenFailed: true };
  }

  return { ok: true, authorizeUrl };
}

/**
 * Handle a deep-link OIDC callback URL.
 * Validates `state`, exchanges the authorization code for tokens, fetches
 * userinfo, and builds a normalized OIDC session object.
 *
 * @param {string} callbackUrl — e.g. "openwork://oidc/callback?code=…&state=…"
 * @returns {Promise<{ ok: boolean, session?: object, errorId?: string, error?: string }>}
 */
export async function handleOidcCallback(callbackUrl) {
  const config = readOidcConfig();
  if (!isConfigured()) {
    return oidcFailure(OIDC_ERROR_ID.configMissing, "OIDC 尚未配置");
  }

  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return oidcFailure(OIDC_ERROR_ID.callbackInvalid, "回调 URL 格式无效");
  }

  const code = parsed.searchParams.get("code");
  const state = parsed.searchParams.get("state");
  const error = parsed.searchParams.get("error");
  const errorDescription = parsed.searchParams.get("error_description");

  // IdP-level error (e.g. access_denied).
  if (error) {
    return oidcFailure(
      OIDC_ERROR_ID.idpRejected,
      errorDescription || `IdP 返回错误: ${error}`,
    );
  }

  if (!code) {
    return oidcFailure(
      OIDC_ERROR_ID.authorizationCodeMissing,
      "回调缺少 authorization code",
    );
  }

  if (!state) {
    return oidcFailure(OIDC_ERROR_ID.stateMissing, "回调缺少 state 参数");
  }

  const pending = pendingLogins.get(state);
  if (!pending) {
    return oidcFailure(OIDC_ERROR_ID.stateInvalid, "登录状态无效，请重试");
  }

  if (Date.now() - pending.createdAt > PENDING_LOGIN_TTL_MS) {
    pendingLogins.delete(state);
    return oidcFailure(OIDC_ERROR_ID.stateInvalid, "登录状态无效，请重试");
  }

  // Consume the pending entry immediately — state is single-use.
  pendingLogins.delete(state);

  // id_token nonce validation is best-effort. MaxKey may not always include
  // the `nonce` claim, and strict enforcement would break compatibility.
  // We defer strict nonce checking to a future iteration.

  // 校验段全为同步返回；异步 span（token 交换 + finalize）包进门控。
  return withLoginInProgress(() =>
    finalizeOidcLogin({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: config.redirectUri,
    }));
}

/**
 * Exchange an authorization code for tokens (OAuth2 token endpoint).
 *
 * Sends `client_id` + `code_verifier` (PKCE). `client_secret` is optional —
 * sent only when configured (非必填，保留 PKCE-only public client 模式).
 *
 * New endpoint response is wrapped in ResponseResult — unwrap `body.data`.
 *
 * @param {{ code: string, codeVerifier: string, redirectUri: string }} params
 * @returns {Promise<{ ok: boolean, token?: object, errorId?: string, error?: string }>}
 */
export async function exchangeCodeForToken({ code, codeVerifier, redirectUri }) {
  const config = readOidcConfig();
  const params = {
    grant_type: "authorization_code",
    client_id: config.clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  };
  if (config.clientSecret) {
    params.client_secret = config.clientSecret;
  }
  const body = new URLSearchParams(params);
  // 与 buildAuthorizeUrl 同源（authorize version 参数），见 oidcClientVersion()。
  const version = oidcClientVersion();
  try {
    const res = await oidcRequest("auth.token_exchange", `${config.baseUrl}/mw/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-MW-Version": version },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });

    const json = await res.json();

    if (!res.ok || json.code !== 200) {
      return oidcFailure(
        OIDC_ERROR_ID.tokenExchange,
        json.message || json.error_description || json.error || `Token endpoint returned ${res.status}`,
      );
    }

    const data = json.data;
    if (!data?.access_token) {
      return oidcFailure(OIDC_ERROR_ID.accessTokenMissing, "Token 响应缺少 access_token");
    }

    return { ok: true, token: data };
  } catch (err) {
    return oidcFailure(
      isTimeoutError(err) ? OIDC_ERROR_ID.timeout : OIDC_ERROR_ID.network,
      err?.message || "无法连接认证服务",
    );
  }
}

/**
 * 服务端业务失败原文（trim 后的非空 message），供登录页错误条按原文展示；
 * 缺失或非字符串时返回 undefined，由调用方回退到通用文案。
 */
function serverUserMessage(body) {
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  return message || undefined;
}

/**
 * Fetch merged user info from /gm/user/mw/info — replaces both the old OIDC
 * userinfo and CMCC reportIdentity calls with a single request.
 *
 * On success returns `{ ok: true, userinfo, reportIdentity }` where userinfo is
 * the raw `data` object and reportIdentity maps `id` → `userId`, `realName` →
 * `username`, `phoneNumber` → `phone`（无值为空串；上报信封非必填，取不到省略字段）.
 *
 * On failure returns `{ ok: false, error? }`：服务端业务失败带原文 message
 * （登录页错误条按 AUTH-19 展示服务端原文，渲染层负责脱敏）；网络/契约类
 * 失败不带 error，由调用方回退到通用文案，具体原因只在日志诊断里。
 *
 * @param {string} accessToken
 * @param {{ requestId?: string }} [options]
 * @returns {Promise<{ ok: true, userinfo: object, reportIdentity: { userId: string, username: string, phone: string }, error?: undefined } | { ok: false, error?: string }>}
 */
export async function fetchMwUserInfo(accessToken, { requestId } = {}) {
  const startedAt = Date.now();
  let stage = "configuration";
  let httpStatus;
  /**
   * @param {string} reason
   * @param {{ userMessage?: string } & Record<string, unknown>} [options]
   * @returns {{ ok: false, error?: string }}
   */
  const failure = (reason, { userMessage, ...details } = {}) => {
    logger.warn("[oidc] userinfo failed", {
      requestId, stage, reason, url, httpStatus, durationMs: Date.now() - startedAt, ...details,
    });
    return userMessage ? { ok: false, error: userMessage } : { ok: false };
  };
  const url = getOidcUserInfoUrl();
  if (!url) return failure("missing-endpoint", { errorMessage: "未配置用户信息接口地址" });
  try {
    stage = "request";
    const res = await oidcRequest("auth.userinfo", url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });

    httpStatus = res.status;
    if (!res.ok) {
      const body = res.headers.get("content-type")?.includes("json") ? await res.json().catch(() => null) : null;
      return failure("http-status", {
        errorMessage: `用户信息接口返回 HTTP ${httpStatus}`,
        ...catalogResponseDiagnostic(body, [accessToken]),
        userMessage: serverUserMessage(body),
      });
    }
    stage = "response-json";
    const body = await res.json();
    stage = "response-data";
    if (body?.code !== 200 || !body?.data) return failure("invalid-response", {
      ...catalogResponseDiagnostic(body, [accessToken]),
      errorMessage: "用户信息业务响应异常或缺少数据",
      hasData: Boolean(body?.data),
      // 仅业务失败（code !== 200）把服务端原文透传给登录页；code 200 但缺
      // data 属契约异常，message 多为「处理成功」，展示给用户只会误导。
      userMessage: body?.code !== 200 ? serverUserMessage(body) : undefined,
    });

    const userinfo = body.data;
    const userId = String(userinfo.id ?? "").trim();
    const username = String(userinfo.realName ?? "").trim();
    if (!userId) return failure("missing-user-id", { errorMessage: "用户信息响应缺少用户标识" });
    logger.info("[oidc] userinfo received", { requestId, httpStatus, durationMs: Date.now() - startedAt });
    return {
      ok: true,
      userinfo,
      reportIdentity: { userId, username, phone: String(userinfo.phoneNumber ?? "").trim() },
    };
  } catch (error) {
    return failure("exception", catalogExceptionDiagnostic(error, [accessToken]));
  }
}

/**
 * Fetch encrypted user info from the same `/gm/user/mw/info` endpoint via POST.
 *
 * The client generates a one-shot RSA-2048 key pair, sends the base64 public
 * key in the request body, and the server returns an AES-GCM-encrypted user
 * payload plus the RSA-encrypted AES key. The decrypted user object carries
 * business fields the plaintext endpoint does not: orgName, digitalEmployeeDid,
 * did, phoneNumber, email, roleNames, oaAccount, staffCode.
 *
 * Fail-open by design: any network/HTTP/decryption failure returns null so the
 * caller can proceed without blocking the login. Each failure stage is logged
 * with its specific reason (guideline §2.8 — 异常语义化与不静默), so a missing
 * encrypted identity envelope is diagnosable from main.log instead of a generic warn.
 *
 * @param {string} accessToken
 * @returns {Promise<object|null>} the decrypted user object, or null on failure.
 */
export async function fetchEncryptedUserInfo(accessToken) {
  const url = getOidcUserInfoUrl();
  if (!url) return null;

  let keyPair;
  try {
    keyPair = generateEncryptionKeyPair();
  } catch (error) {
    console.warn(`[oidc] 加密用户信息不可用：RSA 密钥对生成失败（${error?.message || error}）`);
    return null;
  }

  // `algorithm` is a fixed literal required by the gateway dispatch contract —
  // despite the name it is NOT an EC key; the actual key is RSA-2048 (see
  // user-info-crypto.mjs). Kept verbatim to match the server-side rule.
  let res;
  try {
    res = await oidcRequest("auth.userinfo_encrypted", url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        algorithm: "EC",
        publicKey: keyPair.publicKeyB64,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.warn(`[oidc] 加密用户信息不可用：请求失败（${error?.message || error}）`);
    return null;
  }

  if (!res.ok) {
    console.warn(`[oidc] 加密用户信息不可用：HTTP ${res.status}`);
    return null;
  }

  let body;
  try {
    body = await res.json();
  } catch {
    console.warn("[oidc] 加密用户信息不可用：响应不是 JSON");
    return null;
  }
  if (body?.code !== 200 || !body?.data?.data || !body?.data?.key) {
    console.warn(`[oidc] 加密用户信息不可用：响应格式不符（code=${body?.code}）`);
    return null;
  }

  return decryptUserPayload(body.data, keyPair.privateKeyPem, (reason) => {
    console.warn(`[oidc] 加密用户信息不可用：解密失败（${reason}）`);
  });
}

/**
 * Fetch the user's remaining monthly **point** quota from
 * `{环境前缀}/tokensmgr/api/tokensCheck/getRemainTokenPoint`（To-C 版积分口径）。
 *
 * `data` 按云端确认的契约读取：`remianTokenPoint`（周期剩余）与 `totaltokenPoint`
 * （周期可用）必须同时有效；缺失、非数值或整体结构不符时两个值都为 null，界面显示
 * 「—」，不猜数值、不回退默认额度。
 *
 * @param {string} accessToken
 * @returns {Promise<
 *   | { ok: true, balance: number | null, total: number | null, httpStatus?: undefined, apiResponse?: undefined, error?: undefined }
 *   | { ok: false, httpStatus?: number, apiResponse?: unknown, error: string }
 * >}
 */
export async function fetchRemainTokenPoint(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) {
    return { ok: false, error: "access token 为空" };
  }
  const url = remainTokenPointUrl();
  if (!url) {
    return { ok: false, error: "门户地址未配置" };
  }
  try {
    const res = await oidcRequest("usage.remain_token_point", url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      console.warn(`[oidc] remainTokenPoint HTTP ${res.status}`);
      return {
        ok: false,
        httpStatus: res.status,
        apiResponse: body,
        error: `HTTP ${res.status}`,
      };
    }
    if (Number(body?.code) !== 200) {
      const message = String(body?.msg ?? body?.message ?? "").trim();
      console.warn(
        `[oidc] remainTokenPoint code=${String(body?.code ?? "")} message=${message}`,
      );
      return {
        ok: false,
        httpStatus: res.status,
        apiResponse: body,
        error: message || "接口返回非成功状态",
      };
    }
    // 接口异常（data 缺失、缺字段、非数值等）时余额与总额都为 null：界面显示「—」，
    // 发送预检不拦截；不猜数值，也不回退默认额度。
    const { balance, total } = parseRemainTokenPointPayload(body?.data);
    if (balance === null) {
      console.warn("[oidc] remainTokenPoint payload does not match the contract (treating as no data)");
    }
    return { ok: true, balance, total };
  } catch (error) {
    console.warn(`[oidc] remainTokenPoint failed: ${error?.message || String(error)}`);
    return { ok: false, error: error?.message || String(error) };
  }
}

/**
 * checkMessage 的「该轮最后一次模型调用尚未入账」业务码与文案。云端要求严格同时匹配
 * `code` 与 `msg` 才按「未完成」处理（只有 code 相同不算）。
 */
export const CHECK_MESSAGE_IN_PROGRESS_CODE = 202;
export const CHECK_MESSAGE_IN_PROGRESS_MSG = "程序还未执行完成";
/** 带 model-call-id 核对的尝试次数与间隔（2s × 10 次后再退回不带 id 的老请求）。 */
export const CHECK_MESSAGE_MODEL_CALL_ATTEMPTS = 10;
export const CHECK_MESSAGE_MODEL_CALL_INTERVAL_MS = 2_000;

/**
 * 云端是否明确回复「该轮最后一次模型调用还没入账」。
 *
 * @param {{ ok: boolean, apiResponse?: unknown }} result
 * @returns {boolean}
 */
export function isCheckMessageInProgress(result) {
  if (!result || result.ok !== false) return false;
  const body = result.apiResponse;
  if (!body || typeof body !== "object") return false;
  const payload = /** @type {{ code?: unknown, msg?: unknown }} */ (body);
  return Number(payload.code) === CHECK_MESSAGE_IN_PROGRESS_CODE
    && String(payload.msg ?? "").trim() === CHECK_MESSAGE_IN_PROGRESS_MSG;
}

/**
 * 轮次结束确认（接口文档「session会话状态确认（失败则返还积分）」）：
 * `POST /mw2yunxi/tokensmgr/api/tokensCheck/checkMessage`，请求头带
 * `x-msg-id`（该轮用户消息 id）与 `x-msg-status`（success / fail）。
 *
 * 可选 `x-model-call-id`：该轮最后一次模型调用的 id（网关头同源）。云端据此核对
 * 这条调用是否已经入账；未入账时返回 `{ code: 202, msg: "程序还未执行完成" }`。
 *
 * 成功时 `data` 是 0；失败时 `data` 是返还积分。返还值只用于日志——界面口径是
 * 「失败轮消耗为 0」，不把返还额当消耗展示。
 *
 * @param {string} accessToken
 * @param {string} msgId 该轮用户消息 id（x-msg-id）
 * @param {"success"|"fail"} status
 * @param {string} [modelCallId] 该轮最后一次模型调用 id（x-model-call-id，可选）
 * @returns {Promise<
 *   | { ok: true, refundedPoints: number | null, httpStatus?: undefined, apiResponse?: undefined, error?: undefined }
 *   | { ok: false, httpStatus?: number, apiResponse?: unknown, error: string }
 * >}
 */
export async function checkMessage(accessToken, msgId, status, modelCallId) {
  const token = String(accessToken || "").trim();
  if (!token) {
    return { ok: false, error: "access token 为空" };
  }
  const turnMsgId = String(msgId || "").trim();
  if (!turnMsgId) {
    return { ok: false, error: "缺少 x-msg-id" };
  }
  if (status !== "success" && status !== "fail") {
    return { ok: false, error: "x-msg-status 非法" };
  }
  const url = checkMessageUrl();
  if (!url) {
    return { ok: false, error: "门户地址未配置" };
  }
  const callId = String(modelCallId || "").trim();
  const outcome = await requestTokensCheck("usage.check_message", url, {
    Authorization: `Bearer ${token}`,
    "x-msg-id": turnMsgId,
    "x-msg-status": status,
    ...(callId ? { "x-model-call-id": callId } : {}),
  });
  // `=== false` 比 `!outcome.ok` 更利于 JSDoc 联合类型的收窄（checkJs 下后者不收窄）。
  if (outcome.ok === false) return outcome;
  const parsed = parsePointAmount(outcome.data);
  return { ok: true, refundedPoints: parsed !== null && parsed >= 0 ? parsed : null };
}

/**
 * 带 model-call-id 的轮次确认：云端回 `{ code: 202, msg: "程序还未执行完成" }` 时，
 * 说明该轮最后一次模型调用尚未入账，每隔 2s 重试；超过 10 次仍如此，则退回不带
 * model-call-id 的老请求（不带 id 时云端不做入账校验），保证轮次最终照常结算、
 * 界面不会永久停在「计算中」。
 *
 * `options` 只供测试缩短等待；生产调用使用默认的 2s × 10 次。
 *
 * @param {string} accessToken
 * @param {string} msgId
 * @param {"success"|"fail"} status
 * @param {string} modelCallId
 * @param {{ attempts?: number, intervalMs?: number, wait?: (ms: number) => Promise<void> }} [options]
 * @returns {ReturnType<typeof checkMessage>}
 */
export async function checkMessageWithModelCallGuard(accessToken, msgId, status, modelCallId, options = {}) {
  const callId = String(modelCallId || "").trim();
  if (!callId) return checkMessage(accessToken, msgId, status);
  const attempts =
    Number.isInteger(options.attempts) && options.attempts > 0
      ? options.attempts
      : CHECK_MESSAGE_MODEL_CALL_ATTEMPTS;
  const intervalMs =
    typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs) && options.intervalMs >= 0
      ? options.intervalMs
      : CHECK_MESSAGE_MODEL_CALL_INTERVAL_MS;
  const wait =
    typeof options.wait === "function"
      ? options.wait
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let result = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    result = await checkMessage(accessToken, msgId, status, callId);
    if (!isCheckMessageInProgress(result)) return result;
    if (attempt === 1) {
      console.log(`[oidc] usage.check_message waiting for model-call-id ${callId}`);
    }
    if (attempt < attempts) await wait(intervalMs);
  }
  console.warn(
    `[oidc] usage.check_message model-call-id still missing after ${attempts} attempts; retrying without it`,
  );
  return checkMessage(accessToken, msgId, status);
}

/**
 * 查询单轮已消耗的积分（接口文档「查询单个会话的积分消耗量」：
 * `POST /mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed`）。
 *
 * `x-msg-id` 取该轮用户消息 id：与网关注入的轮次归属头同源，assistant 消息的
 * parentID 就是它。`data` 是数字（文档示例 44）；缺失、非数值或负数都按「接口异常」
 * 处理返回 null，界面显示「—」，不猜数值。
 *
 * @param {string} accessToken
 * @param {string} msgId 该轮用户消息 id（x-msg-id）
 * @returns {Promise<
 *   | { ok: true, points: number | null, httpStatus?: undefined, apiResponse?: undefined, error?: undefined }
 *   | { ok: false, httpStatus?: number, apiResponse?: unknown, error: string }
 * >}
 */
export async function fetchPointUsed(accessToken, msgId) {
  const token = String(accessToken || "").trim();
  if (!token) {
    return { ok: false, error: "access token 为空" };
  }
  const turnMsgId = String(msgId || "").trim();
  if (!turnMsgId) {
    return { ok: false, error: "缺少 x-msg-id" };
  }
  const url = pointUsedUrl();
  if (!url) {
    return { ok: false, error: "门户地址未配置" };
  }
  const outcome = await requestTokensCheck("usage.point_used", url, {
    Authorization: `Bearer ${token}`,
    "x-msg-id": turnMsgId,
  });
  // `=== false` 比 `!outcome.ok` 更利于 JSDoc 联合类型的收窄（checkJs 下后者不收窄）。
  if (outcome.ok === false) return outcome;
  const parsed = parsePointAmount(outcome.data);
  const points = parsed !== null && parsed >= 0 ? parsed : null;
  if (points === null) {
    console.warn("[oidc] pointUsed payload does not match the contract (treating as no data)");
  }
  return { ok: true, points };
}

/**
 * To-C 积分接口的共用请求：`POST` + Bearer + 空 JSON 体。
 *
 * 接口文档的统一响应是 `{ code, msg, data }`，只有 `code === 200` 算成功。HTTP 非
 * 2xx、业务码非 200、响应体不是 JSON 都按失败返回，并把状态与响应体交给调用方（IPC
 * 原样带给渲染层做诊断）；网络异常也收敛成 `{ ok: false, error }`，不向上抛。
 *
 * @param {string} operation OTel span 上的操作名（`usage.*`）
 * @param {string} url 已解析的接口地址
 * @param {Record<string, string>} headers 除 Accept / Content-Type 外的请求头
 * @returns {Promise<
 *   | { ok: true, data: unknown }
 *   | { ok: false, httpStatus?: number, apiResponse?: unknown, error: string }
 * >}
 */
async function requestTokensCheck(operation, url, headers) {
  try {
    const res = await oidcRequest(operation, url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...headers,
      },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      console.warn(`[oidc] ${operation} HTTP ${res.status}`);
      return {
        ok: false,
        httpStatus: res.status,
        apiResponse: body,
        error: `HTTP ${res.status}`,
      };
    }
    if (Number(body?.code) !== 200) {
      const message = String(body?.msg ?? body?.message ?? "").trim();
      console.warn(`[oidc] ${operation} code=${String(body?.code ?? "")} message=${message}`);
      return {
        ok: false,
        httpStatus: res.status,
        apiResponse: body,
        error: message || "接口返回非成功状态",
      };
    }
    return { ok: true, data: body?.data };
  } catch (error) {
    console.warn(`[oidc] ${operation} failed: ${error?.message || String(error)}`);
    return { ok: false, error: error?.message || String(error) };
  }
}

function parsePointAmount(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * 余额接口的 `data`：云端 20261029 确认为对象，`remianTokenPoint` 是周期剩余积分、
 * `totaltokenPoint` 是周期可用积分——原文即含拼写与大小写差异，按原样读取。
 *
 * 契约要求两个字段同时有效（总额还需大于 0，否则剩余比例没有分母）：任一字段缺失、
 * 非数值，或整体返回裸数字等其它结构，都按「接口异常」处理，两个值一起返回 null，
 * 界面数值与百分比都显示「—」。不猜数值、不回退默认额度。
 *
 * @param {unknown} data
 * @returns {{ balance: number | null, total: number | null }}
 */
function parseRemainTokenPointPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { balance: null, total: null };
  }
  // 结构校验已通过：按对象读两个字段，字段本身仍交给 parsePointAmount 判数值。
  const payload = /** @type {{ remianTokenPoint?: unknown, totaltokenPoint?: unknown }} */ (data);
  const balance = parsePointAmount(payload.remianTokenPoint);
  const total = parsePointAmount(payload.totaltokenPoint);
  if (balance === null || total === null || total <= 0) {
    return { balance: null, total: null };
  }
  return { balance, total };
}

/**
 * Fetch the encrypted user-info token from `/gm/user/kf/info` for the
 * 意见反馈工单页. `data` is a string token, not a user object.
 *
 * @param {string} accessToken
 * @returns {Promise<string|null>}
 */
export async function fetchKfInfoToken(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) return null;
  const config = readOidcConfig();
  if (!config.baseUrl) return null;
  try {
    const res = await oidcRequest("auth.kf_info", `${config.baseUrl}/gm/user/kf/info`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.warn(`[oidc] kf/info HTTP ${res.status}`);
      return null;
    }
    const body = await res.json();
    if (Number(body?.code) !== 200) {
      console.warn(`[oidc] kf/info code=${String(body?.code ?? "")} message=${String(body?.message ?? "")}`);
      return null;
    }
    const kfToken = typeof body.data === "string" ? body.data.trim() : "";
    if (!kfToken) {
      console.warn("[oidc] kf/info missing string data token");
      return null;
    }
    return kfToken;
  } catch (error) {
    console.warn(`[oidc] kf/info failed: ${error?.message || String(error)}`);
    return null;
  }
}

/**
 * 获取 WEB 端 OIDC 临时授权码：POST `/gm/oauth/code`，成功后返回
 * baseUrl / state / code_verifier / code / grant_type，由调用方决定跳转方式。
 * `client_id` 取当前会话记录的登录客户端（短信/SIM 登录记为 SMS_CLIENT_ID），
 * 会话无记录（浏览器 OIDC 登录）时回退环境配置的 OIDC_CLIENT_ID。
 *
 * PKCE 生成与 `createPendingOidcLogin` / `buildAuthorizeUrl` 复用同一套
 * 工具函数（randomBase64Url / sha256Base64Url）。
 *
 * @returns {Promise<{ ok: true, baseUrl: string, state: string, code_verifier: string, code: string, grant_type: string, errorId?: undefined, error?: undefined } | { ok: false, errorId: string, error: string }>}
 */
export async function openOidcWebLogin(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) {
    return { ok: false, errorId: OIDC_ERROR_ID.accessTokenMissing, error: "未登录或登录已过期" };
  }
  const config = readOidcConfig();
  // client_id 跟随本次登录方式：短信/SIM 登录在 finalizeWithAccessToken 里记下
  // SMS_CLIENT_ID，浏览器 OIDC 登录无此字段时回退环境配置。
  const session = await store.currentSession();
  const authClientId = String(session?.oidc?.authClientId ?? "").trim();
  const clientId = authClientId || config.clientId;
  if (!config.baseUrl || !clientId) {
    return { ok: false, errorId: OIDC_ERROR_ID.configMissing, error: "OIDC 配置缺失" };
  }

  // 生成 PKCE / state / nonce —— 与 createPendingOidcLogin 保持一致的工具函数
  const state = randomBase64Url(32);
  const nonce = randomBase64Url(32);
  const codeVerifier = randomBase64Url(64);
  const codeChallenge = sha256Base64Url(codeVerifier);

  /** @type {Record<string, string>} */
  const payload = {
    response_type: "code",
    client_id: clientId,
    state,
    nonce,
    target: "WEB",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  };
  if (config.redirectUri) {
    payload.redirect_uri = config.redirectUri;
  }

  const url = `${config.baseUrl}/gm/oauth/code`;
  let res;
  try {
    res = await oidcRequest("auth.web_code", url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const isTimeout = isTimeoutError(error);
    return {
      ok: false,
      errorId: isTimeout ? OIDC_ERROR_ID.timeout : OIDC_ERROR_ID.network,
      error: isTimeout ? "获取临时授权码超时" : `获取临时授权码失败: ${error?.message || String(error)}`,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      errorId: OIDC_ERROR_ID.network,
      error: `获取临时授权码 HTTP ${res.status}`,
    };
  }

  let body;
  try {
    body = await res.json();
  } catch {
    return {
      ok: false,
      errorId: OIDC_ERROR_ID.network,
      error: "获取临时授权码：响应不是 JSON",
    };
  }

  if (Number(body?.code) !== 200) {
    return {
      ok: false,
      errorId: OIDC_ERROR_ID.idpRejected,
      error: `获取临时授权码失败：code=${String(body?.code ?? "")} message=${String(body?.message ?? "")}`,
    };
  }

  const grantType = typeof body?.data?.grant_type === "string" ? body.data.grant_type.trim() : "";
  const authCode = typeof body?.data?.code === "string" ? body.data.code.trim() : "";
  if (!grantType || !authCode) {
    return {
      ok: false,
      errorId: OIDC_ERROR_ID.authorizationCodeMissing,
      error: "临时授权码响应缺少 grant_type 或 code",
    };
  }

  return {
    ok: true,
    baseUrl: config.baseUrl,
    state,
    code_verifier: codeVerifier,
    code: authCode,
    grant_type: grantType,
  };
}

/**
 * Notify the IdP that the user is logging out (RP-Initiated Logout).
 *
 * Best-effort: any network/HTTP error is swallowed so local logout always
 * proceeds. The IdP invalidates its SSO session; we still clear local state
 * afterwards regardless of the response.
 *
 * Only invoked on user-initiated logout (`auth:logout`), not on the
 * auto-logout paths inside `ensureValidOidcSession`.
 *
 * @param {string} accessToken - current OIDC access token.
 */
export async function endOidcSession(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) return;
  const config = readOidcConfig();
  if (!config.baseUrl) return;
  try {
    await oidcRequest("auth.logout", `${config.baseUrl}/gm/user/logout?access_token=${encodeURIComponent(token)}`, {
      method: "GET",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    // Best-effort: ignore network/timeout errors so local logout proceeds.
  }
}

/**
 * @param {string} accessToken
 * @returns {Promise<"valid" | "invalid" | "unknown">}
 */
async function validateOidcAccessToken(accessToken) {
  // TODO(2026-09-22): 技能商城列表加载耗时实测埋点（[assets-perf]），实测完成后移除。
  const probeStartedAt = performance.now();
  const state = await probeOidcAccessToken(accessToken);
  // token 按脱敏约定只打尾部 6 位：JWT 头部各 token 相同无辨识度，尾部用于与服务端日志对账。
  const token = String(accessToken || "").trim();
  console.log(
    `[assets-perf] oidc token probe -> ${state} in ${Math.round(performance.now() - probeStartedAt)}ms`
    + ` url=${getOidcPingUrl()} token=…${token.slice(-6)}`,
  );
  return state;
}

async function probeOidcAccessToken(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) return "invalid";
  const url = getOidcPingUrl();
  if (!url) return "unknown";

  const timeout = AbortSignal.timeout(10_000);
  try {
    const res = await oidcRequest("auth.session_probe", url, {
      method: "GET",
      // 心跳接口文档要求 Cache-Control: no-cache，防止网关/代理缓存探活结论。
      headers: { Authorization: `Bearer ${token}`, "Cache-Control": "no-cache" },
      signal: timeout,
    });

    if (res.status === 401 || res.status === 403) return "invalid";
    if (!res.ok) return "unknown";

    const body = await res.json().catch(() => null);
    // 心跳接口文档约定（§5）：code 200 = 认证有效，「其他说明认证无效」。
    // 2026-10-20 确认按文档严格执行：HTTP 200 下非 200 业务码（含无法解析的
    // 非预期信封）一律判 invalid。HTTP 层异常（非 2xx、网络/超时）仍判 unknown
    // 从宽——文档约定不到传输层，断网误杀会话的破坏性代价过高。
    if (body?.code === 200) return "valid";
    return "invalid";
  } catch {
    return "unknown";
  }
}

// 探活结果 10s 复用 + 同 token 单飞：技能商城一次挂载会并发几十笔资产请求，
// 每笔各自探活且经 net.fetch 对同 origin 串行（实测 ~50ms/次、一次会话 333 次、
// 列表 token 段排队 2.7-3.1s）。仅缓存 valid；invalid 不缓存（必须立即登出），
// unknown 不缓存（网络抖动需由后续请求重新判定）。
const PROBE_CACHE_TTL_MS = 10_000;
/** @type {Map<string, { state: "valid" | "invalid" | "unknown", expiresAt: number }>} */
const probeResultCache = new Map();
/** @type {Map<string, Promise<"valid" | "invalid" | "unknown">>} */
const probeInflight = new Map();

/**
 * ensureValidOidcSession 专用：带 10s 结果复用与并发去重的探活。
 * @param {string} accessToken
 * @returns {Promise<"valid" | "invalid" | "unknown">}
 */
async function validateOidcAccessTokenCached(accessToken) {
  const token = String(accessToken || "").trim();
  if (!token) return "invalid";
  const cached = probeResultCache.get(token);
  if (cached && Date.now() < cached.expiresAt) return cached.state;
  const inflight = probeInflight.get(token);
  if (inflight) return await inflight;
  const task = (async () => {
    const state = await validateOidcAccessToken(token);
    if (state === "valid") {
      for (const [key, entry] of probeResultCache) {
        if (Date.now() >= entry.expiresAt) probeResultCache.delete(key);
      }
      probeResultCache.set(token, { state, expiresAt: Date.now() + PROBE_CACHE_TTL_MS });
    }
    return state;
  })();
  probeInflight.set(token, task);
  try {
    return await task;
  } finally {
    probeInflight.delete(token);
  }
}

/** Test-only：清空探活结果缓存与单飞表（用例间隔离）。 */
export function resetOidcProbeCacheForTest() {
  probeResultCache.clear();
  probeInflight.clear();
}

// ---------------------------------------------------------------------------
// Periodic token validation (every 10 minutes)
// ---------------------------------------------------------------------------

let tokenValidationTimer = null;
const TOKEN_VALIDATION_INTERVAL_MS = 2*60 * 60 * 1000;

/** @type {((event: { reason: string | null, errorId: string | null }) => Promise<void> | void) | null} */
let autoLogoutCallback = null;
/** @type {(reason: string | null) => Promise<void> | void} */
let beforeAutoLogout = (_reason) => undefined;

/**
 * Register cleanup that must finish before automatic logout clears auth state.
 * The post-logout callback remains responsible for notifying the renderer.
 *
 * @param {((reason: string | null) => Promise<void> | void) | null} fn
 */
export function setBeforeAutoLogout(fn) {
  beforeAutoLogout = typeof fn === "function" ? fn : (_reason) => undefined;
}

/**
 * Register a callback fired when the session is automatically logged out
 * (token validation failure, etc.). The main process uses
 * this to notify the renderer so it can return to the login page.
 *
 * The callback receives a structured auto-logout event `{ reason, errorId }`:
 * `reason` 是登录页提示文案，静默登出（定时校验等）为 null；`errorId` 是渲染层
 * mobilework-error registry 的错误 id（取值见 {@link OIDC_ERROR_ID}），让渲染层
 * 按 registry 呈现对应文案而非丢弃 reason 统一显示「登录失败」。
 *
 * @param {((event: { reason: string | null, errorId: string | null }) => Promise<void> | void) | null} fn
 */
export function setAutoLogoutCallback(fn) {
  autoLogoutCallback = fn;
}

// ---------------------------------------------------------------------------
// 登录进行时门控
// ---------------------------------------------------------------------------

/**
 * 在途登录计数（支持嵌套：SMS 包裹 finalizeWithAccessToken）。所有登录方式
 * （OIDC 授权码、短信、SIM，未来的统一用户 SSO ticket 兑换）从发起到登录结果
 * 发出的整段 span 都必须包进 {@link withLoginInProgress}；自动登出在此期间
 * 仍可按登录世代 CAS 清理旧会话，但不向渲染层广播 autoLogout——避免旧 token
 * 的过期结论打断正在进行的登录流程（SSO 唤起场景：启动恢复的旧会话资产请求
 * 返回 401 时，ticket 兑换正在进行，广播会把渲染层拽离登录流程）。
 */
let loginInProgressDepth = 0;

/** @returns {boolean} 当前是否有登录流程正在进行。 */
export function isLoginInProgress() {
  return loginInProgressDepth > 0;
}

/**
 * 把一段登录流程包进门控：期间自动登出不广播（见模块内 loginInProgressDepth 注释）。
 * try/finally 保证登录无论成败必退标记，杜绝标记泄漏导致后续过期广播被永久抑制。
 * @template T
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function withLoginInProgress(operation) {
  loginInProgressDepth += 1;
  if (loginInProgressDepth === 1) {
    logger.info("[oidc] 登录门控开启：期间旧 token 的自动登出只清理会话、不向渲染层广播");
  }
  try {
    return await operation();
  } finally {
    loginInProgressDepth -= 1;
    if (loginInProgressDepth === 0) {
      logger.info("[oidc] 登录门控关闭：恢复自动登出广播");
    }
  }
}

export function stopTokenValidationTimer() {
  if (tokenValidationTimer) {
    clearInterval(tokenValidationTimer);
    tokenValidationTimer = null;
  }
}

/**
 * 清理会话。传入 `expectedGeneration` 时按登录世代做 CAS：只有当前身份仍是
 * 捕获时那一个才真正登出，避免一次慢校验的结果把随后发生的新登录冲掉
 * （认证工具按 authSessionId 绑定身份文件，跨账号误清会导致凭证串号）。
 *
 * @param {string | null} [reason] 渲染进程登录页展示的提示文案
 * @param {number | null} [expectedGeneration] 捕获时的登录世代；null 表示无条件登出
 * @param {string | null} [errorId] 渲染层 mobilework-error registry 错误 id
 *   （OIDC_ERROR_ID 取值）；null 时渲染层回落通用「登录失败」提示。
 * @returns {Promise<boolean>} 是否真的执行了登出
 */
async function performLogout(reason = null, expectedGeneration = null, errorId = null) {
  // 登出即失效探活缓存：避免 10s 窗口内旧 token 的 valid 结论被复用。
  probeResultCache.clear();
  probeInflight.clear();
  if (
    expectedGeneration !== null
    && expectedGeneration !== store.currentIdentityGeneration()
  ) {
    logger.info("[oidc] 登出被登录世代CAS拦截：请求捕获的世代已不是当前身份，跳过登出", {
      capturedGeneration: expectedGeneration,
      currentGeneration: store.currentIdentityGeneration(),
      reason: reason ?? null,
    });
    return false;
  }

  logger.info("[oidc] 自动登出开始", {
    expectedGeneration,
    reason: reason ?? null,
    errorId: errorId ?? null,
  });
  stopTokenValidationTimer();
  await beforeAutoLogout(reason ?? null);
  const loggedOut = expectedGeneration === null
    ? await store.logout()
    : await store.logoutIfIdentityGeneration(expectedGeneration);
  if (!loggedOut) {
    logger.info("[oidc] 登出未生效：目标会话已被并发登出/新登录替换", { expectedGeneration });
    return false;
  }
  // 登录进行中不广播：在途登录即将落库新会话，此刻广播会把渲染层拽离登录
  // 流程（SSO 唤起场景）。旧会话已被 CAS 清理，登录失败时用户本就在登录页，
  // 残留的过期结论由下一轮定时校验/探活兜底，无需此处重复通知。
  if (isLoginInProgress()) {
    logger.info("[oidc] 登录进行中：旧会话已清理但不广播登出（避免打断进行中的登录）");
    return true;
  }
  logger.info("[oidc] 自动登出完成并广播到渲染层");
  await autoLogoutCallback?.({ reason: reason ?? null, errorId });
  return true;
}

/**
 * 强制登出当前会话并携带用户可见的 `reason`：资产网关返回 code:2（token
 * 过期/未登录）时调用，让主进程清理会话、经 autoLogoutCallback 通知渲染进程
 * 返回 OIDC 登录页并展示该提示；不再刷新 token。
 *
 * @param {string | null} [reason] 渲染进程登录页展示的提示文案
 * @param {string | null} [errorId] 渲染层 mobilework-error registry 错误 id
 */
export async function forceLogout(reason = null, errorId = null) {
  await performLogout(reason, null, errorId);
}

/**
 * 世代门控的强制登出：仅当当前登录世代仍等于 `expectedGeneration` 时才登出。
 *
 * 资产请求 401 路径专用（assets-proxy 的 handleAssetTokenExpired）。世代在
 * 发起请求前、token 解析前捕获，因此「捕获世代 ≤ 请求所用 token 的世代」；
 * 401 处理时若世代已前进（期间发生了新登录/登出），说明 401 属于旧身份的
 * 迟到结论，直接跳过——否则会把刚落库的新会话误杀，表现为「先登录成功，
 * 随后又掉线」。世代未变时行为与 {@link forceLogout} 一致（清会话 + 广播）。
 *
 * @param {number} expectedGeneration 请求发起前捕获的登录世代（store.currentIdentityGeneration()）
 * @param {string | null} [reason] 渲染进程登录页展示的提示文案
 * @param {string | null} [errorId] 渲染层 mobilework-error registry 错误 id
 * @returns {Promise<boolean>} 是否真的执行了登出
 */
export async function forceLogoutIfCurrent(expectedGeneration, reason = null, errorId = null) {
  if (!Number.isInteger(expectedGeneration)
    || expectedGeneration !== store.currentIdentityGeneration()) {
    logger.info("[oidc] 跳过旧身份的401强制登出：请求发起后登录世代已前进（或世代无效），401属于旧身份的迟到结论", {
      capturedGeneration: expectedGeneration,
      currentGeneration: store.currentIdentityGeneration(),
      reason: reason ?? null,
    });
    return false;
  }
  return performLogout(reason, expectedGeneration, errorId);
}

/**
 * Start the periodic token validation timer (every 10 minutes).
 *
 * Idempotent: calling repeatedly while a timer is already running is a no-op.
 * The timer is unref'd so it does not prevent process exit.
 *
 * Startup paths:
 * - After a fresh OIDC login (main.mjs login-result handler / deep-link handler).
 * - When an existing session is found at app launch: once non-blockingly by the
 *   main-process boot probe (main.mjs whenReady), then again via
 *   ensureValidOidcSession when the renderer calls `auth:current` (ipc.mjs) —
 *   whichever lands first starts the timer; both are idempotent here.
 */
export function ensureTokenValidationTimer() {
  if (tokenValidationTimer) return;
  tokenValidationTimer = setInterval(async () => {
    try {
      await validateSessionOrLogout();
    } catch (err) {
      console.warn("[mobilework] token validation timer error:", err?.message ?? err);
    }
  }, TOKEN_VALIDATION_INTERVAL_MS);
  tokenValidationTimer.unref?.();
}

export async function validateSessionOrLogout() {
  const session = await store.currentSession();
  if (!session?.oidc) return;
  // 普通会话校验不要求技能元数据。
  // Capture this token's generation before the network verdict can arrive.
  const identity = await store.captureOidcIdentity(session.account?.id, session.oidc.accessToken);
  if (!identity) return;
  const tokenState = await validateOidcAccessToken(session.oidc.accessToken);
  if (tokenState !== "invalid") return;
  await performLogout(null, identity.generation);
}

/**
 * Ensure the OIDC access token in `session` is still valid by probing
 * `/gm/client/ping` — the single source of truth for token validity. No local
 * `accessTokenExpiresAt` short-circuit: a missing timestamp or clock skew used
 * to be misread as "expired" and logged the user out without ever asking the IdP.
 *
 * Verdicts:
 * - `valid` → result carries `oidcValidation: { state: "valid" }` and the
 *   10-minute revalidation timer is started;
 * - `invalid`（HTTP 401/403，或 HTTP 200 下非 200 业务码）→ silent `performLogout(null)` and
 *   `{ account: null, oidcValidation: { state: "invalid" } }`;
 * - `unknown`（网络不可达/超时/非 2xx）→ **不登出**，原样放行快照会话并
 *   携带 `{ state: "unknown" }` 结论。（2026-08-26 产品决策：断网/抖动即物理清
 *   会话的破坏性代价过高，unknown 暂时从宽；与 10min 定时校验同一宽容语义，
 *   全局唯一登出条件是明确的 invalid。）
 *
 * Logout paths carry the matching `oidcValidation` state so IPC consumers can
 * tell failure kinds apart.
 *
 * The passed-in `session` is a snapshot: a newer login or logout may land while
 * the remote validation is in flight. Every logout path is therefore gated on
 * the login generation captured up front, and a superseded snapshot resolves to
 * the authoritative `store.currentSession()` instead of the stale verdict.
 *
 * Non-OIDC sessions are returned unchanged.
 *
 * @param {{ account: object|null, oidc: object|null }} session
 * @returns {Promise<{ account: object|null, oidc?: object, oidcValidation?: { state: "valid" | "invalid" | "unknown" } }>}
 */
export async function ensureValidOidcSession(session) {
  if (!session?.oidc) return session;
  const identity = await store.captureOidcIdentity(session.account?.id, session.oidc.accessToken);
  if (!identity) return await store.currentSession();
  const expectedGeneration = identity.generation;

  // 先探活（10s 结果复用 + 同 token 单飞）：/gm/client/ping 是会话有效性的唯一判定源。
  const tokenState = await validateOidcAccessTokenCached(session.oidc.accessToken);
  if (expectedGeneration !== store.currentIdentityGeneration()) {
    return await store.currentSession();
  }
  if (tokenState === "invalid") {
    if (!await performLogout(null, expectedGeneration)) return await store.currentSession();
    return { account: null, oidcValidation: { state: "invalid" } };
  }
  // unknown 从宽：不登出，放行快照会话并透出结论，由本次请求自行失败重试。
  if (tokenState === "unknown") {
    return { ...session, oidcValidation: { state: "unknown" } };
  }
  ensureTokenValidationTimer();
  return { ...session, oidcValidation: { state: "valid" } };
}

/**
 * 取当前 OIDC 会话的有效 access token，供主进程内需要以登录身份调外部服务的
 * 场景使用（模型网关签名代理等）。令牌失效时经 ensureValidOidcSession 登出并
 * 返回空串，由调用方决定如何向用户报错——这里不抛异常，避免把「未登录」当成
 * 基础设施故障。网络类 unknown 不登出、放行本次解析。
 *
 * @returns {Promise<string>}
 */
export async function resolveOidcAccessToken() {
  const session = await store.currentSession();
  if (!session?.oidc?.accessToken) return "";
  const refreshed = await ensureValidOidcSession(session);
  if (!refreshed?.account || !refreshed.oidc?.accessToken) return "";
  return refreshed.oidc.accessToken;
}

/**
 * 目录请求使用同一登录 token 对应的实时用户 VIP/红名单信息，不缓存权限标记。
 * @param {{ requestId?: string }} [options]
 */
export async function resolveOfficialModelsAuth({ requestId } = {}) {
  const accessToken = await resolveOidcAccessToken();
  if (!accessToken) return null;
  const generation = store.currentIdentityGeneration();
  const result = await fetchMwUserInfo(accessToken, { requestId });
  if (generation !== store.currentIdentityGeneration()) throw new Error("登录身份已变更，请重新获取模型目录");
  if (!result.ok) throw new Error("无法获取用户 VIP 信息，请稍后重试");
  // 兼容尚未部署 isVip 的用户信息服务；云端各环境全部提供该字段后移除此兼容分支。
  const isVip = Object.hasOwn(result.userinfo, "isVip") ? result.userinfo.isVip : false;
  if (typeof isVip !== "boolean") {
    logger.warn("[models] catalog identity invalid", { requestId, field: "isVip", valueType: typeof isVip });
    throw new Error("用户 VIP 信息格式错误，请稍后重试");
  }
  // 红名单与 VIP 相互独立；目录服务对缺省 redFlag 不做身份回退（按非红名单处理），
  // 客户端必须显式传入。userinfo 尚未部署该字段的环境（如 PROD 灰度期）同样按 false。
  const redFlag = Object.hasOwn(result.userinfo, "redFlag") ? result.userinfo.redFlag : false;
  if (typeof redFlag !== "boolean") {
    logger.warn("[models] catalog identity invalid", { requestId, field: "redFlag", valueType: typeof redFlag });
    throw new Error("用户红名单信息格式错误，请稍后重试");
  }
  logger.info("[models] catalog identity resolved", {
    requestId, isVip, redFlag,
    vipDefaulted: !Object.hasOwn(result.userinfo, "isVip"),
    redFlagDefaulted: !Object.hasOwn(result.userinfo, "redFlag"),
  });
  return { accessToken, isVip, redFlag };
}
