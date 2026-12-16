// 卸载后 UI 残留选中态清理：卸载专家后「最近召唤」不得仍可选中、发送不得
// 撞「尚未在当前工作空间就绪」。
//
// clearExpertSelectionEverywhere 要一次性清掉：最近召唤 MRU、草稿/会话 lead、
// 未发送的 pending 召唤——且只清匹配项，其它专家的记录原样保留。

import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../test/helpers/mock-window";
import {
  clearExpertSelectionEverywhere,
  filterAvailableRecentExperts,
  recentExpertIdentityKeys,
  composerDraftTextForPendingExpert,
  getActiveLeadAgent,
  getRecentExperts,
  getSessionActiveLeadAgent,
  markExpertPrefillApplied,
  peekPendingExpertPreset,
  pushRecentExpert,
  readAppliedExpertPrefillText,
  removeRecentExperts,
  reportAgentTypeForPending,
  reportAssetIdForPending,
  setDraftActiveLeadAgent,
  setActiveLeadAgent,
  setPendingExpertPreset,
  shouldApplyExpertPrefillToDraft,
  type PendingExpert,
} from "./expert-handoff";

let mock: LocalStorageMockHandle;

beforeEach(() => {
  mock = installLocalStorageMock({ dispatchEvent: () => true });
});

afterEach(() => {
  mock.restore();
});

function expertEntry(overrides: Partial<PendingExpert>): PendingExpert {
  return {
    kind: "expert",
    id: "installed:other",
    name: "其它专家",
    agentId: "agent-other",
    expertSlug: "other",
    packageInstalled: true,
    ...overrides,
  };
}

const TARGET = {
  slug: "bid-writer",
  catalogId: "installed:bid-writer",
  primaryAgentId: "agent-bid-writer",
};

describe("pushRecentExpert 去重", () => {
  test("同一专家经不同入口写入（id 口径不同）只保留一条", () => {
    pushRecentExpert(expertEntry({ id: "tonghua", expertSlug: "tonghua", name: "童话故事编写专家", agentId: "tonghua" }));
    pushRecentExpert(expertEntry({ id: "personal:tonghua", expertSlug: "tonghua", name: "童话故事编写专家", agentId: "tonghua" }));
    expect(getRecentExperts()).toHaveLength(1);
    expect(getRecentExperts()[0]?.id).toBe("personal:tonghua");
  });

  test("同一专家的 id/slug/assetId 口径都不同时，按 agentId 兜底合并", () => {
    pushRecentExpert(expertEntry({ id: "tonghua", expertSlug: "tonghua", name: "童话故事编写专家", agentId: "tonghua-writer" }));
    pushRecentExpert(expertEntry({ id: "EXPERT_0000047", expertSlug: "EXPERT_0000047", name: "童话故事编写专家", agentId: "tonghua-writer" }));
    expect(getRecentExperts()).toHaveLength(1);
    expect(getRecentExperts()[0]?.id).toBe("EXPERT_0000047");
  });

  test("同一资产经市场/目录两入口写入（slug 口径不同）按 assetId 合并", () => {
    pushRecentExpert(expertEntry({ id: "EXPERT_0000047", expertSlug: "EXPERT_0000047", assetId: "EXPERT_0000047", agentId: "document-generation-expert" }));
    pushRecentExpert(expertEntry({ id: "personal:document-generation-expert", expertSlug: "document-generation-expert", assetId: "EXPERT_0000047", agentId: "document-generation-expert" }));
    expect(getRecentExperts()).toHaveLength(1);
    expect(getRecentExperts()[0]?.id).toBe("personal:document-generation-expert");
  });

  test("同 slug 但 kind 不同不合并", () => {
    pushRecentExpert(expertEntry({ kind: "expert", id: "x", expertSlug: "x", agentId: "agent-x" }));
    pushRecentExpert(
      expertEntry({ kind: "team", id: "team:x", teamSlug: "x", expertSlug: undefined, agentId: "agent-y" }),
    );
    expect(getRecentExperts()).toHaveLength(2);
  });

  test("数智员工同样写入最近召唤，重复召唤按 id 去重并保留简介", () => {
    const staff: PendingExpert = {
      kind: "staff",
      id: "digital-employee:175",
      name: "客服员工",
      description: "负责客服接待",
      prompt: "帮我接待客户",
      agentId: "staff-agent",
      assetId: "175",
      packageSource: "digital-employee",
      packageInstalled: true,
    };
    setPendingExpertPreset(staff);
    setPendingExpertPreset({ ...staff, prompt: "新的示例" });
    expect(getRecentExperts()).toHaveLength(1);
    expect(getRecentExperts()[0]?.kind).toBe("staff");
    expect(getRecentExperts()[0]?.description).toBe("负责客服接待");
    expect(getRecentExperts()[0]?.prompt).toBe("新的示例");
  });
});

