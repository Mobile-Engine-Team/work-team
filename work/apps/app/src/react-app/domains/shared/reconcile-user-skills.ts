import { RETIRED_MOBILEWORK_SKILL_IDS } from "@openwork/mobilework-paths/constants";
import type { OpenworkSkillItem } from "../../../app/lib/openwork-server";
import { readScoped, writeScoped } from "../auth/mobilework-client";
import { BUILTIN_SKILLS, type SkillPreset } from "./builtin-presets";
import type { SkillOverrides } from "./skill-enablement";
import type { ExpertSkillOriginMap } from "./skill-origin-marking";
import {
  isInternalRuntimeSkillId,
  isRequiredSystemSkillId,
} from "./internal-runtime-skills";
import {
  canonicalSkillId,
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
} from "./skill-id-aliases";
import { mutateScopedRegistry } from "./scoped-registry-mutation";
import { notifyScopedRegistryWritten } from "./scoped-registry-storage-events";

const REGISTRY_PATH = "skills/registry.json";
const RETIRED_SKILL_IDS = new Set<string>(RETIRED_MOBILEWORK_SKILL_IDS);

export type UserSkillSnapshot = Pick<OpenworkSkillItem, "name" | "description" | "path" | "scope">;

export type ReconcileClient = {
  listSkills: (workspaceId: string) => Promise<{ items: UserSkillSnapshot[] }>;
  setRuntimeSkills: (workspaceId: string, payload: { enabled: Record<string, boolean> }) => Promise<unknown>;
};

export type ReconcileUserSkillsOptions = {
  accountId: string;
  workspaceId: string;
  client: ReconcileClient;
  readRegistry?: (accountId: string) => Promise<SkillOverrides>;
  writeRegistry?: (accountId: string, registry: SkillOverrides) => Promise<void>;
  /** 三源专家技能清单（canonical id → 包标识），对账据此给专家包携带的技能补 expert 来源标记；缺省不补标。 */
  expertSkillOrigin?: ExpertSkillOriginMap;
};

export type ReconcileResult = {
  registry: SkillOverrides;
  registryChanged: boolean;
};

const builtinSkills = new Map(BUILTIN_SKILLS.map((skill) => [skill.id, skill]));
const runtimeQueues = new Map<string, Promise<void>>();

function isValidSkill(skill: UserSkillSnapshot): boolean {
  return skill.name.trim().length > 0 && skill.description.trim().length > 0;
}

function localSkillPreset(skill: UserSkillSnapshot, id: string): SkillPreset {
  return {
    id,
    name: id,
    description: skill.description.trim(),
    category: "本地技能",
    source: "本地安装",
    trustLevel: "third_party",
    allowedTools: [],
    defaultEnabled: true,
  };
}

/**
 * 对账侧的来源补标（打标体系见 skill-origin-marking；显式打标走 markSkillOrigin）：
 * - custom 已有 origin：不动（用户显式动作不被覆盖）；
 * - custom 带 assetId（商城安装的归属标记）：补 origin="market"；
 * - 命中三源专家清单：补 origin="expert"（originRef 有值才写）；
 * - 其余（agent 落盘/对账回填、无来源）保持缺省。
 * 回填的本地占位 custom 与已有 custom 都走这一个口径，market 优先于 expert
 * （商城安装是用户显式动作，与 markSkillOrigin 的优先级规则一致）。
 */
function reconcileSkillOriginCustom(
  id: string,
  custom: SkillPreset,
  expertSkillOrigin?: ExpertSkillOriginMap,
): SkillPreset {
  if (custom.origin) return custom;
  if (custom.assetId) return { ...custom, origin: "market" };
  const originRef = expertSkillOrigin?.get(canonicalSkillId(id));
  if (originRef === undefined) return custom;
  return { ...custom, origin: "expert", ...(originRef ? { originRef } : {}) };
}

/**
 * 存量脏数据迁移：旧版文件夹导入在 Windows 上把整个绝对路径当成注册表 key
 * （如 `C:\Users\me\my-skill`，磁盘技能 ID 实际是 basename `my-skill`）。
 * 把这类 key 的元数据搬到真实 ID 上（保留「上传导入」的 custom 标签，
 * 覆盖对账自动生成的「本地技能」占位），并删除坏 key。
 */
