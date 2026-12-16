import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { ExpertCatalogEntryView, PresetExpert } from "../auth/mobilework-client";
import { collectMyExpertList } from "./my-experts-page";
import { collectExpertBusinessTypePills } from "./tabs-experts";
import type { ExpertAssetEntry, TeamAssetEntry } from "./use-expert-assets";

function makeCatalogEntry(overrides: Partial<ExpertCatalogEntryView> = {}): ExpertCatalogEntryView {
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

function makePersonalExpert(overrides: Partial<PresetExpert> = {}): PresetExpert {
  return {
    id: "mine",
    name: "自建专家",
    category: "other",
    primaryAgentId: "mine",
    source: "my-experts",
    ...overrides,
  };
}

function makeExpertAsset(overrides: Partial<ExpertAssetEntry> = {}): ExpertAssetEntry {
  return {
    assetId: "doc-asset",
    assetName: "文档生成专家",
    assetType: "expert",
    description: "可直接引用知识中心内产品资料",
    tags: ["办公"],
    category: "other",
    isFeatured: true,
    createUserName: "张三",
    orgName: "广州公司",
    constructionType: "provincial",
    businessTypeName: "财务",
    sourceChannel: "zhongtai_skill_hub",
    preset: {
      id: "doc-expert",
      name: "文档生成专家",
      category: "other",
      primaryAgentId: "doc-expert",
    },
    ...overrides,
  };
}

function makeTeamAsset(overrides: Partial<TeamAssetEntry> = {}): TeamAssetEntry {
  return {
    assetId: "ppt-asset",
    assetName: "PPT制作专家团",
    assetType: "group",
    description: "制作 PPT",
    tags: [],
    category: "other",
    isFeatured: true,
    preset: {
      slug: "ppt-team",
      name: "PPT制作专家团",
      primaryAgentId: "ppt-team",
      subagents: [],
      memberCount: 3,
    },
    ...overrides,
  };
}

describe("my expert business-type pills", () => {
  test("uses the same businessTypeName pills as 专家/专家团", () => {
    const items = collectMyExpertList({
      personalExperts: [],
      personalTeams: [],
      catalog: [
        makeCatalogEntry({
          assetId: "doc-asset",
          slug: "doc-expert",
          name: "文档生成专家",
        }),
      ],
      expertAssets: [makeExpertAsset({ businessTypeName: "通用" })],
      teamAssets: [],
    });
    expect(collectExpertBusinessTypePills(items.map((item) => item.market ?? {}))).toEqual([
      { key: "all", label: "全部" },
      { key: "通用", label: "通用" },
    ]);
  });
});

describe("collectMyExpertList", () => {
  test("只收市场列表能对上 catalog 的资产，不把未上架的 installed 包写进我的专家", () => {
    const items = collectMyExpertList({
      personalExperts: [],
      personalTeams: [],
      catalog: [
        makeCatalogEntry({
          assetId: "doc-asset",
          slug: "doc-expert",
          name: "文档生成专家",
        }),
        makeCatalogEntry({
          id: "installed:orphan",
          slug: "orphan",
          name: "产品顾问",
        }),
      ],
      expertAssets: [
        makeExpertAsset(),
        makeExpertAsset({
          assetId: "advisor-asset",
          assetName: "产品顾问",
          preset: {
            id: "advisor",
            name: "产品顾问",
            category: "other",
            primaryAgentId: "advisor",
          },
        }),
      ],
      teamAssets: [makeTeamAsset()],
    });
    expect(items.map((item) => item.name)).toEqual(["文档生成专家"]);
    expect(items[0]?.origin).toBe("installed");
    expect(items[0]?.market?.createUserName).toBe("张三");
    expect(items[0]?.market?.constructionType).toBe("provincial");
    expect(items[0]?.subtitle).not.toBe("已安装");
    expect(items[0]?.tags).not.toContain("已安装");
  });

  test("slug 命中 preset 的市场卡也进我的专家（与专家页绿标同一套匹配）", () => {
    const items = collectMyExpertList({
      personalExperts: [],
      personalTeams: [],
      catalog: [
        makeCatalogEntry({
          kind: "preset",
          id: "preset:doc-expert",
          slug: "doc-expert",
          name: "文档生成专家",
        }),
      ],
      expertAssets: [makeExpertAsset({ assetId: "cloud-doc-id" })],
      teamAssets: [],
    });
    expect(items.map((item) => item.name)).toEqual(["文档生成专家"]);
    expect(items[0]?.catalogEntry?.kind).toBe("preset");
  });

  test("自建包与市场已安装合并，同 slug 不重复", () => {
    const personal = makePersonalExpert({ id: "doc-expert", name: "自建文档专家" });
    const items = collectMyExpertList({
      personalExperts: [personal],
      personalTeams: [],
      catalog: [
        makeCatalogEntry({
          kind: "personal",
          id: "personal:doc-expert",
          slug: "doc-expert",
          name: "自建文档专家",
        }),
      ],
      expertAssets: [makeExpertAsset()],
      teamAssets: [],
    });
    expect(items.map((item) => `${item.origin}:${item.name}`)).toEqual(["personal:自建文档专家"]);
  });

  test("自建与市场已安装按名称排序", () => {
    const items = collectMyExpertList({
      personalExperts: [makePersonalExpert()],
      personalTeams: [],
      catalog: [
        makeCatalogEntry({
          assetId: "doc-asset",
          slug: "doc-expert",
          name: "文档生成专家",
        }),
      ],
      expertAssets: [makeExpertAsset()],
      teamAssets: [],
    });
    expect(items.map((item) => item.name)).toEqual(["文档生成专家", "自建专家"]);
  });
});

describe("my experts page layout", () => {
  test("uses the design header, filters below sub-tabs, and market-style cards without 已安装 badge", () => {
    const source = readFileSync(new URL("./my-experts-page.tsx", import.meta.url), "utf8");
    expect(source).toContain("专家 / 我的专家");
    expect(source).toContain('<ModuleSubpageHeader parentLabel="专家" currentLabel="我的专家" onBack={goBack} />');
    const header = readFileSync(new URL("../../shell/module-layout.tsx", import.meta.url), "utf8");
    expect(header).toContain("dark:bg-transparent");
    expect(source).not.toContain("返回全部专家");
    expect(source).not.toContain("WorkspaceBackLink");
    expect(source).not.toContain("bg-[var(--mw-workspace-bg)]");
    expect(source).toContain("bg-[var(--mw-home-page)]");
    expect(source).toContain("rounded-tl-[20px] bg-[var(--mw-home-pane)]");
    expect(source).toContain("WORKSPACE_SUBHEAD_OFFSET_CLASS");
    expect(source.indexOf("<FilterPills")).toBeGreaterThan(source.indexOf("<SubTabs"));
    // 专家卡共用 Header/Footer，但走 fluid 间距，不用技能 195 固定外框。
    expect(source).not.toContain("MARKET_ASSET_CARD_FRAME_CLASS");
    expect(source).toContain('layout="fluid"');
    expect(source).not.toContain("min-h-[218px]");
    expect(source).not.toContain("min-h-[184px]");
    expect(source).toContain("MarketAssetCardHeader");
    expect(source).toContain("showCounts={false}");
    // 立即使用按钮（设计稿 2347:91788）：h-6 品牌蓝实心小按钮，不再断言旧 h-8 w-[140px] 描边样式。
    expect(source).toContain("h-6 shrink-0 rounded-[4px] bg-[var(--mw-brand)]");
    expect(source).not.toContain("titleAddon");
    expect(source).not.toContain("installed_badge");
    expect(source).not.toContain("catalogInstalledToMyExpertItem");
    expect(source).toContain("collectMyExpertList");
    expect(source).toContain("collectExpertBusinessTypePills");
    expect(source).toContain("itemBusinessTypeName");
    expect(source).not.toContain("collectMyExpertDomainPills");
    expect(source).toContain("useExpertAssets");
    expect(source).toContain("useExpertCatalog");
    expect(source).toContain("catalogEntryToPendingExpert");
    // 卸载确认弹窗 个人包与市场安装共用 ExpertLocalUninstallDialog，
    // 不再使用 MwConfirmDialog 样式的 ExpertUninstallConfirmModal。
    expect(source).toContain("ExpertLocalUninstallDialog");
    expect(source).not.toContain("ExpertUninstallConfirmModal");
    expect(source).toContain("MY_EXPERT_MENU_DANGER_CLASS");
    expect(source).toContain("text-[#F5483B]!");
    expect(source).not.toContain('variant="destructive"');
  });
});

describe("my experts tab switch data refresh", () => {
  test("切换 我的专家/我的专家团 子 Tab 时刷新列表、审核状态与本地指纹", () => {
    const source = readFileSync(new URL("./my-experts-page.tsx", import.meta.url), "utf8");
    // 列表数据（个人包/catalog/市场资产）在切换时经 refreshItems 全量刷新。
    expect(source).toContain("if (next !== filter) void refreshItems();");
    // 审核状态与 contentMd5 指纹比对 effect 依赖 filter，切 Tab 联动重查/重算。
    expect(source).toContain("[personalLoaded, updatePublishRecord, filter]");
    expect(source).toContain("[unsyncedSignature, contentEpoch, filter]");
  });
});

describe("my experts summon wiring", () => {
  test("卡片与详情弹窗召唤都走 resolveSummonPrompt 统一口径，详情弹窗把 prompt 透传进 handleUseItem", () => {
    const source = readFileSync(new URL("./my-experts-page.tsx", import.meta.url), "utf8");
    expect(source).toContain("const resolvedPrompt = await resolveSummonPrompt({");
    expect(source).toContain("selectExpertPreset({\n          ...pending,\n          prompt: resolvedPrompt,");
    // 详情弹窗的 installed 召唤入口把外部 prompt 透传给 handleUseItem。
    expect(source).toContain("handleUseItem(installed, prompt);");
  });
});
