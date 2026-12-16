import {
  listPresetExperts,
  listPresetTeams,
  listStoreExpertSkillRefs,
  readScoped,
} from "../auth/mobilework-client";
import type { SkillPreset } from "./builtin-presets";
import { useRegistryStore } from "./registry-store";
import { canonicalSkillId } from "./skill-id-aliases";
import type { SkillOverrides } from "./skill-enablement";
import { notifySkillRegistryChanged } from "./skill-registry-events";

/**
 * 技能来源打标（方案 A 基础设施）：registry 条目 custom 快照的 origin/originRef 写入与
 * 三源专家技能清单聚合。只做数据打标，不做任何过滤/展示行为——消费方后续按需接入。
 * 优先级规则：用户显式动作（user_import/market）一旦写入，expert 打标与对账补标不得覆盖。
 */

export type SkillOrigin = NonNullable<SkillPreset["origin"]>;

/** registry 条目内 custom 快照上的来源标记（canonicalSkillId 归一后的技能 id → 包标识；空串=专家来源但无包标识）。 */
export type ExpertSkillOriginMap = ReadonlyMap<string, string>;

/** 上传导入的 custom 快照来源标记（filterInstalledTabSkills 例外判据之一，语义见该处注释）。 */
export const USER_IMPORT_ORIGIN = "user_import" as const;

/** 随专家/专家团/云端包携带的来源标记；命中即按随包技能处理（filterInstalledTabSkills 直接隐藏）。 */
export const EXPERT_ORIGIN = "expert" as const;

/**
 * 给 registry 条目的 custom 快照写来源标记。无 custom 时原样返回（不构造空快照——
 * custom 只能由对账回填或显式安装流程产生）。规则：
 * - origin="expert"：仅在缺省或已是 expert 时写入（已是 expert 时允许刷新 originRef，包可换版本）；
 * - origin="user_import"/"market"：用户显式动作，直接写入。
 *
 * 实现为 custom 层（约束 SkillPreset，非弱类型）+ 条目层薄包装：条目层泛型约束
 * `{ custom?: SkillPreset }` 全可选属弱类型，TS 会对缺 custom 属性的实参做
 * 「无公共属性」检查（TS2559），因此条目层只做编排，规则集中在 custom 层。
 */
export function markSkillOrigin<E extends { custom?: SkillPreset }>(
  entry: E | undefined,
  origin: SkillOrigin,
  originRef?: string,
): E {
  const custom = markSkillOriginCustom(entry?.custom, origin, originRef);
  if (!custom || custom === entry?.custom) return entry ?? ({} as E); // updateKey 回调约定必须返回条目；无条目时给空对象（TS 无法从约束证明 {} 可赋给 E，此处强转必要）。
  return Object.assign({}, entry, { custom });
}

function markSkillOriginCustom<C extends SkillPreset>(
  custom: C | undefined,
  origin: SkillOrigin,
  originRef?: string,
): C | undefined {
  if (!custom) return custom;
  if (origin === EXPERT_ORIGIN && custom.origin && custom.origin !== EXPERT_ORIGIN) return custom;
  const ref = originRef?.trim();
  return { ...custom, origin, ...(ref ? { originRef: ref } : {}) };
}

const REGISTRY_PATH = "skills/registry.json";

/**
 * 三源专家/专家团/云端包技能引用的 canonical id 集合（唯一取数入口，复用上面的
 * origins 聚合与缓存）。首页技能选择器据此隐藏随包安装的技能；任一源失败降级为空集。
 */
export async function loadBundledExpertSkillIds(): Promise<ReadonlySet<string>> {
  try {
    return new Set((await loadBundledExpertSkillOrigins()).keys());
  } catch {
    return new Set<string>();
  }
}

/**
 * 安装/召唤完成后的打标入口（仿 onImported 先例：先 reconcile 后打标）：
 * 1. notify 触发对账——新落盘技能被发现并回填 custom（对账补标见 reconcile-user-skills）；
 * 2. 逐个技能对「已有 custom」的条目写 origin。对账尚未发现（无 custom）的技能跳过，
 *    留给下一次对账按三源清单补标，避免凭空写出空条目。
 */
