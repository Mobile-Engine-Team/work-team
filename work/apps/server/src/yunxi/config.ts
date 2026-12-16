/** 云犀统一认证的服务端配置（全部走 env，带默认值）。 */
export type YunxiConfig = {
  /** 云犀网关 base（UAT 默认 http://172.21.159.16:9070）。 */
  baseUrl: string;
  /** 网关路径前缀（默认 /mw2yunxi/rbacmgr/api）。 */
  apiPrefix: string;
  /** 单次上游请求超时（毫秒），默认 10s。 */
  requestTimeoutMs: number;
  /** 单点 ticket 本地缓存 TTL（毫秒），默认 0 不缓存。 */
  ticketTtlMs: number;
};

function envString(env: NodeJS.ProcessEnv, key: string): string {
  return String(env[key] ?? "").trim();
}

function envInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = envString(env, key);
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function loadYunxiConfig(env: NodeJS.ProcessEnv = process.env): YunxiConfig {
  return {
    baseUrl: envString(env, "YUNXI_BASE_URL") || "http://172.21.159.16:9070",
    apiPrefix: envString(env, "YUNXI_API_PREFIX") || "/mw2yunxi/rbacmgr/api",
    requestTimeoutMs: envInt(env, "YUNXI_TIMEOUT_MS", 10_000),
    ticketTtlMs: envInt(env, "YUNXI_TICKET_TTL_MS", 0),
  };
}
