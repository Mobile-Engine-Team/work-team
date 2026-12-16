/**
 * 官方（内部）模型 provider 判定——数据上报的 `modelSource` 与积分结算/展示共用的
 * 唯一谓词。判定对象是引擎消息的 `providerID`，判定集合与优先级三端同源：
 *
 * 1. env 显式覆盖（`MW_INNER_PROVIDER_IDS`，逗号分隔，条目支持 `前缀*` 通配，
 *    历史配置里有 `moma-jiutian-*` 形态）；
 * 2. 官方目录派生集合（桌面 `officialModelProviderIds()` 落盘交接文件，插件逐轮读；
 *    渲染层经 IPC 拿同一份派生结果）；
 * 3. 兜底（auto 直连与 auto 目标两个 provider）。
 *
 * 覆盖语义与上报插件保持一致：env 非空时**整体替换**目录集合（不是并集），
 * 目录派生失败时保留上一份可用集合，都拿不到才落兜底——绝不能把「读不到」
 * 读成「没有官方模型」。
 */
import { AUTO_PROVIDER_ID, AUTO_TARGET_PROVIDER_ID } from "./constants.mjs";

/**
 * 官方模型交接文件不可用时的兜底判定集合：内置的智能推荐入口与它的固定路由目标。
 *
 * 目录拉不到时，桌面投影里只剩这两个官方 provider（localMomaFallback + 由它派生
 * 的 defaultModels），其余官方模型在引擎里根本不存在，也就产生不了上报。所以这
 * 不是又一张会漂移的枚举表，而是兜底契约本身的推论。
 */
export const FALLBACK_INNER_PROVIDER_IDS = [AUTO_PROVIDER_ID, AUTO_TARGET_PROVIDER_ID];

/**
 * 把逗号分隔的 env 值解析成 id 列表：逐项 trim、丢弃空项。非法/缺失输入返回 `[]`，
 * 由 {@link resolveInnerProviderIds} 的优先级决定是否落兜底。
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseProviderIdList(value) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * 按优先级解析判定集合：env 非空 > 目录派生非空 > 兜底。结果保证非空：目录
 * 拉空（派生失败或目录为空）时落兜底——投影里只剩兜底那两个官方 provider
 * （localMomaFallback + 由它派生的 defaultModels），语义正好吻合。
 *
 * @param {{ envIds?: readonly string[], catalogIds?: readonly string[], fallbackIds?: readonly string[] }} [inputs]
 * @returns {string[]}
 */
export function resolveInnerProviderIds(inputs = {}) {
  const env = normalizeIdList(inputs.envIds);
  if (env.length > 0) return env;
  const catalog = normalizeIdList(inputs.catalogIds);
  if (catalog.length > 0) return catalog;
  const fallback = normalizeIdList(inputs.fallbackIds ?? FALLBACK_INNER_PROVIDER_IDS);
  return fallback.length > 0 ? fallback : [...FALLBACK_INNER_PROVIDER_IDS];
}

/**
 * inner 判定：目录/env 条目支持 `前缀*` 通配，其余精确匹配。判定对象为空
 * （消息元数据缺失等）返回 false——调用方对「判定不了」应有自己的保守取向
 * （上报按 outer 记 modelSource；积分侧按 inner 保守展示），本函数只回答匹配。
 *
 * @param {unknown} providerId 引擎消息的 providerID
 * @param {readonly string[] | ReadonlySet<string>} innerIds 判定集合
 * @returns {boolean}
 */
export function matchInnerProviderId(providerId, innerIds) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id || !innerIds) return false;
  for (const entry of innerIds) {
    const candidate = typeof entry === "string" ? entry.trim() : "";
    if (!candidate) continue;
    if (candidate.endsWith("*")) {
      if (id.startsWith(candidate.slice(0, -1))) return true;
    } else if (candidate === id) {
      return true;
    }
  }
  return false;
}

/**
 * 判定集合归一化：接受数组或 `Set`。`officialModelProviderIds()` 返回的是 `Set`，
 * 只认 `Array.isArray` 会把它判成非法输入、整条目录集合静默失效（落到兜底），
 * 表现为带前缀的官方模型全被判成外部模型。
 *
 * @param {readonly string[] | ReadonlySet<string> | undefined} ids
 * @returns {string[]}
 */
function normalizeIdList(ids) {
  if (!ids || typeof ids === "string" || typeof ids[Symbol.iterator] !== "function") return [];
  return [...ids].map((id) => String(id ?? "").trim()).filter(Boolean);
}
