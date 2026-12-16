import { readScoped, writeScoped } from "../auth/mobilework-client";
import { mutateScopedRegistry } from "./scoped-registry-mutation";
import { notifyScopedRegistryWritten } from "./scoped-registry-storage-events";
import type { SkillOverrides } from "./skill-enablement";
const REGISTRY_PATH = "skills/registry.json";

async function defaultReadRegistry(accountId: string): Promise<SkillOverrides> {
  return readScoped<SkillOverrides>(accountId, REGISTRY_PATH, {});
}

async function defaultWriteRegistry(accountId: string, registry: SkillOverrides): Promise<void> {
  await writeScoped(accountId, REGISTRY_PATH, registry);
  notifyScopedRegistryWritten({ accountId, path: REGISTRY_PATH });
}

/**
 * 把本次消息引用的技能显式标记为「已安装 + 已启用」。
 * 保留既有 custom/发布等其余字段；重复写同样的值时 shouldWrite 会跳过落盘。
 */
export async function ensureSkillsEnabledInRegistry(options: {
  accountId: string;
  skillIds: readonly string[];
  readRegistry?: (accountId: string) => Promise<SkillOverrides>;
  writeRegistry?: (accountId: string, registry: SkillOverrides) => Promise<void>;
}): Promise<void> {
  const ids = [...new Set(options.skillIds.filter((id) => typeof id === "string" && id))];
  if (!options.accountId || ids.length === 0) return;
  const readRegistry = options.readRegistry ?? defaultReadRegistry;
  const writeRegistry = options.writeRegistry ?? defaultWriteRegistry;
  await mutateScopedRegistry<SkillOverrides>({
    accountId: options.accountId,
    path: REGISTRY_PATH,
    initial: {},
    storage: {
      read: (accountId) => readRegistry(accountId),
      write: async (accountId, _path, registry) => {
        await writeRegistry(accountId, registry);
      },
    },
    mutate: (current) => {
      const next: SkillOverrides = { ...current };
      for (const id of ids) {
        const existing = next[id] ?? {};
        next[id] = {
          ...existing,
          enabled: true,
          installed: true,
          // installFailed 只在需要清除时写，缺席保持缺席：重复准备同一技能不落盘。
          ...(existing.installFailed === true ? { installFailed: false } : {}),
        };
      }
      return next;
    },
    shouldWrite: (current, next) => JSON.stringify(current) !== JSON.stringify(next),
  });
}
