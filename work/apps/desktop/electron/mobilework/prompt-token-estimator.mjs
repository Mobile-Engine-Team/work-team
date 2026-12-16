/** prompt 低于 1k token 的样本噪声大(系统提示/JSON 开销占比不稳),不进校准。 */
const PREFLIGHT_MIN_PROMPT_TOKENS = 1_000;
/** 文本不可能的字节/ token 比,防异常 usage 帧毒化校准(CJK ~2-3,ASCII ~4-6)。 */
const PREFLIGHT_RATIO_BOUNDS = [0.5, 64];

/** modelId(lower) → 观测到的最小「请求体字节 ÷ 网关实报 prompt_tokens」。
 *  网关 tokenizer 就是真值,用它的产出反推比值比任何本地估算器都准。取最小值
 *  (= 每 token 占字节最少 = 估 token 最多)是保守方向:只会早压缩,不会放行
 *  真超窗请求。进程重启即清空 → fail-open,由引擎压缩与网关兜底。 */
const promptBytesPerToken = new Map();

export function recordPromptCalibration(modelId, requestBytes, promptTokens) {
  const key = String(modelId ?? "").trim().toLowerCase();
  if (!key) return;
  if (!Number.isFinite(requestBytes) || requestBytes <= 0) return;
  if (!Number.isFinite(promptTokens) || promptTokens < PREFLIGHT_MIN_PROMPT_TOKENS) return;
  const ratio = requestBytes / promptTokens;
  if (ratio < PREFLIGHT_RATIO_BOUNDS[0] || ratio > PREFLIGHT_RATIO_BOUNDS[1]) return;
  const prev = promptBytesPerToken.get(key);
  if (prev === undefined || ratio < prev) promptBytesPerToken.set(key, ratio);
}


/** 展示与预检共用校准；无样本时由调用方决定是否使用基础估算。 */
export function estimatePromptTokens(modelId, requestBytes) {
  const ratio = promptBytesPerToken.get(String(modelId ?? "").trim().toLowerCase());
  return ratio === undefined ? null : { tokens: Math.ceil(requestBytes / ratio), ratio };
}

export function clearPromptCalibration() { promptBytesPerToken.clear(); }