export async function markSkillOriginsAfterReconcile(options: {
  accountId: string;
  origin: SkillOrigin;
  /** 待打标技能 id（原样写入，对账侧按 canonicalSkillId 归一比对）与可选包标识。 */
  skills: ReadonlyArray<{ id: string; originRef?: string }>;
}): Promise<void> {
  if (options.skills.length === 0) return;
  await notifySkillRegistryChanged({ accountId: options.accountId });
  const registry = await readScoped<SkillOverrides>(options.accountId, REGISTRY_PATH, {});
  const store = useRegistryStore.getState();
  for (const skill of options.skills) {
    const id = skill.id.trim();
    if (!id || !registry[id]?.custom) continue;
    await store.updateKey(
      options.accountId,
      REGISTRY_PATH,
      {},
      id,
      (current) => markSkillOrigin(current as SkillOverrides[string] | undefined, options.origin, skill.originRef),
    );
  }
}

let bundledExpertSkillOriginsCache: { at: number; value: Promise<ExpertSkillOriginMap> } | null = null;
/** 云端统一存储随召唤/卸载变化；缓存只为收敛对账频次下的 IPC 次数，过期即重建。 */
const EXPERT_ORIGINS_CACHE_TTL_MS = 60_000;

/** 测试专用：清空聚合缓存，避免跨用例顺序依赖。 */
export function resetBundledExpertSkillOriginsCacheForTests(): void {
  bundledExpertSkillOriginsCache = null;
}

/**
 * 云端专家/专家团包安装完成后的召唤打标：按包聚合技能引用（含 expert.json 声明，
 * 比目录扫描更全）。单包聚合无命中（包 slug 与存储目录名不一致）时退回全量清单，
 * 只打 expert 来源不带包标识。不抛错——打标失败不影响召唤流程，下一次对账按三源清单补标。
 */
export async function markStoreExpertSkillOrigins(options: { accountId: string; slug: string }): Promise<void> {
  const slug = options.slug.trim();
  if (!options.accountId || !slug) return;
  try {
    const single = await listStoreExpertSkillRefs(slug).catch(() => [] as string[]);
    const refs = single.length > 0 ? single : await listStoreExpertSkillRefs().catch(() => [] as string[]);
    const skills = refs
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => ({ id, ...(single.length > 0 ? { originRef: slug } : {}) }));
    await markSkillOriginsAfterReconcile({ accountId: options.accountId, origin: EXPERT_ORIGIN, skills });
  } catch (error) {
    console.warn("[experts] 云端专家技能来源打标失败", slug, error);
  }
}

/**
 * 三源专家技能清单（preset 专家 / preset 专家团 / 云端统一存储包）聚合的
 * canonical skill id → 包标识映射，供对账回填 expert 来源标记（reconcileUserSkills）。
 * 三源任一失败降级为空集，不阻断对账。
 */
export function loadBundledExpertSkillOrigins(): Promise<ExpertSkillOriginMap> {
  const cached = bundledExpertSkillOriginsCache;
  if (cached && Date.now() - cached.at < EXPERT_ORIGINS_CACHE_TTL_MS) return cached.value;
  const value = (async () => {
    const map = new Map<string, string>();
    const [experts, teams, storeRefs] = await Promise.all([
      listPresetExperts().catch(() => []),
      listPresetTeams().catch(() => []),
      listStoreExpertSkillRefs().catch(() => []),
    ]);
    for (const expert of experts) {
      for (const id of expert.skills ?? []) {
        const canonical = canonicalSkillId(id);
        if (canonical) map.set(canonical, expert.id);
      }
    }
    for (const team of teams) {
      for (const id of team.skills ?? []) {
        const canonical = canonicalSkillId(id);
        if (canonical) map.set(canonical, team.slug);
      }
    }
    // 云端包聚合接口返回扁平 id 列表（无逐包 slug）：仅对 preset 未覆盖的 id 补专家来源（无包标识）。
    for (const id of storeRefs) {
      const canonical = canonicalSkillId(id);
      if (canonical && !map.has(canonical)) map.set(canonical, "");
    }
    return map;
  })();
  bundledExpertSkillOriginsCache = { at: Date.now(), value };
  return value;
}
