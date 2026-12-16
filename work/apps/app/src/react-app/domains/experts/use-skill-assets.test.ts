import { describe, expect, test } from "bun:test";

import type { AssetRecord } from "../shared/assets-api";
import { mapSkillRecord, skillEntryFromAsset, formatAssetContactLine, formatSkillPublisherLine, type SkillAssetEntry } from "./use-skill-assets";
import { SKILL_CONSTRUCTION_TYPE_CLASS, SKILL_CONSTRUCTION_TYPES } from "./skill-construction-type";
import { isZhongtaiSkillHubSource } from "./asset-market-fields";

const entry = (didContent?: string): SkillAssetEntry => ({
  assetId: "a1",
  assetName: "技能",
  description: "",
  category: "办公",
  tags: [],
  isFeatured: false,
  ...(didContent ? { didContent } : {}),
  preset: {
    id: "a1",
    name: "技能",
    category: "办公",
    source: "资产平台",
    description: "",
    trustLevel: "official",
    allowedTools: [],
    defaultEnabled: false,
    packaged: true,
  },
});

const record = (overrides: Partial<AssetRecord> = {}): AssetRecord => ({
  assetId: "a1",
  assetName: "技能",
  assetType: "skill",
  category: "办公",
  ...overrides,
});

describe("skillEntryFromAsset", () => {
  test("forwards didContent onto market skill entries", () => {
    expect(skillEntryFromAsset(entry("did:cmt:example")).didContent).toBe("did:cmt:example");
  });

  test("omits missing didContent", () => {
    expect(skillEntryFromAsset(entry()).didContent).toBeUndefined();
  });

  test("forwards market card fields", () => {
    const mapped = skillEntryFromAsset({
      ...entry(),
      createUserName: "张三",
      orgName: "广州公司",
      constructionType: "headquarters",
      businessTypeName: "财务",
      usageCount: 12,
      downloadCount: 56,
      sourceChannel: "zhongtai_skill_hub",
    });
    expect(mapped.createUserName).toBe("张三");
    expect(mapped.orgName).toBe("广州公司");
    expect(mapped.constructionType).toBe("headquarters");
    expect(mapped.businessTypeName).toBe("财务");
    expect(mapped.usageCount).toBe(12);
    expect(mapped.downloadCount).toBe(56);
    expect(mapped.sourceChannel).toBe("zhongtai_skill_hub");
  });
});

describe("mapSkillRecord", () => {
  test("maps org, construction type, business type, and counts", () => {
    const mapped = mapSkillRecord(record({
      createUserName: " 张三 ",
      orgName: " 广州公司 ",
      constructionType: "provincial",
      businessTypeName: "财务",
      usageCount: 12,
      downloadCount: 56,
      sourceChannel: " zhongtai_skill_hub ",
      createdTime: " 2026-01-02T00:00:00.000Z ",
    }));
    expect(mapped.createUserName).toBe("张三");
    expect(mapped.orgName).toBe("广州公司");
    expect(mapped.constructionType).toBe("provincial");
    expect(mapped.businessTypeName).toBe("财务");
    expect(mapped.usageCount).toBe(12);
    expect(mapped.downloadCount).toBe(56);
    expect(mapped.sourceChannel).toBe("zhongtai_skill_hub");
    expect(mapped.createdTime).toBe("2026-01-02T00:00:00.000Z");
  });

  test("maps Chinese constructionType labels", () => {
    expect(mapSkillRecord(record({ constructionType: "外部生态" })).constructionType).toBe("external");
  });

  test("omits blank market fields", () => {
    const mapped = mapSkillRecord(record({
      createUserName: "  ",
      orgName: "/",
      constructionType: "other",
    }));
    expect(mapped.createUserName).toBeUndefined();
    expect(mapped.orgName).toBeUndefined();
    expect(mapped.constructionType).toBeUndefined();
    expect(mapped.usageCount).toBeUndefined();
    expect(mapped.downloadCount).toBeUndefined();
    expect(mapped.sourceChannel).toBeUndefined();
    expect(mapped.createdTime).toBeUndefined();
  });
});

describe("formatSkillPublisherLine", () => {
  test("shows only the second-level org and never the author name", () => {
    expect(formatSkillPublisherLine("广州公司")).toBe("广州公司");
    expect(formatSkillPublisherLine("中国移动集团公司/信息技术中心")).toBe("信息技术中心");
    expect(formatSkillPublisherLine(" 广东公司 / 广州分公司 / 某部门 ")).toBe("广州分公司");
    expect(formatSkillPublisherLine("浙江公司/湖州分公司/德清分公司/政企客户部")).toBe("湖州分公司");
  });

  test("strips placeholder slashes", () => {
    expect(formatSkillPublisherLine("migration/")).toBe("migration");
    expect(formatSkillPublisherLine("/")).toBeUndefined();
  });

  test("returns undefined when org is blank", () => {
    expect(formatSkillPublisherLine("  ")).toBeUndefined();
    expect(formatSkillPublisherLine(undefined)).toBeUndefined();
  });
});

describe("formatAssetContactLine", () => {
  test("joins createUserName and the full org path with a slash", () => {
    expect(formatAssetContactLine("张三", "广州公司")).toBe("张三/广州公司");
    expect(formatAssetContactLine("张三", "浙江公司/湖州分公司/德清分公司/政企客户部"))
      .toBe("张三/浙江公司/湖州分公司/德清分公司/政企客户部");
  });

  test("shows createUserName without a trailing slash when orgName is missing", () => {
    expect(formatAssetContactLine("张三", undefined)).toBe("张三");
    expect(formatAssetContactLine("migration/", "/")).toBe("migration");
  });

  test("shows the full org path alone when createUserName is missing", () => {
    expect(formatAssetContactLine(undefined, "广州公司")).toBe("广州公司");
    expect(formatAssetContactLine(undefined, "浙江公司/湖州分公司")).toBe("浙江公司/湖州分公司");
  });

  test("returns undefined when both are blank", () => {
    expect(formatAssetContactLine("  ", "")).toBeUndefined();
    expect(formatAssetContactLine("/", "/")).toBeUndefined();
    expect(formatAssetContactLine(undefined, undefined)).toBeUndefined();
  });
});

describe("construction type tag", () => {
  test("uses the card gray for every construction type", () => {
    const gray = "bg-[var(--mw-construction-tag-bg)] text-[var(--mw-gray-3)]";
    for (const type of SKILL_CONSTRUCTION_TYPES) {
      expect(SKILL_CONSTRUCTION_TYPE_CLASS[type]).toBe(gray);
    }
  });
});

describe("isZhongtaiSkillHubSource", () => {
  test("matches the trimmed skill-hub channel", () => {
    expect(isZhongtaiSkillHubSource("zhongtai_skill_hub")).toBe(true);
    expect(isZhongtaiSkillHubSource(" zhongtai_skill_hub ")).toBe(true);
  });

  test("rejects other or empty channels", () => {
    expect(isZhongtaiSkillHubSource(undefined)).toBe(false);
    expect(isZhongtaiSkillHubSource("")).toBe(false);
    expect(isZhongtaiSkillHubSource("asset_platform")).toBe(false);
  });
});
