import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MOBILEWORK_DEV_OIDC_VERSION_ENV, resolveDevOidcVersion } from "../electron/mobilework/dev-oidc-version.mjs";
import { hasStaleDependencies, installMobileCoderDependencies } from "../../../vendor/mobile-coder-runtime/install-dependencies.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");
const repoRoot = resolve(desktopRoot, "../..");
const electronSidecarDir = resolve(desktopRoot, "resources", "sidecars");
const electronHelperDir = resolve(desktopRoot, "resources", "helpers");

// 与打包脚本同一套优先级：按 MOBILEWORK_ENV 选 .env.<prod|uat>，再把关键键
// **显式注入** Electron 子进程。只靠子进程自己读文件不够稳——macOS 上偶发
// 丢自定义 env、或旧 Electron 单实例锁抢焦点时，OIDC 会静默连错环境。
const require = createRequire(import.meta.url);
const {
  readDesktopEnv,
  resolveDesktopEnvFile,
} = require("./desktop-env-file.cjs");

/** 需要跟环境走、必须写进 Electron process.env 的键（OIDC 登录读这些）。 */
const RUNTIME_ENV_INJECT_KEYS = [
  "OIDC_BASE_URL",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "OIDC_REDIRECT_URI",
  "OIDC_SCOPE",
  "CMCC_BASE",
  // 4.4/4.5/4.6 范围内云端 Web/接口域名 origin（dev 下主进程只认注入的 env）。
  "MOBILEWORK_CLOUD_WEB_ORIGIN",
  "YUNXI_BASE_URL",
  "YUNXI_API_PREFIX",
  "MOBILEWORK_ENV_NAME",
  "MOBILEWORK_OFFICIAL_MODELS_URL",
  // 文件服务下载入口（组件 getobject 下载）：dev 下主进程只认注入的 env。
  "MOBILEWORK_FILE_SERVICE_BASE",
  "MOBILEWORK_ENABLE_CUSTOM_MODELS",
  "MW_NETWORK_GATE_DISABLED",
  // 数据上报开关三件套：dev 下 Electron 子进程只认注入的 env，
  // 不注入则子进程读不到 .env.uat 的启用值、回退到 loadDemoEnvFile 兜底，
  // 与打包行为不一致。注入后 dev 与打包同源，启动日志打印 REPORT host 对账。
  "MW_REPORT_PLUGIN_ENABLED",
  "MW_REPORT_ENDPOINT",
  "MW_REPORT_TRACE",
  "MW_TRACE_GATEWAY_HEADERS",
  // 主进程出站 OTel 追踪（云犀/OTA/MAF）：dev 下主进程只认注入的 env，
  // 不注入则 otel.mjs 也读 env 文件兜底，但显式注入与打包行为同源、便于对账。
  "MW_OTEL_EGRESS_ENDPOINT",
  "MW_OTEL_EGRESS_SAMPLE_RATIO",
  "MW_OTEL_EGRESS_MAF_SAMPLE_RATIO",
  "MW_OTEL_EGRESS_ASSETS_SAMPLE_RATIO",
  "MW_BUSINESS_UNIT_CODE",
  // 知识百科云同步联调覆盖（总开关 =0 关闭 / 接口地址覆盖 / 轮询间隔）：
  // dev 下主进程只认注入的 env。
  "MOBILEWORK_KNOWLEDGE_SYNC_ENABLED",
  "MOBILEWORK_CLOUD_CONFIG_API_BASE",
  "MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS",
  // read-image VL 凭据轮询间隔联调覆盖：同上，dev 下主进程只认注入的 env。
  "MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS",

  // 结尾带 "_" 视为前缀匹配（下面按前缀铺开）：LibreOffice 外置组件按
  // 「平台[_发行版]_架构」共 7 个 OBJECT_KEY 键（外加 SOURCE/FILE_NAME/SHA256/VERSION），逐条列会漏。
  "MW_LIBREOFFICE_COMPONENT_",
];

