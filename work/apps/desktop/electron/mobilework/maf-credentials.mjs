import { randomUUID } from "node:crypto";
import { decryptConfig } from "@openwork/mobilework-auth/config-crypto";
import { MAF_CONFIG_KEYS, MAF_OPTIONAL_CONFIG_KEYS, parseMafScreening } from "@openwork/maf-shield/host-contract";
import { requestCloudCredentials } from "./cloud-credential-request.mjs";
import { tracedRequestIntranet } from "./traced-fetch.mjs";

/** @typedef {{ enabled: boolean, url: string, screening: import("@openwork/maf-shield/host-contract").MafScreening }} MafCloudConfig */

/**
 * 失败后的静默重试节奏：首次失败再试 3 次，下标即第几次重试。
 *
 * 登录预取与「发送前的即时拉取」共用这一条链路，延迟取秒级而不是指数级：发送是
 * 用户可感知的等待，不能让重试把它拖成几十秒。地址不可达、5xx、超时、解密失败等
 * **可重试**失败才走这里；401/403/404、响应格式不符等确定性失败由协议层的
 * `retryable` 判死，不空转 3 次。
 */
const RETRY_DELAYS_MS = Object.freeze([500, 1_000, 2_000]);

/**
 * 重试链的总预算（毫秒）。超预算不再**发起**新尝试，只等最后一次尝试自己的
 * 10s 超时收口——否则「网关黑洞」（连得上但永不响应）会把发送卡到 4×10s。
 * 取 5s：连不上/秒回 5xx 这类快失败仍能跑满 3 次重试（延迟链共 3.5s），
 * 而发送前预检最坏只等一次超时。0 表示只拉一次（不重试）。
 */
const RETRY_BUDGET_MS = 5_000;

const WARN_UNAVAILABLE = "[maf] 云端配置获取失败（已静默重试），下次送检或发消息时会重新拉取";

/**
 * 等待下一次重试。身份变更（abort）立即结束等待，不等满延迟。
 * @param {number} ms @param {AbortSignal} signal
 */
function delay(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * 校验云端必需配置及四类可选开关。返回冻结配置或 null。
 *
 * 必需项只剩总开关与 `MAF_URL`（完整旁路检测接口地址，请求时直接使用，不再拼路径）。
 * `MAF_APP_ID` / `MAF_API_KEY` 已退役：凭据改用登录 token，云端多下发也不影响校验。
 *
 * 任一项不合法都判为确定性失败：这是「云端那份配置本身错了」，重试改变不了结果。
 * 规则：开关只认 true/false/1/0（流式开关见 `parseMafScreening` 放宽说明），地址只认
 * 无凭据、无 query/hash 的 http(s)，尾斜杠去掉以免拼出 `.../completions/`。
 * @param {Record<string, string>} values
 * @returns {MafCloudConfig | null}
 */
function parseMafConfig(values) {
  const { MAF_ENABLED: enabledRaw, MAF_URL: url } = values;
  if (typeof enabledRaw !== "string" || typeof url !== "string") return null;
  const enabled = enabledRaw.toLowerCase();
  if (!["true", "false", "1", "0"].includes(enabled)) return null;
  let target;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password
    || target.search || target.hash) return null;
  const screening = parseMafScreening(values);
  if (!screening) return null;
  return Object.freeze({
    enabled: enabled === "true" || enabled === "1",
    url: url.replace(/\/+$/, ""),
    screening,
  });
}

/**
 * 登录成功/恢复登录时主动预取；与首次送检共享在途请求，配置只驻主进程内存。
 * 身份变更同步 clear，原始 token 快照只用于本次解密，迟到响应不得回填。
 *
 * 失败不再「一次定终身」：可重试失败会静默重试至多 3 次（见 RETRY_DELAYS_MS 与
 * RETRY_BUDGET_MS），因此渲染层每次发送前的即时拉取、以及引擎侧的送检补拉，都会
 * 重新走这条带重试的链路。
 *
 * @param {{
 *   tokenResolver: () => Promise<string>, getGeneration: () => number,
 *   resolveUrl: () => string | null,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
 *   warn?: (message: string) => void,
 *   retryDelaysMs?: readonly number[], retryBudgetMs?: number, now?: () => number,
 * }} options
 */
export function createMafCredentials(options) {
  const { tokenResolver, getGeneration, resolveUrl } = options;
  const deps = {
    fetchImpl:
      options.fetchImpl ??
      ((url, init) => tracedRequestIntranet(url, init, { egressClass: "maf", operation: "config_resolve" })),
    newRequestId: randomUUID,
    decrypt: decryptConfig,
  };
  const warn = options.warn ?? ((message) => console.warn(message));
  const retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const retryBudgetMs = options.retryBudgetMs ?? RETRY_BUDGET_MS;
  const now = options.now ?? Date.now;
  /** @type {{ generation: number, config: MafCloudConfig } | null} */
  let cached = null;
  /** @type {{ generation: number, controller: AbortController, promise: Promise<boolean> } | null} */
  let pending = null;

  function clear() {
    pending?.controller.abort();
    pending = null;
    cached = null;
  }

  function prefetch() {
    const generation = getGeneration();
    if (cached?.generation === generation) return Promise.resolve(true);
    if (pending?.generation === generation) return pending.promise;
    clear();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && generation === getGeneration();

    /**
     * 单次拉取。
     * @param {string} token @param {string} url
     * @returns {Promise<"ok" | "retry" | "fatal">} fatal = 重试无意义的失败
     */
    async function attempt(token, url) {
      const result = await requestCloudCredentials(deps, {
        token, url, moduleName: "mobilework-maf", configKeys: MAF_CONFIG_KEYS,
        optionalConfigKeys: MAF_OPTIONAL_CONFIG_KEYS, signal: controller.signal,
      });
      if (!result.values) return result.retryable === false ? "fatal" : "retry";
      const config = parseMafConfig(result.values);
      if (!config) return "fatal";
      cached = { generation, config };
      return "ok";
    }

    const promise = Promise.resolve().then(async () => {
      try {
        const token = await tokenResolver();
        // 未登录：重试改变不了结果，等登录点的预取（登录完成会再拉一次）。
        if (!current() || !token) return false;
        const url = resolveUrl();
        // 解析地址来自本地环境文件，重试不会让它出现。
        if (!url) {
          if (current()) warn(WARN_UNAVAILABLE);
          return false;
        }
        const startedAt = now();
        for (let tries = 1; tries <= retryDelaysMs.length + 1; tries += 1) {
          const outcome = await attempt(token, url);
          if (!current()) return false;
          if (outcome === "ok") return true;
          if (outcome === "fatal" || tries > retryDelaysMs.length) break;
          // 预算已耗尽：不再发起新尝试（正在跑的那次由它自己的超时收口）。
          if (now() - startedAt >= retryBudgetMs) break;
          await delay(retryDelaysMs[tries - 1], controller.signal);
          if (!current()) return false;
        }
        if (current()) warn(WARN_UNAVAILABLE);
        return false;
      } catch {
        if (current()) warn(WARN_UNAVAILABLE);
        return false;
      } finally {
        if (pending?.controller === controller) pending = null;
      }
    });
    pending = { generation, controller, promise };
    return promise;
  }

  async function resolve() {
    const generation = getGeneration();
    await prefetch();
    return cached?.generation === generation && generation === getGeneration() ? cached.config : null;
  }
  return { prefetch, clear, resolve };
}
