import { describe, expect, test } from "bun:test";

import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import {
  buildExpertPickerRecent,
  catalogEntryToPendingExpert,
  expertCatalogIdentityKeys,
  EXPERT_PICKER_RECENT_LIMIT,
  findCatalogEntryForAsset,
  findCatalogEntryForPreset,
  findInstalledMarketAssets,
  type ExpertPickerStaff,
} from "./expert-catalog-view";
import type { PendingExpert } from "./expert-handoff";

function makeEntry(overrides: Partial<ExpertCatalogEntryView> = {}): ExpertCatalogEntryView {
  return {
    id: "installed:acme-expert",
    kind: "installed",
    slug: "acme-expert",
    packageType: "expert",
    name: "ACME 专家",
    primaryAgentId: "acme-expert-agent",
    agentIds: ["acme-expert-agent"],
    subagentIds: [],
    memberCount: 1,
    skillIds: [],
    installedAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("catalogEntryToPendingExpert", () => {
  test("installed expert：packageInstalled 语义 + expertSlug", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({ assetId: "asset-1" }));
    expect(pending).toEqual({
      kind: "expert",
      id: "installed:acme-expert",
      name: "ACME 专家",
      agentId: "acme-expert-agent",
      packageSource: "preset",
      packageInstalled: true,
      assetId: "asset-1",
      expertSlug: "acme-expert",
    });
  });

  test("team：走 teamSlug，agentId 为团主智能体", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({
      kind: "preset",
      packageType: "team",
      primaryAgentId: "team-lead",
    }));
    expect(pending.teamSlug).toBe("acme-expert");
    expect(pending.expertSlug).toBeUndefined();
    expect(pending.agentId).toBe("team-lead");
    expect(pending.packageInstalled).toBe(true);
  });

  test("team：subagentIds 映射为 memberIds（上报 expertGroupList.expertIds 来源）", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({
      kind: "preset",
      packageType: "team",
      primaryAgentId: "team-lead",
      subagentIds: ["member-a", "member-b"],
    }));
    expect(pending.memberIds).toEqual(["member-a", "member-b"]);
  });

  test("expert：不带 memberIds", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({
      subagentIds: ["member-a"],
    }));
    expect("memberIds" in pending).toBe(false);
  });

  test("personal：packageSource 保持 my-experts", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({ kind: "personal", id: "personal:acme-expert" }));
    expect(pending.packageSource).toBe("my-experts");
    expect(pending.packageInstalled).toBe(true);
  });

  test("无 assetId 的 preset 不带 assetId 字段", () => {
    const pending = catalogEntryToPendingExpert(makeEntry({ kind: "preset" }));
    expect("assetId" in pending).toBe(false);
  });
});

describe("findCatalogEntryForAsset", () => {
  test("按 assetId 精确匹配", () => {
    const entry = makeEntry({ assetId: "asset-9" });
    expect(findCatalogEntryForAsset([entry], "asset-9", "other-slug")).toBe(entry);
  });

  test("assetId 未命中时按 slug 回退（preset 登记）", () => {
    const entry = makeEntry({ kind: "preset", slug: "preset-expert" });
    expect(findCatalogEntryForAsset([entry], "asset-unknown", "preset-expert")).toBe(entry);
  });

  test("都未命中返回 null", () => {
    expect(findCatalogEntryForAsset([makeEntry()], "asset-x", "slug-x")).toBeNull();
  });
});

describe("findInstalledMarketAssets", () => {
  test("只收市场列表里能对上 catalog 的资产，不把未上架的 installed 条目带进我的专家", () => {
    const installedDoc = makeEntry({ assetId: "doc-asset", slug: "doc-expert", name: "文档生成专家" });
    const orphanInstalled = makeEntry({
      id: "installed:orphan",
      slug: "orphan",
      name: "产品顾问",
    });
    const market = [
      { assetId: "doc-asset", slug: "doc-expert" },
      { assetId: "ppt-asset", slug: "ppt-team" },
    ];
    const matched = findInstalledMarketAssets(
      [installedDoc, orphanInstalled],
      market,
      (asset) => asset.slug,
    );
    expect(matched.map((item) => item.asset.assetId)).toEqual(["doc-asset"]);
    expect(matched[0]?.catalogEntry).toBe(installedDoc);
  });
});

