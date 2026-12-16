/**
 * 云犀登录态来源：读桌面端写入的 `~/.mobilework/report-token.json`。
 *
 * 与 `reporting/token-resolver.ts` 同一文件、同一解耦模式（主进程写、服务端
 * 读）。文件结构兼容两种形态：
 *
 * - 现状：`{ "token": "<JWT>", "savedAt": ... }`
 * - Track A 目标：`{ "accessToken": ..., "userId": ..., "realName": ...,
 *   "oaAccount": ..., "staffCode": ... }`
 *
 * 读文件按 mtime 缓存；文件缺失/损坏 = 未登录（返回 null），不抛异常。
 */

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { mobileworkRoot, REPORT_TOKEN_FILE } from "@openwork/mobilework-paths";

export type YunxiSession = {
  /** 云犀 JWT（Authorization: Bearer 用）。 */
  token: string;
  userId: string;
  /** OA 账号，各业务系统所需的 UID。 */
  oaAccount: string;
  staffCode: string;
  realName: string;
};

/**
 * 登录态提供者。`forceRefresh` 跳过 mtime 缓存强制重读（ticket 接口 401 后
 * 桌面端可能已刷新文件，用于重试）。
 */
export type SessionProvider = (options?: { forceRefresh?: boolean }) => Promise<YunxiSession | null>;

const sessionFileSchema = z.looseObject({
  token: z.string().optional(),
  accessToken: z.string().optional(),
  userId: z.union([z.string(), z.number()]).optional(),
  realName: z.string().optional(),
  oaAccount: z.string().optional(),
  staffCode: z.string().optional(),
});

function resolveHome(env: NodeJS.ProcessEnv): string {
  return String(env.HOME ?? env.USERPROFILE ?? "").trim() || homedir();
}

/** 与 reporting/token-resolver.ts 相同的路径解析（env 可覆盖，便于测试）。 */
export function resolveSessionFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env.MOBILEWORK_REPORT_TOKEN_PATH ?? "").trim();
  if (override) return override;
  return join(mobileworkRoot(resolveHome(env)), REPORT_TOKEN_FILE);
}

function toSession(parsed: z.infer<typeof sessionFileSchema>): YunxiSession | null {
  const token = (parsed.accessToken ?? parsed.token ?? "").trim();
  if (!token) return null;
  return {
    token,
    userId: parsed.userId === undefined ? "" : String(parsed.userId),
    oaAccount: (parsed.oaAccount ?? "").trim(),
    staffCode: (parsed.staffCode ?? "").trim(),
    realName: (parsed.realName ?? "").trim(),
  };
}

export function createYunxiSessionProvider(
  options: { path?: string; env?: NodeJS.ProcessEnv } = {},
): SessionProvider {
  let cachedMtime = -1;
  let cachedSession: YunxiSession | null = null;

  return async ({ forceRefresh } = {}) => {
    const path = options.path ?? resolveSessionFilePath(options.env ?? process.env);
    let mtime: number;
    try {
      mtime = (await stat(path)).mtimeMs;
    } catch {
      cachedMtime = -1;
      cachedSession = null;
      return null;
    }
    if (!forceRefresh && mtime === cachedMtime) return cachedSession;

    let session: YunxiSession | null = null;
    try {
      const raw = await readFile(path, "utf8");
      const parsed = sessionFileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) session = toSession(parsed.data);
    } catch {
      session = null;
    }
    cachedMtime = mtime;
    cachedSession = session;
    return session;
  };
}

/** 进程级默认登录态提供者（executor 缺省使用，测试注入替身）。 */
export const getYunxiSession: SessionProvider = createYunxiSessionProvider();
