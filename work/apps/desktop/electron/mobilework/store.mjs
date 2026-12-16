import { setCommittedAccountReader } from "../account-scoped-env.mjs";
import { assertExecutionIdentity, isExecutionIdentity, ExecutionIdentityStaleError } from "@openwork/types/execution-identity";
// MobileWork local backend store.
//
// Local-first persistence under ~/.mobilework/. This is the Node/main-process
// side; the renderer reaches it through the `mobilework:invoke` IPC channel
// (registered in main.mjs) and the preload bridge `window.__MOBILEWORK__`.
//
// Data layout (mobilework-todo-list §3):
//   ~/.mobilework/accounts.json            registered / auth-server accounts
//   ~/.mobilework/session.json             "remember me" session
//   ~/.mobilework/current-account.json     active account + auth session id (no tokens),
//                                           tracked independent of "remember me"
//                                           so reporting identity
//                                           (resolveReportingIdentity) always sees
//                                           the logged-in user
//   ~/.mobilework/users/{accountId}/models.json  账号模型配置
//   ~/.mobilework/data/{accountId}/...      per-account isolated data
//     analytics/runs.jsonl                 per-run metric events (Phase 2)
//     analytics/daily-rollups.json         aggregated KPIs (Phase 2)
//     experts/registry.json                experts + teams (Phase 5)
//     automations/registry.json            automation jobs (Phase 6)
//     skills/                              installed skills (Phase 3)

import { DEFAULT_MAF_ENABLED, resolveMafEnabled } from "@openwork/maf-shield/model-policy";
import { AsyncLocalStorage } from "node:async_hooks";
import { accountModelsPath } from "../account-model-path.mjs";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { mobileworkConfigPath, mobileworkRoot, REPORT_TOKEN_FILE } from "@openwork/mobilework-paths";
import {
  FALLBACK_INNER_PROVIDER_IDS,
  parseProviderIdList,
  resolveInnerProviderIds,
} from "@openwork/mobilework-paths/model-source";
import {
  AUTO_MODEL_ID,
  AUTO_PROVIDER_ID,
  AUTO_TARGET_MODEL_ID,
  OFFICIAL_PROVIDERS_FILE,
  officialModelProviderIds,
  serializeOfficialProvidersFile,
} from "@openwork/mobilework-paths/constants";
import {
  createMobileWorkModelError,
  MOBILEWORK_MODEL_ERROR_DEFINITIONS,
} from "@openwork/types/model-errors";
import { getGlobalProvidersPath, prepareGlobalProvidersConfig, loadDemoEnvFile } from "../runtime.mjs";
import { applyAccountScopedEnv, readAppliedAccountScopedEnv } from "../account-scoped-env.mjs";
import {
  loadDemoEnvironmentName,
  MOBILEWORK_SKILL_IDENTITY_ENV_KEYS,
} from "../demo-env.mjs";
import { createLegacySkillAuthSettingsMigration } from "./legacy-skill-auth-settings.mjs";
import { writeFileDurable } from "./atomic-write.mjs";
import { PRIVATE_FILE_MODE, chmodPrivateFileSync } from "./private-fs.mjs";
import { llmGatewayBaseUrl, readRuntimeEnv } from "./endpoints.mjs";

import {
  buildProviderEntry,
  enqueueEngineModelProjection,
  isProjectableModel,
  projectGlobalModelProviders,
  purgeGlobalModelProviders,
  reconcileGlobalModelProviders,
} from "./engine.mjs";
import {
  cleanupLegacyWorkspaceProviders,
  computeModelsRevision,
  parseProviderSectionResult,
  purgeProxyPortDriftOrphans,
  renameProviderCollision,
  upsertModelProjection,
  upsertModelProjections,
  writeFileAtomic,
} from "./model-projection.mjs";
import { removeProxyProvider } from "./model-proxy.mjs";
import { LOCAL_CODING_AUTO_LIMIT } from "./model-token-defaults.mjs";
import { decryptString as safeStorageDecrypt } from "./safe-storage.mjs";
import {
  encryptSecret,
  decryptSecret,
  isVaultReady,
  isVaultTransientlyUnavailable,
  retryVaultUnwrap,
  secureStorageStatus,
  vaultUnavailableReason,
  VAULT_UNAVAILABLE_REASON,
  _setConfigDir as _setVaultConfigDir,
  _resetConfigDir as _resetVaultConfigDir,
} from "./secret-vault.mjs";
import {
  LEGACY_OFFICIAL_MODEL_IDENTITIES,
  getOfficialModels,
  invalidateOfficialModels,
  refreshOfficialModels as fetchOfficialModelsCatalog,
  setOfficialModelsAuthResolver,
} from "./official-models.mjs";

let _configDir = mobileworkRoot(os.homedir());
// Remote official models are process-local. Their signing credentials are
// intentionally absent from models.json and from the renderer-facing list.
let remoteOfficialModels = [];
// Identity files form one logical record. Serialize their mutations, while the
// generation rejects auto-logouts that land after a newer login or logout.
let identityMutationTail = Promise.resolve();
let identityGeneration = 0;
// 登录材料准备尚未撤销当前身份，也必须让后发的登录/退出淘汰旧准备。
let identityIntentVersion = 0;
let preparingIdentityIntent = null;
/** @type {import("@openwork/types/execution-identity").ExecutionIdentity | null} */
let committedIdentity = null;
setCommittedAccountReader(() => committedIdentity?.accountId ?? null);
let identitySnapshotVersion = 0;
let identityPhase = "idle";
let identityOperationId = null;
let identityError = null;
let retryIdentityOperation = null;
let retryIdentityInFlight = null;
const identityListeners = new Set();
const requestIdentityContext = new AsyncLocalStorage();
const activeFileGroups = new Set();
export function runWithExecutionIdentity(context, operation) {
  if (context === undefined) return operation();
  if (!context || !isExecutionIdentity(context.expectedIdentity)) throw new ExecutionIdentityStaleError();
  assertExecutionIdentityCurrent(context.expectedIdentity);
  return requestIdentityContext.run({ identity: context.expectedIdentity, fileGroup: null }, operation);
}
function assertScopedIdentity(accountId) {
  const context = requestIdentityContext.getStore();
  if (!context) return;
  if (!context.fileGroup?.active) assertExecutionIdentityCurrent(context.identity);
  if (accountId !== undefined && accountId !== context.identity.accountId) throw new ExecutionIdentityStaleError();
}
function runFileGroup(operation) {
  const context = requestIdentityContext.getStore();
  if (context?.fileGroup?.active) return operation();
  assertScopedIdentity();
  const fileGroup = { active: true };
  let result;
  try { result = context ? requestIdentityContext.run({ ...context, fileGroup }, operation) : operation(); }
  catch (error) { fileGroup.active = false; throw error; }
  const pending = Promise.resolve(result).finally(() => { fileGroup.active = false; });
  activeFileGroups.add(pending);
  void pending.finally(() => activeFileGroups.delete(pending)).catch(() => {});
  return pending;
}

export function withIdentityFileGroup(expectedIdentity, operation) {
  return runWithExecutionIdentity({ expectedIdentity }, () => runFileGroup(operation));
}
/** 撤销后的资源收尾可等原文件组结束；不读取身份队列，也不重新取得准入。 */
export function drainIdentityFileGroups() { return Promise.allSettled([...activeFileGroups]); }

export function identitySnapshot() {
  return { snapshotVersion: identitySnapshotVersion, identity: committedIdentity,
    operationId: identityOperationId, phase: identityPhase, error: identityError };
}
export function subscribeIdentity(listener) {
  identityListeners.add(listener);
  return () => identityListeners.delete(listener);
}
function publishIdentityPhase(phase, error = null) {
  identityPhase = phase;
  identityError = error ? { message: error instanceof Error ? error.message : String(error) } : null;
  identitySnapshotVersion += 1;
  for (const listener of identityListeners) {
    try { listener(identitySnapshot()); }
    catch (listenerError) { console.warn("[identity] 状态通知失败", listenerError); }
  }
}
export function captureExecutionIdentity() {
  if (!committedIdentity || identityPhase !== "idle") {
    throw new ExecutionIdentityStaleError();
  }
  return committedIdentity;
}
export function assertExecutionIdentityCurrent(expected) {
  assertExecutionIdentity(expected, identityPhase === "idle" ? committedIdentity : null);
}
export function retryIdentityChange(operationId) {
  if (retryIdentityInFlight?.operationId === operationId) return retryIdentityInFlight.promise;
  if (!retryIdentityOperation || operationId !== identityOperationId || identityPhase !== "failed") {
    throw new Error("账号处理操作已失效");
  }
  const operation = retryIdentityOperation;
  const promise = serializeIdentityMutation(() => {
    if (operationId !== identityOperationId || identityPhase !== "failed") throw new Error("账号处理操作已失效");
    return operation();
  });
  const flight = { operationId, promise };
  retryIdentityInFlight = flight;
  void promise.finally(() => { if (retryIdentityInFlight === flight) retryIdentityInFlight = null; }).catch(() => {});
  return promise;
}

/** @type {((event: { previousGeneration: number, identityGeneration: number, reason: string }) => void | Promise<void>) | null} */
let beforeIdentityChange = null;
/** @type {(() => void | Promise<unknown>) | null} */
let afterSessionCleared = null;
const AUTH_SESSION_ID_PATTERN = /^[a-f0-9]{32}$/;
/**
 * @template T
 * @param {() => T | Promise<T>} operation
 * @returns {Promise<T>}
 */
