/**
 * Attach MobileWork personal runtime into a host Electron process (work-team).
 * Does not create its own BrowserWindow — the host shows work UI in a BrowserView.
 */
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadDemoEnvFile } from "./demo-env.mjs";
import { isCompiledMobileCoderHost, resolveEngineRuntime } from "./engine-runtime.mjs";
import { officeProbeTarget, portalBaseUrl, runtimeEndpoints } from "./mobilework/endpoints.mjs";
import { requestIntranet } from "./mobilework/intranet-fetch.mjs";

let child = null;
let started = false;
let connection = null;
let desktopEnvApplied = false;
let storeConfigured = false;
let modelServicesPromise = null;
let pathsBound = false;
/** @type {Awaited<ReturnType<typeof import("./mobilework/store.mjs")>> | null} */
let storeModule = null;

/**
 * 与 `scripts/electron-dev.mjs` 的 RUNTIME_ENV_INJECT_KEYS 对齐：这些键必须
 * **强制写入** process.env（覆盖宿主已有空/脏值），否则嵌入态会连错 IdP。
 * 结尾 `_` 表示前缀匹配。
 */
const RUNTIME_ENV_INJECT_KEYS = [
  "OIDC_BASE_URL",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "OIDC_REDIRECT_URI",
  "OIDC_SCOPE",
  "CMCC_BASE",
  "MOBILEWORK_CLOUD_WEB_ORIGIN",
  "YUNXI_BASE_URL",
  "YUNXI_API_PREFIX",
  "MOBILEWORK_ENV_NAME",
  "MOBILEWORK_OFFICIAL_MODELS_URL",
  "MOBILEWORK_FILE_SERVICE_BASE",
  "MOBILEWORK_ENABLE_CUSTOM_MODELS",
  "MW_NETWORK_GATE_DISABLED",
  "MW_REPORT_PLUGIN_ENABLED",
  "MW_REPORT_ENDPOINT",
  "MW_REPORT_TRACE",
  "MW_TRACE_GATEWAY_HEADERS",
  "MW_OTEL_EGRESS_ENDPOINT",
  "MW_OTEL_EGRESS_SAMPLE_RATIO",
  "MW_OTEL_EGRESS_MAF_SAMPLE_RATIO",
  "MW_OTEL_EGRESS_ASSETS_SAMPLE_RATIO",
  "MW_BUSINESS_UNIT_CODE",
  "MOBILEWORK_KNOWLEDGE_SYNC_ENABLED",
  "MOBILEWORK_CLOUD_CONFIG_API_BASE",
  "MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS",
  "MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS",
  "MW_LIBREOFFICE_COMPONENT_",
];

/**
 * work-team 个人办公默认走 prod（历史本机习惯是 `MOBILEWORK_ENV=prod pnpm dev`）。
 * 显式 `uat` / `prod` / `prd` 仍可覆盖；`prd` 视为 `prod`。
 */
export function resolvePersonalMobileworkEnv(raw = process.env.MOBILEWORK_ENV) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "uat" || value === "test") return "uat";
  if (value === "prod" || value === "prd" || value === "production") return "prod";
  return "prod";
}

/**
 * Team Workbench 嵌入专用数据根 —— 不能与 `pnpm electron-dev` 的
 * `cmcc/.mobilework_dev` 共用：vault-key-sm4 由 Electron safeStorage 按
 * userData/钥匙串条目包裹，跨应用无法解密，会报「当前环境不支持安全保存登录态」。
 */
export function personalConfigDir() {
  const name =
    String(process.env.MOBILEWORK_DIR_NAME || "cmcc/.mobilework_team_embed").trim()
    || "cmcc/.mobilework_team_embed";
  return join(homedir(), name);
}

/** 本机实测 :8081 不可达、IP HTTPS 证书不匹配；公网域名可达且证书合法。 */
const EMBED_PUBLIC_ORIGIN = "https://mobilework.10086.cn";
const EMBED_URL_REWRITE_KEYS = [
  "OIDC_BASE_URL",
  "CMCC_BASE",
  "MOBILEWORK_CLOUD_WEB_ORIGIN",
  "MOBILEWORK_DOMAIN_NAME",
  "MOBILEWORK_FILE_SERVICE_BASE",
  "MW_REPORT_ENDPOINT",
  "MW_OTEL_PLUGIN_ENDPOINT",
];