describe("removeRecentExperts", () => {
  test("剔除匹配条目并保留其它，且可重复调用", () => {
    pushRecentExpert(expertEntry({ id: "installed:a", expertSlug: "a", agentId: "agent-a" }));
    pushRecentExpert(expertEntry({ id: "installed:b", expertSlug: "b", agentId: "agent-b" }));
    removeRecentExperts((entry) => entry.expertSlug === "a");
    expect(getRecentExperts().map((entry) => entry.expertSlug)).toEqual(["b"]);
    removeRecentExperts((entry) => entry.expertSlug === "a");
    expect(getRecentExperts()).toHaveLength(1);
  });
});

describe("clearExpertSelectionEverywhere", () => {
  test("清掉草稿/选中态，但**保留**「最近召唤」条目（卸载后仍可再召唤）", () => {
    pushRecentExpert(expertEntry({})); // 无关条目
    pushRecentExpert(expertEntry({ id: TARGET.catalogId, expertSlug: TARGET.slug, agentId: TARGET.primaryAgentId }));
    pushRecentExpert(expertEntry({ id: "preset:bid-writer", expertSlug: "bid-writer", agentId: "agent-bid-writer" }));
    pushRecentExpert(expertEntry({ kind: "team", id: "x", teamSlug: "bid-writer", agentId: "agent-x", expertSlug: undefined }));

    clearExpertSelectionEverywhere(TARGET);

    // 口径（用户确认）：本机卸载也保留最近召唤项——卸载后若仍在架，点它=先装包再召唤。
    // 真正从列表里消失交给读取侧的可用性过滤（既未安装也不在架，或离线判定不了时保留）。
    // preset:bid-writer 与 installed:bid-writer 同 kind、同 agentId，属同一专家，
    // 写入时被 pushRecentExpert 去重合并为较新的一条（此处为 preset:bid-writer）。
    expect(getRecentExperts().map((entry) => entry.id)).toEqual([
      "x",
      "preset:bid-writer",
      "installed:other",
    ]);
  });

  test("清掉草稿 lead（选中 chip），保留不匹配草稿", () => {
    setDraftActiveLeadAgent({ agentId: TARGET.primaryAgentId, name: "标书专家", kind: "expert", slug: TARGET.slug });
    clearExpertSelectionEverywhere(TARGET);
    expect(getActiveLeadAgent()).toBeNull();

    setDraftActiveLeadAgent({ agentId: "agent-other", name: "其它", kind: "expert", slug: "other" });
    clearExpertSelectionEverywhere(TARGET);
    expect(getActiveLeadAgent()?.slug).toBe("other");
  });

  test("清掉各会话 lead，保留其它专家的会话 lead", () => {
    setActiveLeadAgent({
      agentId: TARGET.primaryAgentId,
      name: "标书专家",
      kind: "expert",
      slug: TARGET.slug,
      scope: { kind: "session", workspaceId: "w1", sessionId: "s1" },
    });
    setActiveLeadAgent({
      agentId: "agent-other",
      name: "其它",
      kind: "expert",
      slug: "other",
      scope: { kind: "session", workspaceId: "w1", sessionId: "s2" },
    });

    clearExpertSelectionEverywhere(TARGET);

    expect(getSessionActiveLeadAgent("w1", "s1")).toBeNull();
    expect(getSessionActiveLeadAgent("w1", "s2")?.slug).toBe("other");
  });

  test("清掉未发送的 pending 召唤", () => {
    setPendingExpertPreset(
      expertEntry({ id: TARGET.catalogId, expertSlug: TARGET.slug, agentId: TARGET.primaryAgentId }),
    );
    clearExpertSelectionEverywhere(TARGET);
    expect(localStorage.getItem("mobilework.pendingExpert")).toBeNull();
  });
});

