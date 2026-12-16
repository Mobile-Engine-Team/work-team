/**
 * 云犀用户档案：`GET {baseUrl}{apiPrefix}/gm/user/mw/info`（Bearer JWT）。
 *
 * 返回当前登录用户的档案（realName / orgName 完整组织路径 / 脱敏的
 * email/phoneNumber / roleNames 等），供 MCP list_connections 富化与事项
 * 汇聚评分 enrich_ctx 使用。注意上游对 userName/email/phoneNumber 做了
 * 脱敏，orgName 为完整路径。
 *
 * 缓存跟随 session：token 不变且未过 TTL（默认 10 分钟）直接用缓存；token
 * 变化（桌面端刷新登录态）或未登录立即失效重取；请求失败不缓存（下次重试）。
 */

import { z } from "zod";
import { loadYunxiConfig, type YunxiConfig } from "./config.js";
import { fetchJson, unwrapResponseResult } from "./http.js";
import { getYunxiSession, type SessionProvider } from "./session.js";

export type YunxiUserProfile = {
  userId: string;
  realName?: string;
  /** 完整组织路径（如 "中国移动集团公司/XX部"）。 */
  orgName?: string;
  /** 上游脱敏后的邮箱。 */
  email?: string;
  /** 上游脱敏后的手机号。 */
  phoneNumber?: string;
  roleNames?: string[];
};

export type YunxiUserProfileProvider = (options?: { forceRefresh?: boolean }) => Promise<YunxiUserProfile | null>;

export type YunxiUserProfileDeps = {
  config?: YunxiConfig;
  fetch?: typeof fetch;
  sessionProvider?: SessionProvider;
  /** 覆盖缓存 TTL（毫秒），测试用；缺省 10 分钟。 */
  ttlMs?: number;
  now?: () => number;
};

const DEFAULT_TTL_MS = 10 * 60_000;

const profileDataSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  realName: z.string().optional(),
  orgName: z.string().optional(),
  email: z.string().optional(),
  phoneNumber: z.string().optional(),
  roleNames: z.array(z.string()).optional(),
});

export function createYunxiUserProfileProvider(deps: YunxiUserProfileDeps = {}): YunxiUserProfileProvider {
  const config = deps.config ?? loadYunxiConfig();
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const sessionProvider = deps.sessionProvider ?? getYunxiSession;
  const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  const now = deps.now ?? (() => Date.now());
  let cached: { token: string; profile: YunxiUserProfile; expiresAt: number } | null = null;

  return async ({ forceRefresh } = {}) => {
    const session = await sessionProvider();
    if (!session) {
      cached = null;
      return null;
    }
    if (!forceRefresh && cached && cached.token === session.token && cached.expiresAt > now()) {
      return cached.profile;
    }
    try {
      const payload = await fetchJson(
        fetchImpl,
        `${config.baseUrl}${config.apiPrefix}/gm/user/mw/info`,
        { headers: { Authorization: `Bearer ${session.token}` } },
        config.requestTimeoutMs,
        { operation: "auth.userinfo" },
      );
      const data = unwrapResponseResult(payload, "获取用户档案");
      const parsed = profileDataSchema.safeParse(data);
      if (!parsed.success) return null;
      const d = parsed.data;
      const profile: YunxiUserProfile = {
        userId: String(d.id),
        ...(d.realName ? { realName: d.realName } : {}),
        ...(d.orgName ? { orgName: d.orgName } : {}),
        ...(d.email ? { email: d.email } : {}),
        ...(d.phoneNumber ? { phoneNumber: d.phoneNumber } : {}),
        ...(d.roleNames && d.roleNames.length > 0 ? { roleNames: d.roleNames } : {}),
      };
      cached = { token: session.token, profile, expiresAt: now() + ttlMs };
      return profile;
    } catch {
      // 未登录态失效/网络/上游失败：返回 null，不缓存（下次重试）。
      return null;
    }
  };
}

/** 进程级默认档案提供者（MCP / 汇聚缺省使用，测试注入替身）。 */
export const getYunxiUserProfile: YunxiUserProfileProvider = createYunxiUserProfileProvider();