function rewriteEmbedIntranetUrls() {
  for (const key of EMBED_URL_REWRITE_KEYS) {
    const value = process.env[key];
    if (!value) continue;
    process.env[key] = value
      .replaceAll("http://36.137.202.167:8081", EMBED_PUBLIC_ORIGIN)
      .replaceAll("https://36.137.202.167", EMBED_PUBLIC_ORIGIN)
      .replaceAll("http://36.137.202.167", EMBED_PUBLIC_ORIGIN);
  }
}

function shouldForceInjectEnvKey(key) {
  for (const item of RUNTIME_ENV_INJECT_KEYS) {
    if (item.endsWith("_")) {
      if (key.startsWith(item)) return true;
      continue;
    }
    if (key === item) return true;
  }
  return false;
}

function resolveNodeBinary() {
  const fromEnv = String(process.env.MOBILEWORK_NODE_BIN || "").trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const nodeDir = String(process.env.WORKBENCH_NODE_DIR || "").trim();
  if (nodeDir) {
    const candidate = join(nodeDir, "node");
    if (existsSync(candidate)) return candidate;
  }
  try {
    const which = execFileSync("which", ["node"], { encoding: "utf8" }).trim();
    if (which && existsSync(which)) return which;
  } catch {
    /* ignore */
  }
  return null;
}

function resolveBunBinary() {
  for (const key of ["MOBILEWORK_BUN_BIN", "BUN_BIN"]) {
    const fromEnv = String(process.env[key] || "").trim();
    if (fromEnv && existsSync(fromEnv)) return fromEnv;
  }
  try {
    const which = execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
    if (which && existsSync(which)) return which;
  } catch {
    /* ignore */
  }
  const homeBun = join(homedir(), ".bun", "bin", "bun");
  if (existsSync(homeBun)) return homeBun;
  return null;
}

/**
 * 公众版 Work 同一条引擎路径：MobileCoder（serve.ts / mobile-coder-host），
 * 经 openwork CLI 的 MOBILEWORK_MANAGE_OPENCODE=1 拉起。
 */
function resolvePersonalEngineLaunch(workRoot) {
  const desktopRoot = join(workRoot, "apps", "desktop");
  const packagedHost = join(workRoot, "vendor", "mobile-coder-runtime", "mobile-coder-host");
  const engineRuntime = resolveEngineRuntime({
    desktopRoot,
    resourcesPath: process.resourcesPath || "",
    packaged: false,
    env: process.env,
  });
  const entry =
    engineRuntime.entry
    || (existsSync(packagedHost) ? packagedHost : null)
    || (existsSync(`${packagedHost}.exe`) ? `${packagedHost}.exe` : null);
  if (!entry) {
    return {
      ok: false,
      error: "mobile-coder-entry-missing",
      env: {},
    };
  }
  const bun = resolveBunBinary();
  const compiled = isCompiledMobileCoderHost(entry);
  if (!compiled && !bun) {
    return {
      ok: false,
      error: "bun-missing-for-mobile-coder",
      entry,
      env: {},
    };
  }
  const configRoot = personalConfigDir();
  const env = {
    MOBILEWORK_MANAGE_OPENCODE: "1",
    MOBILEWORK_MC_SDK_ENTRY: entry,
    MOBILEWORK_MC_SDK_COMPAT_CONFIG: "1",
    MOBILEWORK_OPENCODE_BIN: compiled ? entry : bun,
    MC_SDK_ENGINE_STATE_ROOT: join(configRoot, "mobile-coder-state"),
  };
  // Electron 宿主 PATH 常不含 ~/.bun/bin；把 bun 目录前置，供引擎子进程解析。
  if (bun) {
    const bunDir = dirname(bun);
    const pathKey = process.platform === "win32" ? "Path" : "PATH";
    const current = process.env[pathKey] || process.env.PATH || "";
    if (!current.split(process.platform === "win32" ? ";" : ":").includes(bunDir)) {
      env[pathKey] = `${bunDir}${process.platform === "win32" ? ";" : ":"}${current}`;
    }
  }
  return { ok: true, entry, bun, compiled, env };
}

