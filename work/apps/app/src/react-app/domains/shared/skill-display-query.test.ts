import { beforeEach, describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import type { SkillCard } from "@/app/types";

import {
  SESSION_SKILL_DISPLAY_STATE_QUERY_KEY,
  fetchSessionSkillDisplayState,
  invalidateSessionSkillDisplayState,
  overlaySyntheticSkillCard,
  refreshSessionSkillDisplayState,
  skillDisplayStateQueryKey,
  type SkillDisplayStateClient,
} from "./skill-display-query";
import type { SessionSkillDisplayState } from "./skill-display-names";

/**
 * 技能显示状态共享缓存回归封口。
 * 前科：首页 draft 技能选择器独立拉取技能列表、不写会话视图的
 * session-skill-display-state 缓存（staleTime: Infinity），新装技能的展示名
 * 进不了会话视图——已发送消息里的 `Load [skill x] and follow its instructions.`
 * 反解析不到展示名，气泡退化为原始英文指令文本。
 */

const WORKSPACE_ID = "ws_1";
const ACCOUNT_ID = "account_1";

function installQueryClient(): QueryClient {
  const client = new QueryClient();
  (globalThis as { __owReactQueryClient?: QueryClient }).__owReactQueryClient = client;
  return client;
}

function clientWithSkills(skills: Array<Pick<SkillCard, "name" | "path" | "description" | "trigger">>): SkillDisplayStateClient {
  return {
    listSkills: async () => ({ items: skills }),
  };
}

const SKILL: Pick<SkillCard, "name" | "path" | "description" | "trigger"> = {
  name: "bocha-search",
  path: "/skills/bocha-search",
  description: "博查搜索",
  trigger: undefined,
};

beforeEach(() => {
  installQueryClient();
});

describe("skillDisplayStateQueryKey", () => {
  test("键含 workspaceId + accountId，前缀常量与会话视图一致", () => {
    expect(skillDisplayStateQueryKey(WORKSPACE_ID, ACCOUNT_ID)).toEqual([
      SESSION_SKILL_DISPLAY_STATE_QUERY_KEY,
      WORKSPACE_ID,
      ACCOUNT_ID,
    ]);
  });
});

describe("fetchSessionSkillDisplayState", () => {
  test("引擎 items 归一为 SkillCard，并经可见技能列表 SSOT 收敛", async () => {
    const state = await fetchSessionSkillDisplayState({
      client: clientWithSkills([SKILL]),
      workspaceId: WORKSPACE_ID,
      accountId: ACCOUNT_ID,
    });

    expect(state.skills.map((skill) => skill.name)).toContain("bocha-search");
    // 无注册表元数据时展示名映射不含该技能（气泡按纯文本兜底，不臆造胶囊）。
    expect(state.displayNames["bocha-search"]).toBeUndefined();
  });
});

describe("refreshSessionSkillDisplayState", () => {
  test("强制拉新写回共享缓存键（draft 与会话视图同键）", async () => {
    const queryClient = installQueryClient();
    const state = await refreshSessionSkillDisplayState(queryClient, {
      client: clientWithSkills([SKILL]),
      workspaceId: WORKSPACE_ID,
      accountId: ACCOUNT_ID,
    });

    const cached = queryClient.getQueryData<SessionSkillDisplayState>(
      skillDisplayStateQueryKey(WORKSPACE_ID, ACCOUNT_ID),
    );
    expect(cached?.skills.map((skill) => skill.name)).toEqual(
      state.skills.map((skill) => skill.name),
    );
  });
});

describe("invalidateSessionSkillDisplayState", () => {
  test("账号技能发布使所有工作区的显示缓存失效，不影响其他查询", async () => {
    const client = installQueryClient();
    const state: SessionSkillDisplayState = { skills: [], displayNames: {}, pickerSkills: [] };
    for (const id of [WORKSPACE_ID, "ws_other"]) client.setQueryData(skillDisplayStateQueryKey(id, ACCOUNT_ID), state);
    client.setQueryData(["sessions"], []);
    await invalidateSessionSkillDisplayState();
    for (const id of [WORKSPACE_ID, "ws_other"]) {
      expect(client.getQueryState(skillDisplayStateQueryKey(id, ACCOUNT_ID))?.isInvalidated).toBe(true);
    }
    expect(client.getQueryState(["sessions"])?.isInvalidated).toBe(false);
  });

  test("按工作区失效，不波及其他工作区", async () => {
    const queryClient = installQueryClient();
    const state: SessionSkillDisplayState = { skills: [], displayNames: {}, pickerSkills: [] };
    queryClient.setQueryData(skillDisplayStateQueryKey(WORKSPACE_ID, ACCOUNT_ID), state);
    queryClient.setQueryData(skillDisplayStateQueryKey("ws_other", ACCOUNT_ID), state);

    await invalidateSessionSkillDisplayState(WORKSPACE_ID);

    const invalidated = queryClient.getQueryCache().find({
      queryKey: skillDisplayStateQueryKey(WORKSPACE_ID, ACCOUNT_ID),
    });
    const untouched = queryClient.getQueryCache().find({
      queryKey: skillDisplayStateQueryKey("ws_other", ACCOUNT_ID),
    });
    expect(invalidated?.state.isInvalidated).toBe(true);
    expect(untouched?.state.isInvalidated).toBe(false);
  });
});

describe("overlaySyntheticSkillCard", () => {
  const base: SessionSkillDisplayState = {
    skills: [
      { name: "mobilework-expert-manager", path: "/engine/manager", description: "引擎版" },
      { name: "bocha-search", path: "/skills/bocha-search", description: "博查搜索" },
    ],
    displayNames: { "bocha-search": "博查搜索", "mobilework-expert-manager": "引擎名" },
    pickerSkills: [],
  };

  test("合成卡片替换同名引擎技能，展示名在映射中优先", () => {
    const card: SkillCard = {
      name: "mobilework-expert-manager",
      path: "mobilework://builtin-skill/mobilework-expert-manager",
      description: "合成",
      displayName: "修改当前专家/专家团",
    };

    const next = overlaySyntheticSkillCard(base, card);

    expect(next.skills.map((skill) => skill.name)).toEqual([
      "mobilework-expert-manager",
      "bocha-search",
    ]);
    expect(next.skills[0]).toBe(card);
    expect(next.displayNames["mobilework-expert-manager"]).toBe("修改当前专家/专家团");
    expect(next.displayNames["bocha-search"]).toBe("博查搜索");
  });

  test("无卡片时原样返回（引用不变，不触发下游 memo 重算）", () => {
    expect(overlaySyntheticSkillCard(base, null)).toBe(base);
  });

  test("卡片无展示名时不覆盖基础映射", () => {
    const card: SkillCard = {
      name: "mobilework-expert-manager",
      path: "mobilework://builtin-skill/mobilework-expert-manager",
      description: "合成",
    };

    const next = overlaySyntheticSkillCard(base, card);

    expect(next.displayNames).toBe(base.displayNames);
  });
});
