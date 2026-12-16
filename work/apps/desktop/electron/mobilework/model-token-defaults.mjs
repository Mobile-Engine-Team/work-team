// 自定义模型没有已知规格且未配置时的总上下文窗口与输出上限。
export const DEFAULT_CONTEXT_LIMIT = Object.freeze({ context: 262_144, output: 32_768 });

// 官方目录分别声明输入、输出配额：从同一默认总窗口中扣除输出，避免重复计算。
// 仅补齐云端缺失的字段，不覆盖云端明确返回的额度。
export const DEFAULT_OFFICIAL_MODEL_LIMIT = Object.freeze({
  input: DEFAULT_CONTEXT_LIMIT.context - DEFAULT_CONTEXT_LIMIT.output,
  output: DEFAULT_CONTEXT_LIMIT.output,
});

// 官方目录缺失输出，且新默认输出不小于输入配额时，沿用旧默认再按原规则校验。
export const LEGACY_OFFICIAL_OUTPUT_LIMIT = 8_192;

// Local coding-auto fallback when this process has no usable official catalog;
// its quota also supplies the legacy/non-official Auto route's static limit.
// The gateway's physical 204_800-token window keeps 8_192 tokens outside these quotas.
export const LOCAL_CODING_AUTO_LIMIT = Object.freeze({ input: 163_840, output: 32_768 });
