import { readScoped } from "../auth/mobilework-client";
import { useRegistryStore } from "./registry-store";
import type { SkillOverrides } from "./skill-enablement";
import { canonicalSkillId } from "./skill-id-aliases";

/**
 * 记录技能「最近使用时间」，供首页任务输入框技能选择器排序（只影响展示顺序，
 * 不参与技能分类）。发送消息引用技能时调用。
 *
 * 只在 registry 已有该技能条目时写入：从未安装过的技能（manifest 预置/随包技能）
 * 不因被引用而凭空造出 registry 条目。记录失败不影响发送流程。
 */

const REGISTRY_PATH = "skills/registry.json";

export async function recordSkillUsage(accountId: string, skillIds: readonly string[]): Promise<void> {
  const ids = [...new Set(skillIds.map((id) => canonicalSkillId(id)).filter(Boolean))];
  if (!accountId || ids.length === 0) return;
  try {
    const registry = await readScoped<SkillOverrides>(accountId, REGISTRY_PATH, {});
    const { updateKey } = useRegistryStore.getState();
    const now = Date.now();
    for (const id of ids) {
      if (!registry[id]) continue;
      await updateKey(accountId, REGISTRY_PATH, {}, id, (current) => {
        const entry = (current ?? {}) as SkillOverrides[string];
        return { ...entry, lastUsedAt: now };
      });
    }
  } catch (error) {
    console.warn("[skills] 记录技能最近使用时间失败", error);
  }
}
