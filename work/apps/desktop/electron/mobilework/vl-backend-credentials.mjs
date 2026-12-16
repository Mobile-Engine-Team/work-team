// read-image VL 后端（pz/qwen3-vl-235b）的网关签名凭据获取。
//
// 凭据只有一个来源：统一的 client-config 云端配置服务（与技能云配置同一
// 端点、同一 AES-256-GCM 加密协议，见 @openwork/mobilework-auth 的
// config-crypto）。请求 token 放请求体（该服务的约定），它同时是响应解密
// 钥——只有发起请求的登录会话能解开（requestId 绑定 AAD 防重放）。
//
// 凭据仅驻主进程内存：不落盘、不进 providers.jsonc/models.json、不进渲染
// 层、不写日志。无本地静态兜底：未登录整轮跳过；取不到就不注册 /p/pz，
// read-image 收到「签名代理未就绪」的明确错误，由 60s 重试循环在网络或
// 登录恢复后自动补注册（登录点另有立即补拉 + 强制刷新）。取到即停，
// 正常态零流量；云端轮换由登录点的强制刷新生效（值变化才重注册）。
//
// 协议注意：请求体形状、code 信封语义（200 成功；401/403/404 确定性失败，
// 站内不重试）、解密后键集合与值校验，与 packages/mobilework-auth/src/
// providers/remote-config.ts 的 resolveRemoteConfig 是同一协议的**平行实现**
// （那份绑定技能变量注册表与 PID 派生，无法直接复用）。调整协议时两处必须
// 同步；彻底收敛需把 resolve 参数化抽到共享层，另立任务。

import { randomUUID } from "node:crypto";
import { requestCloudCredentials } from "./cloud-credential-request.mjs";

import { decryptConfig } from "@openwork/mobilework-auth/config-crypto";

import { cloudConfigResolveUrl } from "./endpoints.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";
import { resolveOidcAccessToken } from "./oidc.mjs";

const VL_MODULE_NAME = "mobilework_vl";
const VL_CONFIG_KEYS = ["MOBILEWORK_VL_APPID", "MOBILEWORK_VL_APPKEY"]; // 已排序
const ROUND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1_000, 3_000];
const DEFAULT_LOOP_INTERVAL_MS = 60_000;

/**
 * @typedef {(credentials: { appId: string, appKey: string }) => void} VlCredentialRegister
 * @typedef {{
 *   tokenResolver?: () => Promise<string>,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
 *   resolveUrl?: () => string | null,
 *   newRequestId?: () => string,
 *   decrypt?: (token: string, requestId: string, data: unknown) => Record<string, unknown>,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: { info: (...args: unknown[]) => void, warn: (...args: unknown[]) => void },
 * }} VlCredentialDeps
 */

/** @type {VlCredentialDeps} */
const defaultDeps = {
  tokenResolver: () => resolveOidcAccessToken(),
  fetchImpl: (url, init) => requestIntranet(url, init),
  resolveUrl: () => cloudConfigResolveUrl(),
  newRequestId: () => randomUUID(),
  decrypt: (token, requestId, data) => decryptConfig(token, requestId, data),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  log: console,
};

/** @type {{ appId: string, appKey: string } | null} 仅进程内存。 */
let credentials = null;
/** @type {VlCredentialRegister | null} */
let registerEntry = null;
/** @type {Partial<VlCredentialDeps>} */
let startOverrides = {};
let loopTimer = null;
/** @type {Promise<boolean> | null} */
let roundInFlight = null;
let warnedOnce = false;

function loopIntervalMs() {
  const raw = Number.parseInt(String(process.env.MOBILEWORK_VL_CREDENTIALS_INTERVAL_MS ?? "").trim(), 10);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_LOOP_INTERVAL_MS;
}

/**
 * 启动凭据同步：立即跑一轮，失败则以 60s 周期重试，取到凭据即注册并停止。
 * 定时器 unref，不阻止进程退出；幂等（已在跑时调用是 no-op）。依赖可注入
 * （node --test 用桩覆盖）。
 * @param {VlCredentialRegister} register 取到凭据后的注册回调（main.mjs 里
 *   构造 vlBackendProxyEntry 并 upsertProxyProvider）。
 * @param {Partial<VlCredentialDeps>} [overrides]
 */
export function startVlBackendCredentialSync(register, overrides = {}) {
  registerEntry = register;
  startOverrides = overrides;
  if (credentials) {
    dispatchRegister();
    return;
  }
  void runVlBackendCredentialRound();
  if (!loopTimer) {
    loopTimer = setInterval(() => { void runVlBackendCredentialRound(); }, loopIntervalMs());
    loopTimer.unref?.();
  }
}