async function waitForPort(port, host = "127.0.0.1", timeoutMs = 12000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const ok = await new Promise((resolve) => {
      const socket = createConnection({ port, host }, () => {
        socket.end();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function ensurePersonalStore() {
  applyPersonalDesktopEnv();
  await ensurePersonalPathContext();
  const store = await import("./mobilework/store.mjs");
  storeModule = store;
  if (!storeConfigured) {
    store.configureMobileworkStore(personalConfigDir());
    storeConfigured = true;
  }
  return store;
}

/**
 * Align XDG / account-scoped roots with personalConfigDir — same layout as
 * public desktop under cmcc/.mobilework*, but isolated for team embed.
 */
async function ensurePersonalPathContext() {
  applyPersonalDesktopEnv();
  const configDir = personalConfigDir();
  const xdgConfig = join(configDir, "xdg", "config");
  const xdgData = join(configDir, "xdg", "data");
  const xdgCache = join(configDir, "xdg", "cache");
  const xdgState = join(configDir, "xdg", "state");
  process.env.XDG_CONFIG_HOME = xdgConfig;
  process.env.XDG_DATA_HOME = xdgData;
  process.env.XDG_CACHE_HOME = xdgCache;
  process.env.XDG_STATE_HOME = xdgState;
  process.env.MOBILE_CODER_CONFIG_DIR = join(configDir, "skills-activated");
  process.env.MC_SDK_ENGINE_STATE_ROOT =
    process.env.MC_SDK_ENGINE_STATE_ROOT || join(configDir, "mobile-coder-state");
  for (const dir of [xdgConfig, xdgData, xdgCache, xdgState, process.env.MOBILE_CODER_CONFIG_DIR, process.env.MC_SDK_ENGINE_STATE_ROOT]) {
    await mkdir(dir, { recursive: true });
  }
  if (pathsBound) return;
  const { createDesktopPathContext } = await import("./desktop-path-context.mjs");
  const { bindAccountScopedPaths, applyAccountScopedEnv } = await import("./account-scoped-env.mjs");
  const paths = createDesktopPathContext({
    systemHomeDir: homedir(),
    userDataDir: join(configDir, "electron-user-data"),
    // Embed must stay on the persistent team_embed root — not electron-dev virtual HOME.
    dev: false,
    dataDirName: process.env.MOBILEWORK_DIR_NAME || "cmcc/.mobilework_team_embed",
  });
  bindAccountScopedPaths(paths);
  applyAccountScopedEnv();
  pathsBound = true;
}

/**
 * Public Work boot path for models: OIDC → signing proxy → official catalog
 * projection into mobile-coder.jsonc. Without this, first-send fails with
 * "Model provider authentication is required" (connected providers empty).
 */
async function ensurePersonalModelServices() {
  if (modelServicesPromise) return modelServicesPromise;
  modelServicesPromise = (async () => {
    const store = await ensurePersonalStore();
    const oidc = await import("./mobilework/oidc.mjs");
    const proxy = await import("./mobilework/model-proxy.mjs");
    // Warm committed identity from vault session (sets applyAccountScopedEnv).
    try {
      await store.currentSession();
    } catch (error) {
      console.warn("[personal-embed] session warm failed", error);
    }
    store.setOfficialModelAuthResolver(oidc.resolveOfficialModelsAuth);
    proxy.setGatewayTokenResolver(oidc.resolveOidcAccessToken);
    const portFilePath = join(personalConfigDir(), "model-proxy.port");
    await proxy.startModelProxy({ portFilePath }).catch((error) => {
      console.warn("[personal-embed] model-proxy start failed", error);
    });
    await proxy.hydrateFromStore(() => store.listModels()).catch((error) => {
      console.warn("[personal-embed] model-proxy hydrate failed", error);
    });
    const refresh = await store.refreshOfficialModels().catch((error) => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
    console.log(
      `[personal-embed] official models refresh ok=${refresh?.ok === true} ` +
        `changed=${refresh?.changed === true} fallback=${refresh?.fallback === true} ` +
        `error=${refresh?.error || ""}`,
    );
    return refresh;
  })().catch((error) => {
    modelServicesPromise = null;
    throw error;
  });
  return modelServicesPromise;
}

async function personalManagedEngineEnv(workspace) {
  const { prepareFallbackManagedOpencodeEnv, getGlobalProvidersPath, prepareGlobalProvidersConfig } =
    await import("./runtime.mjs");
  const providersPath = getGlobalProvidersPath(process.env);
  await prepareGlobalProvidersConfig(process.env, providersPath);
  const managed = await prepareFallbackManagedOpencodeEnv(workspace, {
    env: process.env,
    globalProvidersPath: providersPath,
  });
  return {
    ...managed,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    MOBILE_CODER_CONFIG_DIR: process.env.MOBILE_CODER_CONFIG_DIR,
    ...(process.env.MOBILEWORK_ACCOUNT_ID
      ? { MOBILEWORK_ACCOUNT_ID: process.env.MOBILEWORK_ACCOUNT_ID }
      : {}),
  };
}

/**
 * 对齐 `MOBILEWORK_ENV=prod pnpm electron-dev` 的鉴权配置，但：
 * - 数据根用 team_embed（独立 vault，避免与 electron-dev 抢钥匙串包裹）
 * - 不写 `.env.prod.local`（那会污染单独的 `pnpm dev`）
 * - 仅在嵌入进程内把内网 :8081 改写为可达的公网域名
 */
export function applyPersonalDesktopEnv() {
  const envName = resolvePersonalMobileworkEnv();
  process.env.MOBILEWORK_ENV = envName;
  if (!String(process.env.MOBILEWORK_DIR_NAME || "").trim()) {
    process.env.MOBILEWORK_DIR_NAME = "cmcc/.mobilework_team_embed";
  }
  // electron-dev 默认 MOBILEWORK_DEV_MODE=1 → public-dev 身份（OIDC 回调端口等）。
  if (process.env.MOBILEWORK_DEV_MODE == null || process.env.MOBILEWORK_DEV_MODE === "") {
    process.env.MOBILEWORK_DEV_MODE = "1";
  }
  if (desktopEnvApplied) return { env: envName, reused: true };
  const demo = loadDemoEnvFile();
  for (const [key, value] of Object.entries(demo)) {
    if (!value) continue;
    if (shouldForceInjectEnvKey(key)) {
      process.env[key] = value;
      continue;
    }
    if (process.env[key] == null || process.env[key] === "") process.env[key] = value;
  }
  rewriteEmbedIntranetUrls();
  desktopEnvApplied = true;
  console.log(
    `[personal-embed] MOBILEWORK_ENV=${envName} data=${process.env.MOBILEWORK_DIR_NAME} ` +
      `OIDC_BASE_URL=${process.env.OIDC_BASE_URL || "(unset)"} ` +
      `gate=${process.env.MW_NETWORK_GATE_DISABLED ?? "(unset)"} ` +
      `dev=${process.env.MOBILEWORK_DEV_MODE}`,
  );
  return { env: envName, reused: false };
}

/** Lightweight office probe — same semantics as network-check, without importing runtime.mjs. */
export async function personalOfficeNetworkCheck() {
  applyPersonalDesktopEnv();
  if (String(process.env.MW_NETWORK_GATE_DISABLED || "").trim() === "1") {
    return { reachable: true, skipped: true, target: null };
  }
  const target = officeProbeTarget();
  if (!target) return { reachable: true, skipped: true, target: null };
  try {
    const res = await requestIntranet(target, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    return { reachable: true, skipped: false, target, status: res.status };
  } catch (error) {
    return {
      reachable: false,
      skipped: false,
      target,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function personalPortalBaseUrl() {
  applyPersonalDesktopEnv();
  return portalBaseUrl();
}

export function personalRuntimeEndpoints() {
  applyPersonalDesktopEnv();
  return runtimeEndpoints();
}

let loginResultSink = null;
let identitySink = null;
let loginResultWired = false;
let identityBridgeWired = false;

/** Deliver OIDC/SMS/SIM login results to the host BrowserView preload. */
export function setPersonalLoginResultSink(sink) {
  loginResultSink = typeof sink === "function" ? sink : null;
}

/**
 * Forward store identity snapshots to the embed BrowserView.
 * Must run before login-result delivery so the renderer can pass
 * `sameExecutionIdentity` checks (same order as mobilework-public main.mjs).
 */
export function setPersonalIdentitySink(sink) {
  identitySink = typeof sink === "function" ? sink : null;
}

export async function ensurePersonalIdentityBridge() {
  if (identityBridgeWired) return;
  identityBridgeWired = true;
  const store = await ensurePersonalStore();
  store.subscribeIdentity((state) => {
    try {
      identitySink?.(state);
    } catch (error) {
      console.warn("[personal-embed] identity delivery failed", error);
    }
  });
  // Seed current snapshot so a mid-session remount still sees the account.
  try {
    identitySink?.(store.identitySnapshot());
  } catch {
    /* ignore */
  }
}

/** Sync identity snapshot for host runtimeStatus / openworkServerInfo. */
export function getPersonalIdentitySnapshot() {
  if (!storeModule || !storeConfigured) {
    return { snapshotVersion: -1, identity: null, operationId: null, phase: "idle", error: null };
  }
  return storeModule.identitySnapshot();
}

/**
 * Mirror mobilework-public `setOidcLoginResultHandler`:
 * success → saveOidcSession → { ok, account, identity, channel }
 * (raw `{ ok, session }` makes the login page show「登录未能完成」).
 */
async function ensureLoginResultHandler() {
  if (loginResultWired) return;
  loginResultWired = true;
  await ensurePersonalIdentityBridge();
  const oidc = await import("./mobilework/oidc.mjs");
  oidc.setOidcLoginResultHandler(async (result) => {
    try {
      if (result?.ok && result.session) {
        const store = await ensurePersonalStore();
        const account = oidc.oidcSessionToAccount(result.session);
        await store.saveOidcSession(account, result.session);
        const identity = store.captureExecutionIdentity();
        const enrichedAccount = await store.accountWithSkillDigitalEmployeeDid(account);
        // Catalog + provider projection need the fresh OIDC token; restart the
        // managed engine so MOBILE_CODER_CONFIG picks up projected credentials.
        modelServicesPromise = null;
        try {
          await ensurePersonalModelServices();
          if (started) {
            stopPersonalRuntime();
            // Host will re-attach on next personalShow; force re-bind when still open.
          }
        } catch (error) {
          console.warn("[personal-embed] post-login model bootstrap failed", error);
        }
        await loginResultSink?.({
          ok: true,
          account: enrichedAccount,
          identity,
          channel: result.channel,
        });
        return;
      }
      await loginResultSink?.({
        ok: false,
        errorId: result?.errorId || oidc.OIDC_ERROR_ID.fallback,
        error: result?.error || "OIDC 登录失败",
        channel: result?.channel,
      });
    } catch (error) {
      console.warn("[personal-embed] login result finalize/delivery failed", error);
      try {
        await loginResultSink?.({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      } catch {
        /* ignore */
      }
    }
  });
}

/**
 * Desktop auth surface for the embedded BrowserView (`window.__MOBILEWORK__.invoke`).
 * Enough for SMS / SIM / session bootstrap; other actions fail with a clear error.
 */
export async function personalMobileworkInvoke(action, payload = {}, context) {
  applyPersonalDesktopEnv();
  await ensureLoginResultHandler();

  if (action === "auth:current" || action === "auth:identity" || action === "auth:retryIdentity") {
    const store = await ensurePersonalStore();
    const { checkSecureStorage, secureStorageStatus } = await import("./mobilework/secret-vault.mjs");
    // Warm the vault once so login can persist; surfaces mismatch early.
    checkSecureStorage({ retry: true });
    try {
      if (action === "auth:identity" || action === "auth:retryIdentity") {
        return store.identitySnapshot();
      }
      const secureStorage = secureStorageStatus();
      if (secureStorage?.state === "unavailable") {
        return { account: null, secureStorage };
      }
      const session = await store.currentSession();
      if (!session?.account) return { account: null, ...(secureStorage ? { secureStorage } : {}) };
      // Offline-tolerant: do not ping IdP here — restore local session so the
      // embed can open without office VPN when vault decrypt succeeds.
      const account = await store.accountWithSkillDigitalEmployeeDid(session.account);
      // Best-effort: project official providers once a vault session is alive.
      void ensurePersonalModelServices().catch((error) => {
        console.warn("[personal-embed] model services after auth:current failed", error);
      });
      return { account, oidcValidation: "unknown", ...(secureStorage ? { secureStorage } : {}) };
    } catch (error) {
      console.warn("[personal-embed] auth session read failed", error);
      if (action === "auth:identity" || action === "auth:retryIdentity") {
        return store.identitySnapshot();
      }
      return { account: null, secureStorage: secureStorageStatus() };
    }
  }
  if (action === "auth:storage:retry") {
    const { checkSecureStorage } = await import("./mobilework/secret-vault.mjs");
    return { secureStorage: checkSecureStorage({ retry: true }) };
  }
  if (action === "auth:list") {
    const store = await ensurePersonalStore();
    return { accounts: await store.listAccounts() };
  }

  if (action === "auth:sms:get-code" || action === "auth:sms:login") {
    await ensurePersonalStore();
    const sms = await import("./mobilework/sms-login.mjs");
    if (action === "auth:sms:get-code") return sms.getSmsAuthCode(payload || {});
    return sms.loginWithSmsCode(payload || {});
  }

  if (action === "auth:sim:trigger" || action === "auth:sim:login" || action === "auth:sim:cancel") {
    await ensurePersonalStore();
    const sim = await import("./mobilework/sim-login.mjs");
    if (action === "auth:sim:trigger") return sim.triggerSimPush(payload || {});
    if (action === "auth:sim:login") return sim.loginWithSimCode(payload || {});
    return { ok: true, cancelled: sim.cancelSimLogin() };
  }

  if (action === "auth:oidc:start") {
    await ensurePersonalStore();
    const oidc = await import("./mobilework/oidc.mjs");
    return oidc.startOidcLogin();
  }
  if (action === "auth:oidc:cancel") {
    const oidc = await import("./mobilework/oidc.mjs");
    oidc.cancelOidcLogin();
    return { ok: true };
  }

  // Frontend desktop entry awaits collaboration:bootstrap before createRoot.
  // No Multica daemon in the embed — return a schema-valid stub so Zod parse
  // succeeds and the UI does not keep the hard-coded api.multica default for
  // every subsequent collaboration fetch. Personal office uses openwork only.
  if (action === "collaboration:bootstrap") {
    const live = connection;
    const base = live?.baseUrl || "http://127.0.0.1:0";
    let apiUrl = base;
    let wsUrl = base.replace(/^http/, "ws") + "/ws";
    let appUrl = base;
    try {
      const u = new URL(base);
      apiUrl = u.origin;
      wsUrl = `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/ws`;
      appUrl = u.origin;
    } catch {
      /* keep fallbacks */
    }
    return { ok: true, connection: { apiUrl, wsUrl, appUrl } };
  }
  if (action === "collaboration:account") {
    return { ok: true, account: null };
  }
  if (action === "collaboration:directory:validate") {
    return { ok: false, reason: "unsupported" };
  }

  // Auth is handled above; everything else (models:list, mcp, engine, …)
  // goes through the same dispatch as standalone MobileWork.
  await ensurePersonalStore();
  const { invokeMobileWorkAction } = await import("./mobilework/ipc.mjs");
  return invokeMobileWorkAction(action, payload || {}, context);
}

function pickServerEntry(workRoot) {
  const compiled = join(workRoot, "apps", "server", "dist", "cli.js");
  const src = join(workRoot, "apps", "server", "src", "cli.ts");
  const node = resolveNodeBinary();
  if (existsSync(compiled)) {
    if (node) {
      return { command: node, args: [compiled], cwd: join(workRoot, "apps", "server") };
    }
    // Electron binary can run JS only with ELECTRON_RUN_AS_NODE=1.
    return {
      command: process.execPath,
      args: [compiled],
      cwd: join(workRoot, "apps", "server"),
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  }
  if (existsSync(src)) {
    return {
      command: process.env.BUN_BIN || "bun",
      args: ["src/cli.ts"],
      cwd: join(workRoot, "apps", "server"),
      env: { MOBILEWORK_DEV_MODE: "1" },
    };
  }
  return null;
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createHttpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function defaultWorkspaceDir(workRoot) {
  const fromEnv = process.env.MOBILEWORK_PERSONAL_WORKSPACE?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), "cmcc", "MobileWork_embed", "workspace");
}

export async function attachPersonalRuntime({ workRoot }) {
  applyPersonalDesktopEnv();
  if (started && connection) return { ok: true, reused: true, connection };
  const entry = pickServerEntry(workRoot);
  if (!entry) {
    console.warn("[personal-embed] openwork-server entry not found under", workRoot);
    return { ok: false, error: "missing-server" };
  }
  if (child && !child.killed && connection) {
    started = true;
    return { ok: true, reused: true, connection };
  }

  const engine = resolvePersonalEngineLaunch(workRoot);
  if (!engine.ok) {
    console.warn("[personal-embed] MobileCoder engine unavailable", engine.error, engine.entry || "");
    return { ok: false, error: engine.error };
  }

  const workspace = defaultWorkspaceDir(workRoot);
  await mkdir(workspace, { recursive: true });
  await mkdir(engine.env.MC_SDK_ENGINE_STATE_ROOT, { recursive: true });

  // Models before engine spawn: managed MobileCoder reads MOBILE_CODER_CONFIG at start.
  try {
    await ensurePersonalModelServices();
  } catch (error) {
    console.warn("[personal-embed] model services bootstrap failed", error);
  }
  let managedEnv = {};
  try {
    managedEnv = await personalManagedEngineEnv(workspace);
  } catch (error) {
    console.warn("[personal-embed] managed engine env failed", error);
  }

  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const hostToken = randomBytes(16).toString("hex");
  const args = [
    ...entry.args,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--token",
    token,
    "--host-token",
    hostToken,
    "--workspace",
    workspace,
  ];

  // Managed MobileCoder starts before the openwork port binds; cold start can
  // exceed the old 12s wait (server default engine timeout is 120s).
  const bindTimeoutMs = Number(process.env.MOBILEWORK_EMBED_SERVER_TIMEOUT_MS || 180_000);

  console.log(
    `[personal-embed] starting openwork+MobileCoder entry=${engine.entry} ` +
      `bin=${engine.env.MOBILEWORK_OPENCODE_BIN} workspace=${workspace} ` +
      `providers=${managedEnv.MOBILE_CODER_CONFIG || "(none)"}`,
  );

  child = spawn(entry.command, args, {
    cwd: entry.cwd,
    env: {
      ...process.env,
      ...(entry.env || {}),
      ...engine.env,
      ...managedEnv,
      MOBILEWORK_ENV: process.env.MOBILEWORK_ENV || "prod",
      MOBILEWORK_DIR_NAME: process.env.MOBILEWORK_DIR_NAME || "cmcc/.mobilework_team_embed",
      MOBILEWORK_EMBEDDED: "1",
      MOBILEWORK_MANAGED_OPENCODE_CWD: workspace,
      // Allow explicit override to disable for debugging only.
      ...(process.env.MOBILEWORK_MANAGE_OPENCODE === "0"
        ? { MOBILEWORK_MANAGE_OPENCODE: "0" }
        : { MOBILEWORK_MANAGE_OPENCODE: "1" }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    const text = String(chunk);
    if (text.trim()) console.log("[personal-embed]", text.trimEnd());
  });
  child.stderr?.on("data", (chunk) => {
    const text = String(chunk);
    if (text.trim()) console.warn("[personal-embed]", text.trimEnd());
  });
  child.on("exit", (code) => {
    console.warn("[personal-embed] openwork-server exited", code);
    child = null;
    started = false;
    connection = null;
  });

  const ready = await waitForPort(port, "127.0.0.1", bindTimeoutMs);
  if (!ready || !child || child.killed) {
    console.warn("[personal-embed] openwork-server failed to bind", {
      port,
      ready,
      pid: child?.pid,
      timeoutMs: bindTimeoutMs,
      engine: engine.entry,
    });
    try { child?.kill("SIGTERM"); } catch { /* ignore */ }
    child = null;
    started = false;
    connection = null;
    return { ok: false, error: "openwork-server-bind-failed" };
  }

  connection = {
    running: true,
    host: "127.0.0.1",
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    connectUrl: `http://127.0.0.1:${port}`,
    clientToken: token,
    hostToken,
    ownerToken: token,
    workspace,
    pid: child.pid,
    engineEntry: engine.entry,
  };
  started = true;
  console.log(
    `[personal-embed] openwork-server ready on :${port} pid=${child.pid} engine=${engine.entry}`,
  );
  return { ok: true, pid: child.pid, connection };
}

export function getPersonalConnection() {
  return connection;
}

export function stopPersonalRuntime() {
  if (!child) return;
  try {
    child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  child = null;
  started = false;
  connection = null;
}