function resolveDevRuntimeEnv() {
  let resolved;
  try {
    resolved = resolveDesktopEnvFile(process.env.MOBILEWORK_ENV, desktopRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[electron-dev] ${message}`);
    process.exit(1);
  }
  const values = readDesktopEnv(resolved.env, desktopRoot);
  const injected = {};
  for (const key of RUNTIME_ENV_INJECT_KEYS) {
    if (key.endsWith("_")) {
      // 前缀项：铺开该前缀下的全部键（组件地址键名含平台/架构/包型，数量会随平台增长）。
      for (const [name, value] of Object.entries(values)) {
        if (name.startsWith(key) && value) injected[name] = value;
      }
      continue;
    }
    const value = values[key];
    if (value) injected[key] = value;
  }
  return { resolved, values, injected };
}

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const nodeCmd = process.execPath;
const portValue = Number.parseInt(process.env.PORT ?? "", 10);
const devPort = Number.isFinite(portValue) && portValue > 0 ? portValue : 5173;
const explicitStartUrl = process.env.MOBILEWORK_ELECTRON_START_URL?.trim() || "";
const startUrl = explicitStartUrl || `http://localhost:${devPort}`;
const viteProbeUrls = explicitStartUrl
  ? [explicitStartUrl]
  : [
      `http://127.0.0.1:${devPort}`,
      `http://[::1]:${devPort}`,
      `http://localhost:${devPort}`,
    ];

function needsShell(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function run(command, args, options = {}) {
  return spawn(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    shell: needsShell(command),
    ...options,
  });
}

function runSync(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: needsShell(command),
    ...options,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

async function fetchWithTimeout(url, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeHost(host, port) {
  return new Promise((resolveCheck) => {
    const socket = net.createConnection({ host, port });
    const onDone = (ready) => {
      socket.removeAllListeners();
      socket.destroy();
      resolveCheck(ready);
    };
    socket.setTimeout(1200);
    socket.once("connect", () => onDone(true));
    socket.once("timeout", () => onDone(false));
    socket.once("error", () => onDone(false));
  });
}

async function looksLikeVite(url) {
  try {
    const response = await fetchWithTimeout(`${url}/@vite/client`);
    if (!response.ok) return false;
    const body = await response.text();
    return body.includes("@vite/client") || body.includes("import.meta.hot");
  } catch {
    return false;
  }
}

async function portIsOpenForVite(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const port = Number.parseInt(parsed.port || (parsed.protocol === "https:" ? "443" : "80"), 10);
    if (!Number.isFinite(port)) return false;
    return probeHost(host, port);
  } catch {
    return false;
  }
}

async function waitForVite(url, timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const candidate of [url, ...viteProbeUrls].filter(Boolean)) {
      if (await looksLikeVite(candidate)) {
        return candidate;
      }
    }
    for (const candidate of [url, ...viteProbeUrls].filter(Boolean)) {
      if (await portIsOpenForVite(candidate)) {
        return candidate;
      }
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${viteProbeUrls.join(", ")}`);
}

function signalTree(child, signal) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // ignore
    }
    return;
  }

  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // ignore
    }
  }
}

function restoreTerminal() {
  try {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      process.stdin.setRawMode(false);
    }
  } catch {
    // ignore
  }
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveWait) => {
    let settled = false;
    const finish = (clean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      resolveWait(clean);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
  });
}

async function waitForChildren(children, timeoutMs) {
  const results = await Promise.all(children.map((child) => waitForExit(child, timeoutMs)));
  return results.every(Boolean);
}

let uiChild = null;
let electronChild = null;
let stopping = false;

async function stopAll(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  restoreTerminal();

  const children = [electronChild, uiChild].filter(Boolean);
  for (const child of children) signalTree(child, "SIGINT");

  const stoppedCleanly = await waitForChildren(children, 2_000);
  if (!stoppedCleanly) {
    for (const child of children) signalTree(child, "SIGTERM");
    await waitForChildren(children, 1_000);
  }

  restoreTerminal();
  process.exit(exitCode);
}

process.once("SIGINT", () => void stopAll(130));
process.once("SIGTERM", () => void stopAll(143));

// Dev reuses cached sidecars when present (version markers in resources/sidecars).
// Force refresh only when MOBILEWORK_SIDECAR_FORCE_BUILD=1 (same env as prepare-sidecar.mjs).
const sidecarPrepareArgs = [resolve(__dirname, "prepare-sidecar.mjs"), "--outdir", electronSidecarDir];
if (process.env.MOBILEWORK_SIDECAR_FORCE_BUILD === "1") sidecarPrepareArgs.push("--force");
runSync(nodeCmd, sidecarPrepareArgs, { cwd: desktopRoot });

const helperPrepareArgs = [resolve(__dirname, "prepare-computer-use-helper.mjs"), "--outdir", electronHelperDir];
if (process.env.MOBILEWORK_COMPUTER_USE_FORCE_BUILD === "1") helperPrepareArgs.push("--force");
runSync(nodeCmd, helperPrepareArgs, { cwd: desktopRoot });

// dev 直接跑 vendor/mobile-coder-runtime（见 electron/engine-runtime.mjs），而该目录不在 pnpm
// 工作区内、node_modules 又是按原包路径去重的链接：供方同版本重出包后这里不会自动刷新，
// dev 会静默跑旧引擎（症状如切档报「session.update 不支持修改权限规则」）。摘要不一致时重装。
const devCoderRuntimeDir = resolve(repoRoot, "vendor", "mobile-coder-runtime");
if (hasStaleDependencies({ cwd: devCoderRuntimeDir })) {
  console.log("[electron-dev] 移动端 Coder 运行时原包有更新，重装其依赖…");
  const installStatus = installMobileCoderDependencies({ cwd: devCoderRuntimeDir });
  if (installStatus !== 0) {
    console.error("[electron-dev] 移动端 Coder 运行时依赖重装失败：继续启动会跑旧引擎，已停止。");
    process.exit(installStatus || 1);
  }
}
// 原生预置必须取完成更新的当前引擎依赖；不再下载旧引擎插件。
runSync(nodeCmd, [resolve(__dirname, "prepare-opencode-plugin-seed.mjs"), "--runtime-dir", devCoderRuntimeDir], { cwd: desktopRoot });
// Build the server TS → JS so Electron can import it in-process.
console.log("[electron-dev] Building openwork-server (tsc)...");
runSync(pnpmCmd, ["--filter", "openwork-server", "build"], { cwd: repoRoot });

const runtimeEnv = resolveDevRuntimeEnv();
const oidcHost = (() => {
  try {
    return new URL(runtimeEnv.injected.OIDC_BASE_URL ?? "").host || "(unset)";
  } catch {
    return runtimeEnv.injected.OIDC_BASE_URL || "(unset)";
  }
})();
console.log(
  `[electron-dev] MOBILEWORK_ENV=${runtimeEnv.resolved.env}`
    + ` <- ${runtimeEnv.resolved.path ?? "(missing)"}`
    + ` | OIDC host=${oidcHost}`,
);
// dev 上报开关与目标 host 对账打印：本机日常开发默认直发
// UAT 是预期行为（.env.uat 预置启用，随提交入库）；不想上报时用
// .env.uat.local 置 MW_REPORT_PLUGIN_ENABLED=false 覆盖（gitignored）。
{
  const reportOn = (runtimeEnv.values.MW_REPORT_PLUGIN_ENABLED ?? "").trim().toLowerCase() === "true";
  let reportHost = "(unset)";
  try {
    reportHost = new URL(runtimeEnv.values.MW_REPORT_ENDPOINT ?? "").host || "(unset)";
  } catch {
    reportHost = (runtimeEnv.values.MW_REPORT_ENDPOINT ?? "").trim() || "(unset)";
  }
  console.log(
    `[electron-dev] REPORT enabled=${reportOn} host=${reportHost}`
      + ` trace=${(runtimeEnv.values.MW_REPORT_TRACE ?? "").trim().toLowerCase() === "true"}`,
  );
}
if (!runtimeEnv.injected.OIDC_BASE_URL) {
  console.warn(
    "[electron-dev] OIDC_BASE_URL 未配置：立即登录会失败。"
      + ` 试过：${runtimeEnv.resolved.candidates.join(", ")}`,
  );
}

const initialProbeUrls = [startUrl, ...viteProbeUrls].filter(Boolean);
let viteReady = false;
for (const candidate of initialProbeUrls) {
  if (await looksLikeVite(candidate)) {
    viteReady = true;
    break;
  }
}

if (!viteReady) {
  for (const candidate of initialProbeUrls) {
    if (await portIsOpenForVite(candidate)) {
      viteReady = true;
      break;
    }
  }
}

if (!viteReady) {
  // Launch the app's Vite dev server directly, pinning MOBILEWORK_DEV_MODE/PORT in
  // the child env so the vite process never depends on npm-script shell quirks.
  uiChild = run(pnpmCmd, ["--filter", "@mobilework/app", "exec", "vite"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MOBILEWORK_ENV: runtimeEnv.resolved.env,
      PORT: String(devPort),
      MOBILEWORK_DEV_MODE: process.env.MOBILEWORK_DEV_MODE ?? "1",
    },
  });
}

const resolvedStartUrl = await waitForVite(startUrl);

// Raw process-wide CDP is only for explicit shell development diagnostics.
// Built-in browser automation uses the scoped gateway instead.
const electronDevMode = (process.env.MOBILEWORK_DEV_MODE ?? "1").trim();
const unsafeRemoteDebugEnabled =
  electronDevMode === "1" && process.env.MOBILEWORK_UNSAFE_REMOTE_DEBUG?.trim() === "1";
const cdpPortRaw = process.env.MOBILEWORK_ELECTRON_REMOTE_DEBUG_PORT?.trim() ?? "";
const parsedCdpPort = /^\d+$/.test(cdpPortRaw) ? Number(cdpPortRaw) : 0;
const cdpPort = unsafeRemoteDebugEnabled && Number.isInteger(parsedCdpPort) && parsedCdpPort > 0 && parsedCdpPort <= 65_535
  ? String(parsedCdpPort)
  : "";

if (cdpPortRaw && cdpPortRaw !== "0" && !cdpPort) {
  console.warn(
    "[openwork] Ignoring raw Electron CDP request. It requires MOBILEWORK_DEV_MODE=1, " +
      "MOBILEWORK_UNSAFE_REMOTE_DEBUG=1, and a port from 1 to 65535.",
  );
}

const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;
delete electronEnv.MOBILEWORK_ELECTRON_REMOTE_DEBUG_PORT;

// dev 专用 OIDC 版本覆盖（默认启用）：UAT 按 authorize 的 version 参数强更拦截，
// dev 登录默认顶高版本；MOBILEWORK_DEV_OIDC_VERSION 注入自定义值，=off 用真实
// 版本。消费侧仅 MOBILEWORK_DEV_MODE=1 生效，见 dev-oidc-version.mjs。
const devOidcVersion = resolveDevOidcVersion();
if (devOidcVersion) {
  electronEnv.MOBILEWORK_DEV_OIDC_VERSION = devOidcVersion;
} else {
  // 归一化：用户 shell 里 export 过的 MOBILEWORK_DEV_OIDC_VERSION（含 =off）会
  // 经 process.env 透传进 Electron 子进程，关闭时必须删掉，否则 "off" 会被
  // oidc.mjs 当成版本号发出去。
  delete electronEnv.MOBILEWORK_DEV_OIDC_VERSION;
}
console.log(
  `[electron-dev] OIDC dev version override: ${devOidcVersion || "off (real version)"}`
    + ` (${MOBILEWORK_DEV_OIDC_VERSION_ENV} 自定义 / off 关闭, dev-only)`,
);

electronChild = run(pnpmCmd, ["exec", "electron", "./electron/main.mjs"], {
  cwd: desktopRoot,
  env: {
    ...electronEnv,
    // 归一化并钉死：子进程 loadDemoEnvFile / readOidcConfig 都认这些。
    MOBILEWORK_ENV: runtimeEnv.resolved.env,
    ...runtimeEnv.injected,
    MOBILEWORK_DEV_MODE: electronDevMode,
    MOBILEWORK_ELECTRON_START_URL: resolvedStartUrl,
    ...(cdpPort ? { MOBILEWORK_ELECTRON_REMOTE_DEBUG_PORT: cdpPort } : {}),
  },
});

if (cdpPort) {
  console.log(`[openwork] Electron CDP exposed at http://127.0.0.1:${cdpPort}`);
}

electronChild.on("exit", (code) => {
  if (stopping) return;
  void stopAll(code ?? 0);
});
