import type { QueryClient } from "@tanstack/react-query";
import type { SkillApplicationState } from "@openwork/mobilework-paths/skill-policy";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getReactQueryClient, transientRequestRetry } from "@/react-app/infra/query-client";

/**
 * 账号技能发布状态的共享查询。权威来源是服务端的发布版本与覆盖层实际内容。
 * 技能变更不属于引擎重载状态；所有入口共用同一缓存，并在发布和 skill.updated 后失效。
 */
export const SKILL_APPLICATION_QUERY_KEY = "skill-application-state" as const;

export function skillApplicationQueryKey() {
  return [SKILL_APPLICATION_QUERY_KEY] as const;
}

export type SkillApplicationClient = {
  getRuntimeSkillsApplication: () => Promise<SkillApplicationState>;
};

export async function fetchSkillApplicationState(input: {
  client: SkillApplicationClient;
}): Promise<SkillApplicationState> {
  return input.client.getRuntimeSkillsApplication();
}

/** 强制拉新并写回共享缓存（staleTime: 0 绕过硬缓存）。技能变更后调用。 */
export async function refreshSkillApplicationState(
  queryClient: QueryClient,
  input: { client: SkillApplicationClient },
): Promise<SkillApplicationState> {
  return queryClient.fetchQuery<SkillApplicationState>({
    queryKey: skillApplicationQueryKey(),
    queryFn: () => fetchSkillApplicationState(input),
    staleTime: 0,
  });
}

/** 技能状态过期：与技能展示态缓存同一批失效点调用（全局，无工作区维度）。 */
export async function invalidateSkillApplicationState(): Promise<void> {
  await getReactQueryClient().invalidateQueries({
    queryKey: [SKILL_APPLICATION_QUERY_KEY],
  });
}

export type SkillApplicationSnapshot = {
  /** 服务端返回的完整应用状态；拉取失败或客户端未就绪时为 null。 */
  application: SkillApplicationState | null;
  /** 已保存但尚未生效的技能 id 集合（「未生效」徽标的唯一判据）。 */
  pendingSkillIds: ReadonlySet<string>;
  loading: boolean;
};

/** 观察全局技能应用状态。`client` 缺失（未就绪）时不发请求，返回空集合。 */
export function useSkillApplicationState(input: {
  client: SkillApplicationClient | null;
}): SkillApplicationSnapshot {
  const { client } = input;
  const query = useQuery<SkillApplicationState>({
    queryKey: skillApplicationQueryKey(),
    queryFn: () => {
      if (!client) throw new Error("skill application client unavailable");
      return fetchSkillApplicationState({ client });
    },
    enabled: Boolean(client),
    staleTime: 0,
    retry: transientRequestRetry,
  });

  const pendingSkillIds = useMemo(
    () => new Set(query.data?.pendingSkillIds ?? []),
    [query.data?.pendingSkillIds],
  );

  return {
    application: query.data ?? null,
    pendingSkillIds,
    loading: query.isPending && Boolean(client),
  };
}

/**
 * 「该技能未生效」的**唯一判据**（所有技能入口都调它，不要各自写 has(id)/has(name)）。
 *
 * 技能条目有两个身份：引擎技能名（`name`）与资产 id（`id`，市场卡片就是资产 id），而服务端
 * `pendingSkillIds` 给的是引擎技能名 —— 任一命中即未生效。此前各入口各写一套表达式，于是出现
 * 「已安装卡片只查 id、市场卡片查 id||name」这类不一致。
 */
export function isPendingSkill(
  item: { id?: string | null; name?: string | null },
  pendingSkillIds: ReadonlySet<string>,
): boolean {
  if (pendingSkillIds.size === 0) return false;
  const name = item.name?.trim();
  const id = item.id?.trim();
  return Boolean((name && pendingSkillIds.has(name)) || (id && pendingSkillIds.has(id)));
}
