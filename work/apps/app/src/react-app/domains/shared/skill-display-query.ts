import type { QueryClient } from "@tanstack/react-query";

import type { SkillCard } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";

import {
  buildVisibleSessionSkillDisplayState,
  readExpertSkillDisplayState,
  type SessionSkillDisplayState,
} from "./skill-display-names";

/**
 * 会话技能显示状态（技能列表 + 展示名映射）的共享 React Query 入口。
 *
 * 权威数据源唯一：引擎 listSkills + 账号级技能注册表元数据，经
 * `buildVisibleSessionSkillDisplayState` 收敛（可见技能列表 SSOT，见
 * docs/development-guidelines.md §3）。首页 draft 技能选择器与会话视图
 * （输入框胶囊、消息气泡反解析）必须消费同一缓存键，禁止各自独立拉取——
 * 否则 draft 看到的新技能不会反映到会话视图，气泡退化为原始
 * `Load [skill x] ...` 文本。
 *
 * 缓存失效不挂 UI 动作（打开选择器 / 发送消息），挂在技能变更的权威信号上：
 * 技能发布完成或引擎 skill.updated 时失效；其他配置重载完成后也可刷新。
 */

export const SESSION_SKILL_DISPLAY_STATE_QUERY_KEY = "session-skill-display-state" as const;

export function skillDisplayStateQueryKey(workspaceId: string, accountId: string) {
  return [SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, workspaceId, accountId] as const;
}

export type SkillDisplayStateClient = {
  listSkills: (
    workspaceId: string,
    options?: { includeGlobal?: boolean },
  ) => Promise<{ items?: Array<Pick<SkillCard, "name" | "path" | "description" | "trigger">> }>;
};

export async function fetchSessionSkillDisplayState(input: {
  client: SkillDisplayStateClient;
  workspaceId: string;
  serverWorkspaceId?: string;
  accountId: string;
}): Promise<SessionSkillDisplayState> {
  const [skillResult, displayState] = await Promise.all([
    input.client.listSkills(input.serverWorkspaceId ?? input.workspaceId, { includeGlobal: true }),
    readExpertSkillDisplayState(input.accountId),
  ]);
  const skills = (skillResult.items ?? []).map((skill) => ({
    name: skill.name,
    path: skill.path,
    description: skill.description,
    trigger: skill.trigger,
  } satisfies SkillCard));
  return buildVisibleSessionSkillDisplayState(skills, displayState);
}

/**
 * 强制拉新并写回共享缓存（staleTime: 0 绕过 Infinity 缓存）。技能选择器 /
 * `/` 菜单打开时调用，useQuery 观察者（会话视图气泡等）同步拿到最新状态。
 */
export async function refreshSessionSkillDisplayState(
  queryClient: QueryClient,
  input: {
    client: SkillDisplayStateClient;
    workspaceId: string;
    serverWorkspaceId?: string;
    accountId: string;
  },
): Promise<SessionSkillDisplayState> {
  return queryClient.fetchQuery<SessionSkillDisplayState>({
    queryKey: skillDisplayStateQueryKey(input.workspaceId, input.accountId),
    queryFn: () => fetchSessionSkillDisplayState(input),
    staleTime: 0,
  });
}

/**
 * 技能发布或引擎更新后调用。账号级发布不传工作区，失效所有工作区的展示缓存。
 * 有观察者（会话视图挂载中）立即重拉；无观察者则下次挂载时重拉。
 */
export async function invalidateSessionSkillDisplayState(workspaceId?: string): Promise<void> {
  await getReactQueryClient().invalidateQueries({
    queryKey: workspaceId ? [SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, workspaceId] : [SESSION_SKILL_DISPLAY_STATE_QUERY_KEY],
  });
}

/**
 * 会话级合成技能卡片（专家管理者入口）是纯 UI 派生态，不进共享缓存：
 * 缓存键按 工作区+账号 维度共享，而合成卡片按会话绑定与否存在，入缓存会把
 * 会话 A 的卡片泄漏到同工作区的会话 B。渲染期叠加即可——base 里同名的
 * 引擎技能被合成卡片替换（保持原 listSessionSkills 的过滤语义），其
 * displayName 也在气泡反解析映射里优先。
 */
export function overlaySyntheticSkillCard(
  state: SessionSkillDisplayState,
  card: SkillCard | null,
): SessionSkillDisplayState {
  if (!card) return state;
  const displayName = card.displayName?.trim();
  const hasPickerCard = state.pickerSkills.some((skill) => skill.name === card.name);
  return {
    ...state,
    skills: [card, ...state.skills.filter((skill) => skill.name !== card.name)],
    displayNames: displayName
      ? { ...state.displayNames, [card.name]: displayName }
      : state.displayNames,
    // 选择器里同名条目原位替换（保持两档分组与固定顺序）；引擎未提供该技能时补到
    // 列表末尾（仍属内置技能档），保证「修改当前专家/专家团」入口始终可见。
    pickerSkills: hasPickerCard
      ? state.pickerSkills.map((skill) => (skill.name === card.name ? card : skill))
      : [...state.pickerSkills, card],
  };
}
