import {
  bindExpertSession,
  listExpertCatalog,
  type AutomationJob,
  type ExpertCatalogEntryView,
} from "../auth/mobilework-client";
import { selectExpertPreset } from "../experts/expert-handoff";

/** 绑定到引擎会话的专家身份（主进程 experts:bindSession 的入参子集）。 */
export type AutomationExpertBinding = {
  kind: "expert" | "team";
  slug: string;
  primaryAgentId: string;
  displayName: string;
  revision: string;
};

/**
 * 任务里的专家召唤数据 + 专家目录 → 会话绑定身份。
 *
 * 任务的 expertSummon 只存了 id/label/assetId/prompt 这类执行期信息，绑定需要的
 * slug/primaryAgentId/packageType 要从统一专家目录按 id / assetId 反查。
 * 数智员工（staff）没有可修改专家包，不绑定；查不到目录条目时返回 null（不阻断任务）。
 */
export function automationExpertBindingFromCatalog(
  summon: NonNullable<AutomationJob["expertSummon"]> | null | undefined,
  entries: readonly ExpertCatalogEntryView[],
): AutomationExpertBinding | null {
  if (!summon) return null;
  // 任务数据里数智员工（staff）没有可修改专家包，不绑定；类型上 staff 未列入 kind，
  // 这里按运行时值收窄，避免历史数据越界。
  const summonKind: string = summon.kind;
  if (summonKind === "staff") return null;
  const id = String(summon.id ?? "").trim();
  const assetId = String(summon.assetId ?? "").trim();
  if (!id && !assetId) return null;
  const entry = entries.find((candidate) =>
    (id && (candidate.primaryAgentId === id || candidate.slug === id || candidate.id === id))
    || (assetId && candidate.assetId === assetId)
  );
  if (!entry) return null;
  const slug = entry.slug.trim();
  const primaryAgentId = (entry.primaryAgentId || id).trim();
  if (!slug || !primaryAgentId) return null;
  return {
    kind: entry.packageType,
    slug,
    primaryAgentId,
    displayName: String(summon.label ?? "").trim() || entry.name || primaryAgentId,
    revision: String(entry.packageRevision ?? "").trim(),
  };
}

/**
 * 把自动化任务选的专家绑定到本次执行的引擎会话（按 sessionId 登记，进程内有效）。
 * 录制类工具按这份绑定判断「当前会话是否绑定专家」，缺少绑定即判定不可用。
 * 返回绑定身份（供 promptAsync 指定 agent）；失败返回 null，不阻断任务执行。
 */
export async function bindAutomationSessionExpert(input: {
  sessionId: string;
  workspaceId: string;
  summon: AutomationJob["expertSummon"];
}): Promise<AutomationExpertBinding | null> {
  const sessionId = input.sessionId.trim();
  const workspaceId = input.workspaceId.trim();
  if (!sessionId || !workspaceId || !input.summon) return null;
  const catalog = await listExpertCatalog().catch(() => null);
  if (!catalog?.ok) return null;
  const binding = automationExpertBindingFromCatalog(input.summon, catalog.entries);
  if (!binding) return null;
  const result = await bindExpertSession({ sessionId, workspaceId, ...binding }).catch(() => null);
  return result?.ok === true ? binding : null;
}

/**
 * 会话页显示用：把任务专家补成会话级「已召唤」状态（与用户手动召唤同一套状态）。
 *
 * 手工会话里选专家后工具栏会显示专家头像/名称；自动化会话没有这条记录，所以即使
 * 引擎侧已经绑定，界面仍显示普通「专家」入口。这里补一条 pending（packageInstalled
 * 视为已装，避免会话页 eager 安装）让显示与实际一致；发送时也按该专家准备。
 */
export async function seedAutomationSessionExpertDisplay(input: {
  workspaceId: string;
  sessionId: string;
  summon: AutomationJob["expertSummon"];
}): Promise<boolean> {
  const workspaceId = input.workspaceId.trim();
  const sessionId = input.sessionId.trim();
  if (!workspaceId || !sessionId || !input.summon) return false;
  const catalog = await listExpertCatalog().catch(() => null);
  if (!catalog?.ok) return false;
  const binding = automationExpertBindingFromCatalog(input.summon, catalog.entries);
  if (!binding) return false;
  selectExpertPreset(
    {
      kind: binding.kind,
      id: String(input.summon.id ?? "").trim() || binding.slug,
      name: binding.displayName,
      agentId: binding.primaryAgentId,
      packageSource: "preset",
      packageInstalled: true,
      ...(binding.kind === "team" ? { teamSlug: binding.slug } : { expertSlug: binding.slug }),
    },
    { kind: "session", workspaceId, sessionId },
  );
  return true;
}