export function migratePathLikeSkillKeys(registry: SkillOverrides): SkillOverrides {
  const next: SkillOverrides = {};
  const pathEntries: Array<[string, SkillOverrides[string]]> = [];
  for (const [key, entry] of Object.entries(registry)) {
    if (/[\\/]/.test(key)) pathEntries.push([key, entry]);
    else next[key] = entry;
  }
  for (const [key, entry] of pathEntries) {
    const id = key.split(/[\\/]/).filter(Boolean).pop();
    if (!id || isInternalRuntimeSkillId(id)) continue;
    const existing = next[id];
    const custom = entry.custom
      ? { ...entry.custom, id, ...(entry.custom.name === key ? { name: id } : {}) }
      : undefined;
    next[id] = {
      ...entry,
      ...existing,
      ...(custom && (!existing?.custom || existing.custom.source === "本地安装") ? { custom } : {}),
    };
  }
  return next;
}

function canonicalMobileWorkSkillCreatorCustom(
  custom: SkillPreset | undefined,
): SkillPreset | undefined {
  if (!custom) return undefined;
  return {
    ...custom,
    id: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
    ...(LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.some((legacyId) => legacyId === custom.name)
      ? { name: MOBILEWORK_SKILL_CREATOR_SKILL_ID }
      : {}),
  };
}

export function migrateLegacyMobileWorkSkillCreatorRegistry(
  registry: SkillOverrides,
  canonicalInstalled: boolean,
): SkillOverrides {
  if (!canonicalInstalled) return registry;
  const next = { ...registry };
  const canonical = next[MOBILEWORK_SKILL_CREATOR_SKILL_ID];
  const legacyId = LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.find((id) => registry[id]);
  const legacy = legacyId ? registry[legacyId] : undefined;
  for (const id of LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS) {
    const legacy = next[id];
    if (legacy) next[id] = { ...legacy, enabled: false };
  }
  if (canonical) return next;
  if (!legacy) return next;
  next[MOBILEWORK_SKILL_CREATOR_SKILL_ID] = {
    ...legacy,
    ...(legacy.custom ? { custom: canonicalMobileWorkSkillCreatorCustom(legacy.custom) } : {}),
  };
  return next;
}

export function reconcileSkillRegistry(
  diskSkills: UserSkillSnapshot[],
  registry: SkillOverrides,
  expertSkillOrigin?: ExpertSkillOriginMap,
): SkillOverrides {
  registry = migratePathLikeSkillKeys(registry);
  const validSkills = new Map<string, UserSkillSnapshot>();
  for (const skill of diskSkills) {
    const id = skill.name.trim();
    if (RETIRED_SKILL_IDS.has(id) || !isValidSkill(skill) || validSkills.has(id)) continue;
    validSkills.set(id, skill);
  }
  const canonicalMobileWorkSkillCreatorInstalled = validSkills.has(MOBILEWORK_SKILL_CREATOR_SKILL_ID);
  registry = migrateLegacyMobileWorkSkillCreatorRegistry(
    registry,
    canonicalMobileWorkSkillCreatorInstalled,
  );

  const next: SkillOverrides = {};
  for (const [id, entry] of Object.entries(registry)) {
    if (RETIRED_SKILL_IDS.has(id)) continue;
    const diskSkill = validSkills.get(id);
    if (isInternalRuntimeSkillId(id)) {
      next[id] = {
        ...entry,
        installed: Boolean(diskSkill),
        enabled: entry.enabled !== false,
      };
      continue;
    }
    next[id] = diskSkill
      ? {
          ...entry,
          installed: true,
          // 内置必装系统技能始终强制启用，不受 registry 里的禁用状态影响
          enabled: isRequiredSystemSkillId(id) ? true : entry.enabled,
          ...(!entry.custom && !builtinSkills.has(id)
            // 回填本地占位快照时同步做来源补标（专家包携带的技能命中清单即打 expert）。
            ? { custom: reconcileSkillOriginCustom(id, localSkillPreset(diskSkill, id), expertSkillOrigin) }
            : entry.custom
              // 已有 custom 缺 origin 时补标（market/expert）；已有 origin 不动。
              ? { custom: reconcileSkillOriginCustom(id, entry.custom, expertSkillOrigin) }
              : {}),
        }
      : { ...entry, installed: false };
  }

  for (const [id, skill] of validSkills) {
    if (
      LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.some((legacyId) => legacyId === id)
      && canonicalMobileWorkSkillCreatorInstalled
    ) {
      continue;
    }
    const current = registry[id];
    if (current) continue;
    if (isInternalRuntimeSkillId(id)) {
      next[id] = { installed: true, enabled: true };
      continue;
    }
    const known = builtinSkills.get(id);
    next[id] = {
      installed: true,
      enabled: true,
      // 进入本机时间：agent 落盘/对话式创建的技能没有用户动作入口，只能在对账首次
      // 发现时打点（与市场安装/上传导入的动作完成时刻同字段、同用途——首页技能选择器
      // 排序）。只在新条目写一次；已有条目与历史无时间戳条目不回填、不覆盖。
      installedAt: Date.now(),
      // 新发现条目回填本地占位快照，并按专家清单补 expert 来源标记。
      ...(known ? {} : { custom: reconcileSkillOriginCustom(id, localSkillPreset(skill, id), expertSkillOrigin) }),
    };
  }
  return next;
}

