// 云端配置键与宿主审核入口的跨进程契约，不包含凭据或运行时状态。
export const MAF_MODERATE_PATH = "/maf/moderate";

/** 与总开关一起从 mobilework-maf 拉取，旧云端可以省略这四项。 */
export const MAF_SCREENING_CONFIG_KEYS = Object.freeze({
  input: "MAF_INPUT_ENABLED",
  streamOutput: "MAF_STREAM_OUTPUT_ENABLED",
  tool: "MAF_TOOL_ENABLED",
  output: "MAF_FINAL_OUTPUT_ENABLED",
});
export const MAF_OPTIONAL_CONFIG_KEYS = Object.freeze(Object.values(MAF_SCREENING_CONFIG_KEYS));
/** 云端必填：总开关 + 旁路检测接口的完整地址（当前为网关 `/maf/chat/completions`）。 */
export const MAF_CONFIG_KEYS = Object.freeze(["MAF_ENABLED", "MAF_URL", ...MAF_OPTIONAL_CONFIG_KEYS]);
/**
 * 已退役的云端凭据键：旁路检测改用登录后获取的 OIDC access token，不再从云端拉取。
 *
 * 仍参与环境边界剔除，只因为旧 `.env` / 旧启动环境可能残留这两个值；打包与子进程
 * 都不应再带出去。等确认存量配置不再出现它们后可删除（旧凭据不是可恢复的功能状态）。
 */
export const MAF_RETIRED_CONFIG_KEYS = Object.freeze(["MAF_APP_ID", "MAF_API_KEY"]);
export const DEFAULT_MAF_SCREENING = Object.freeze({ input: true, streamOutput: true, tool: true, output: true });

/** @param {Record<string, string>} values */
export function parseMafScreening(values) {
  const screening = { ...DEFAULT_MAF_SCREENING };
  for (const facet of Object.keys(screening)) {
    const raw = values[MAF_SCREENING_CONFIG_KEYS[facet]]?.toLowerCase();
    if (raw === undefined) continue;
    // 流式输出面已不再送检（旁路检测只有整段单轮语义）：该开关只为兼容旧云端协议保留，
    // 取值缺失或非法都不影响配置有效性；非 true/1 一律按关闭处理。
    if (facet === "streamOutput") {
      screening[facet] = raw === "true" || raw === "1";
      continue;
    }
    if (!["true", "false", "1", "0"].includes(raw)) return null;
    screening[facet] = raw === "true" || raw === "1";
  }
  return Object.freeze(screening);
}

/** @param {(name: string) => string | undefined} readEnv
 * @param {typeof DEFAULT_MAF_SCREENING} screening */
export function readMafFacets(readEnv, screening = DEFAULT_MAF_SCREENING) {
  /** @param {string} name */
  const enabled = (name) => {
    const raw = readEnv(name)?.trim().toLowerCase();
    return !raw || raw === "1" || raw === "true";
  };
  const { input, streamOutput: stream, tool, output } = screening;
  return {
    input: input && enabled("MAF_FACET_INPUT"),
    streamOutput: stream && enabled("MAF_FACET_OUTPUT"),
    reasoning: stream && enabled("MAF_FACET_REASONING"),
    tool: tool && enabled("MAF_FACET_TOOL"),
    toolOutput: tool && enabled("MAF_FACET_TOOL_OUTPUT"),
    output: output && enabled("MAF_FACET_OUTPUT"),
  };
}

/**
 * 宿主审核通道里「MAF 云端配置拉取不到」的机器可读原因码。
 *
 * `/maf/moderate` 失败时用它区分两类成因：`maf-config-unavailable` = 云端配置没拉到
 * （宿主已在拉取链路里静默重试过，引擎侧不该再退避重试，且要换一句面向用户的话术）；
 * 其他错误文本 = MAF 服务本身不可达。
 */
export const MAF_CONFIG_UNAVAILABLE_CODE = "maf-config-unavailable";

/** 云端配置与退役凭据键都不应进入子进程环境（模块级复用，避免每次 spawn 重建）。 */
const MAF_ENV_BOUNDARY_KEYS = new Set([...MAF_CONFIG_KEYS, ...MAF_RETIRED_CONFIG_KEYS]);

/** @param {Record<string, string | undefined>} env */
export function stripMafCloudEnv(env) {
  for (const key of Object.keys(env)) {
    if (MAF_ENV_BOUNDARY_KEYS.has(key.toUpperCase())) delete env[key];
  }
  return env;
}