describe("composerDraftTextForPendingExpert", () => {
  test("二次召唤用新提示语；空提示语返回空串（是否覆盖由 shouldApply 判定）", () => {
    expect(composerDraftTextForPendingExpert("专家A示例")).toBe("专家A示例");
    expect(composerDraftTextForPendingExpert("  专家B默认  ")).toBe("专家B默认");
    expect(composerDraftTextForPendingExpert("")).toBe("");
    expect(composerDraftTextForPendingExpert(undefined)).toBe("");
  });

  test("连续 setPendingExpertPreset 后 peek 为最后一次召唤的提示语", () => {
    setPendingExpertPreset(expertEntry({ id: "a", prompt: "第一次提示语", agentId: "agent-a" }));
    setPendingExpertPreset(expertEntry({ id: "b", prompt: "第二次提示语", agentId: "agent-b" }));
    const pending = peekPendingExpertPreset();
    expect(composerDraftTextForPendingExpert(pending?.prompt)).toBe("第二次提示语");
  });
});

// 配置专家不得清空用户已输入文字（fix-record 2026-09-02）的钉子测试：
// 预填只允许落在空草稿或「仍是上次预填残留」的草稿上，用户内容一律保留。
describe("shouldApplyExpertPrefillToDraft + 预填记账", () => {
  test("空草稿（含纯空白）允许预填", () => {
    expect(shouldApplyExpertPrefillToDraft("", null)).toBe(true);
    expect(shouldApplyExpertPrefillToDraft("   ", "任意")).toBe(true);
  });

  test("草稿仍等于上次预填文案 → 允许覆盖（二次召唤清残留）", () => {
    expect(shouldApplyExpertPrefillToDraft("专家A示例", "专家A示例")).toBe(true);
    // 上次预填为空串时，空草稿走空白分支，同样允许。
    expect(shouldApplyExpertPrefillToDraft("", "")).toBe(true);
  });

  test("用户手输/改过的内容 → 保留", () => {
    // 本次问题场景：先输入任务再配置专家，pending 无 prompt（预填值为空串）也不许清空。
    expect(shouldApplyExpertPrefillToDraft("查看腾讯文档有哪些文档", null)).toBe(false);
    expect(shouldApplyExpertPrefillToDraft("查看腾讯文档有哪些文档", "专家A示例")).toBe(false);
    // 在上次预填基础上手改过的内容同样保留。
    expect(shouldApplyExpertPrefillToDraft("专家A示例（改）", "专家A示例")).toBe(false);
  });

  test("markExpertPrefillApplied 记录确切文案并可读回，再次写入即更新", () => {
    markExpertPrefillApplied("专家A示例");
    expect(readAppliedExpertPrefillText()).toBe("专家A示例");
    markExpertPrefillApplied("");
    expect(readAppliedExpertPrefillText()).toBe("");
  });
});

// expert-meta 上报登记身份（召唤时写入，预置包回退包 slug —— 无此回退时内置
// 专家/专家团永远进不了上报映射，expertGroupList 恒空）。
describe("reportAssetIdForPending", () => {
  test("资产专家/团：assetId 优先", () => {
    expect(
      reportAssetIdForPending(expertEntry({ assetId: "asset-1", expertSlug: "other" })),
    ).toBe("asset-1");
  });

  test("预置团队：无 assetId 回退 teamSlug", () => {
    expect(
      reportAssetIdForPending(
        expertEntry({
          kind: "team",
          id: "preset:zhengqi-visit-intel",
          name: "政企谈参高拜专家团",
          agentId: "zhengqi-visit-intel-team-lead",
          expertSlug: undefined,
          teamSlug: "zhengqi-visit-intel",
        }),
      ),
    ).toBe("zhengqi-visit-intel");
  });

  test("预置单专家：无 assetId 回退 expertSlug", () => {
    expect(reportAssetIdForPending(expertEntry({ assetId: undefined }))).toBe("other");
  });

  test("两者皆无（如 seedance 外部流程）：不登记", () => {
    expect(
      reportAssetIdForPending(expertEntry({ assetId: undefined, expertSlug: undefined })),
    ).toBeUndefined();
  });

  test("数智员工：有 assetId 用 assetId；无 assetId 回退 agentId(agentSlug)", () => {
    expect(
      reportAssetIdForPending(expertEntry({ kind: "staff", assetId: "175", agentId: "intern-3" })),
    ).toBe("175");
    expect(
      reportAssetIdForPending(expertEntry({ kind: "staff", assetId: undefined, agentId: "intern-3" })),
    ).toBe("intern-3");
  });

  test("上报身份：对象同时带两 slug 时按 kind 取（team 不误取 expertSlug）", () => {
    expect(
      reportAssetIdForPending(
        expertEntry({ assetId: undefined, kind: "team", teamSlug: "team-a", expertSlug: "expert-a" }),
      ),
    ).toBe("team-a");
    expect(
      reportAssetIdForPending(
        expertEntry({ assetId: undefined, kind: "expert", teamSlug: "team-a", expertSlug: "expert-a" }),
      ),
    ).toBe("expert-a");
  });
});