describe("expertCatalogIdentityKeys", () => {
  test("提取全部候选身份并去重去空（含 primaryAgentId/assetId）", () => {
    expect(expertCatalogIdentityKeys(makeEntry({ assetId: "asset-1" }))).toEqual([
      "installed:acme-expert",
      "acme-expert",
      "ACME 专家",
      "acme-expert-agent",
      "asset-1",
    ]);
  });

  test("缺省的可选字段不产生空键，重复标识合并", () => {
    // 市场召唤的资产专家：id/slug/assetId 同号（平台资产号）。
    const keys = expertCatalogIdentityKeys(
      makeEntry({ slug: "expert_281593", assetId: "expert_281593" }),
    );
    expect(keys).toEqual([
      "installed:acme-expert",
      "expert_281593",
      "ACME 专家",
      "acme-expert-agent",
    ]);
  });
});

describe("buildExpertPickerRecent", () => {
  const recent: PendingExpert[] = [
    {
      kind: "expert",
      id: "installed:acme-expert",
      name: "ACME 专家",
      agentId: "acme-expert-agent",
      packageInstalled: true,
    },
    {
      kind: "team",
      id: "preset:weekly-team",
      name: "周报团",
      agentId: "weekly-lead",
      packageInstalled: true,
    },
  ];
  const entries = [
    makeEntry({ kind: "installed", name: "ACME 专家" }),
    makeEntry({ kind: "preset", id: "preset:weekly-team", slug: "weekly-team", name: "周报团", packageType: "team" }),
  ];
  const staff: ExpertPickerStaff[] = [
    {
      agentId: "staff-1",
      agentSlug: "staff-agent-1",
      name: "客服员工",
      avatarSrc: "avatar://staff-1",
      prompt: "帮我接待客户",
      description: "负责客服接待",
      installedAt: 1,
      lastSummonedAt: 20,
    },
    {
      agentId: "staff-2",
      agentSlug: "staff-agent-2",
      name: "财务员工",
      installedAt: 2,
      lastSummonedAt: 10,
    },
  ];

  test("MRU 保持顺序，历史数智员工按最近召唤时间补入并截取 3 条", () => {
    const result = buildExpertPickerRecent({
      entries,
      recentSummons: recent,
      installedStaff: staff,
      search: "",
    });
    expect(result.map((preset) => preset.id)).toEqual([
      "installed:acme-expert",
      "preset:weekly-team",
      "digital-employee:staff-1",
    ]);
    expect(result[2]?.description).toBe("负责客服接待");
  });

  test("已在 MRU 的数智员工不重复补入，头像/简介/人设从登记表补回", () => {
    const mruStaff: PendingExpert = {
      kind: "staff",
      id: "digital-employee:staff-1",
      name: "客服员工",
      agentId: "staff-agent-1",
      assetId: "staff-1",
      packageInstalled: true,
    };
    const result = buildExpertPickerRecent({
      entries: [],
      recentSummons: [mruStaff],
      installedStaff: staff.filter((item) => item.agentId === "staff-1"),
      search: "",
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("digital-employee:staff-1");
    expect(result[0].avatarSrc).toBe("avatar://staff-1");
    expect(result[0].description).toBe("负责客服接待");
    expect(result[0].prompt).toBe("帮我接待客户");
  });

  test("搜索按名称过滤最近召唤（大小写不敏感）", () => {
    expect(buildExpertPickerRecent({
      entries,
      recentSummons: recent,
      installedStaff: staff,
      search: "acme",
    }).map((preset) => preset.id)).toEqual(["installed:acme-expert"]);
    expect(buildExpertPickerRecent({
      entries,
      recentSummons: recent,
      installedStaff: staff,
      search: "客服",
    }).map((preset) => preset.id)).toEqual(["digital-employee:staff-1"]);
  });

  test("旧 MRU team preset 缺 memberIds 时按 teamSlug 从 catalog 回填", () => {
    const staleRecent: PendingExpert[] = [
      {
        kind: "team",
        id: "preset:weekly-team",
        name: "周报团",
        agentId: "weekly-lead",
        teamSlug: "weekly-team",
        packageInstalled: true,
      },
    ];
    const teamEntries = [
      makeEntry({
        kind: "installed",
        id: "installed:weekly-team",
        slug: "weekly-team",
        name: "周报团",
        packageType: "team",
        subagentIds: ["weekly-a", "weekly-b"],
      }),
    ];
    const result = buildExpertPickerRecent({
      entries: teamEntries,
      recentSummons: staleRecent,
      installedStaff: [],
      search: "",
    });
    expect(result[0].memberIds).toEqual(["weekly-a", "weekly-b"]);
  });

  test("MRU team preset 已有 memberIds 时不覆盖", () => {
    const recentWithMembers: PendingExpert[] = [
      {
        kind: "team",
        id: "preset:weekly-team",
        name: "周报团",
        agentId: "weekly-lead",
        teamSlug: "weekly-team",
        memberIds: ["weekly-a"],
        packageInstalled: true,
      },
    ];
    const teamEntries = [
      makeEntry({
        kind: "installed",
        slug: "weekly-team",
        name: "周报团",
        packageType: "team",
        subagentIds: ["weekly-a", "weekly-b"],
      }),
    ];
    const result = buildExpertPickerRecent({
      entries: teamEntries,
      recentSummons: recentWithMembers,
      installedStaff: [],
      search: "",
    });
    expect(result[0].memberIds).toEqual(["weekly-a"]);
  });

  test("最近召唤只保留最近 3 条（召唤时间新→旧）", () => {
    const many: PendingExpert[] = ["a", "b", "c", "d", "e"].map((id) => ({
      kind: "expert",
      id: `installed:${id}`,
      name: `专家 ${id}`,
      agentId: `${id}-agent`,
      packageInstalled: true,
    }));
    const result = buildExpertPickerRecent({
      entries: [],
      recentSummons: many,
      installedStaff: [],
      search: "",
    });
    expect(EXPERT_PICKER_RECENT_LIMIT).toBe(3);
    expect(result.map((preset) => preset.id)).toEqual(["installed:a", "installed:b", "installed:c"]);
  });
});

describe("findCatalogEntryForPreset", () => {
  test("我的专家口径：expertSlug 即包 slug", () => {
    const entries = [
      makeEntry({ kind: "personal", id: "personal:mine", slug: "mine", name: "我的专家", primaryAgentId: "mine-agent" }),
    ];
    const preset: PendingExpert = {
      kind: "expert",
      id: "personal:mine",
      name: "我的专家",
      agentId: "mine-agent",
      expertSlug: "mine",
      packageSource: "my-experts",
      packageInstalled: true,
    };
    expect(findCatalogEntryForPreset(preset, entries)?.id).toBe("personal:mine");
  });

  test("市场召唤口径：expertSlug 实为资产号，仍按 assetId / agentId 命中", () => {
    const entries = [
      makeEntry({
        kind: "installed",
        id: "installed:market-researcher",
        slug: "market-researcher",
        name: "行业研究员",
        primaryAgentId: "market-researcher",
        assetId: "EXPERT_0000091",
      }),
    ];
    const preset: PendingExpert = {
      kind: "expert",
      id: "EXPERT_0000091",
      name: "行业研究员",
      agentId: "market-researcher",
      expertSlug: "EXPERT_0000091",
      assetId: "EXPERT_0000091",
      packageSource: "preset",
      packageInstalled: true,
    };
    expect(findCatalogEntryForPreset(preset, entries)?.id).toBe("installed:market-researcher");
  });

  test("仅名称相同不算命中（name 不是身份键）", () => {
    const entries = [
      makeEntry({
        kind: "personal",
        id: "personal:someone-else",
        slug: "someone-else",
        name: "行业研究员",
        primaryAgentId: "someone-else-agent",
      }),
    ];
    const preset: PendingExpert = {
      kind: "expert",
      id: "ghost-1",
      name: "行业研究员",
      agentId: "ghost-agent",
      expertSlug: "ghost-slug",
      packageInstalled: true,
    };
    expect(findCatalogEntryForPreset(preset, entries)).toBeUndefined();
  });

  test("包类型不一致不命中（expert 不会匹配到 team 条目）", () => {
    const entries = [
      makeEntry({
        kind: "preset",
        id: "preset:weekly-team",
        slug: "weekly-team",
        name: "周报团",
        packageType: "team",
        primaryAgentId: "weekly-lead",
      }),
    ];
    const preset: PendingExpert = {
      kind: "expert",
      id: "preset:weekly-team",
      name: "周报团",
      agentId: "weekly-lead",
      expertSlug: "weekly-team",
      packageInstalled: true,
    };
    expect(findCatalogEntryForPreset(preset, entries)).toBeUndefined();
  });

  test("本机未安装（catalog 里没有该条目）返回 undefined", () => {
    const preset: PendingExpert = {
      kind: "expert",
      id: "EXPERT_9999999",
      name: "幽灵专家",
      agentId: "ghost-agent",
      expertSlug: "EXPERT_9999999",
      assetId: "EXPERT_9999999",
      packageInstalled: true,
    };
    expect(findCatalogEntryForPreset(preset, [])).toBeUndefined();
  });

});
