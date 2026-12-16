// ---------------------------------------------------------------------------
// 非官方/旧路由上下文窗口表。官方模型以当前目录的输入、输出配额为唯一事实源。
// 从 engine.mjs 原样抽出(engine.mjs 不能反向 import model-proxy.mjs,窗口表
// 要给代理用就必须独立成模块;数字与注释未随迁移改动)。
// ---------------------------------------------------------------------------
import { AUTO_MODEL_ID, AUTO_TARGET_MODEL_ID } from "@openwork/mobilework-paths/constants";
import { DEFAULT_CONTEXT_LIMIT, LOCAL_CODING_AUTO_LIMIT } from "./model-token-defaults.mjs";

/**
 * 非官方/旧路由窗口表 —— 按 **modelId** 声明。官方 Provider 不查本表。
 *
 * 为什么必须独立于通道分支:窗口是模型自身的属性。同一个 glm-5 无论从哪条通道接入,
 * 都必须解析到同一条目。这张表最初(#371bc87)被写在
 * `isTencentTokenHubUrl()` 守卫**里面**,等于把「模型属性」绑成了「host 条件下的
 * 能力」;后来 #69770e1 要给网关/聚智的 glm-5 加 reasoning,只能在守卫**之前**插一个
 * 早退分支,于是网关侧的 glm-5 再也走不到查表那一步 —— 同一个模型,两条通道两个窗口。
 * 查表因此必须发生在任何通道分支之外。
 *
 * 只收**有厂商文档依据**的值。没有依据的一律走 DEFAULT_CONTEXT_LIMIT,不要凭印象填。
 * 条目可以只声明 `context`:输出上限没有依据时留空、由兜底值补,不要为了凑齐字段猜。
 *
 * 网关侧规格(2026-09)可与厂商官方文档不同，内置模型以实际部署规格为准：
 * 内置模型全部经网关接入,条目以网关规格为准;厂商官方值留档在各自条目注释里。
 *
 * 刻意低报的唯一合法场景:网关按「prompt + max_tokens ≤ 真实窗口」拒载,超窗请求
 * 表现为 200 + 零字节空流(2026-09-04 事故)。压缩触发线是 0.8 × 声明窗口,若 0.8 × 真实
 * 窗口 > 真实窗口 − 输出上限,触发线与网关包络之间就存在死区。此时声明值取
 * (真实窗口 − 输出上限) / 0.8 向下取整,真实窗口留档在条目注释里(见 dsv4 / moma-auto)。
 */
const MODEL_CONTEXT_LIMITS = new Map([
  // 聚智实际部署规格(2026-09):glm-5 总窗口 196K、输出上限 32K。
  ["glm-5", { context: 200_704, output: 32_768 }],
  // 聚智 vLLM 实际部署规格(2026-09):GLM5.2-W4A8 总窗口 200K、输出上限 32K。
  ["glm5.2-w4a8", { context: 204_800, output: 32_768 }],
  // 腾讯 TokenHub 文档值(#371bc87);网关侧未开放这些条目,沿用 TokenHub 真值。
  ["glm-5.1", { context: 204_800, output: 131_072 }],
  ["glm-5.2", { context: 1_048_576, output: 131_072 }],
  ["glm-5-turbo", { context: 204_800, output: 131_072 }],
  // 网关侧规格(2026-09):真实窗口 132k、输出上限 32k。声明 125k 是刻意的低报:
  // 网关按 prompt+max_tokens ≤ 132k 拒载且拒载形态是 200 空流(2026-09-04 事故实测
  // 102.2k prompt 通过、~104k 被拒),0.8×125k=100k 触发线恰好压进有效包络
  // 132k−32k=100k;声明真值 132k 会让触发线(105.6k)落进死区、渐进增长也会撞死。
  // 自动目标使用自己的窗口条目，见 AUTO_TARGET_MODEL_ID。
  ["dsv4", { context: 125_000, output: 32_000 }],
  // 网关侧规格(2026-09):MoMA 路由 moma/dsv4 是独立于聚智 dsv4 的 provider,上下文 256k、输出上限 32k。
  ["moma/dsv4", { context: 256_000, output: 32_000 }],
  // 网关侧规格(2026-09):MoMA glm52-w4a8(GLM-5.2 的 W4A8 量化路由)上下文 200k、输出上限 32k。
  ["moma/glm52-w4a8", { context: 200_000, output: 32_000 }],
  // Official providers bypass this table. A legacy/non-official Auto route
  // still needs a window, derived from the same local fallback quotas.
  [AUTO_TARGET_MODEL_ID, {
    context: LOCAL_CODING_AUTO_LIMIT.input + LOCAL_CODING_AUTO_LIMIT.output,
    output: LOCAL_CODING_AUTO_LIMIT.output,
  }],
  // Legacy direct selections retain their known window.
  ["moma/auto", { context: 125_000, output: 32_000 }],
]);

/**
 * 窗口未知的模型的兜底值。
 *
 * 为什么必须有:opencode 的自动压缩判定(`Qe()`)第二道门是
 * `if (model.limit.context === 0) return false`,而 limit 的解析链是
 * 「配置 ?? models.dev 目录 ?? 0」。自建 OpenAI 兼容 provider(MoMA 九天 / 聚智)
 * 既不在 models.dev 公共目录里,投影时又不写 limit —— 两边都取不到 → context 恒为 0
 * → **预防性压缩从未触发**,只剩撞上游超限后的被动压缩(见 P0 的 ContextOverflow 路径)。
 *
 * 未配置且没有已知规格时，统一使用 256K 上下文、32K 输出，避免用户留空后过早压缩。
 * 用户填写的上限和已知模型规格优先于兜底；兜底不代表服务商实际支持的容量。
 *
 * TODO(2026-08-04): 待确认真实窗口的模型 —— jiutian-lan-{8b,35b,236b}、
 * jiutian-{code,math}-8b、deepseek-r1、deepseek-v3。拿到网关侧规格后逐个补表。
 *
 * 值本体定义在 model-token-defaults.mjs(远程模型目录解析与引擎投影共用),此处引用。
 */

