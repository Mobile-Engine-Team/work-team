import { randomUUID } from "node:crypto";
import { decryptConfig } from "@openwork/mobilework-auth/config-crypto";
import {
  MODEL_POLICY_DEFINITIONS,
  getModelPolicyDefinition,
  getModelPolicyParser,
} from "@openwork/types/model-policy-contract";
import { requestCloudCredentials } from "./cloud-credential-request.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";

/**
 * 失败后的静默重试节奏：首次失败再试 3 次，下标即第几次重试。
 *
 * 与 MAF 云端配置（`maf-credentials.mjs`）同构：登录预取与「发送前的补拉」共用这条
 * 链路，延迟取秒级而不是指数级——补拉发生在用户发送前的等待窗口里，不能让重试把它
 * 拖成几十秒。地址不可达、5xx、超时、解密/格式偶发失败等**可重试**失败才走这里；
 * 401/403/404、响应合同不合法、变量解析失败属确定性失败，由协议层/解析器判死，
 * 不空转 3 次。
 */
const RETRY_DELAYS_MS = Object.freeze([500, 1_000, 2_000]);

/**
 * 重试链的总预算（毫秒）。超预算不再**发起**新尝试，只等最后一次尝试自己的
 * 10s 超时收口——否则「网关黑洞」（连得上但永不响应）会把补拉卡到 4×10s。
 * 取 5s：连不上/秒回 5xx 这类快失败仍能跑满 3 次重试（延迟链共 3.5s），
 * 而黑洞场景实际只等一次超时。0 表示只拉一次（不重试）。
 */
const RETRY_BUDGET_MS = 5_000;

/**
 * 失败诊断：固定文案，只带策略 id。响应文本、异常 message 和 token 一律不进日志——
 * 云端响应里可能有凭据，异常里可能带请求细节。
 * @param {string} policyId
 */
function unavailableMessage(policyId) {
  return `[model-policy] ${policyId} 云端配置获取失败（已静默重试），下次发送或启动时重新拉取`;
}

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
 * 云端模型策略缓存工厂：启动/登录预取、失败后补拉、身份生命周期与按策略缓存都收敛
 * 在这里；新增策略只需在 `@openwork/types/model-policy-contract` 登记定义与解析器，
 * 本文件无需改动。
 *
 * 成功值只驻主进程内存，不落盘、不经 IPC 返回明文。失败不入缓存（下次发送或启动时
 * 重新拉取），`prefetch` 永不 reject：策略缺失只应让调用方回退内置行为，不能阻断
 * 启动或发送。
 *
 * @param {{
 *   tokenResolver: () => Promise<string>, getGeneration: () => number,
 *   resolveUrl: () => string | null,
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
 *   newRequestId?: () => string,
 *   decrypt?: (token: string, requestId: string, data: unknown) => Record<string, unknown>,
 *   warn?: (message: string) => void,
 *   retryDelaysMs?: readonly number[], retryBudgetMs?: number, now?: () => number,
 * }} options
 */