function stableRegistryValue(registry: SkillOverrides): string {
  const sorted = Object.fromEntries(Object.entries(registry).sort(([left], [right]) => left.localeCompare(right)));
  return JSON.stringify(sorted);
}

function enabledSnapshot(diskSkills: UserSkillSnapshot[], registry: SkillOverrides): Record<string, boolean> {
  const enabled: Record<string, boolean> = {};
  const ids = new Set<string>();
  const canonicalMobileWorkSkillCreatorInstalled = diskSkills.some(
    (skill) => isValidSkill(skill) && skill.name.trim() === MOBILEWORK_SKILL_CREATOR_SKILL_ID,
  );
  for (const skill of diskSkills) {
    const id = skill.name.trim();
    if (RETIRED_SKILL_IDS.has(id) || !isValidSkill(skill) || ids.has(id)) continue;
    ids.add(id);
    enabled[id] = isRequiredSystemSkillId(id)
      ? true
      : canonicalMobileWorkSkillCreatorInstalled
        && LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.some((legacyId) => legacyId === id)
        ? false
        : registry[id]?.enabled !== false;
  }
  return Object.fromEntries(Object.entries(enabled).sort(([left], [right]) => left.localeCompare(right)));
}

let activeGeneration = 0;

async function defaultReadRegistry(accountId: string): Promise<SkillOverrides> {
  return readScoped(accountId, REGISTRY_PATH, {});
}

async function defaultWriteRegistry(accountId: string, registry: SkillOverrides): Promise<void> {
  await writeScoped(accountId, REGISTRY_PATH, registry);
}

function inRuntimeQueue<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
  const previous = runtimeQueues.get(workspaceId) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(() => undefined, () => undefined);
  runtimeQueues.set(workspaceId, settled);
  void settled.finally(() => {
    if (runtimeQueues.get(workspaceId) === settled) runtimeQueues.delete(workspaceId);
  });
  return result;
}

export async function reconcileUserSkills(options: ReconcileUserSkillsOptions): Promise<ReconcileResult> {
  const generation = ++activeGeneration;
  const readRegistry = options.readRegistry ?? defaultReadRegistry;
  const writeRegistry = options.writeRegistry ?? defaultWriteRegistry;
  let items: UserSkillSnapshot[] = [];
  const mutation = await mutateScopedRegistry({
    accountId: options.accountId,
    path: REGISTRY_PATH,
    initial: {},
    storage: {
      read: (accountId) => readRegistry(accountId),
      write: async (accountId, path, registry) => {
        await writeRegistry(accountId, registry);
        notifyScopedRegistryWritten({ accountId, path });
      },
    },
    mutate: async (current) => {
      const snapshot = await options.client.listSkills(options.workspaceId);
      items = snapshot.items;
      return reconcileSkillRegistry(items, current, options.expertSkillOrigin);
    },
    shouldWrite: (current, next) => stableRegistryValue(next) !== stableRegistryValue(current),
  });
  const registry = mutation.next;
  const registryChanged = stableRegistryValue(registry) !== stableRegistryValue(mutation.current);

  if (generation !== activeGeneration) {
    return { registry, registryChanged };
  }

  return inRuntimeQueue(options.workspaceId, async () => {
    if (generation !== activeGeneration) {
      return { registry, registryChanged };
    }

    await options.client.setRuntimeSkills(options.workspaceId, { enabled: enabledSnapshot(items, registry) });
    return { registry, registryChanged };
  });
}

export function resetUserSkillReconciliationForTests(): void {
  runtimeQueues.clear();
  activeGeneration = 0;
}