function modelLimitKey(modelId) {
  const normalized = String(modelId ?? "").trim().toLowerCase();
  if (normalized === "glm-5-0") return "glm-5";
  if (normalized === "glm-5-1") return "glm-5.1";
  // 「智能推荐」(`mw-auto/auto`) 是引擎可见的模型身份,请求由签名代理在转发前改写为
  // AUTO_TARGET_MODEL_ID(见 store.buildAutoModel / model-proxy.rewriteAutoRequestBody)。
  // 窗口是**上游模型**的属性,所以派生到 target 查表,而不是给 auto 另写一份数字 ——
  // 否则换 target 时会漏改一处。这也是本次修复的根因:auto 查不到表 → 走 65536 兜底,
  // 压缩在真实窗口的一半就触发,每次压缩都损失一代摘要信息。
  if (normalized === AUTO_MODEL_ID) return String(AUTO_TARGET_MODEL_ID).trim().toLowerCase();
  return normalized;
}

/**
 * 压缩触发线占窗口的比例。
 *
 * 取 0.8 与 DeepSeek Harness 的 `thresholdRatio` 默认值一致(见 `上下文压缩策略.md`
 * §默认配置)。留出的两成不是浪费:它要同时容纳本轮输出、以及 opencode 用字符数估算
 * (`estimate = len/4`)对中文的系统性低估(实测约 1.5 倍)。
 *
 * 曾经的做法是 `input = context`,即触发线 = 窗口 − reserved,对 output 小的模型
 * 逼近窗口 95%,只能靠撞上游超限后的被动压缩兜底 —— 每次都白费一次请求。
 */
const COMPACTION_THRESHOLD_RATIO = 0.8;
export const PREFLIGHT_MARGIN_TOKENS = 2_000;

/**
 * 投影给 opencode 的 limit 三元组。
 *
 * `input` 显式声明,是为了让压缩阈值走 opencode 的另一条分支:
 *   有 input → `input - (compaction.reserved ?? min(20000, maxOutput))`
 *   无 input → `context - maxOutputTokens(...)`   ← 扣满**理论最大输出**
 * 后者对 output 大的模型极度悲观(glm-5: 204800-131072 = 73728,白扔 130K 窗口),
 * 而且让 `compaction.reserved` 这个旋钮完全失效 —— reserved 只在 input 分支被使用。
 *
 * 为什么把 0.8 折进 `input` 而不是写全局 `compaction.reserved`:reserved 是**单一全局值**
 * (opencode 没有 DeepSeek Harness 的 `modelPolicies` 分模型能力),同一个数字要同时服务
 * 162k 与 65k 的模型必然对一头不合适。`input` 是按模型投影的,把比例折进它就等于拿到了
 * 分模型的触发线,且不新增旋钮。`limit.input` 在引擎里只有 `tr()` 一处消费(#97d7adf9
 * 已核实),声明成派生值不会有其他副作用;`limit.context` 仍是窗口真值。
 *
 * 精度边界:实际 reserved = `min(20000, maxOutputTokens(model, outputTokenMax))`,
 * 其中 `outputTokenMax` 是引擎运行时上限,可能小于我们声明的 output。此时实际触发线落在
 * `[0.8×context, 0.8×context + reserved]` 区间内(偏晚一点),方向安全,不再额外补偿。
 */
function positiveTokenLimit(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function officialCatalogLimit(limit) {
  const input = positiveTokenLimit(limit?.input);
  const output = positiveTokenLimit(limit?.output);
  if (!input || !output || !Number.isSafeInteger(input + output)) return null;
  return { context: input + output, input, output };
}

export function resolveModelLimit(modelId, override, officialRemote = false) {
  const entry = MODEL_CONTEXT_LIMITS.get(modelLimitKey(modelId));
  // 用户声明的「输入上限」是窗口真值(context),不是压缩触发线 —— 触发线始终由
  // 全局 0.8 比例从窗口派生,与查表模型走同一条路(见上方 limit 三元组注释)。
  const official = officialRemote ? officialCatalogLimit(override) : null;
  const context = official?.context
    ?? positiveTokenLimit(override?.input) ?? entry?.context ?? DEFAULT_CONTEXT_LIMIT.context;
  const output = official?.output
    ?? positiveTokenLimit(override?.output) ?? entry?.output ?? DEFAULT_CONTEXT_LIMIT.output;
  // 与引擎 tr() 的 reserved 默认式同形,把它加回来,使 input − reserved 恰好落在比例线上;
  // 窗口放不下两成输出预留(小窗口 + 用户调大 output)时贴窗封顶,input 不越过窗口。
  const reserved = Math.min(20_000, output);
  const threshold = Math.min(
    Math.ceil(context * COMPACTION_THRESHOLD_RATIO),
    official ? Math.max(0, official.input - PREFLIGHT_MARGIN_TOKENS) : context,
  );
  const input = Math.min(threshold + reserved, context - 1);
  return { context, input, output };
}

export { modelLimitKey };