/** 停止重试循环（登出/换号/退出）。已注册的凭据不受影响。 */
export function stopVlBackendCredentialSync() {
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
}

/**
 * 立即跑一轮（登录成功补拉用；`force: true` 时无视已有凭据强制刷新，
 * 云端轮换后无需重启应用——值变化才重注册，失败保留旧凭据）。与循环里的
 * 轮次共用单飞去重；已取到且非 force 时直接返回 true。永不抛出。
 * @param {Partial<VlCredentialDeps> & { force?: boolean }} [overrides]
 * @returns {Promise<boolean>} 本轮是否拿到凭据
 */
export function runVlBackendCredentialRoundNow(overrides = {}) {
  return runVlBackendCredentialRound(overrides);
}

/** node --test 专用：清空全部模块状态。产品代码不得调用。 */
export function resetVlBackendCredentialStateForTest() {
  stopVlBackendCredentialSync();
  credentials = null;
  registerEntry = null;
  startOverrides = {};
  roundInFlight = null;
  warnedOnce = false;
}

function dispatchRegister() {
  if (!credentials || !registerEntry) return;
  try {
    registerEntry(credentials);
  } catch (error) {
    const deps = { ...defaultDeps, ...startOverrides };
    deps.log.warn("[vl-credentials] register callback failed", error instanceof Error ? error.message : String(error));
  }
}

/** @param {Partial<VlCredentialDeps> & { force?: boolean }} [overrides] @returns {Promise<boolean>} */
function runVlBackendCredentialRound(overrides = {}) {
  if (credentials && !overrides.force) return Promise.resolve(true);
  if (!roundInFlight) {
    const dependencyOverrides = overrides;
    // 运行时结构保证齐全(defaultDeps 提供全部键,覆盖只会窄化),类型系统推不出。
    const deps = /** @type {Required<VlCredentialDeps>} */ ({ ...defaultDeps, ...startOverrides, ...dependencyOverrides });
    roundInFlight = fetchRound(deps)
      .then((result) => {
        if (!result) return false;
        const changed = !credentials
          || credentials.appId !== result.appId || credentials.appKey !== result.appKey;
        credentials = { appId: result.appId, appKey: result.appKey };
        warnedOnce = false;
        if (changed) {
          stopVlBackendCredentialSync();
          dispatchRegister();
          deps.log.info("[vl-credentials] gateway credentials applied; /p/pz ready");
        } else {
          deps.log.info("[vl-credentials] gateway credentials unchanged after refresh");
        }
        return true;
      })
      // 永不抛出契约兜底：token 解析等意外异常按本轮失败处理，已取到的凭据保留。
      .catch((error) => {
        deps.log.warn("[vl-credentials] round crashed",
          error instanceof Error ? error.message : String(error));
        return false;
      })
      .finally(() => { roundInFlight = null; });
  }
  return roundInFlight;
}

/**
 * 一轮获取：站内最多 3 次尝试（退避 ~1s/~3s，扛网络抖动）；未登录或地址
 * 未派生整轮跳过；token 失效（401）不做站内重试（重试也没用，等登录点）。
 * @param {Required<VlCredentialDeps>} deps
 * @returns {Promise<{ appId: string, appKey: string } | null>}
 */
async function fetchRound(deps) {
  const token = String((await deps.tokenResolver()) ?? "").trim();
  if (!token) return null; // 未登录：跳过，不发请求。
  const url = deps.resolveUrl();
  if (!url) {
    warnOnce(deps, "cloud config resolve url unavailable; round skipped");
    return null;
  }
  for (let attempt = 1; attempt <= ROUND_ATTEMPTS; attempt += 1) {
    const result = await fetchOnce(deps, { token, url });
    if (result.credentials) return result.credentials;
    if (!result.retryable) break;
    if (attempt < ROUND_ATTEMPTS) await deps.sleep(RETRY_DELAYS_MS[attempt - 1]);
  }
  warnOnce(deps, "gateway credentials unavailable; will retry");
  return null;
}

/** @param {Required<VlCredentialDeps>} deps @param {{ token: string, url: string }} input */
async function fetchOnce(deps, { token, url }) {
  const result = await requestCloudCredentials(deps, { token, url, moduleName: VL_MODULE_NAME, configKeys: VL_CONFIG_KEYS });
  return result.values
    ? { credentials: { appId: result.values.MOBILEWORK_VL_APPID, appKey: result.values.MOBILEWORK_VL_APPKEY } }
    : { retryable: result.retryable };
}

/** 首次失败 warn 一条，后续静默；成功后重置。绝不记录凭据本身。 */
function warnOnce(deps, message) {
  if (warnedOnce) return;
  warnedOnce = true;
  deps.log.warn(`[vl-credentials] ${message}`);
}
