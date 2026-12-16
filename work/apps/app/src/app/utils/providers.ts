import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";

const PINNED_PROVIDER_ORDER = ["openai", "anthropic"] as const;

/**
 * OpenWork Cloud-managed providers (the hosted "OpenWork Models" entry and its
 * per-key `lpr_*` variants). MobileWork is white-labeled, so these are always
 * hidden from the provider list — users bring their own keys / domestic models.
 *
 * 导出供「冷态派生已连接服务商」（`session-provider-state.ts`）复用同一剔除口径。
 */
export const isOpenWorkCloudProvider = (id: string) => {
  const normalized = id.trim().toLowerCase();
  return normalized === "openwork" || /^lpr_/.test(normalized);
};

/**
 * OpenCode Zen（引擎内置的 `opencode` provider）。MobileWork 白标不对外暴露上游引擎
 * 名,且默认模型已切到 juzhi-dsv4,故连接流程与模型列表都隐藏它。
 */
export const isOpencodeZenProvider = (id: string) => id.trim().toLowerCase() === "opencode";

/** Whether a persisted `providerID/modelID` value points at OpenCode Zen. */
export const isOpencodeZenModelValue = (value: string) => {
  const slash = value.indexOf("/");
  return slash > 0 && isOpencodeZenProvider(value.slice(0, slash));
};

/**
 * Allow-list of providers offered in the 「Connect providers」auth flow: 国内
 * 模型提供商 + OpenCode Zen（`opencode`）。MobileWork 是面向国内的白标产品，连接
 * 弹窗只暴露这些，其余 models.dev catalog 里的国外大厂（openai/anthropic/google/
 * openrouter/xai/… ）一律隐藏。新增国内 provider 时把其 models.dev id 加进来即可。
 */
const ALLOWED_AUTH_PROVIDER_IDS = new Set<string>([
  // OpenCode Zen（`opencode`）—— 已隐藏(白标 + 默认模型改用 juzhi-dsv4),见 isOpencodeZenProvider。
  "deepseek", // DeepSeek 深度求索
  "zhipuai", // 智谱 GLM
  "zai", // 智谱（z.ai 别名）
  "moonshotai", // 月之暗面 Kimi
  "moonshot", // Kimi（别名）
  "alibaba", // 阿里通义千问
  "qwen", // 通义千问（别名）
  "dashscope", // 阿里百炼/灵积（别名）
  "minimax", // MiniMax
  "baidu", // 百度文心
  "qianfan", // 百度千帆（别名）
  "tencent", // 腾讯混元
  "hunyuan", // 混元（别名）
  "bytedance", // 字节
  "doubao", // 豆包（别名）
  "volcengine", // 火山方舟（别名）
  "stepfun", // 阶跃星辰
  "siliconflow", // 硅基流动
  "01ai", // 零一万物
  "yi", // 零一万物（别名）
  "baichuan", // 百川智能
  "modelscope", // 魔搭
  "infini", // 无问芯穹（按需）
  // 各厂商独立的 Coding Plan（订阅制编程套餐）/ Token Plan（按量套餐）条目，
  // 在 models.dev catalog 里是与按量 API 分开的 provider id，需单独放行。
  "zhipuai-coding-plan", // 智谱 GLM Coding Plan
  "zai-coding-plan", // 智谱 Z.AI Coding Plan
  "kimi-for-coding", // 月之暗面 Kimi For Coding
  "alibaba-coding-plan", // 阿里通义 Coding Plan
  "alibaba-coding-plan-cn", // 阿里通义 Coding Plan（国内）
  "alibaba-token-plan", // 阿里通义 Token Plan
  "alibaba-token-plan-cn", // 阿里通义 Token Plan（国内）
  "minimax-coding-plan", // MiniMax Token Plan（minimax.io）
  "minimax-cn-coding-plan", // MiniMax Token Plan（minimaxi.com 国内）
  "tencent-coding-plan", // 腾讯混元 Coding Plan
  "tencent-tokenhub", // 腾讯混元 TokenHub（Token 套餐）
]);

/**
 * 「Connect providers」是否展示该 provider —— 命中国内白名单或 OpenCode Zen 才显示。
 * OpenWork 云托管（白标）始终隐藏。
 */
export const isAllowedAuthProvider = (id: string) => {
  const normalized = id.trim().toLowerCase();
  if (isOpenWorkCloudProvider(normalized)) return false;
  if (isOpencodeZenProvider(normalized)) return false;
  return ALLOWED_AUTH_PROVIDER_IDS.has(normalized);
};

export const providerPriorityRank = (id: string) => {
  const normalized = id.trim().toLowerCase();
  const index = PINNED_PROVIDER_ORDER.indexOf(
    normalized as (typeof PINNED_PROVIDER_ORDER)[number],
  );
  return index === -1 ? PINNED_PROVIDER_ORDER.length : index;
};

export const compareProviders = (
  a: { id: string; name?: string },
  b: { id: string; name?: string },
) => {
  const rankDiff = providerPriorityRank(a.id) - providerPriorityRank(b.id);
  if (rankDiff !== 0) return rankDiff;

  const aName = (a.name ?? a.id).trim();
  const bName = (b.name ?? b.id).trim();
  return aName.localeCompare(bName);
};

export const filterProviderList = (
  value: ProviderListResponse,
  disabledProviders: string[],
): ProviderListResponse => {
  const disabled = new Set(disabledProviders.flatMap((id) => {
    const trimmed = id.trim();
    return trimmed ? [trimmed] : [];
  }));
  // Always hide OpenWork Cloud providers (white-label) + OpenCode Zen, plus any disabled ids.
  const hidden = (id: string) => disabled.has(id) || isOpenWorkCloudProvider(id) || isOpencodeZenProvider(id);
  return {
    all: value.all.filter((provider) => !hidden(provider.id)),
    connected: value.connected.filter((id) => !hidden(id)),
    default: Object.fromEntries(
      Object.entries(value.default).filter(([id]) => !hidden(id)),
    ),
  };
};