describe("reportAgentTypeForPending（上报 agentType：数智员工=2，其余=1）", () => {
  test("数智员工（kind=staff）→ 2", () => {
    expect(reportAgentTypeForPending(expertEntry({ kind: "staff" }))).toBe(2);
  });
  test("单专家 / 专家团 → 1", () => {
    expect(reportAgentTypeForPending(expertEntry({ kind: "expert" }))).toBe(1);
    expect(reportAgentTypeForPending(expertEntry({ kind: "team" }))).toBe(1);
  });
});

describe("filterAvailableRecentExperts（最近召唤的可用性过滤）", () => {
  const entry = expertEntry({ id: "installed:bid-writer", expertSlug: "bid-writer", agentId: "agent-bid-writer" });

  test("候选标识去重去空", () => {
    expect(recentExpertIdentityKeys(entry)).toEqual(["installed:bid-writer", "agent-bid-writer", "bid-writer"]);
  });

  test("市场召唤的资产条目：assetId 一并进候选键（与 catalog 台账对称）", () => {
    // 市场召唤的 MRU 条目：id/expertSlug 是平台资产号，agentId 是运行时主 agent。
    const marketEntry = expertEntry({
      id: "expert_281593_20260928_0000007",
      name: "文档提纲编写专家",
      agentId: "outline-writer",
      expertSlug: "expert_281593_20260928_0000007",
      assetId: "expert_281593_20260928_0000007",
    });
    expect(recentExpertIdentityKeys(marketEntry)).toEqual([
      "expert_281593_20260928_0000007",
      "outline-writer",
    ]);
  });

  test("市场召唤的资产专家：台账以 assetId 登记时不被误剔除", () => {
    const marketEntry = expertEntry({
      id: "expert_281593_20260928_0000007",
      name: "文档提纲编写专家",
      agentId: "outline-writer",
      expertSlug: "expert_281593_20260928_0000007",
      assetId: "expert_281593_20260928_0000007",
    });
    expect(filterAvailableRecentExperts([marketEntry], {
      installed: new Set(["expert_281593_20260928_0000007"]),
      catalog: new Set(),
    })).toHaveLength(1);
  });

  test("既未安装也不在架（两个来源都已知）→ 剔除", () => {
    expect(filterAvailableRecentExperts([entry], {
      installed: new Set(["installed:other"]),
      catalog: new Set(["asset:other"]),
    })).toEqual([]);
  });

  test("本机卸载但在架 → 保留（用户口径）", () => {
    expect(filterAvailableRecentExperts([entry], {
      installed: new Set(),
      catalog: new Set(["bid-writer"]),
    })).toHaveLength(1);
  });

  test("云端下架但本机仍安装 → 保留", () => {
    expect(filterAvailableRecentExperts([entry], {
      installed: new Set(["agent-bid-writer"]),
      catalog: new Set(),
    })).toHaveLength(1);
  });

  test("任一来源未知（离线/目录失败）→ fail-open 保留", () => {
    expect(filterAvailableRecentExperts([entry], { installed: undefined, catalog: new Set() })).toHaveLength(1);
    expect(filterAvailableRecentExperts([entry], { installed: new Set(), catalog: undefined })).toHaveLength(1);
    expect(filterAvailableRecentExperts([entry], {})).toHaveLength(1);
  });

  test("没有任何可判定标识的条目保留（宁可不删）", () => {
    expect(filterAvailableRecentExperts(
      [{ ...entry, id: "", agentId: "", expertSlug: undefined, teamSlug: undefined }],
      { installed: new Set(), catalog: new Set() },
    )).toHaveLength(1);
  });
});
