/**
 * Den（旧云端控制平面）下线后的本地状态清理。
 *
 * 旧版本会把 Den 会话/控制平面地址/云模型促销状态写进 localStorage；Den 集成
 * 已整体删除，这些键不再有任何读取方。这里在应用启动时幂等删除，避免陈旧配置
 * 继续留在用户机器上。清理失败（例如隐私模式禁用 storage）不影响应用启动。
 */

const LEGACY_LOCAL_STORAGE_PREFIXES = [
  "openwork.den.",
  "openwork.openworkModelsPromo.",
] as const;

const LEGACY_LOCAL_STORAGE_KEYS = ["openwork.reloadAfterOrgOnboarding"] as const;

export function cleanupLegacyDenLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const staleKeys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key) continue;
      const matchesPrefix = LEGACY_LOCAL_STORAGE_PREFIXES.some((prefix) =>
        key.startsWith(prefix),
      );
      if (matchesPrefix || (LEGACY_LOCAL_STORAGE_KEYS as readonly string[]).includes(key)) {
        staleKeys.push(key);
      }
    }
    for (const key of staleKeys) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // localStorage 不可用：没有可清理的数据，保持启动。
  }
}
