import { randomUUID } from "node:crypto";
import { decryptConfig } from "@openwork/mobilework-auth/config-crypto";
import { SEARCH_API_KEY_ENV, searchApiKeySchema } from "@openwork/types/search-contract";
import { requestCloudCredentials } from "./cloud-credential-request.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";

/**
 * 失败后的静默重试节奏：首次失败再试 5 次，下标即第几次重试。
 *
 * 登录预取与「搜索前的即时补拉」共用这一条链路，延迟链有界（共 15.5s）而不是
 * 无界指数退避：搜索是用户可感知的等待，总时长由 RETRY_BUDGET_MS 收口。
 * 地址不可达、5xx、超时、解密失败等 **可重试**失败才走这里；401/403/404、
 * 响应格式不符等确定性失败由协议层的 `retryable` 判死，不空转 5 次。
 */
const RETRY_DELAYS_MS = Object.freeze([500, 1_000, 2_000, 4_000, 8_000]);

/**
 * 重试链的总预算（毫秒）。超预算不再**发起**新尝试，只等最后一次尝试自己的
 * 10s 超时收口——否则「网关黑洞」（连得上但永不响应）会把搜索卡到 6×10s。
 * 取 30s：连不上/秒回 5xx 这类快失败仍能跑满 5 次重试（延迟链共 15.5s），
 * 而黑洞场景实际只发起约 3 次尝试、约 30s 收口。0 表示只拉一次（不重试）。
 */
const RETRY_BUDGET_MS = 30_000;

const WARN_UNAVAILABLE = "[search] 云端凭据获取失败（已静默重试），下次搜索时会重新拉取";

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
 * 密钥只驻宿主环境变量，不持久化、不经 IPC 返回。缺失时补拉（可重试失败
 * 静默重试至多 5 次，见 RETRY_DELAYS_MS 与 RETRY_BUDGET_MS），成功后每次搜索
 * 现读环境变量；登录/恢复会话主动预取，身份变化同步清理在途与缓存。
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   tokenResolver: () => Promise<string>,
 *   getGeneration: () => number,
 *   resolveUrl: () => string | null,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
 *   newRequestId?: () => string,
 *   decrypt?: (token: string, requestId: string, data: unknown) => Record<string, unknown>,
 *   warn?: (message: string) => void,
 *   retryDelaysMs?: readonly number[],
 *   retryBudgetMs?: number,
 *   now?: () => number,
 * }} options
 */
export function createSearchCredentials(options) {
  const env = options.env ?? process.env;
  const { getGeneration, tokenResolver, resolveUrl } = options;
  const warn = options.warn ?? ((message) => console.warn(message));
  const retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const retryBudgetMs = options.retryBudgetMs ?? RETRY_BUDGET_MS;
  const now = options.now ?? Date.now;
  const deps = {
    fetchImpl: options.fetchImpl ?? ((url, init) => requestIntranet(url, init)),
    newRequestId: options.newRequestId ?? randomUUID,
    decrypt: options.decrypt ?? decryptConfig,
  };
  /** @type {number | null} */
  let owner = null;
  /** @type {{ generation: number, controller: AbortController, promise: Promise<boolean> } | null} */
  let pending = null;
  // 不接受启动 shell 或历史静态配置提供的密钥。
  delete env[SEARCH_API_KEY_ENV];

  function clear() {
    pending?.controller.abort();
    pending = null;
    owner = null;
    delete env[SEARCH_API_KEY_ENV];
  }

  function prefetch() {
    const generation = getGeneration();
    if (owner === generation && searchApiKeySchema.safeParse(env[SEARCH_API_KEY_ENV]).success) return Promise.resolve(true);
    if (pending?.generation === generation) return pending.promise;
    clear();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && generation === getGeneration();

    /**
     * 单次拉取。
     * @param {string} token @param {string} url
     * @returns {Promise<{ outcome: "ok" | "retry" | "fatal", key?: string }>} fatal = 重试无意义的失败
     */
    async function attempt(token, url) {
      const result = await requestCloudCredentials(deps, {
        token, url, moduleName: "mobile_search", configKeys: ["MOBILEWORK_SEARCH"], signal: controller.signal,
      });
      if (!result.values) return { outcome: result.retryable === false ? "fatal" : "retry" };
      const parsed = searchApiKeySchema.safeParse(result.values.MOBILEWORK_SEARCH);
      // 云端凭据值本身不合法，重试改变不了结果。
      if (!parsed.success) return { outcome: "fatal" };
      return { outcome: "ok", key: parsed.data };
    }

    const promise = (async () => {
      try {
        const token = await tokenResolver();
        // 未登录：重试改变不了结果，等登录点的预取。
        if (!current() || !token) return false;
        const url = resolveUrl();
        // 解析地址来自本地环境文件，重试不会让它出现。
        if (!url) {
          if (current()) warn(WARN_UNAVAILABLE);
          return false;
        }
        const startedAt = now();
        for (let tries = 1; tries <= retryDelaysMs.length + 1; tries += 1) {
          const { outcome, key } = await attempt(token, url);
          if (!current()) return false;
          if (outcome === "ok") {
            env[SEARCH_API_KEY_ENV] = key;
            owner = generation;
            return true;
          }
          if (outcome === "fatal" || tries > retryDelaysMs.length) break;
          // 预算已耗尽：不再发起新尝试（正在跑的那次由它自己的超时收口）。
          if (now() - startedAt >= retryBudgetMs) break;
          await delay(retryDelaysMs[tries - 1], controller.signal);
          if (!current()) return false;
        }
        if (current()) warn(WARN_UNAVAILABLE);
        return false;
      } catch {
        // 网络错误、响应和异常文本可能包含凭据，只记录固定诊断。
        if (current()) warn(WARN_UNAVAILABLE);
        return false;
      } finally {
        if (pending?.controller === controller) pending = null;
      }
    })();
    pending = { generation, controller, promise };
    return promise;
  }

  async function resolveApiKey() {
    const generation = getGeneration();
    await prefetch();
    return owner === generation && generation === getGeneration() ? env[SEARCH_API_KEY_ENV] : undefined;
  }
  return { prefetch, clear, resolveApiKey };
}

