import { readScoped, writeScoped } from "../auth/mobilework-client";
import type { SkillOverrides } from "../shared/skill-enablement";
import { notifySkillRegistryChanged } from "../shared/skill-registry-events";
import { notifyScopedRegistryWritten } from "../shared/scoped-registry-storage-events";
import { mutateScopedRegistry } from "../shared/scoped-registry-mutation";
import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "./expert-manager-handoff";

const REGISTRY_PATH = "skills/registry.json";

export const EXPERT_MANAGER_ENABLE_EXPLANATION =
  "创建或修改专家需要临时启用“MobileWork 专家管理器”。启用后会刷新技能注册表并重新加载当前工作空间，专家文件不会被删除。是否继续？";

export const EXPERT_MANAGER_INSTALL_EXPLANATION =
  "创建或修改专家需要安装“MobileWork 专家管理器”。安装包已随 MobileWork 提供，无需联网下载。是否继续？";

export async function isExpertManagerRuntimeEnabled(
  accountId: string,
): Promise<boolean> {
  const registry = await readScoped<SkillOverrides>(
    accountId,
    REGISTRY_PATH,
    {},
  );
  const entry = registry[MOBILEWORK_EXPERT_MANAGER_SKILL_ID];
  return entry?.enabled === true || (entry?.installed === true && entry.enabled !== false);
}

export function confirmExpertManagerRuntimeEnable(): boolean {
  return window.confirm(EXPERT_MANAGER_ENABLE_EXPLANATION);
}

export function confirmExpertManagerInstall(): boolean {
  return window.confirm(EXPERT_MANAGER_INSTALL_EXPLANATION);
}

export async function enableExpertManagerRuntime(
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
      [MOBILEWORK_EXPERT_MANAGER_SKILL_ID]: {
        ...registry[MOBILEWORK_EXPERT_MANAGER_SKILL_ID],
        installed: true,
        enabled: true,
      },
    }),
  });
  notifyScopedRegistryWritten({ accountId, path: REGISTRY_PATH });
  await notifySkillRegistryChanged({ accountId });
}
