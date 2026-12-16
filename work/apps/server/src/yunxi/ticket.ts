/**
 * 云犀单点 ticket 客户端：`GET {baseUrl}{apiPrefix}/sso/js/ticket?target=`。
 *
 * 按 target 内存缓存（进程内 Map，不落盘）+ TTL（默认 0 不缓存——实测
 * imeet/邮箱 ticket 均为一次性，见 config.ticketTtlMs）；接口 401 时清空
 * 全部缓存、强制重读登录态文件后重试一次（桌面端可能刚刷新 token），
 * 再 401 则抛 `auth_required`。
 */

import { loadYunxiConfig, type YunxiConfig } from "./config.js";
import { fetchJson, unwrapResponseResult, YunxiError } from "./http.js";
import { getYunxiSession, type SessionProvider } from "./session.js";

export type TicketClient = {
  getTicket(target: string): Promise<string>;
  /** 清空 ticket 缓存；传 target 只清对应项。 */
  invalidate(target?: string): void;
};

export type TicketClientDeps = {
  config?: YunxiConfig;
  fetch?: typeof fetch;
  sessionProvider?: SessionProvider;
  /** 覆盖缓存 TTL（毫秒），测试用；缺省取 config.ticketTtlMs。 */
  ttlMs?: number;
  now?: () => number;
};

// 单点 ticket 默认不缓存；仅明确允许复用的 target 才通过
// YUNXI_TICKET_TTL_MS 配置 TTL。
export function createTicketClient(deps: TicketClientDeps = {}): TicketClient {
  const config = deps.config ?? loadYunxiConfig();
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const sessionProvider = deps.sessionProvider ?? getYunxiSession;
  const ttlMs = deps.ttlMs ?? config.ticketTtlMs;
  const now = deps.now ?? (() => Date.now());
  const cache = new Map<string, { value: string; expiresAt: number }>();

  function invalidate(target?: string): void {
    if (target === undefined) cache.clear();
    else cache.delete(target);
  }

  async function requestTicket(target: string, forceSessionRefresh: boolean): Promise<string> {
    const session = await sessionProvider({ forceRefresh: forceSessionRefresh });
    if (!session) {
      throw new YunxiError("auth_required", "未登录或登录态已失效，请先在桌面端登录");
    }
    const url = `${config.baseUrl}${config.apiPrefix}/sso/js/ticket?target=${encodeURIComponent(target)}`;
    const payload = await fetchJson(
      fetchImpl,
      url,
      { headers: { Authorization: `Bearer ${session.token}` } },
      config.requestTimeoutMs,
    );
    const data = unwrapResponseResult(payload, "获取单点 ticket");
    if (typeof data !== "string" || !data.trim()) {
      throw new YunxiError("upstream_error", "获取单点 ticket 失败：响应缺少 ticket");
    }
    return data;
  }

  async function getTicket(target: string): Promise<string> {
    const hit = cache.get(target);
    if (hit && hit.expiresAt > now()) return hit.value;

    try {
      const value = await requestTicket(target, false);
      cache.set(target, { value, expiresAt: now() + ttlMs });
      return value;
    } catch (error) {
      if (!(error instanceof YunxiError) || error.status !== 401) throw error;
      // 401：登录态文件可能已被桌面端刷新，清缓存 + 强制重读后重试一次
      invalidate();
      const value = await requestTicket(target, true);
      cache.set(target, { value, expiresAt: now() + ttlMs });
      return value;
    }
  }

  return { getTicket, invalidate };
}