function serializeIdentityMutation(operation) {
  const result = identityMutationTail.then(operation);
  identityMutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function currentIdentityGeneration() {
  return identityGeneration;
}

/**
 * Main-process lifecycle fence. Called synchronously when the old generation
 * is invalidated; the returned cleanup is awaited before persisting identity.
 * The hook must not call queued store methods (it runs inside their barrier).
 * @param {typeof beforeIdentityChange} listener
 */
export function setBeforeIdentityChange(listener) {
  beforeIdentityChange = listener;
}

/**
 * Notification fired after the persisted session has actually been cleared
 * (clearSession succeeded — explicit/auto logout, the fail-closed wipe in
 * readCurrentSession, failed-login cleanup). Fire-and-forget: listeners
 * re-read the session themselves and never block the clear path. Not fired
 * when the clear itself fails (a stuck undecryptable session would otherwise
 * loop: notify → listener re-reads → fail-closed wipe → notify again).
 * @param {typeof afterSessionCleared} listener
 */
export function setAfterSessionCleared(listener) {
  afterSessionCleared = listener;
}

function beginIdentityChange(reason) {
  identityIntentVersion += 1;
  preparingIdentityIntent = null;
  const previousGeneration = identityGeneration;
  identityGeneration += 1;
  committedIdentity = null;
  invalidateOfficialModels();
  officialCatalogPriming = null;
  identityOperationId = createAuthSessionId();
  retryIdentityOperation = null;
  publishIdentityPhase("cleaning");
  const event = { previousGeneration, identityGeneration, reason };
  // 撤销同步发生；即使资源关闭先失败，也必须等全部旧文件组结束。
  const files = drainIdentityFileGroups();
  const stopRuntime = () => {
    try { return Promise.resolve(beforeIdentityChange?.(event)); }
    catch (error) { return Promise.reject(error); }
  };
  let initial = stopRuntime();
  void initial.catch(() => {});
  return async () => {
    const runtime = initial ?? stopRuntime();
    initial = null;
    const results = await Promise.allSettled([files, runtime]);
    remoteOfficialModels = [];
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  };
}

/** Capture a CAS token only while the same OIDC account and optional token are current.
 * @param {string} accountId
 * @param {string} [accessToken]
 */
export function captureOidcIdentity(accountId, accessToken) {
  const expectedGeneration = identityGeneration;
  return serializeIdentityMutation(async () => {
    if (expectedGeneration !== identityGeneration) return null;
    const snapshot = await readJson(currentAccountPath(), {});
    if (
      snapshot?.account?.id !== accountId
      || String(snapshot?.account?.authType || "").toLowerCase() !== "oidc"
    ) return null;
    if (accessToken !== undefined) {
      const session = await readCurrentSession();
      if (session.oidc?.accessToken !== accessToken) return null;
    }
    if (expectedGeneration !== identityGeneration) return null;
    return { generation: expectedGeneration };
  });
}

function createAuthSessionId() {
  return randomBytes(16).toString("hex");
}

function normalizedAuthSessionId(value) {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return AUTH_SESSION_ID_PATTERN.test(id) ? id : "";
}

/** Configure the authoritative persistent MobileWork root during desktop boot. */
export function configureMobileworkStore(configDir) {
  if (!configDir) throw new Error("MobileWork store config directory is required");
  _configDir = configDir;
  committedIdentity = null;
  invalidateOfficialModels();
  remoteOfficialModels = [];
  officialCatalogPriming = null;
  identityPhase = "idle";
  retryIdentityOperation = null;
  _setVaultConfigDir(configDir);
}

/**
 * Override the config directory for testing. Call `_resetConfigDir()` in
 * afterEach / finally to restore the original value.
 * @param {string} dir
 */
export function _setConfigDir(dir) {
  if (!dir) return;
  configureMobileworkStore(dir);
}

/** Restore the config directory to the default. */
export function _resetConfigDir() {
  _configDir = mobileworkRoot(os.homedir());
  _resetVaultConfigDir();
}

/** TEST ONLY — 清空进程内官方目录，模拟「冷启动尚未刷新目录」。 */
export function _resetRemoteOfficialModelsForTest() {
  remoteOfficialModels = [];
}

export function configDir() {
  return _configDir;
}

// ---------------------------------------------------------------------------
// Token-at-rest encryption.
//
// OIDC sessions contain access/refresh/id tokens - the only secrets persisted
// by the desktop app. They are encrypted with the SM4 secret vault
// (secret-vault.mjs) before being written to session.json. The vault wraps its
// master key with Electron safeStorage (OS-backed keychain) or Windows DPAPI.
// Linux requires a real keychain backend; basic_text / unknown / locked or
// missing keychains fail closed instead of persisting a plaintext master key.
// Legacy plaintext DEKs migrate only by wrapping the same key after a backup.
//
// Legacy sessions encrypted with Electron safeStorage (`mw1:` marker) are still
// readable for migration; new writes always use the SM4 vault (`mw-sm4:`).
// ---------------------------------------------------------------------------

// Test injection for the legacy `mw1:` safeStorage decrypt path. Under
// node:test there is no Electron, so safe-storage.mjs returns null and the
// legacy-read branch could never be exercised; tests override this to simulate
// a successful (or failing) legacy decrypt. Production leaves the default.
let _legacyOidcDecrypt = safeStorageDecrypt;
export function _setLegacyOidcDecryptForTests(fn) {
  _legacyOidcDecrypt = fn || safeStorageDecrypt;
}
export function _resetLegacyOidcDecryptForTests() {
  _legacyOidcDecrypt = safeStorageDecrypt;
}

async function encryptOidcSession(oidcSession) {
  // JSON serialization errors propagate instead of silently disabling
  // encryption in production.
  return encryptSecret(JSON.stringify(oidcSession));
}

function decryptOidcSession(stored) {
  if (typeof stored !== "string") return null;
  let json;
  if (stored.startsWith("mw-sm4:")) {
    json = decryptSecret(stored);
  } else if (stored.startsWith("mw1:")) {
    // Legacy Electron safeStorage format (pre-vault migration).
    json = _legacyOidcDecrypt(stored);
  } else {
    return null;
  }
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function accountDir(accountId) {
  return path.join(_configDir, "data", sanitizeId(accountId));
}

function sanitizeId(id) {
  return String(id || "default").replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
}

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
}

export async function readJson(filePath, fallback) {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(filePath, value) {
  return runFileGroup(async () => {
  await ensureDir(path.dirname(filePath));
  await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
  return true;
  });
}

async function readPrivateJson(filePath, fallback) {
  if (existsSync(filePath)) chmodPrivateFileSync(filePath);
  return readJson(filePath, fallback);
}

async function writePrivateJson(filePath, value) {
  await ensureDir(path.dirname(filePath));
  await writeFileDurable(filePath, JSON.stringify(value, null, 2), { mode: PRIVATE_FILE_MODE });
  return true;
}

export function appendJsonl(filePath, value) {
  return runFileGroup(async () => {
  await ensureDir(path.dirname(filePath));
  await appendFile(filePath, JSON.stringify(value) + "\n", "utf8");
  return true;
  });
}

export async function readJsonl(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    return raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Password hashing (scrypt; no external dependency).
// Stored format: scrypt$<saltHex>$<hashHex>. Plain seed passwords are upgraded
// on first successful login.
// ---------------------------------------------------------------------------

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  if (stored.startsWith("scrypt$")) {
    const [, saltHex, hashHex] = stored.split("$");
    if (!saltHex || !hashHex) return false;
    const hash = scryptSync(String(password), Buffer.from(saltHex, "hex"), 64);
    const expected = Buffer.from(hashHex, "hex");
    return hash.length === expected.length && timingSafeEqual(hash, expected);
  }
  // Plain-text password from an existing / external accounts.json.
  return String(password) === stored;
}

function isHashed(stored) {
  return typeof stored === "string" && stored.startsWith("scrypt$");
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

function accountsPath() {
  return path.join(_configDir, "accounts.json");
}

function sessionPath() {
  return path.join(_configDir, "session.json");
}

/**
 * Legacy plaintext skill identity envelope file (pre-env-injection versions).
 * New logins write the envelope into session.json (`skillIdentityEncrypted`);
 * this path is kept only to migrate or delete the old file.
 */
function legacySkillUserInfoPath() {
  return path.join(_configDir, "skill-userInfo.json");
}

// 登录身份字段 → 引擎环境变量名的唯一写入端映射。读取端是引擎内 auth 插件
// （packages/mobilework-auth/src/providers/identity.ts，直接按 env 名取值）；
// 变量名清单与 demo-env.mjs 的 MOBILEWORK_SKILL_IDENTITY_ENV_KEYS 保持一致。
const SKILL_IDENTITY_ENV_FIELDS = [
  ["MOBILEWORK_DEPUTY_NUMBER", "oaAccount"],
  ["MOBILEWORK_STAFF_CODE", "staffCode"],
  ["MOBILEWORK_LOGIN_EMAIL", "email"],
  ["MOBILEWORK_PHONE_NUMBER", "phoneNumber"],
  ["MOBILEWORK_DIGITAL_EMPLOYEE_DID", "digitalEmployeeDid"],
];

/**
 * 把技能身份信封写入/清出主进程 process.env。
 *
 * 引擎 env 在 spawn 时刻固化：托管的 opencode 经 managed-opencode.ts 的
 * trustedMobileworkSkillIdentityEnv 剥离后回填拿到这些值；引擎内 auth 插件校验
 * 代次标记（MOBILEWORK_AUTH_IDENTITY_GENERATION == 当前登录代次）后才把值注入
 * 已授权 shell。信封变化后由桌面主进程重启 openwork server，让新引擎进程携带
 * 新值（信封本体以 SM4 加密形式存 session.json，本函数只写进程内 env）。
 */
function applySkillIdentityEnvValues(envelope) {
  const next = {};
  const authSessionId = normalizedAuthSessionId(
    typeof envelope?.authSessionId === "string" ? envelope.authSessionId : "",
  );
  const identity = envelope && typeof envelope.identity === "object" && envelope.identity !== null
    ? envelope.identity
    : null;
  if (authSessionId && identity) {
    next.MOBILEWORK_AUTH_IDENTITY_GENERATION = authSessionId;
    for (const [envKey, field] of SKILL_IDENTITY_ENV_FIELDS) {
      const value = identityString(identity[field]);
      if (value) next[envKey] = value;
    }
  }
  for (const envKey of MOBILEWORK_SKILL_IDENTITY_ENV_KEYS) {
    if (next[envKey] === undefined) delete process.env[envKey];
    else process.env[envKey] = next[envKey];
  }
  return Boolean(next.MOBILEWORK_AUTH_IDENTITY_GENERATION);
}

function identityEnvironment() {
  return loadDemoEnvironmentName();
}

function identityString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function oidcReportTokenMetadata(account, oidcSession) {
  const subject = identityString(oidcSession?.claims?.sub);
  const accessTokenExpiresAt = oidcSession?.accessTokenExpiresAt;
  if (
    !subject
    || typeof accessTokenExpiresAt !== "number"
    || !Number.isFinite(accessTokenExpiresAt)
    || accessTokenExpiresAt <= 0
    || identityString(account?.id) !== accountId(subject)
  ) {
    throw new Error("OIDC identity metadata is invalid");
  }
  return { subject, accessTokenExpiresAt };
}

function buildSkillIdentityEnvelope(account, oidcSession, userInfo, authSessionId) {
  if (!userInfo || typeof userInfo !== "object" || Array.isArray(userInfo)) return null;

  const plaintextUserId = identityString(String(oidcSession?.reportIdentity?.userId ?? ""));
  const encryptedUserId = identityString(String(userInfo.id ?? ""));
  const accountId = identityString(account?.id);
  const environment = identityEnvironment();
  const expectedAccountId = encryptedUserId
    ? createHash("sha1").update(encryptedUserId.toLowerCase()).digest("hex").slice(0, 12)
    : "";
  if (
    !plaintextUserId
    || !encryptedUserId
    || plaintextUserId !== encryptedUserId
    || !accountId
    || accountId !== expectedAccountId
    || !environment
    || !normalizedAuthSessionId(authSessionId)
  ) return null;

  // PID 仅在 Skill 授权时使用云端密钥生成，不随登录身份落盘。
  const phoneNumber = identityString(userInfo.phoneNumber);

  // `did` 与 `digitalEmployeeDid` 均来自加密 mw/info：只进信封缓存，不进
  // session.account / 界面；digitalEmployeeDid 另经 env 注入技能，did 仅落盘。
  const identity = Object.fromEntries(
    [
      ["oaAccount", identityString(userInfo.oaAccount)],
      ["staffCode", identityString(userInfo.staffCode)],
      ["email", identityString(userInfo.email)],
      ["phoneNumber", phoneNumber],
      ["digitalEmployeeDid", identityString(userInfo.digitalEmployeeDid)],
      ["did", identityString(userInfo.did)],
    ].filter((entry) => entry[1]),
  );
  if (Object.keys(identity).length === 0) return null;

  return {
    schemaVersion: 1,
    authSessionId: normalizedAuthSessionId(authSessionId),
    accountId,
    environment,
    fetchedAt: Date.now(),
    userIdHash: `sha256:${createHash("sha256").update(encryptedUserId).digest("hex")}`,
    identity,
  };
}

/**
 * Read the current login-bound skill identity envelope from session.json.
 * Returns null when the session/envelope is absent, undecryptable (vault
 * unavailable), or the accountId does not match the session account.
 */
export async function readSkillIdentityEnvelope() {
  const data = await readPrivateJson(sessionPath(), {});
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const stored = data.skillIdentityEncrypted;
  if (typeof stored !== "string" || !stored) return null;
  let envelope;
  try {
    envelope = JSON.parse(decryptSecret(stored));
  } catch {
    return null;
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return null;
  if (envelope.schemaVersion !== 1) return null;
  if (identityString(envelope.accountId) !== identityString(data.account?.id)) return null;
  return envelope;
}

/**
 * 从已提交的当前身份恢复技能凭据。只接受本版本完整会话，不迁移旧格式。
 */
export async function applySkillIdentityEnv() {
  await currentSession();
  if (!committedIdentity || identityPhase !== "idle") return false;
  const identity = committedIdentity;
  const envelope = await readSkillIdentityEnvelope();
  assertExecutionIdentityCurrent(identity);
  return applySkillIdentityEnvValues(envelope);
}

function currentAccountPath() {
  return path.join(_configDir, "current-account.json");
}

function reportTokenPath() {
  return path.join(_configDir, REPORT_TOKEN_FILE);
}

/**
 * Persist a non-sensitive snapshot of the currently active account,
 * independent of whether the user opted into "remember me" persistent login.
 *
 * `session.json` only reflects account state when `remember` is true (it
 * drives auto-login on next launch), so it cannot be the single source of
 * truth for "who is using the app right now". The reporting-identity
 * resolver (`resolveReportingIdentity` in @openwork/mobilework-paths) reads
 * this file instead, so per-user
 * CMCC attribution keeps working across remember=false logins, account
 * switches, and logout — it must never contain tokens, only the
 * renderer-safe `account` shape plus a random, non-secret auth session id.
 */
async function saveCurrentAccountSnapshot(account, authSessionId = "") {
  if (!account) {
    await writeJson(currentAccountPath(), {});
    return;
  }
  const normalizedSessionId = normalizedAuthSessionId(authSessionId);
  await writeJson(currentAccountPath(), {
    account,
    ...(normalizedSessionId ? { authSessionId: normalizedSessionId } : {}),
    savedAt: Date.now(),
  });

}

/** Stable account id derived from username (used for per-account data dirs). */
export function accountId(username) {
  return createHash("sha1").update(String(username).toLowerCase()).digest("hex").slice(0, 12);
}

function toPublicAccount(acc) {
  return {
    id: accountId(acc.username),
    username: acc.username,
    displayName: acc.displayName || acc.username,
    role: acc.role || "user",
  };
}

export async function listAccounts() {
  const file = accountsPath();
  if (!existsSync(file)) {
    await writeJson(file, { accounts: [] });
  }
  const data = await readJson(file, { accounts: [] });
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  return accounts.map(toPublicAccount);
}

export async function login(username, password, authServer) {
  const file = accountsPath();
  if (!existsSync(file)) {
    await writeJson(file, { accounts: [] });
  }
  const data = await readJson(file, { accounts: [] });
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  const idx = accounts.findIndex(
    (a) => String(a.username).toLowerCase() === String(username).toLowerCase(),
  );
  if (idx >= 0) {
    const acc = accounts[idx];
    if (verifyPassword(password, acc.password)) {
      // Upgrade an existing plain-text password to a hash on successful login.
      if (!isHashed(acc.password)) {
        accounts[idx] = { ...acc, password: hashPassword(password) };
        await writeJson(file, { ...data, accounts });
      }
      const account = toPublicAccount(acc);
      await ensureDir(accountDir(account.id));
      return { ok: true, account };
    }
    // Local account exists but password mismatch → fall through to server check
    // (the server is the source of truth; the user may have changed it elsewhere).
  }

  // Not found locally (or password mismatch): the account may live on the auth
  // server (fresh install / new device / cleared config). Verify against
  // python-auth and rebuild the local account so the user can sign in by just
  // entering their username + password — no need to "register" again.
  const rebuilt = await loginViaAuthServer(authServer, username, password);
  if (rebuilt) {
    const next = idx >= 0
      ? accounts.map((a, i) => (i === idx ? rebuilt : a))
      : [...accounts, rebuilt];
    await writeJson(file, { ...data, accounts: next });
    const account = toPublicAccount(rebuilt);
    await ensureDir(accountDir(account.id));
    return { ok: true, account };
  }

  return { ok: false, error: idx >= 0 ? "密码错误" : "账号不存在" };
}

/** Verify credentials against python-auth and return a local account record to
 * persist, or null. Used so a reinstall/new device can sign in without
 * re-registering. Best-effort: returns null when the server is unreachable. */
async function loginViaAuthServer(authServer, username, password) {
  const base = String(authServer || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const result = await res.json();
    if (!result?.ok || !result?.account) return null;
    return {
      username: String(result.account.username || username).trim().toLowerCase(),
      password: hashPassword(password), // store a local hash for offline re-login
      displayName: String(result.account.displayName || username),
      role: result.account.role || "user",
    };
  } catch {
    return null;
  }
}

export async function register(username, password, displayName) {
  const name = String(username || "").trim().toLowerCase();
  if (name.length < 2) return { ok: false, error: "用户名至少需要2个字符" };
  if (String(password).length < 6) return { ok: false, error: "密码至少需要6个字符" };

  const file = accountsPath();
  if (!existsSync(file)) {
    await writeJson(file, { accounts: [] });
  }
  const data = await readJson(file, { accounts: [] });
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];

  if (accounts.some((a) => String(a.username).toLowerCase() === name)) {
    return { ok: false, error: "用户名已存在" };
  }

  const acc = {
    username: name,
    password: hashPassword(password),
    displayName: String(displayName || "").trim() || name,
    role: "user",
  };
  accounts.push(acc);
  await writeJson(file, { ...data, accounts });

  return { ok: true, account: toPublicAccount(acc) };
}

async function savePasswordSession(account, remember, authSessionId) {
  // Password sessions must never inherit a report token from a previous OIDC user.
  await clearReportToken();
  await rm(legacySkillUserInfoPath(), { force: true });
  // Password sessions carry no skill identity envelope (session.json below is
  // overwritten without one); drop any identity env from a previous OIDC login.
  applySkillIdentityEnvValues(null);
  // The reporting-identity snapshot always tracks the active account, even
  // when the user declines "remember me" — see saveCurrentAccountSnapshot().
  await saveCurrentAccountSnapshot(account, authSessionId);
  if (remember && account) {
    await writePrivateJson(sessionPath(), { account, authSessionId, savedAt: Date.now() });
  } else {
    await writePrivateJson(sessionPath(), {});
  }
  return true;
}

export function saveSession(account, remember) {
  if (!account) return logout();
  const cleanup = beginIdentityChange("login");
  const generation = identityGeneration;
  const authSessionId = createAuthSessionId();
  let clearFiles = createSessionFileCleanup();
  const operation = async () => {
    const assertCurrent = () => {
      if (generation !== identityGeneration) throw new ExecutionIdentityStaleError();
    };
    assertCurrent();
    publishIdentityPhase("cleaning");
    let committing = false;
    try {
      await cleanup();
      assertCurrent();
      await clearFiles();
      assertCurrent();
      publishIdentityPhase("committing");
      committing = true;
      await savePasswordSession(account, remember, authSessionId);
      assertCurrent();
      committedIdentity = Object.freeze({ accountId: account.id, authSessionId, identityGeneration: generation });
      applyAccountScopedEnv();
      retryIdentityOperation = null;
      publishIdentityPhase("idle");
      return true;
    } catch (error) {
      if (committing) {
        clearFiles = createSessionFileCleanup();
        try { await clearFiles(); }
        catch (cleanupError) { error = new AggregateError([error, cleanupError], "新登录写入失败且清理未完成"); }
      }
      if (generation === identityGeneration) publishIdentityPhase("failed", error);
      throw error;
    }
  };
  retryIdentityOperation = operation;
  return serializeIdentityMutation(operation);
}

/**
 * 将 OIDC access token 明文写入 report-token.json 供服务端上报使用。
 * 文件权限 0600（仅当前用户可读写）。
 *
 * 采用原子写入：先写临时文件 `${filePath}.tmp`（mode 0o600），
 * 再 rename 为目标路径。rename 在 POSIX 上是原子操作（同一文件系统），
 * 确保服务端 resolveReportToken 永远读到完整的旧版或新版 JSON，
 * 不会读到写入中途的部分内容。
 *
 * `metadata` 除 authSessionId/subject/accessTokenExpiresAt 外，还可选带业务
 * 身份字段（userId/realName/oaAccount/staffCode，OIDC 登录时由加密信息接口
 * 解出），随文件带上供服务端连接器内核（apps/server/src/yunxi/session.ts）
 * 消费做业务系统单点；空值字段不写入。`token` 字段保持原样 —— apps/server
 * 的 token-resolver.ts 只读这个字段。
 *
 * @param {string} accessToken
 * @param {{ authSessionId?: string, subject?: string, accessTokenExpiresAt?: number, userId?: string, realName?: string, oaAccount?: string, staffCode?: string }} [metadata]
 */
export async function saveReportToken(accessToken, metadata = {}) {
  const filePath = reportTokenPath();
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp`;
  const normalizedSessionId = normalizedAuthSessionId(metadata.authSessionId);
  const subject = identityString(metadata.subject);
  const accessTokenExpiresAt = metadata.accessTokenExpiresAt;
  const hasSubject = Boolean(subject);
  const hasExpiry = typeof accessTokenExpiresAt === "number"
    && Number.isFinite(accessTokenExpiresAt)
    && accessTokenExpiresAt > 0;
  const hasMetadataFields = Object.prototype.hasOwnProperty.call(metadata, "subject")
    || Object.prototype.hasOwnProperty.call(metadata, "accessTokenExpiresAt");
  if (hasMetadataFields && (!hasSubject || !hasExpiry)) {
    throw new Error("Report token identity metadata must be complete");
  }
  const businessIdentity = {};
  for (const key of ["userId", "realName", "oaAccount", "staffCode"]) {
    const value = identityString(metadata[key]);
    if (value) businessIdentity[key] = value;
  }
  const content = JSON.stringify({
    token: accessToken,
    ...(normalizedSessionId ? { authSessionId: normalizedSessionId } : {}),
    ...(hasSubject ? { subject, accessTokenExpiresAt } : {}),
    ...businessIdentity,
    savedAt: Date.now(),
  }, null, 2);
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(tmpPath, filePath);
  } catch (error) {
    try {
      await rm(tmpPath, { force: true });
    } catch {
      // Preserve the original persistence error.
    }
    throw error;
  }
  return true;
}

/**
 * 删除 report-token.json（登出，以及登录/账号切换发布新身份前调用）。
 * 使用 rm + force:true，文件不存在时静默成功。
 */
export async function clearReportToken() {
  await rm(reportTokenPath(), { force: true });
  return true;
}

/**
 * Refusal to persist the login because the vault cannot encrypt right now.
 *
 * The message stays the long-standing "当前环境不支持安全保存登录态" for every
 * cause except a locked OS keychain. That one is user-recoverable, so the
 * renderer shows its own localized copy (`authVaultKeychainLocked`, see
 * oidc.mjs OIDC_ERROR_ID) and must not be handed a message contradicting it.
 * `vaultReason` is the machine-readable cause the OIDC layer maps to an errorId
 * (§2.8 异常语义化 — never let the boundary fallback swallow a known cause).
 */
function vaultUnavailableError() {
  const vaultReason = vaultUnavailableReason();
  const message = vaultReason === VAULT_UNAVAILABLE_REASON.KEYCHAIN_LOCKED
    ? "secret-vault: the OS keychain is locked, so the persisted DEK cannot be read"
    : "当前环境不支持安全保存登录态";
  return Object.assign(new Error(message), { vaultReason });
}

/**
 * Save an OIDC session together with the derived account info.
 *
 * The OIDC session (which contains access/refresh/id tokens) is encrypted with
 * the SM4 secret vault before being written to session.json. On Linux a real,
 * unlocked OS keychain is required; basic_text / unknown / missing or locked
 * keychains, unwritable storage, and unreadable persisted DEKs all fail closed
 * without storing a plaintext master key (see `vaultUnavailableError()`).
 *
 * OIDC users are NOT persisted to accounts.json.
 *
 * The CMCC business userId/username (from `oidcSession.reportIdentity`, fetched
 * by `oidc.mjs:fetchMwUserInfo` via `/gm/user/mw/info` — replaces the old
 * separate OIDC userinfo + CMCC reportIdentity calls) is merged into the account
 * snapshot so the server-side reporting identity resolver (`identity.ts`) reads
 * the correct CMCC userId instead of the OIDC login username. The decrypted
 * user info (`oidcSession.userInfo`, fetched via the encrypted
 * `POST /gm/user/mw/info` in `oidc.mjs:fetchEncryptedUserInfo`) is NOT part of
 * the account — it is stored as an SM4-encrypted envelope in session.json
 * (`skillIdentityEncrypted`, kept out of the session blob and of
 * current-account.json) and cleared on logout.
 *
 * @param {object} account     — renderer-safe account (from oidcSessionToAccount).
 * @param {object} oidcSession — full OIDC session (tokens stay on disk).
 */
async function prepareOidcSession(account, oidcSession, authSessionId) {
  if (!isVaultReady()) {
    throw vaultUnavailableError();
  }
  // Decrypted user info (from `oidc.mjs:fetchEncryptedUserInfo`) lives ONLY in
  // the SM4-encrypted `skillIdentityEncrypted` field of session.json, as a
  // sibling of — never inside — the `oidcEncrypted` session blob. Strip it from
  // the session BEFORE encrypting; currentSession()/auth:current never return
  // the envelope, and auth:current may only overlay `digitalEmployeeDid` from
  // it onto the response account (never persisted on session.account).
  const { userInfo, ...sessionForStorage } = oidcSession;
  const encrypted = await encryptOidcSession(sessionForStorage);
  if (!encrypted) {
    throw vaultUnavailableError();
  }
  // Merge CMCC business identity (for 统一数据上报) into the account snapshot.
  const reportIdentity = oidcSession?.reportIdentity;
  const accountWithReport = reportIdentity
    ? {
      ...account,
      reportUserId: reportIdentity.userId,
      reportUserName: reportIdentity.username,
      // 上报信封 phone（接口非必填）：取不到（旧会话/接口无值）不写字段。
      ...(reportIdentity.phone ? { reportPhone: reportIdentity.phone } : {}),
    }
    : account;
  const tokenMetadata = oidcReportTokenMetadata(accountWithReport, oidcSession);
  // Remove the previous identity before publishing any part of the new one.
  // Cross-file writes cannot be atomic, so every intermediate state must have
  // no report token and therefore fail closed in the auth plugin.
  const identityEnvelope = buildSkillIdentityEnvelope(
    accountWithReport,
    oidcSession,
    userInfo,
    authSessionId,
  );
  let skillIdentityEncrypted = null;
  if (identityEnvelope) {
    try {
      skillIdentityEncrypted = await encryptSecret(JSON.stringify(identityEnvelope));
    } catch (error) {
      // Identity enrichment remains fail-open for the core OIDC login: an
      // encryption failure simply leaves no envelope (identity env stays
      // empty and the auth plugin fails closed) instead of breaking login.
      console.warn(
        `[mobilework] Skill identity envelope could not be encrypted (${error?.message || error})`,
      );
    }
  }
  return { accountWithReport, oidcSession, authSessionId, encrypted, skillIdentityEncrypted,
    identityEnvelope, tokenMetadata, userInfo, reportIdentity };
}

async function persistOidcSession(prepared, generation) {
  const { accountWithReport, oidcSession, authSessionId, encrypted, skillIdentityEncrypted,
    identityEnvelope, tokenMetadata, userInfo, reportIdentity } = prepared;
  await saveCurrentAccountSnapshot(accountWithReport, authSessionId);
  await writePrivateJson(sessionPath(), {
    account: accountWithReport, authSessionId, oidcEncrypted: encrypted,
    ...(skillIdentityEncrypted ? { skillIdentityEncrypted } : {}), savedAt: Date.now(),
  });
  await saveReportToken(oidcSession.accessToken, {
    authSessionId, ...tokenMetadata, userId: reportIdentity?.userId,
    realName: userInfo?.realName || oidcSession?.claims?.displayName,
    oaAccount: userInfo?.oaAccount, staffCode: userInfo?.staffCode,
  });
  if (generation !== identityGeneration) throw new Error("登录处理已被新的操作替代");
  committedIdentity = Object.freeze({ accountId: accountWithReport.id, authSessionId, identityGeneration: generation });
  applyAccountScopedEnv();
  applySkillIdentityEnvValues(skillIdentityEncrypted ? identityEnvelope : null);
  retryIdentityOperation = null;
  publishIdentityPhase("idle");
  return true;
}

export async function saveOidcSession(account, oidcSession) {
  const intentVersion = ++identityIntentVersion;
  preparingIdentityIntent = intentVersion;
  let prepared;
  try {
    retryVaultUnwrap();
    if (!isVaultReady()) throw vaultUnavailableError();
    oidcReportTokenMetadata(account, oidcSession);
    prepared = await prepareOidcSession(account, oidcSession, createAuthSessionId());
  } finally {
    if (preparingIdentityIntent === intentVersion) preparingIdentityIntent = null;
  }
  if (intentVersion !== identityIntentVersion) throw new ExecutionIdentityStaleError();
  const cleanup = beginIdentityChange("login");
  const generation = identityGeneration;
  let first = true;
  let clearFiles = createSessionFileCleanup();
  const operation = async () => {
    if (generation !== identityGeneration) throw new Error("登录处理已被新的操作替代");
    publishIdentityPhase("cleaning");
    const retrying = !first;
    let committing = false;
    try {
      first = false;
      await cleanup();
      if (generation !== identityGeneration) throw new Error("登录处理已被新的操作替代");
      await clearFiles();
      if (generation !== identityGeneration) throw new Error("登录处理已被新的操作替代");
      // 清理可以重试，但不保存或重放跨进程登录材料。
      if (retrying && Date.now() >= prepared.tokenMetadata.accessTokenExpiresAt) {
        applyAccountScopedEnv();
        applySkillIdentityEnvValues(null);
        retryIdentityOperation = null;
        publishIdentityPhase("idle");
        throw new Error("登录凭据已过期，请重新登录");
      }
      publishIdentityPhase("committing");
      committing = true;
      return await persistOidcSession(prepared, generation);
    } catch (error) {
      if (committing) {
        clearFiles = createSessionFileCleanup();
        try { await clearFiles(); }
        catch (cleanupError) { error = new AggregateError([error, cleanupError], "新登录写入失败且清理未完成"); }
      }
      if (generation === identityGeneration && retryIdentityOperation) {
        committedIdentity = null;
        publishIdentityPhase("failed", error);
      }
      throw error;
    }
  };
  retryIdentityOperation = operation;
  return serializeIdentityMutation(operation);
}

/**
 * Read `digitalEmployeeDid` from the login-bound skill identity envelope
 * (session.json `skillIdentityEncrypted`). Empty when the envelope is missing,
 * the account does not match, or the field was not present on
 * `/gm/user/mw/info`.
 */
export async function readSkillDigitalEmployeeDid(accountId) {
  const expectedAccountId = identityString(accountId);
  if (!expectedAccountId) return "";
  const envelope = await readSkillIdentityEnvelope();
  if (!envelope || identityString(envelope.accountId) !== expectedAccountId) return "";
  const identity = envelope.identity;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) return "";
  return identityString(identity.digitalEmployeeDid);
}

/**
 * Overlay DID onto a renderer-facing account snapshot without mutating the
 * persisted session.account. Missing DID returns the original object.
 */
export async function accountWithSkillDigitalEmployeeDid(account) {
  if (!account || typeof account !== "object") return account;
  const digitalEmployeeDid = await readSkillDigitalEmployeeDid(account.id);
  if (!digitalEmployeeDid) return account;
  return { ...account, digitalEmployeeDid };
}

/** 仅恢复本版本完整提交的身份；网络合法性沿用原 OIDC 校验策略。 */
async function readCurrentSession() {
  // 启动授权尚未恢复时保留原会话，避免拒绝/关闭弹窗被当作凭据失效而清盘。
  if (secureStorageStatus()?.state === "unavailable") return { account: null };
  const generation = identityGeneration;
  const data = await readPrivateJson(sessionPath(), {});
  if (!data?.account) {
    const snapshot = await readJson(currentAccountPath(), {});
    const report = await readJson(reportTokenPath(), {});
    if (!committedIdentity && (snapshot.account || report.token)) {
      try { await createClearIdentityOperation(false, "invalid")(); }
      catch (error) { publishIdentityPhase("failed", error); throw error; }
    }
    return { account: null };
  }

  let oidc = null;
  if (data.oidcEncrypted) {
    oidc = decryptOidcSession(data.oidcEncrypted);
    if (!oidc) {
      // A vault key that is only transiently unreadable (OSCrypt / OS keychain
      // still locked right after an installer-driven restart) must not destroy
      // the persisted login: keep session.json untouched and let the next read
      // retry once the vault recovers. Only a permanently unavailable DEK or a
      // corrupt/tampered blob fails closed below.
      if (secureStorageStatus()?.state === "unavailable" || isVaultTransientlyUnavailable()) {
        console.warn(
          "[store] OIDC session kept: secret-vault DEK temporarily unavailable (will retry)",
        );
        return { account: null };
      }
      // OIDC sessions must fail closed: if the encrypted token blob can no
      // longer be decrypted (e.g. keychain reset / copied profile), clear the
      // persisted login state and require the user to sign in again.
      try {
        await createClearIdentityOperation(false, "invalid")();
      } catch {
        // Even if disk cleanup fails, never revive the account without tokens.
      }
      return { account: null };
    }
  }

  const snapshot = await readJson(currentAccountPath(), {});
  const report = await readJson(reportTokenPath(), {});
  const authSessionId = normalizedAuthSessionId(data.authSessionId);
  const isOidc = String(data.account.authType || "").toLowerCase() === "oidc";
  let valid = Boolean(authSessionId && snapshot.account?.id === data.account.id
    && snapshot.authSessionId === authSessionId && snapshot.account?.authType === data.account.authType);
  if (isOidc) {
    try {
      const metadata = oidcReportTokenMetadata(data.account, oidc);
      valid = valid && report.authSessionId === authSessionId && report.token === oidc.accessToken
        && report.subject === metadata.subject && report.accessTokenExpiresAt === metadata.accessTokenExpiresAt;
    } catch { valid = false; }
  } else {
    valid = valid && !oidc && !data.oidc && !report.token;
  }
  if (!valid) {
    await createClearIdentityOperation(false, "invalid")();
    return { account: null };
  }
  if (generation !== identityGeneration) return { account: null };
  if (!committedIdentity) {
    committedIdentity = Object.freeze({ accountId: data.account.id, authSessionId, identityGeneration: generation });
    applyAccountScopedEnv();
    publishIdentityPhase("idle");
  }

  return {
    account: data.account,
    oidc,
  };
}

/** 读取同一已提交身份的连贯快照。 */
export function currentSession() {
  const expectedGeneration = identityGeneration;
  return serializeIdentityMutation(async () => {
    if (expectedGeneration !== identityGeneration) return null;
    if (identityPhase !== "idle") return { account: null };
    const session = await readCurrentSession();
    return expectedGeneration === identityGeneration ? session : null;
  }).then((session) => session ?? currentSession());
}

/** 同一身份操作的文件组：失败后只重试未完成项，路径在建立操作时固定。 */
function createSessionFileCleanup() {
  const reportPath = reportTokenPath();
  const legacyPath = legacySkillUserInfoPath();
  const sessionFile = sessionPath();
  const accountFile = currentAccountPath();
  const steps = [
    () => rm(reportPath, { force: true }),
    () => rm(legacyPath, { force: true }),
    () => writePrivateJson(sessionFile, {}),
    () => writePrivateJson(accountFile, {}),
  ].map((run) => ({ run, done: false }));
  return async () => {
    const results = await Promise.allSettled(steps.map(async (step) => {
      if (step.done) return;
      await step.run();
      step.done = true;
    }));
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  };
}

function createClearIdentityOperation(captureOidcToken, reason = "logout") {
  const cleanup = beginIdentityChange(reason);
  const generation = identityGeneration;
  const clearFiles = createSessionFileCleanup();
  let first = true;
  let token = "";
  const assertCurrent = () => {
    if (generation !== identityGeneration) throw new Error("账号处理已被新的操作替代");
  };
  const operation = async () => {
    assertCurrent();
    publishIdentityPhase("cleaning");
    try {
      if (first) {
        first = false;
        if (captureOidcToken) {
          const data = await readPrivateJson(sessionPath(), {});
          token = data.oidcEncrypted ? decryptOidcSession(data.oidcEncrypted)?.accessToken ?? "" : "";
        }
      }
      await cleanup();
      assertCurrent();
      await clearFiles();
      assertCurrent();
      applyAccountScopedEnv();
      applySkillIdentityEnvValues(null);
      retryIdentityOperation = null;
      publishIdentityPhase("idle");
      if (afterSessionCleared) {
        void Promise.resolve().then(() => {
          if (generation === identityGeneration) return afterSessionCleared();
        }).catch((error) => console.warn("[store] 会话清理通知失败", error));
      }
      return token;
    } catch (error) {
      if (generation === identityGeneration) publishIdentityPhase("failed", error);
      throw error;
    }
  };
  retryIdentityOperation = operation;
  return operation;
}

function clearIdentity(captureOidcToken, reason) {
  return serializeIdentityMutation(createClearIdentityOperation(captureOidcToken, reason));
}

export function logout() {
  return clearIdentity(false).then(() => true);
}

/** Private main-process logout transaction; the token is only for IdP logout. */
export function logoutAndCaptureOidcToken() {
  return clearIdentity(true);
}

/**
 * Clear an invalid OIDC session only if no newer login/logout has started.
 * @param {number} expectedGeneration
 */
export function logoutIfIdentityGeneration(expectedGeneration) {
  if (expectedGeneration !== identityGeneration || preparingIdentityIntent === identityIntentVersion) return Promise.resolve(false);
  return clearIdentity(false, "invalid").then(() => true);
}

/**
 * List ALL registered users from the shared python-auth service (cross-machine),
 * authenticated with the caller's GitLab token. Used for invite/assignee
 * autocomplete so it isn't limited to accounts seen on this machine. Returns []
 * on failure (e.g. unauthenticated). Best-effort.
 */
export async function listRemoteAccounts(authServer, token) {
  const base = String(authServer || "").trim().replace(/\/+$/, "");
  if (!base) return [];
  try {
    const res = await fetch(`${base}/api/auth/accounts`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.accounts) ? data.accounts : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Model config (users/<accountId>/models.json) — domestic models with
// API base + key. 按当前账号隔离，共享旧文件不作无属主迁移。
// ---------------------------------------------------------------------------

/** @type {AsyncLocalStorage<{file: string, providers: string, root: string, env: NodeJS.ProcessEnv, identity: import("@openwork/types/execution-identity").ExecutionIdentity, prepared: boolean}>} */
const modelScope = new AsyncLocalStorage();

/** 身份与路径在首个 await 前固定；联网阶段不占用文件组。 */
async function withModelScope(operation) {
  if (modelScope.getStore()) {
    currentModelScope();
    return operation();
  }
  const identity = captureExecutionIdentity();
  const env = { ...process.env, ...readAppliedAccountScopedEnv() };
  return runWithExecutionIdentity({ expectedIdentity: identity }, () => modelScope.run({
    file: accountModelsPath(_configDir, identity.accountId),
    providers: getGlobalProvidersPath(env),
    root: _configDir,
    env,
    identity,
    prepared: false,
  }, async () => {
    const result = await operation();
    assertExecutionIdentityCurrent(identity);
    return result;
  }));
}

function currentModelScope() {
  const scope = modelScope.getStore();
  if (!scope) throw new Error("模型操作缺少身份作用域");
  // 已开始的原路径事务完整收尾；身份提交等待这组文件结束。
  assertScopedIdentity(scope.identity.accountId);
  return scope;
}

function withModelFiles(operation) {
  const scope = currentModelScope();
  return runFileGroup(async () => {
    if (!scope.prepared) {
      await prepareGlobalProvidersConfig(scope.env, scope.providers);
      await initializeAccountModelStore();
      scope.prepared = true;
    }
    return operation();
  });
}

function modelsPath() { return currentModelScope().file; }
function modelProvidersPath() { return currentModelScope().providers; }

// Upstream endpoints behind the "MoMA" display provider (model_mapping.xlsx).
// Two distinct OpenAI-compatible endpoints + two API keys; each model is one
// opencode provider carrying its own baseUrl/key, so one provider per model.
const MOMA_LKEAP_BASE = "https://api.lkeap.cloud.tencent.com/plan/v3";
const MOMA_BIGMODEL_BASE = "https://open.bigmodel.cn/api/coding/paas/v4";

// API keys are NEVER stored in source or models.json — they're injected at read
// time from the gitignored .env.demo.local (loadDemoEnvFile), keyed by endpoint.
const MOMA_KEY_ENV_BY_BASE = {
  [MOMA_LKEAP_BASE]: "MOMA_LKEAP_API_KEY",
  [MOMA_BIGMODEL_BASE]: "MOMA_BIGMODEL_API_KEY",
};

// Auto keeps its engine-visible alias and inherits the currently selected official source.
function defaultModels(candidates) {
  const isVipAccount = candidates.some((model) => model.isVipAccount === true);
  const vipCandidates = candidates.filter((model) => model.preferredForAuto === true);
  const ordinaryCandidates = candidates.filter((model) => model.isVipModel !== true);
  const legacyAuto = candidates.find((model) =>
    model.modelId === AUTO_TARGET_MODEL_ID && model.auth?.type === "gateway");
  const target = isVipAccount
    ? vipCandidates.find((model) => model.isFallback === true)
      ?? vipCandidates[0]
      ?? legacyAuto
      ?? ordinaryCandidates[0]
      ?? candidates[0]
    : ordinaryCandidates.find((model) => model.isFallback === true)
      ?? legacyAuto
      ?? ordinaryCandidates[0]
      ?? candidates[0];
  if (!target) return { models: [] };
  return { models: [{
    ...target,
    id: AUTO_PROVIDER_ID,
    name: "智能推荐 · 自动",
    hiddenFromPicker: false,
    modelId: AUTO_MODEL_ID,
    auth: { ...target.auth, autoTargetModelId: target.modelId, autoTargetProviderId: target.id },
  }] };
}

// Historical IDs only, retained to clean old projections during upgrades.
const RETIRED_MOMA_PROVIDER_IDS = [
  "moma-jiutian-lan-8b", "moma-jiutian-code-8b", "moma-jiutian-math-8b",
  "moma-deepseek-r1", "moma-deepseek-v3",
];

/**
 * read-image 工具的后端 VL 模型（pz/qwen3-vl-235b）的签名代理注册条目。
 *
 * 它**不是**内置模型：不进 defaultModels / 模型选择列表，也不投影进
 * providers.jsonc；只在签名代理里注册 /p/pz 路由，供引擎内的 read-image
 * 插件经 127.0.0.1 回环调用（注册点见 main.mjs 的 modelServicesReady 链）。
 * 链路与聚智内置模型完全一致（网关 MD5 签名 + Host 路由）。签名凭据不在
 * 代码里：由 main.mjs 登录后从云端配置服务拉取（vl-backend-credentials.mjs）
 * 并经参数传入——凭据缺失或网关未配置（CMCC_BASE 派生失败）都返回 null、
 * 不注册路由，read-image 调用时会收到「签名代理未就绪」的明确错误。Bearer
 * 只用 OIDC 登录态，无静态兜底。
 */
// Gateway signing defaults used by the read-image PANZHI backend. appId/appKey
// arrive from the cloud config service at runtime; only the non-secret routing
// constants live here.
const GATEWAY_HOST = "moma.hq.cmcc";
const GATEWAY_CAPABILITY = "longshortmem";
/** PANZHI gateway auth for the read-image backend.
 * @param {{ appId: string, appKey: string }} credentials */
function panzhiGatewayAuth(credentials) {
  return {
    type: "gateway",
    appId: credentials.appId,
    appKey: credentials.appKey,
    capability: GATEWAY_CAPABILITY,
    apiKey: "",
    host: GATEWAY_HOST,
  };
}

/** MoMA uses the logged-in OIDC bearer plus business headers; it has no
 * appId/appKey credentials in the model configuration. */
function momaGatewayAuth() {
  return { type: "gateway", apiKey: "", host: GATEWAY_HOST, moma: true };
}

// Product-required local fallback. Retire only when offline catalog fallback is removed.
// It uses the same OIDC-backed MoMA auth as remote catalog entries and an
// environment-derived endpoint; it never embeds a static OIDC token.
function localMomaFallback() {
  const gatewayBase = llmGatewayBaseUrl();
  if (!gatewayBase) return [];
  const identity = LEGACY_OFFICIAL_MODEL_IDENTITIES.moma[AUTO_TARGET_MODEL_ID];
  return [{
    id: identity.id,
    name: `MoMA · ${identity.label}`,
    baseUrl: `${gatewayBase}/chat/completions`,
    apiKey: "",
    modelId: AUTO_TARGET_MODEL_ID,
    enabled: true,
    auth: momaGatewayAuth(),
    limit: { ...LOCAL_CODING_AUTO_LIMIT },
    inputModality: "text",
    builtin: true,
    officialRemote: true, // Same redaction/persistence policy as cloud credentials.
  }];
}

/** @param {{ appId?: string, appKey?: string }} [credentials] 云端下发的签名凭据。 */
export function vlBackendProxyEntry(credentials) {
  const gatewayBase = llmGatewayBaseUrl();
  if (!gatewayBase) return null;
  const appId = typeof credentials?.appId === "string" ? credentials.appId.trim() : "";
  const appKey = typeof credentials?.appKey === "string" ? credentials.appKey.trim() : "";
  if (!appId || !appKey) return null;
  return {
    providerId: "pz",
    modelId: "pz/qwen3-vl-235b",
    entry: {
      type: "gateway",
      upstreamUrl: gatewayBase,
      ...panzhiGatewayAuth({ appId, appKey }),
    },
  };
}

// Old demo-MoMA model ids (34 fake entries that all pointed at the Tencent
// lkeap/bigmodel demo endpoints). The schema-3 migration drops any of these that
// are no longer built-ins so real installs shed the placeholders.
const LEGACY_DEMO_MOMA_IDS = new Set([
  "moma-jiutian-lan-35b", "moma-jiutian-lan-thinking", "moma-jiutian-lan-236b",
  "moma-jiutian-lan-13b", "moma-jiutian-lan-8b", "moma-jiutian-code-8b",
  "moma-deepseek-v4-flash", "moma-glm-5.1", "moma-minimax-m2.7", "moma-qwen3.5-397b-a17b",
  "moma-qwen3.6-35b", "moma-deepseek-v32", "moma-qwen3-235b-a22b-2507", "moma-deepseek-v3",
  "moma-step-3.5-flash", "moma-kimi-k2.6", "moma-qwen3.5-27b", "moma-auto",
  "moma-nemotron-3-super-120b-a12b", "moma-qwen3.6-27b", "moma-gpt-oss-120b",
  "moma-qwen3-next-80b-a3b-instruct", "moma-qwen3.5-4b", "moma-jiutian-da-35b",
  "moma-qwen3.5-9b", "moma-jiutian-math-8b", "moma-glm-5.2", "moma-minimax-latest",
  "moma-minimax-m2.5", "moma-kimi-k2.5-thinking", "moma-deepseek-r1", "moma-qwen3-coder-next",
  "moma-glm-5", "moma-complete-test-voice-model",
]);
const LEGACY_PANZHI_PROVIDER_ID = "panzhi-glm5";
const MODELS_SCHEMA = 3;

// Reserved historical identities prevent adoption of stale official projections as
// user models. This set contains no endpoints, credentials or model definitions.
const BUILTIN_IDS = new Set([
  AUTO_PROVIDER_ID,
  ...Object.values(LEGACY_OFFICIAL_MODEL_IDENTITIES).flatMap((group) => Object.values(group).map((entry) => entry.id)),
]);

// Frozen set of providers that legacy builds could write per workspace.
// 清理仅作用于当前工作区的引擎配置。
// Do not add future built-ins: they were never part of the legacy projection.
const LEGACY_WORKSPACE_PROVIDER_IDS = new Set([
  LEGACY_PANZHI_PROVIDER_ID,
  "juzhi-glm5",
  "juzhi-dsv4",
  ...LEGACY_DEMO_MOMA_IDS,
]);

// Intentionally separate from LEGACY_WORKSPACE_PROVIDER_IDS: this set tracks
// retired global defaults, not whether old workspace code wrote them. Future
// retired built-ins belong here without widening the frozen workspace cleanup.
const FORMER_DEFAULT_IDS = new Set(
  [LEGACY_PANZHI_PROVIDER_ID, ...LEGACY_DEMO_MOMA_IDS, ...RETIRED_MOMA_PROVIDER_IDS].filter(
    (id) => !BUILTIN_IDS.has(id),
  ),
);

/** Persist the user-model store: only user-added models (secrets encrypted) plus
 *  the disabled-set for built-ins. Built-in definitions never touch disk.
 *
 *  原子写（tmp + rename）：models.json 是「我的模型」的唯一 source of truth，
 *  裸 writeFile 一旦写到一半被打断就会留下截断 JSON，而读取端的 catch-all
 *  会把它静默当成空列表，导致整组自定义模型无声消失。 */
/**
 * @param {string} file
 * @param {Array<Record<string, unknown>>} userModels
 * @param {string[]} defaultDisabled
 * @param {boolean} [officialMaf]
 * @param {Array<unknown>} [providerIdMigrations]
 */
async function persistUserModels(
  file,
  userModels,
  defaultDisabled,
  officialMaf = DEFAULT_MAF_ENABLED,
  providerIdMigrations = [],
) {
  const encrypted = userModels.map((m) => {
    const { builtin: _builtin, officialRemote: _officialRemote, ...rest } = m;
    return mapModelSecrets(rest, encryptSecret);
  });
  const payload = {
    _schema: MODELS_SCHEMA,
    models: encrypted,
    defaultDisabled,
    officialMaf,
    ...(providerIdMigrations.length > 0 ? { providerIdMigrations } : {}),
  };
  try {
    await writeFileAtomic(
      file,
      `${JSON.stringify(payload, null, 2)}\n`,
    );
  } catch (cause) {
    throw createMobileWorkModelError(
      "modelConfigWriteFailed",
      `模型配置写入失败：${cause?.message ?? String(cause)}`,
      { causeCode: "models-store-write-failed", cause },
    );
  }
}

async function projectedProviderIds() {
  const providersPath = modelProvidersPath();
  if (!providersPath || !existsSync(providersPath)) return { ok: true, ids: [] };
  try {
    const parsed = parseProviderSectionResult(await readFile(providersPath, "utf8"));
    if (!parsed.ok) return parsed;
    return { ok: true, ids: Object.keys(parsed.providers) };
  } catch (error) {
    return {
      ok: false,
      reason: "read-failed",
      error: `providers.jsonc 无法读取：${error?.message ?? String(error)}`,
    };
  }
}

/** 结构损坏（malformed / 重复键 / 非法形状）的 providers.jsonc 无法被任何投影路径
 *  修复——严格解析门保护用户数据不被静默覆盖，代价是坏文件把引擎启动永久堵死
 *  （2026-08 用户现场：文件尾部截断，14 天无法启动，重试/重启/升级均无效）。
 *  恢复动作：把坏文件改名隔离（保留现场供排查），再从 models.json + 内置模型
 *  重建整份投影——providers.jsonc 本就是它们的有损投影，重建是无损的。
 *  仅处理结构损坏；read-failed（权限/IO）不是损坏，交给原有失败路径。 */
const STRUCTURAL_PROVIDER_FAILURE_REASONS = new Set([
  "malformed",
  "duplicate-keys",
  "invalid-root",
  "invalid-provider",
]);

/**
 * @returns {Promise<
 *   | { ok: true, quarantinedPath: string, error?: undefined, quarantinePath?: undefined }
 *   | { ok: false, quarantinedPath?: string, error: string, cause?: unknown, quarantinePath?: undefined }
 * >}
 */
async function recoverCorruptGlobalProviders(providersPath, failure) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let quarantinePath = `${providersPath}.corrupt-${stamp}`;
  for (let suffix = 2; existsSync(quarantinePath); suffix += 1) {
    quarantinePath = `${providersPath}.corrupt-${stamp}-${suffix}`;
  }
  await rename(providersPath, quarantinePath);
  const canonical = await listModels();
  const revision = computeModelsRevision(canonical);
  const projection = await projectGlobalModelProviders(providersPath, canonical, revision);
  if (!projection.ok) {
    return {
      ok: false,
      quarantinedPath: quarantinePath,
      error: projection.error ?? "重建 providers.jsonc 失败",
      cause: failure,
    };
  }
  return { ok: true, quarantinedPath: quarantinePath };
}

function normalizeProviderIdMigrations(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const migrations = [];
  for (const item of value) {
    const from = String(item?.from ?? "").trim();
    const to = String(item?.to ?? "").trim();
    if (from !== AUTO_PROVIDER_ID || !to || to === AUTO_PROVIDER_ID || BUILTIN_IDS.has(to)) continue;
    const key = `${from}\0${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    migrations.push({ from, to });
  }
  return migrations;
}

/** 读取已持久化的用户模型 + 内置禁用集，必要时执行 schema-3 迁移。
 *
 *  models.json 解析失败时**抛错**而不是静默当空：过去 readJson 的 catch-all
 *  会把损坏文件变成 `models: []`，随后任意一次保存都会把这个空列表固化下来，
 *  用户的自定义模型就永久丢失了。宁可让设置页报错，也不要静默毁数据。 */
async function readPersistedModels() {
  const file = modelsPath();
  if (!existsSync(file)) {
    return {
      userModels: [],
      defaultDisabled: [],
      officialMaf: DEFAULT_MAF_ENABLED,
      providerIdMigrations: [],
    };
  }
  chmodPrivateFileSync(file);

  let data;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    throw createMobileWorkModelError(
      "modelConfigReadbackFailed",
      `模型配置文件无法解析，请检查 ${file}`,
      { causeCode: "invalid-models-file", cause },
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw createMobileWorkModelError(
      "modelConfigReadbackFailed",
      `模型配置文件格式无效，请检查 ${file}`,
      { causeCode: "invalid-models-file" },
    );
  }

  const schema = typeof data._schema === "number" ? data._schema : 0;
  const storedModels = Array.isArray(data.models) ? data.models : [];
  // `mw-auto` was a valid custom provider id before Auto became a code-owned
  // built-in. Rename user-owned collisions before any BUILTIN_IDS check so an
  // upgrade can never silently consume the user's endpoint or credentials.
  let renamed = { models: storedModels, changed: false, migrations: [] };
  if (storedModels.some((model) => model?.id === AUTO_PROVIDER_ID)) {
    const projected = await projectedProviderIds();
    if (!projected.ok) {
      /** @type {Error & { reason?: unknown }} */
      const migrationError = createMobileWorkModelError(
        "modelProviderMigrationFailed",
        `无法安全迁移保留模型 ${AUTO_PROVIDER_ID}：${projected.error}`,
        { causeCode: projected.reason ?? "provider-id-migration-blocked" },
      );
      migrationError.reason = projected.reason;
      throw migrationError;
    }
    renamed = renameAutoProviderCollisions(storedModels, projected.ids);
  }
  const providerIdMigrations = normalizeProviderIdMigrations([
    ...(Array.isArray(data.providerIdMigrations) ? data.providerIdMigrations : []),
    ...renamed.migrations,
  ]);
  // 官方与自定义模型采用同一默认值，保留用户已保存的显式选择。
  const officialMaf = resolveMafEnabled(data.officialMaf);
  if (schema < MODELS_SCHEMA) {
    // schema-3 migration: earlier builds stored built-ins and user models in a
    // single `models` array. Split them — built-ins move back into code
    // (defaultModels()), keeping only their enabled state as `defaultDisabled`.
    const migrated = migrateMergedModels(renamed.models);
    await persistUserModels(
      file,
      migrated.userModels,
      migrated.defaultDisabled,
      officialMaf,
      providerIdMigrations,
    );
    return { ...migrated, officialMaf, providerIdMigrations };
  }
  if (renamed.changed) {
    await persistUserModels(
      file,
      renamed.models,
      Array.isArray(data.defaultDisabled) ? data.defaultDisabled : [],
      officialMaf,
      providerIdMigrations,
    );
  }
  return {
    userModels: renamed.models,
    defaultDisabled: Array.isArray(data.defaultDisabled) ? data.defaultDisabled : [],
    officialMaf,
    providerIdMigrations,
  };
}

function renameAutoProviderCollisions(storedModels, projectedIds = []) {
  const usedIds = new Set(
    [
      ...storedModels.map((model) => String(model?.id ?? "").trim()),
      ...projectedIds.map((id) => String(id ?? "").trim()),
    ].filter(Boolean),
  );
  let changed = false;
  let suffix = 1;
  const migrations = [];
  const models = storedModels.map((model) => {
    if (!model || model.id !== AUTO_PROVIDER_ID) return model;

    let nextId;
    do {
      nextId = `${AUTO_PROVIDER_ID}-user${suffix === 1 ? "" : `-${suffix}`}`;
      suffix += 1;
    } while (usedIds.has(nextId) || BUILTIN_IDS.has(nextId));

    usedIds.add(nextId);
    changed = true;
    migrations.push({ from: AUTO_PROVIDER_ID, to: nextId });
    return { ...model, id: nextId };
  });
  return { models, changed, migrations };
}

/** Split an old (schema<3) merged model list into user-added models + the
 *  built-in disabled-set. Built-in entries contribute only their enabled state;
 *  their code-owned fields (endpoint/key) are discarded. */
function migrateMergedModels(storedModels) {
  const userModels = [];
  const defaultDisabled = [];
  for (const m of storedModels) {
    if (BUILTIN_IDS.has(m.id)) {
      if (m.enabled === false) defaultDisabled.push(m.id);
      continue;
    }
    if (FORMER_DEFAULT_IDS.has(m.id)) continue;
    userModels.push(m);
  }
  return { userModels, defaultDisabled };
}

/** Resolve the API key for a model: an explicit user-set key wins; otherwise
 * inject the endpoint's default key from .env.demo.local (kept out of git). */
function applyModelKey(model, demoEnv) {
  if (model.apiKey && model.apiKey.trim()) return model;
  const envKey = MOMA_KEY_ENV_BY_BASE[model.baseUrl];
  const fromEnv = envKey ? (demoEnv[envKey] || "").trim() : "";
  return fromEnv ? { ...model, apiKey: fromEnv } : model;
}

// Secret fields on a model that must be SM4-encrypted at rest (issue #233):
// the Bearer token (`apiKey`) and the per-auth signing secrets. Non-secret
// fields (baseUrl/modelId/enabled/auth.appId/auth.modelId/...) stay plaintext so
// models.json remains inspectable. `fn` is encryptSecret or decryptSecret.
function mapModelSecrets(model, fn) {
  if (!model || typeof model !== "object") return model;
  const next = { ...model };
  if (typeof next.apiKey === "string") next.apiKey = fn(next.apiKey);
  if (next.auth && typeof next.auth === "object") {
    const auth = { ...next.auth };
    for (const k of ["appKey", "apiKey", "apiSecret"]) {
      if (typeof auth[k] === "string") auth[k] = fn(auth[k]);
    }
    next.auth = auth;
  }
  return next;
}

/** Knowledge keeps its non-VIP default; reuse Auto's selected VIP source only. */
export async function resolveKnowledgeVipModel() {
  return withModelScope(() => withModelFiles(() => resolveKnowledgeVipModelInScope()));
}

async function resolveKnowledgeVipModelInScope() {
  const auto = (await listModels()).find((model) => model.id === AUTO_PROVIDER_ID);
  if (!auto?.preferredForAuto || !auto.enabled) return null;
  return `${auto.auth.autoTargetProviderId}/${auto.auth.autoTargetModelId}`;
}

export async function listModels() {
  return withModelScope(() => withModelFiles(() => listModelsInScope()));
}

// 首次建立账号源时，旧投影没有属主证据，必须先清除再允许后续对账收养。
// 切换标记独立于模型源，源意外丢失不重复清空投影，后续未登记条目仍按既有对账流程收养。
let modelStoreInitializationTail = Promise.resolve();
function initializeAccountModelStore() {
  const result = modelStoreInitializationTail.then(() => initializeAccountModelStoreInScope());
  modelStoreInitializationTail = result.catch(() => {});
  return result;
}

async function initializeAccountModelStoreInScope() {
  const file = modelsPath();
  const marker = path.join(path.dirname(file), "models-account-scope");
  if (existsSync(marker)) return;
  if (!existsSync(file)) {
    const projected = await projectedProviderIds();
    // 损坏投影交给既有隔离与修复流程，不能标记完成。
    if (!projected.ok) return;
    // 包括占用保留 id 的旧自建项；官方条目随后由当前账号规范列表重建。
    if (projected.ids.length) await purgeGlobalModelProviders(modelProvidersPath(), projected.ids);
    await persistUserModels(modelsPath(), [], [], DEFAULT_MAF_ENABLED, []);
  }
  currentModelScope();
  await writeFileAtomic(marker, "1\n");
}

async function listModelsInScope() {
  // Official definitions and credentials come only from the process-local catalog.
  const { userModels, defaultDisabled } = await readPersistedModels();

  const disabledSet = new Set(defaultDisabled);
  // Auto is derived from the remote target, preserving its local enable switch.
  const userIds = new Set(userModels.map((model) => String(model?.id ?? "").trim()));
  // Remote entries are code-shaped built-ins for the current process. User
  // models win on an id collision so a remote catalog can never replace a
  // locally configured endpoint.
  const remotes = remoteOfficialModels
    .filter((model) => !userIds.has(model.id))
    .map((model) => ({ ...model, enabled: model.enabled !== false && !disabledSet.has(model.id) }));
  const builtins = defaultModels(remotes.filter((model) => model.enabled)).models.map((m) => ({
    ...m,
    enabled: !disabledSet.has(m.id),
    builtin: true,
  }));
  // User-added models: decrypt SM4-at-rest secrets, then inject any endpoint
  // default key (in-memory only, never written back).
  const demoEnv = loadDemoEnvFile();
  const users = userModels.map((m) => {
    const plain = mapModelSecrets(m, decryptSecret);
    const resolved = applyModelKey(plain, demoEnv);
    const { officialRemote: _officialRemote, ...user } = resolved;
    return { ...user, builtin: false };
  });
  return [...builtins, ...remotes, ...users];
}

function redactRemoteModel(model) {
  if (!model?.officialRemote) return model;
  const auth = model.auth && typeof model.auth === "object"
    ? { ...model.auth, appId: "", appKey: "", apiKey: "", apiSecret: "" }
    : model.auth;
  return { ...model, auth };
}

/**
 * 把"官方模型 provider id 集合"交接给引擎内的上报插件（判定 modelSource）。
 *
 * 目录与签名凭据只存在于主进程内存，插件读不到；providers.jsonc 投影也区分不了
 * 官方模型与用户自建的网关模型（baseURL 同形，都是本地回环签名代理）。所以由这里
 * 把派生结果落成一份只有 id 的文件，插件经 OFFICIAL_PROVIDERS_PATH_ENV 读它。
 * 派生走共享的 officialModelProviderIds()，与模型选择器的官方判定同一份实现。
 *
 * 写失败只告警：插件读不到会退回最小内置集合（mw-auto + moma-auto），这份附属
 * 产物不得阻断模型刷新。
 */
async function writeOfficialProvidersHandoff(models) {
  const target = path.join(currentModelScope().root, OFFICIAL_PROVIDERS_FILE);
  try {
    await writeFileAtomic(
      target,
      serializeOfficialProvidersFile(officialModelProviderIds(models), new Date().toISOString()),
    );
  } catch (error) {
    console.warn(`[models] failed to write official providers handoff to ${target}: ${error?.message || error}`);
  }
}

/**
 * 官方目录尚未在本进程加载时先拉一次。
 *
 * 冷启动的首个 inner 判定请求（会话打开、首轮结算）可能早于目录刷新：此时
 * `remoteOfficialModels` 还是空数组，`listModels()` 里没有任何官方模型，派生出的
 * 集合只剩兜底 auto。渲染层对这份集合 `staleTime` 无穷，且刷新日志的 `changed`
 * 比的是落盘投影（跨进程恒为 false），不会被失效——带前缀的官方模型（moma-…）
 * 就会被当成外部模型，结算与展示整项跳过。
 *
 * 拉取失败按既有策略落兜底（`refreshOfficialModels` 内部已处理并记日志）；
 * 并发调用共用同一份请求，避免同一时刻打多次目录接口。
 */
let officialCatalogPriming = null;
async function ensureOfficialCatalogLoaded() {
  const identity = captureExecutionIdentity();
  if (remoteOfficialModels.length > 0) return;
  if (!officialCatalogPriming || officialCatalogPriming.identity !== identity) {
    const pending = { identity, promise: refreshOfficialModels() };
    officialCatalogPriming = pending;
    void pending.promise.finally(() => {
      if (officialCatalogPriming === pending) officialCatalogPriming = null;
    }).catch(() => {});
  }
  await officialCatalogPriming.promise;
  assertExecutionIdentityCurrent(identity);
}

/**
 * 渲染层积分结算/展示用的 inner 判定集合（IPC `models:innerProviderIds`）。
 *
 * 与上报插件同一优先级（env 覆盖 > 官方目录派生 > 兜底）：目录派生复用
 * `officialModelProviderIds()`——与交接文件是同一份派生；env 覆盖经共享的
 * `parseProviderIdList` / `resolveInnerProviderIds` 解析，保证渲染层与上报的
 * inner/outer 永远同源。派生异常时退兜底，绝不把「读不到」读成「没有官方模型」。
 *
 * @returns {Promise<string[]>} 非空的 provider id 集合
 */
export async function innerProviderIdsForRenderer() {
  const identity = captureExecutionIdentity();
  let catalogIds = [];
  try {
    await ensureOfficialCatalogLoaded();
    catalogIds = [...officialModelProviderIds(await listModels())];
  } catch (error) {
    console.warn(`[models] inner provider derivation failed: ${error?.message || error}`);
  }
  assertExecutionIdentityCurrent(identity);
  const envIds = parseProviderIdList(process.env.MW_INNER_PROVIDER_IDS);
  const ids = resolveInnerProviderIds({
    envIds,
    catalogIds,
    fallbackIds: FALLBACK_INNER_PROVIDER_IDS,
  });
  // 这个集合直接决定「本轮结算/展示积分还是整项隐藏」：留一行来源与结果，
  // inner/outer 判错时能立刻区分是 env / 目录派生 / 兜底哪一路出的值。
  console.info("[models] inner provider ids", {
    source: envIds.length > 0 ? "env" : catalogIds.length > 0 ? "catalog" : "fallback",
    count: ids.length,
    ids,
  });
  return ids;
}

/** Fetch the current official catalog, retain it only in main-process memory,
 * then refresh the canonical providers projection. A failed refresh keeps the
 * last successful in-process catalog; an empty effective catalog uses the
 * local MoMA fallback. */
export async function refreshOfficialModels() {
  return withModelScope(() => refreshOfficialModelsInScope());
}

async function refreshOfficialModelsInScope() {
  const { userModels, previousAuto } = await withModelFiles(async () => ({
    userModels: (await readPersistedModels()).userModels,
    previousAuto: (await listModels()).find((model) => model.id === AUTO_PROVIDER_ID),
  }));
  const reservedIds = new Set([
    AUTO_PROVIDER_ID,
    ...userModels.map((model) => String(model?.id ?? "").trim()).filter(Boolean),
  ]);
  const reservedNames = new Set([
    "智能推荐 · 自动",
    ...userModels.map((model) => String(model?.name ?? "").trim()).filter(Boolean),
  ]);
  const { requestId, ...result } = await fetchOfficialModelsCatalog({ reservedIds, reservedNames, assertCurrent: () => currentModelScope() });
  currentModelScope();
  return withModelFiles(async () => {
  const previousIds = new Set(remoteOfficialModels.map((model) => model.id));
  const catalog = getOfficialModels();
  const refreshError = "error" in result ? result.error : undefined;
  // official-models.mjs deliberately leaves its process-local snapshot intact
  // when the request fails. Keep projecting that last-known-good catalog: the
  // catalog endpoint being unavailable does not mean the model gateway or its
  // signing routes are unavailable. Only fall back when this process has never
  // obtained a usable catalog (or a successful refresh explicitly returned no
  // usable models).
  const stale = !result.ok && catalog.length > 0;
  const fallback = catalog.length === 0;
  remoteOfficialModels = fallback ? localMomaFallback() : catalog;
  if (stale) {
    console.warn(
      "[models] official catalog refresh failed; keeping last successful in-process catalog",
      refreshError ?? "unknown error",
    );
  } else if (fallback) {
    console.warn(
      "[models] no usable official catalog in this process; using local MoMA auto",
      refreshError ?? "no usable official models",
    );
  }
  const models = await listModels();
  const nextAuto = models.find((model) => model.id === AUTO_PROVIDER_ID);
  const autoTargetChanged = previousAuto?.auth?.autoTargetProviderId !== nextAuto?.auth?.autoTargetProviderId
    || previousAuto?.auth?.autoTargetModelId !== nextAuto?.auth?.autoTargetModelId;
  if (!models.some((model) => model.id === AUTO_PROVIDER_ID && model.enabled)) removeProxyProvider(AUTO_PROVIDER_ID);
  const nextIds = new Set(remoteOfficialModels.map((model) => model.id));
  for (const id of previousIds) {
    if (!nextIds.has(id)) removeProxyProvider(id);
  }
  await writeOfficialProvidersHandoff(models);
  const projection = await projectCanonicalModelsForBoot();
  console.info("[models] official catalog refresh", {
    requestId,
    fallback, stale, count: remoteOfficialModels.length, changed: projection.changed, ok: projection.ok,
    catalogRefreshOk: result.ok === true,
    catalogSource: fallback ? "local-fallback" : stale || result.skipped ? "previous-cache" : "remote",
    autoTargetProviderId: nextAuto?.auth?.autoTargetProviderId ?? null,
    autoTargetModelId: nextAuto?.auth?.autoTargetModelId ?? null,
  });
  return {
    ...result,
    // Success means the effective catalog was projected; retain error/fallback
    // for diagnostics while allowing callers to reload the changed providers.
    ok: projection.ok !== false,
    changed: projection.ok !== false && (projection.changed === true || autoTargetChanged),
    fallback,
    stale,
    models: remoteOfficialModels.map(redactRemoteModel),
    projection,
  };
  });
}

export function setOfficialModelAuthResolver(resolver) {
  setOfficialModelsAuthResolver(resolver);
}

/** 自定义模型配置入口的环境开关名。 */
export const ENABLE_CUSTOM_MODELS_ENV = "MOBILEWORK_ENABLE_CUSTOM_MODELS";

/**
 * 自定义模型配置入口在开发态与安装态默认开放，环境变量可显式关闭。
 * 开关只控制新增/编辑入口；已保存模型仍可查看、选择、启停和删除。
 * 渲染层经 models:list 返回的 customModelEntryEnabled 字段读取。
 */
export function customModelEntryEnabled() {
  const value = readRuntimeEnv(ENABLE_CUSTOM_MODELS_ENV).toLowerCase();
  if (!value) return true;
  return value === "1" || value === "true" || value === "on" || value === "yes";
}

/**
 * 读出模型列表并与 providers.jsonc 对账，返回给设置页。
 *
 * 对账修复的是这样一类历史漂移：providers.jsonc 里有 provider（会话因此能正常
 * 用它），models.json 里却没有对应记录（设置页因此看不见它）。过去两个文件只有
 * 单向写入、从不回读，一旦源侧记录丢失就再也不会恢复。
 *
 * 收养仅限无损可还原的条目，且永不收养内置 id——内置模型由代码持有，
 * 收养会把内置模型复制出一份「我的模型」。
 */
export async function listModelsWithState() {
  return withModelScope(() => withModelFiles(() => listModelsWithStateInScope()));
}

async function listModelsWithStateInScope() {
  let models = await listModels();
  const providersPath = modelProvidersPath();
  const report = await reconcileGlobalModelProviders(providersPath, {
    knownIds: models.map((m) => m.id),
    builtinIds: [...BUILTIN_IDS, ...remoteOfficialModels.map((model) => model.id)],
    retiredIds: [...FORMER_DEFAULT_IDS],
  });

  let adopted = [];
  const {
    userModels,
    defaultDisabled,
    officialMaf,
    providerIdMigrations,
  } = await readPersistedModels();
  if (report.orphans.length > 0) {
    const known = new Set(userModels.map((m) => m.id));
    const additions = report.orphans.filter((m) => !known.has(m.id));
    if (additions.length > 0) {
      await persistUserModels(
        modelsPath(),
        [...userModels, ...additions],
        defaultDisabled,
        officialMaf,
        providerIdMigrations,
      );
      adopted = additions.map((m) => m.id);
      models = await listModels();
    }
  }

  return {
    models: models.map(redactRemoteModel),
    revision: computeModelsRevision(models),
    adopted,
    unrecoverable: report.unrecoverable,
    modified: report.modified,
    officialMaf,
    customModelEntryEnabled: customModelEntryEnabled(),
  };
}

/** 官方模型 MAF 总开关的读写。内置模型的定义由代码持有、从不落盘，所以它们的
 *  MAF 状态只能是这样一个整体开关（与高保真一致），而不是逐模型字段。 */
export async function getOfficialMaf() {
  return withModelScope(() => withModelFiles(() => getOfficialMafInScope()));
}

async function getOfficialMafInScope() {
  return (await readPersistedModels()).officialMaf;
}

export async function setOfficialMaf(enabled) {
  return withModelScope(() => withModelFiles(() => setOfficialMafInScope(enabled)));
}

async function setOfficialMafInScope(enabled) {
  const { userModels, defaultDisabled, providerIdMigrations } = await readPersistedModels();
  await persistUserModels(
    modelsPath(),
    userModels,
    defaultDisabled,
    enabled !== false,
    providerIdMigrations,
  );
  return { ok: true, officialMaf: enabled !== false };
}

/**
 * 持久化模型列表（source of truth），随后把它投影到 providers.jsonc。
 *
 * `expectedRevision` 是乐观锁：设置页读出列表时拿到 revision，保存时带回来；
 * 期间源被别处改过就拒绝提交，而不是拿陈旧列表覆盖。
 *
 * 返回 { ok, revision, projection }。projection.ok=false 表示「已保存但尚未生效」
 * ——源已落盘，但投影没写成（冲突/被外部修改/读回校验失败），调用方须如实告知用户。
 */
/**
 * 启动时把「代码持有的内置模型」重新投影到 providers.jsonc，并清掉已下线的历史
 * 内置条目。
 *
 * 过去 providers.jsonc 只在设置页保存时才写：一旦内置模型定义改了（换网关、
 * 改 modelId、下线模型），老用户机器上的投影仍是旧的——模型选择器照旧列出已经
 * 不存在的模型，而还在的模型又打向旧地址。所以内置部分必须在每次启动时对齐。
 *
 * 只动内置 id：用户模型（含它们的台账条目）通过 retain 原样保留。
 *
 * @returns {Promise<{
 *   ok: boolean,
 *   error?: string,
 *   corruptionRecovery?: { ok: boolean, quarantinedPath?: string, error?: string } | null,
 *   purged?: string[],
 *   orphanCleanup?: { removed: string[], error: string | null },
 *   applied?: string[],
 *   migrated?: { from: string, to: string }[],
 *   failed?: { id: string, stage?: string, error: string, errorId?: string, errorCode?: string, causeCode?: string }[],
 *   workspaceCleanup?: { workspacePath: string, ok: boolean, changed?: boolean, removed?: string[], renamed?: string[], error?: string, removedProviderBlock?: boolean }[],
 * }>}
 */
export async function syncBuiltinModelProjections(options = {}) {
  return withModelScope(() => withModelFiles(() => syncBuiltinModelProjectionsInScope(options)));
}

async function syncBuiltinModelProjectionsInScope(options = {}) {
  const providersPath = modelProvidersPath();
  if (!providersPath) return { ok: false, error: "缺少全局模型配置路径" };

  /** @type {{ ok: boolean, quarantinedPath?: string, quarantinePath?: string | undefined, error?: string } | null} */
  let corruptionRecovery = null;
  let providerState = await projectedProviderIds();
  if (!providerState.ok && STRUCTURAL_PROVIDER_FAILURE_REASONS.has(providerState.reason)) {
    // 坏文件不隔离，后面每一步（purge/迁移/内置投影/引擎启动）都会在同一个
    // 严格解析门上失败，用户只剩重装一条路。隔离 + 重建后继续本次启动同步。
    corruptionRecovery = await recoverCorruptGlobalProviders(providersPath, {
      reason: providerState.reason,
      error: providerState.error,
    }).catch((error) => ({
      ok: false,
      error: error?.message ?? String(error),
    }));
    if (corruptionRecovery.ok) {
      providerState = await projectedProviderIds();
    }
  }
  if (!providerState.ok) {
    return {
      ok: false,
      ...(corruptionRecovery ? { corruptionRecovery } : {}),
      purged: [],
      applied: [],
      migrated: [],
      failed: [{
        id: AUTO_PROVIDER_ID,
        stage: corruptionRecovery && !corruptionRecovery.ok
          ? "providers-recovery"
          : "providers-parse",
        error: corruptionRecovery && !corruptionRecovery.ok
          ? `providers.jsonc 已隔离到 ${corruptionRecovery.quarantinePath ?? providersPath}，但重建失败：${corruptionRecovery.error}`
          : providerState.error,
        errorId: "modelConfigReadbackFailed",
        errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigReadbackFailed.code,
        causeCode: providerState.reason,
      }],
      workspaceCleanup: [],
    };
  }

  // 已被历史对账收养成「我的模型」的下线内置模型，一并从 models.json 清掉。
  let persisted;
  try {
    persisted = await readPersistedModels();
  } catch (error) {
    const errorId = typeof error?.errorId === "string"
      && Object.hasOwn(MOBILEWORK_MODEL_ERROR_DEFINITIONS, error.errorId)
      ? error.errorId
      : "modelProviderMigrationFailed";
    return {
      ok: false,
      purged: [],
      applied: [],
      migrated: [],
      failed: [{
        id: AUTO_PROVIDER_ID,
        stage: errorId === "modelProviderMigrationFailed" ? "provider-id-migration" : "models-read",
        error: error?.message ?? String(error),
        errorId,
        errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS[errorId].code,
        causeCode: error?.causeCode,
      }],
      workspaceCleanup: [],
    };
  }
  const {
    userModels,
    defaultDisabled,
    officialMaf,
    providerIdMigrations,
  } = persisted;
  let purged;
  try {
    purged = await purgeGlobalModelProviders(providersPath, [...FORMER_DEFAULT_IDS]);
  } catch (error) {
    return {
      ok: false,
      purged: [],
      applied: [],
      migrated: [],
      failed: [{
        id: AUTO_PROVIDER_ID,
        stage: "providers-purge",
        error: error?.message ?? String(error),
      }],
      workspaceCleanup: [],
    };
  }
  const keep = userModels.filter((m) => !FORMER_DEFAULT_IDS.has(m.id));
  const liveMigrationTargets = new Set(
    providerIdMigrations
      .filter((migration) => keep.some((model) => model.id === migration.to))
      .map((migration) => migration.to),
  );
  const migratedTargets = new Set();
  const migrated = [];
  const failed = [];
  const demoEnv = loadDemoEnvFile();
  for (const migration of providerIdMigrations) {
    const stored = keep.find((model) => model.id === migration.to);
    if (!stored) {
      // A later user edit removed the migrated model; the stale retry record no
      // longer owns anything and can be discarded.
      migratedTargets.add(migration.to);
      continue;
    }
    const model = {
      ...applyModelKey(mapModelSecrets(stored, decryptSecret), demoEnv),
      builtin: false,
    };
    if (!isProjectableModel(model)) {
      failed.push({
        id: migration.to,
        stage: "provider-id-migration",
        error: "迁移后的用户模型缺少可投影的地址、模型或凭据",
        errorId: "modelProviderMigrationFailed",
        errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderMigrationFailed.code,
      });
      continue;
    }
    const built = buildProviderEntry({
      id: model.id,
      name: model.name,
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
      models: [model.modelId],
      ...(model.limit ? { limit: model.limit } : {}),
      ...(model.auth ? { auth: model.auth } : {}),
      ...(model.inputModality ? { inputModality: model.inputModality } : {}),
    });
    if (!built.ok) {
      failed.push({
        id: migration.to,
        stage: "provider-id-migration",
        error: built.error,
        errorId: "modelProviderMigrationFailed",
        errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderMigrationFailed.code,
      });
      continue;
    }
    const result = await upsertModelProjection({
      providersPath,
      id: built.id,
      entry: built.entry,
      source: "user",
      force: false,
    }).catch((error) => ({
      ok: false,
      error: error?.message ?? String(error),
    }));
    if (!result.ok) {
      failed.push({
        id: migration.to,
        stage: "provider-id-migration",
        error: result.error,
        errorId: "modelProviderMigrationFailed",
        errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderMigrationFailed.code,
      });
      continue;
    }
    migratedTargets.add(migration.to);
    migrated.push({ from: migration.from, to: migration.to });
  }
  const pendingProviderIdMigrations = providerIdMigrations.filter(
    (migration) => !migratedTargets.has(migration.to),
  );
  if (keep.length !== userModels.length) {
    await persistUserModels(
      modelsPath(),
      keep,
      defaultDisabled,
      officialMaf,
      providerIdMigrations,
    );
  }

  const models = await listModels();
  const builtins = models.filter((m) => m.builtin && isProjectableModel(m));
  const reservedProviderIds = new Set([
    ...BUILTIN_IDS,
    ...providerState.ids,
    ...keep.map((model) => model.id),
    ...providerIdMigrations.map((migration) => migration.to),
  ]);
  const autoModelMigrationBlocked = pendingProviderIdMigrations.some(
    (migration) => liveMigrationTargets.has(migration.to),
  );
  const applied = [];
  let autoProjectionApplied = false;
  let autoExpectedEntry = null;
  const entries = [];
  for (const model of builtins) {
    const built = buildProviderEntry({
      id: model.id,
      name: model.name,
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
      models: [model.modelId],
      ...(model.limit ? { limit: model.limit } : {}),
      ...(model.officialRemote ? { officialRemote: true } : {}),
      ...(model.auth ? { auth: model.auth } : {}),
      ...(model.inputModality ? { inputModality: model.inputModality } : {}),
    });
    if (!built.ok) {
      failed.push({ id: model.id, error: built.error });
      continue;
    }
    if (built.id === AUTO_PROVIDER_ID) {
      autoExpectedEntry = built.entry;
      if (autoModelMigrationBlocked) {
        continue;
      }
      if (liveMigrationTargets.size === 0) {
        const collision = await renameProviderCollision({
          configPath: providersPath,
          id: AUTO_PROVIDER_ID,
          targetPrefix: `${AUTO_PROVIDER_ID}-user`,
          reservedIds: [...reservedProviderIds],
          expectedEntry: built.entry,
        }).catch((error) => ({
          ok: false,
          changed: false,
          renamed: null,
          error: error?.message ?? String(error),
        }));
        if (!collision.ok) {
          failed.push({
            id: AUTO_PROVIDER_ID,
            stage: "provider-id-migration",
            error: collision.error ?? collision.reason ?? "provider id migration failed",
            errorId: "modelProviderMigrationFailed",
            errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderMigrationFailed.code,
          });
          continue;
        }
        if (collision.renamed) {
          migrated.push(collision.renamed);
          reservedProviderIds.add(collision.renamed.to);
        }
      }
    }
    entries.push({ id: built.id, entry: built.entry });
  }
  if (entries.length > 0) {
    const result = await enqueueEngineModelProjection(() => upsertModelProjections({
      providersPath,
      entries,
      source: "builtin",
    }));
    if (result.ok) {
      applied.push(...entries.map(({ id }) => id));
      if (entries.some(({ id }) => id === AUTO_PROVIDER_ID)) {
        autoProjectionApplied = true;
      }
    } else {
      for (const { id } of entries) failed.push({ id, error: result.error });
    }
  }
  if (
    autoProjectionApplied
    && pendingProviderIdMigrations.length !== providerIdMigrations.length
  ) {
    await persistUserModels(
      modelsPath(),
      keep,
      defaultDisabled,
      officialMaf,
      pendingProviderIdMigrations,
    );
  }
  // 存量清理：端口漂移期每次重启克隆出的僵尸「智能推荐」。必须在内置投影落盘之后
  // 跑——判定要拿当前 auto 条目做形状基准；也必须在 failed 为空时才跑，投影本身没
  // 成功时不做破坏性删除。
  const orphanCleanup = { removed: [], error: null };
  if (failed.length === 0 && autoExpectedEntry) {
    try {
      const purgedOrphans = await enqueueEngineModelProjection(() => purgeProxyPortDriftOrphans({
        providersPath,
        expectedEntry: autoExpectedEntry,
        targetPrefix: `${AUTO_PROVIDER_ID}-user`,
        protectedIds: [
          ...keep.map((model) => model.id),
          ...providerIdMigrations.map((migration) => migration.to),
        ],
      }));
      orphanCleanup.removed = purgedOrphans.removed ?? [];
    } catch (error) {
      // 清理是存量收敛，不是本次投影的成功条件：失败只记录，不把启动拖垮。
      orphanCleanup.error = error?.message ?? String(error);
    }
  }
  const workspaceCleanup = [];
  if (failed.length === 0) {
    const workspacePaths = [...new Set(
      (Array.isArray(options.workspacePaths) ? options.workspacePaths : [])
        .map((value) => String(value ?? "").trim())
        .filter(Boolean),
    )];
    for (const workspacePath of workspacePaths) {
      const configPath = mobileworkConfigPath(workspacePath);
      const collision = await renameProviderCollision({
        configPath,
        id: AUTO_PROVIDER_ID,
        targetPrefix: `${AUTO_PROVIDER_ID}-user`,
        reservedIds: [...reservedProviderIds],
        ...(autoExpectedEntry ? { expectedEntry: autoExpectedEntry } : {}),
      }).catch((error) => ({
        ok: false,
        changed: false,
        renamed: null,
        error: error?.message ?? String(error),
      }));
      if (!collision.ok) {
        const { renamed, ...failure } = collision;
        workspaceCleanup.push({
          workspacePath,
          ...failure,
          removed: [],
          renamed: renamed ? [renamed] : [],
        });
        continue;
      }
      const result = await cleanupLegacyWorkspaceProviders({
        configPath,
        legacyProviderIds: LEGACY_WORKSPACE_PROVIDER_IDS,
      }).catch((error) => ({
        ok: false,
        changed: false,
        removed: [],
        error: error?.message ?? String(error),
      }));
      workspaceCleanup.push({
        workspacePath,
        ...result,
        changed: collision.changed || result.changed,
        renamed: collision.renamed ? [collision.renamed] : [],
      });
    }
  }
  return {
    ok: failed.length === 0 && workspaceCleanup.every((result) => result.ok),
    ...(corruptionRecovery ? { corruptionRecovery } : {}),
    purged: purged.removed,
    orphanCleanup,
    applied,
    migrated,
    failed,
    workspaceCleanup,
  };
}

/**
 * 启动时将完整规范模型列表投影到账号原生配置，保证已保存的用户模型立即可用。
 * 云端目录在后台获取并走同一投影入口，界面读取不承担注册和重载。
 */
export async function projectCanonicalModelsForBoot() {
  return withModelScope(() => withModelFiles(() => projectCanonicalModelsForBootInScope()));
}

async function projectCanonicalModelsForBootInScope() {
  const providersPath = modelProvidersPath();
  if (!providersPath) {
    return { ok: false, error: "缺少全局模型配置路径" };
  }
  const canonical = await listModels();
  const revision = computeModelsRevision(canonical);
  const projection = await projectGlobalModelProviders(providersPath, canonical, revision);
  if (projection.ok === false) {
    return {
      ok: false,
      changed: false,
      revision,
      projection,
      error: projection.error ?? "模型投影失败",
    };
  }
  return { ok: true, changed: projection.changed, revision, projection };
}

export async function saveModels(models, options = {}) {
  return withModelScope(() => withModelFiles(() => saveModelsInScope(models, options)));
}

async function saveModelsInScope(models, options = {}) {
  const expected = typeof options.expectedRevision === "string" ? options.expectedRevision.trim() : "";
  if (expected) {
    const current = computeModelsRevision(await listModels());
    if (current !== expected) {
      return {
        ok: false,
        code: "revision-conflict",
        error: "模型配置已在别处被修改，请刷新后重试",
        revision: current,
      };
    }
  }

  // Official definitions remain cloud-owned; only legacy enable switches and
  // user configurations are persisted.
  const list = Array.isArray(models) ? models : [];
  const demoEnv = loadDemoEnvFile();
  const defaultDisabled = [];
  const userModels = [];
  const remoteIds = new Set(remoteOfficialModels.map((model) => model.id));
  for (const m of list) {
    if (BUILTIN_IDS.has(m.id) || remoteIds.has(m.id) || m.officialRemote === true) {
      if (BUILTIN_IDS.has(m.id) && m.enabled === false) defaultDisabled.push(m.id);
      continue;
    }
    // Strip an injected .env default key so it never lands in models.json.
    const envKey = MOMA_KEY_ENV_BY_BASE[m.baseUrl];
    const def = envKey ? (demoEnv[envKey] || "").trim() : "";
    userModels.push(def && m.apiKey && m.apiKey.trim() === def ? { ...m, apiKey: "" } : m);
  }
  // 官方 MAF 开关不在模型列表里，走独立的 setOfficialMaf。这里必须把已存的值读出
  // 来带上：否则任意一次模型保存都会把它重置回默认「开」，用户刚关掉的开关会自己
  // 弹回来。
  const { officialMaf, providerIdMigrations } = await readPersistedModels();
  // persistUserModels drops the transient `builtin` flag and SM4-encrypts secrets.
  await persistUserModels(
    modelsPath(),
    userModels,
    defaultDisabled,
    officialMaf,
    providerIdMigrations,
  );

  // 投影用重新读回的规范列表，而不是渲染进程发来的 payload——保证 providers.jsonc
  // 严格是 models.json 的投影，不会因为 payload 里的临时字段而漂移。
  const canonical = await listModels();
  const revision = computeModelsRevision(canonical);
  const projection = await projectGlobalModelProviders(modelProvidersPath(), canonical, revision);
  return { ok: true, revision, projection };
}

// ---------------------------------------------------------------------------
// 打包预置模型:把 `.env.demo.local` 里的 PRESET_MODEL_*(baseUrl / model id / 名称
// + api-key)落地成一个用户模型并投影到引擎,再由渲染层设为默认。仅在打包时选择
// preset_model=true 才启用(main.mjs isPresetModelEnabled 门控)。不启用则这些函数
// 不会被调用、行为与现状一致。
// ---------------------------------------------------------------------------

const PRESET_MODEL_PROVIDER_ID = "preset-openai";

function presetMarkerPath() {
  return path.join(path.dirname(modelsPath()), "preset-model.json");
}

/** 从 `.env.demo.local` 读预置模型配置;缺 baseUrl/modelId/apiKey 任一返回 null。 */
function readPresetModelConfig() {
  const env = loadDemoEnvFile();
  const baseUrl = (env.PRESET_MODEL_BASE_URL || "").trim();
  const modelId = (env.PRESET_MODEL_ID || "").trim();
  const apiKey = (env.PRESET_MODEL_API_KEY || "").trim();
  const name = (env.PRESET_MODEL_NAME || "").trim();
  if (!baseUrl || !modelId || !apiKey) return null;
  return { baseUrl, modelId, apiKey, name };
}

/** 预置模型的默认引用 { providerID, modelID }(不落地,只读配置);无配置返回 null。 */
export function presetModelDefaultRef() {
  const cfg = readPresetModelConfig();
  return cfg ? { providerID: PRESET_MODEL_PROVIDER_ID, modelID: cfg.modelId } : null;
}

/**
 * 首启把预置模型落地(持久化 + 加密 api-key + 投影 providers.jsonc)。幂等:marker
 * 文件存在则不再重复 seed(尊重用户后续删除/编辑)。返回默认引用供渲染层设默认,
 * 无配置返回 null。
 */
export async function seedPresetModelFromEnv() {
  return withModelScope(() => withModelFiles(() => seedPresetModelFromEnvInScope()));
}

async function seedPresetModelFromEnvInScope() {
  const cfg = readPresetModelConfig();
  if (!cfg) return null;
  const defaultRef = { providerID: PRESET_MODEL_PROVIDER_ID, modelID: cfg.modelId };
  if (existsSync(presetMarkerPath())) return defaultRef; // 已 seed 过

  // 纯 OpenAI 兼容模型无需 auth(缺省=bearer,直连 baseUrl+apiKey)。name 用 " · "
  // 分隔以让 buildProviderEntry 拆出友好的 provider 名 / 模型显示名。
  const preset = {
    id: PRESET_MODEL_PROVIDER_ID,
    name: cfg.name || `预置 · ${cfg.modelId}`,
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    modelId: cfg.modelId,
    enabled: true,
  };
  try {
    const existing = await listModels();
    const merged = existing.some((m) => m.id === PRESET_MODEL_PROVIDER_ID) ? existing : [...existing, preset];
    const res = await saveModels(merged);
    if (!res || res.ok === false) {
      console.warn("[preset-model] saveModels failed:", res && res.error);
      return defaultRef;
    }
    await writeFile(
      presetMarkerPath(),
      JSON.stringify({ id: PRESET_MODEL_PROVIDER_ID, modelId: cfg.modelId, seededAt: Date.now() }, null, 2) + "\n",
      "utf8",
    );
  } catch (error) {
    console.warn("[preset-model] seed failed:", error);
  }
  return defaultRef;
}

// ---------------------------------------------------------------------------
// Per-account scoped key/value JSON (experts, automations, connectors, skills
// registries) + analytics. `scope` is a relative path under the account dir.
// ---------------------------------------------------------------------------

function scopedPath(accId, relPath) {
  assertScopedIdentity(accId);
  const safe = String(relPath).replace(/\.\.+/g, "").replace(/^[\\/]+/, "");
  return path.join(accountDir(accId), safe);
}

const migrateLegacySkillAuthSettings = createLegacySkillAuthSettingsMigration(writeJson);

async function prepareScopedSkillSettings(accId, filePath) {
  if (filePath === scopedPath(accId, "skills/registry.json")) {
    await migrateLegacySkillAuthSettings(accId, filePath);
  }
}

export async function readScoped(accId, relPath, fallback, strict = false) {
  const filePath = scopedPath(accId, relPath);
  await prepareScopedSkillSettings(accId, filePath);
  if (!strict) {
    return readJson(filePath, fallback);
  }
  // First-use defaults are valid only when the record does not exist.
  // Permission, I/O and malformed JSON errors must reach the caller.
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return fallback;
    }
    throw error;
  }
}

export async function writeScoped(accId, relPath, value) {
  const filePath = scopedPath(accId, relPath);
  await prepareScopedSkillSettings(accId, filePath);
  return writeJson(filePath, value);
}

export async function appendScopedJsonl(accId, relPath, value) {
  return appendJsonl(scopedPath(accId, relPath), value);
}

export async function readScopedJsonl(accId, relPath) {
  return readJsonl(scopedPath(accId, relPath));
}

export async function listScopedDir(accId, relPath) {
  try {
    return await readdir(scopedPath(accId, relPath));
  } catch {
    return [];
  }
}
