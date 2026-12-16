/**
 * 专家 / 专家团在「未生效」台账（pending-config-items-store）里的身份。
 *
 * 同一项在不同入口有多个身份（primaryAgentId / 资产 id / 资产名）：列表行徽标按任一命中，
 * 标记只记主身份。两侧必须来自同一份清单，否则读侧与写侧各自漂移 —— 要么徽标永远不亮，
 * 要么永远亮着。
 *
 * 什么时候算「未生效」：专家源包/投影已经落盘，但引擎还没拾取 —— 召唤与安装的 prompt 门禁
 * 返回 `deferred`（用户选「等待」或工作区忙），或发送前的收敛判定同样只能延后重载。
 * 任意一次引擎重载成功都会清空全部未生效项（含 deferred runner 的补做）。
 */

import {
  markPendingConfigItem,
  pendingConfigItemKey,
  usePendingConfigItemMatch,
  usePendingConfigItemsStore,
} from "@/react-app/domains/shared/pending-config-items-store";
import { readActiveWorkspaceId } from "@/react-app/shell/session-memory";
import type { ExpertSummonOutcome } from "./expert-summon-runtime";

/** 与 `ReloadTrigger["type"]` 的 agent 一致：专家的引擎侧身份就是 agent。 */
export const EXPERT_PENDING_CONFIG_KIND = "agent";

export type ExpertPendingIdentitySource = {
  primaryAgentId?: string | null;
  assetId?: string | null;
  assetName?: string | null;
};

/** 候选身份（去重、去空），首个为主身份 —— 标记只用首个，读取匹配全部。 */
export function expertPendingConfigIdentities(
  source: ExpertPendingIdentitySource,
): string[] {
  const names: string[] = [];
  for (const candidate of [source.primaryAgentId, source.assetId, source.assetName]) {
    const name = candidate?.trim();
    if (!name || names.includes(name)) continue;
    names.push(name);
  }
  return names;
}

/** 投影已落盘但引擎未拾取时标记（幂等）。`workspaceId` 让标记只由该工作区的重载清除。 */
export function markExpertPendingConfigItems(
  source: ExpertPendingIdentitySource,
  workspaceId?: string,
): void {
  const [primary] = expertPendingConfigIdentities(source);
  if (!primary) return;
  // 归属工作区：显式传入优先；否则取活跃工作区（召唤/草稿/发送链路都在活跃工作区上生效）。
  // 有了归属，这项「未生效」只会在**该工作区**的重载成功后被清掉，不会被别的工作区的重载误清。
  markPendingConfigItem(EXPERT_PENDING_CONFIG_KIND, primary, workspaceId ?? readActiveWorkspaceId() ?? undefined);
}

/**
 * 命令式判据（回调里用，不能挂 hook）：该专家当前是否未生效。
 * 语义与 {@link useExpertPendingConfigItem} 完全一致（同为「任一候选命中」）。
 */
export function isExpertPendingConfigItem(source: ExpertPendingIdentitySource): boolean {
  return matchesPendingExpertInNames(source, new Set(usePendingConfigItemsStore.getState().items));
}

/**
 * 批量/命令式匹配：候选身份清单（{@link expertPendingConfigIdentities}）里任一命中台账即未生效。
 * 列表行用 Set 批量匹配时走它，避免各处再写一遍 `.some(name => names.has(name))`。
 */
export function matchesPendingExpertInNames(
  source: ExpertPendingIdentitySource,
  pendingNames: ReadonlySet<string>,
): boolean {
  const identities = expertPendingConfigIdentities(source);
  if (identities.length === 0) return false;
  return identities.some((name) =>
    pendingNames.has(name) || pendingNames.has(pendingConfigItemKey(EXPERT_PENDING_CONFIG_KIND, name)),
  );
}

/** 专家 / 专家团列表行的「未生效」判据。 */
export function useExpertPendingConfigItem(source: ExpertPendingIdentitySource): boolean {
  return usePendingConfigItemMatch(
    EXPERT_PENDING_CONFIG_KIND,
    expertPendingConfigIdentities(source),
  );
}

/** 目录行（专家 / 专家团卡片）的身份来源：读徽标与写标记都用同一个 entry。 */
export function expertCatalogPendingIdentity(entry: {
  assetId?: string | null;
  assetName?: string | null;
  preset: { primaryAgentId?: string | null };
}): ExpertPendingIdentitySource {
  return {
    primaryAgentId: entry.preset.primaryAgentId,
    assetId: entry.assetId,
    assetName: entry.assetName,
  };
}

/**
 * 草稿 / 发送链路（`PendingExpert`）的身份来源：与目录卡片的三元组同源
 * （主 Agent / 资产 id / 资产名），因此卡片徽标一定命中草稿链路写下的标记。
 */
export function pendingExpertPendingIdentity(pending: {
  agentId?: string | null;
  assetId?: string | null;
  name?: string | null;
}): ExpertPendingIdentitySource {
  return {
    primaryAgentId: pending.agentId,
    assetId: pending.assetId,
    assetName: pending.name,
  };
}

/**
 * 把「召唤/安装的运行时校验」包一层：门禁只能延后重载（用户选「等待」或工作区忙）时，
 * 投影已在磁盘但引擎还没拾取 —— 按该项身份标「未生效」。deferred runner 补做成功后清空。
 */
export function createDeferredAwareExpertVerifyRuntime(
  source: ExpertPendingIdentitySource,
  verify: (workspaceRoot: string, primaryAgentId: string) => Promise<ExpertSummonOutcome>,
): (workspaceRoot: string, primaryAgentId: string) => Promise<ExpertSummonOutcome> {
  return async (workspaceRoot, primaryAgentId) => {
    const outcome = await verify(workspaceRoot, primaryAgentId);
    if (outcome.deferred) markExpertPendingConfigItems(source);
    return outcome;
  };
}