export function createCloudModelPolicies(options) {
  const { tokenResolver, getGeneration, resolveUrl } = options;
  const deps = {
    fetchImpl: options.fetchImpl ?? requestIntranet,
    newRequestId: options.newRequestId ?? randomUUID,
    decrypt: options.decrypt ?? decryptConfig,
  };
  const warn = options.warn ?? ((message) => console.warn(message));
  const retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const retryBudgetMs = options.retryBudgetMs ?? RETRY_BUDGET_MS;
  const now = options.now ?? Date.now;
  /** @type {Map<string, { generation: number, value: unknown }>} */
  const cache = new Map();
  /** @type {Map<string, { generation: number, controller: AbortController, promise: Promise<boolean> }>} */
  const pending = new Map();

  /**
   * 换号/登出：同步取消全部在途请求并清空缓存。
   *
   * 在途请求被 abort 后，`attempt` 的 `current()` 会失败，迟到的旧身份响应既不会写入
   * 缓存也不会被当成成功；缓存清空保证新身份第一次预取一定会重新拉取。
   */
  function clear() {
    for (const entry of pending.values()) entry.controller.abort();
    pending.clear();
    cache.clear();
  }

  /**
   * 预取一份策略。已缓存（当前身份）直接返回 true；同一身份的在途请求共享同一个
   * Promise；身份变化后的旧在途请求先 abort 再重新拉取。
   *
   * 返回 false 的场景：未知策略（不请求网络）、未登录、本地解析不出地址、重试后仍
   * 失败、确定性失败、拉取期间身份变化。任何失败都不缓存、不 throw。
   *
   * @param {string} policyId
   * @returns {Promise<boolean>}
   */
  function prefetch(policyId) {
    const definition = getModelPolicyDefinition(policyId);
    const parser = getModelPolicyParser(policyId);
    // 未在共享契约登记的 id 不是可拉取的云端变量，不请求网络。
    if (!definition || !parser) return Promise.resolve(false);
    const generation = getGeneration();
    const cached = cache.get(policyId);
    if (cached?.generation === generation) return Promise.resolve(true);
    // 旧身份的缓存不参与本次拉取；迟到响应会在 attempt 里被 current() 拦掉。
    if (cached) cache.delete(policyId);
    const inflight = pending.get(policyId);
    if (inflight?.generation === generation) return inflight.promise;
    if (inflight) {
      inflight.controller.abort();
      pending.delete(policyId);
    }
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && generation === getGeneration();

    /**
     * 单次拉取。
     * @param {string} token @param {string} url
     * @returns {Promise<"ok" | "retry" | "fatal" | "aborted">} fatal = 重试无意义的失败
     */
    async function attempt(token, url) {
      const result = await requestCloudCredentials(deps, {
        token, url, moduleName: definition.moduleName, configKeys: definition.configKeys,
        signal: controller.signal,
      });
      if (!current()) return "aborted";
      if (!result.values) return result.retryable === false ? "fatal" : "retry";
      const value = parser(result.values);
      // 云端变量本身不合法：重试改变不了结果，也不缓存（调用方回退内置行为）。
      if (value === null || value === undefined) return "fatal";
      // 回填前再确认身份：pull 期间换号不得把旧响应写进新身份的缓存。
      if (!current()) return "aborted";
      cache.set(policyId, { generation, value });
      return "ok";
    }

    const promise = Promise.resolve().then(async () => {
      try {
        const token = await tokenResolver();
        // 未登录：重试改变不了结果，等登录点的预取。
        if (!current() || !token) return false;
        const url = resolveUrl();
        // 解析地址来自本地环境文件，重试不会让它出现。
        if (!url) {
          if (current()) warn(unavailableMessage(policyId));
          return false;
        }
        const startedAt = now();
        for (let tries = 1; tries <= retryDelaysMs.length + 1; tries += 1) {
          const outcome = await attempt(token, url);
          if (!current() || outcome === "aborted") return false;
          if (outcome === "ok") return true;
          if (outcome === "fatal" || tries > retryDelaysMs.length) break;
          // 预算已耗尽：不再发起新尝试（正在跑的那次由它自己的超时收口）。
          if (now() - startedAt >= retryBudgetMs) break;
          await delay(retryDelaysMs[tries - 1], controller.signal);
          if (!current()) return false;
        }
        if (current()) warn(unavailableMessage(policyId));
        return false;
      } catch {
        // 网络错误、响应和异常文本可能包含凭据，只记录固定诊断。
        if (current()) warn(unavailableMessage(policyId));
        return false;
      } finally {
        if (pending.get(policyId)?.controller === controller) pending.delete(policyId);
      }
    });
    pending.set(policyId, { generation, controller, promise });
    return promise;
  }

  /**
   * 预取全部已登记策略（启动恢复登录态、登录成功时调用），与搜索/MAF 预取并行。
   * 已缓存或同身份在途的策略会被 `prefetch` 去重，不重复出网。
   * @returns {Promise<boolean[]>} 每份策略是否已缓存（调用方通常不 await）
   */
  function prefetchAll() {
    return Promise.all(Object.keys(MODEL_POLICY_DEFINITIONS).map((policyId) => prefetch(policyId)));
  }

  /**
   * 读取已缓存的解析值，绝不触发网络。无缓存、身份已变化或未知策略返回 null
   * （模型代理据此回退内置清单）。
   * @param {string} policyId
   * @returns {unknown | null}
   */
  function peek(policyId) {
    const cached = cache.get(policyId);
    if (!cached || cached.generation !== getGeneration()) return null;
    return cached.value;
  }

  return { prefetch, prefetchAll, peek, clear };
}
