/**
 * Seedance (A2A video generation) configuration — persisted per-account via the
 * scoped MobileWork store. The A2A base URL is operator-configurable because the
 * service address may change (per a2a-seedance.md). Mirrors asr-config.ts.
 */
import { readScoped, writeScoped } from "@/react-app/domains/auth/mobilework-client";

/**
 * Default A2A base URL (a2a-seedance.md §1). Override in 设置 → 系统设置.
 *
 * 环境分流与渲染层其他服务基址同模式：构建期 `VITE_MOBILEWORK_SEEDANCE_BASE`
 * 注入（同 mobilework-client.ts 的 `VITE_MOBILEWORK_GATEWAY_BASE`、assets-api.ts
 * 的 `VITE_MOBILEWORK_ASSETS_API_BASE`），未注入时回落公共服务地址。桌面端的
 * prod/uat 运行时分流（desktop env 文件 → 主进程派生）只覆盖主进程自己消费的
 * 地址；渲染层常量的既有分流机制就是构建期注入，不另造通道。
 */
const envSeedanceBase = import.meta.env.VITE_MOBILEWORK_SEEDANCE_BASE;
export const DEFAULT_SEEDANCE_BASE_URL =
  typeof envSeedanceBase === "string" && envSeedanceBase.trim()
    ? envSeedanceBase.trim().replace(/\/+$/, "")
    : "https://www.ailingxi.top:38443/engine-3";

const BASE_URL_KEY = "seedance/base-url";
const RATIO_KEY = "seedance/ratio";
const DURATION_KEY = "seedance/duration";
const STYLE_KEY = "seedance/style";
const RESOLUTION_KEY = "seedance/resolution";

export type SeedanceParams = {
  /** Aspect ratio, e.g. 16:9 / 9:16. */
  ratio: string;
  /** Per-episode duration in seconds. */
  duration: number;
  /** Visual style, e.g. 动漫风格电影感. */
  style: string;
  /** Resolution: 480p / 720p. */
  resolution: string;
};

export type SeedanceConfig = {
  baseUrl: string;
} & SeedanceParams;

export const DEFAULT_SEEDANCE_PARAMS: SeedanceParams = {
  ratio: "16:9",
  duration: 15,
  style: "动漫风格电影感",
  resolution: "720p",
};

export async function readSeedanceConfig(accountId: string): Promise<SeedanceConfig> {
  const [baseUrl, ratio, duration, style, resolution] = await Promise.all([
    readScoped<string>(accountId, BASE_URL_KEY, DEFAULT_SEEDANCE_BASE_URL),
    readScoped<string>(accountId, RATIO_KEY, DEFAULT_SEEDANCE_PARAMS.ratio),
    readScoped<number>(accountId, DURATION_KEY, DEFAULT_SEEDANCE_PARAMS.duration),
    readScoped<string>(accountId, STYLE_KEY, DEFAULT_SEEDANCE_PARAMS.style),
    readScoped<string>(accountId, RESOLUTION_KEY, DEFAULT_SEEDANCE_PARAMS.resolution),
  ]);
  return {
    baseUrl: (baseUrl ?? "").trim() || DEFAULT_SEEDANCE_BASE_URL,
    ratio: ratio || DEFAULT_SEEDANCE_PARAMS.ratio,
    duration: typeof duration === "number" && duration > 0 ? duration : DEFAULT_SEEDANCE_PARAMS.duration,
    style: style || DEFAULT_SEEDANCE_PARAMS.style,
    resolution: resolution || DEFAULT_SEEDANCE_PARAMS.resolution,
  };
}

export async function writeSeedanceBaseUrl(accountId: string, baseUrl: string): Promise<void> {
  await writeScoped(accountId, BASE_URL_KEY, baseUrl.trim());
}

export async function writeSeedanceParams(
  accountId: string,
  params: Partial<SeedanceParams>,
): Promise<void> {
  const writes: Promise<void>[] = [];
  if (params.ratio !== undefined) writes.push(writeScoped(accountId, RATIO_KEY, params.ratio));
  if (params.duration !== undefined) writes.push(writeScoped(accountId, DURATION_KEY, params.duration));
  if (params.style !== undefined) writes.push(writeScoped(accountId, STYLE_KEY, params.style));
  if (params.resolution !== undefined)
    writes.push(writeScoped(accountId, RESOLUTION_KEY, params.resolution));
  await Promise.all(writes);
}

/** A base URL is usable when it has an http(s) scheme and a host. */
export function isSeedanceConfigured(baseUrl: string): boolean {
  const v = (baseUrl ?? "").trim();
  if (!/^https?:\/\//i.test(v)) return false;
  try {
    return Boolean(new URL(v).hostname);
  } catch {
    return false;
  }
}
