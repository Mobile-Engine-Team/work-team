import { readScoped, writeScoped } from "../auth/mobilework-client";
import type { SkillOverrides } from "../shared/skill-enablement";
import { notifySkillRegistryChanged } from "../shared/skill-registry-events";
import { notifyScopedRegistryWritten } from "../shared/scoped-registry-storage-events";
import { mutateScopedRegistry } from "../shared/scoped-registry-mutation";
import { MOBILEWORK_SKILL_CREATOR_SKILL_ID } from "./mobilework-skill-creator-handoff";

const REGISTRY_PATH = "skills/registry.json";

export const MOBILEWORK_SKILL_CREATOR_ENABLE_EXPLANATION =
  "创建技能需要启用“MobileWork 技能创建器”。启用后会刷新技能注册表并重新加载当前工作空间，已有技能文件不会被删除。是否继续？";

export type MobileWorkSkillCreatorRuntimeDependencies = {
  runtimeEnabled: () => Promise<boolean>;
  confirmRuntimeEnable?: () => boolean | Promise<boolean>;
  enableRuntime: () => Promise<void>;
};

export function isMobileWorkSkillCreatorRegistryEntryEnabled(
  entry: SkillOverrides[string] | undefined,
): boolean {
  return entry?.enabled === true || (entry?.installed === true && entry.enabled !== false);
}

export async function isMobileWorkSkillCreatorRuntimeEnabled(
  accountId: string,
): Promise<boolean> {
  const registry = await readScoped<SkillOverrides>(
    accountId,
    REGISTRY_PATH,
    {},
  );
  return isMobileWorkSkillCreatorRegistryEntryEnabled(
    registry[MOBILEWORK_SKILL_CREATOR_SKILL_ID],
  );
}

export function confirmMobileWorkSkillCreatorRuntimeEnable(): boolean {
  return window.confirm(MOBILEWORK_SKILL_CREATOR_ENABLE_EXPLANATION);
}

export async function enableMobileWorkSkillCreatorRuntime(
  accountId: string,
): Promise<void> {
  await mutateScopedRegistry<SkillOverrides>({
    accountId,
    path: REGISTRY_PATH,
    initial: {},
    storage: {
      read: (targetAccountId, path, initial) => (
        readScoped<SkillOverrides>(targetAccountId, path, initial)
      ),
      write: (targetAccountId, path, registry) => (
        writeScoped(targetAccountId, path, registry)
      ),
    },
    mutate: (registry) => ({
      ...registry,
      [MOBILEWORK_SKILL_CREATOR_SKILL_ID]: {
        ...registry[MOBILEWORK_SKILL_CREATOR_SKILL_ID],
        enabled: true,
      },
    }),
  });
  notifyScopedRegistryWritten({ accountId, path: REGISTRY_PATH });
  await notifySkillRegistryChanged({ accountId });
}

export async function prepareMobileWorkSkillCreatorRuntime(
  dependencies: MobileWorkSkillCreatorRuntimeDependencies,
): Promise<boolean> {
  if (await dependencies.runtimeEnabled()) return true;
  if (
    dependencies.confirmRuntimeEnable
    && !(await dependencies.confirmRuntimeEnable())
  ) {
    return false;
  }
  await dependencies.enableRuntime();
  if (!(await dependencies.runtimeEnabled())) {
    throw new Error("MobileWork 技能创建器启用后读回失败。");
  }
  return true;
}
