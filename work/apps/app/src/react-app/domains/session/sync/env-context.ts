import type { OpenworkServerClient } from "../../../../app/lib/openwork-server";
import { readOpenworkEnvPendingChanges } from "../../../../app/lib/openwork-env-runtime";

const DEFAULT_CACHE_KEY = "__openwork_env_default__";
const MAX_CONTEXT_CACHE_ENTRIES = 100;

const envSystemContextCache = new Map<string, string | undefined>();

export function clearOpenworkEnvSystemContextCache(): void {
  envSystemContextCache.clear();
}

function normalizeEnvKeys(keys: string[]): string[] {
  return Array.from(
    new Set(
      keys.flatMap((key) => {
        const trimmed = key.trim();
        return /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed) ? [trimmed] : [];
      }),
    ),
  ).sort((a, b) => a.localeCompare(b));
}

export async function buildOpenworkEnvSystemContext(
  client: OpenworkServerClient | null,
  options: {
    cacheKey?: string;
    runtimeKey?: string | null;
    readPendingChanges?: () => boolean;
  } = {},
): Promise<string | undefined> {
  if (!client) return undefined;
  const readPendingChanges = options.readPendingChanges ??
    (() => readOpenworkEnvPendingChanges(options.runtimeKey));
  const cacheKey = `${client.baseUrl}:${options.cacheKey ?? DEFAULT_CACHE_KEY}`;
  if (readPendingChanges()) {
    // 设置页有未保存改动时不再整段撤下，改回最后一次成功的清单兜底。该段只列变量名
    // （不列值），短暂过期的代价远低于整段消失造成的 system 抖动（KV 前缀缓存击穿）。
    // 保存/删除变量时调用方会 clearOpenworkEnvSystemContextCache() 即时失效，不受影响。
    return envSystemContextCache.has(cacheKey) ? envSystemContextCache.get(cacheKey) : undefined;
  }

  if (envSystemContextCache.has(cacheKey)) {
    return envSystemContextCache.get(cacheKey);
  }

  try {
    const response = await client.listUserEnvKeys();
    const keys = normalizeEnvKeys(response.keys ?? []);
    if (keys.length === 0) {
      rememberEnvSystemContext(cacheKey, undefined);
      return undefined;
    }

    const keyList = keys.map((key) => `- ${key}`).join("\n");

    const context = [
      "MobileWork 已配置的环境变量：",
      keyList,
      "这里只列出变量名，取值是机密。需要时按名引用它们。",
    ].join("\n");
    rememberEnvSystemContext(cacheKey, context);
    return context;
  } catch {
    return undefined;
  }
}

function rememberEnvSystemContext(cacheKey: string, context: string | undefined): void {
  if (envSystemContextCache.size >= MAX_CONTEXT_CACHE_ENTRIES && !envSystemContextCache.has(cacheKey)) {
    const firstKey = envSystemContextCache.keys().next().value;
    if (firstKey) envSystemContextCache.delete(firstKey);
  }
  envSystemContextCache.set(cacheKey, context);
}
